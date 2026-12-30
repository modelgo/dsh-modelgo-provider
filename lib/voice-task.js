/**
 * What the main model is really doing with a task given by voice, read from DSH's own session log and from nothing
 * else: not from the voice model, and not from the fact that a task was sent.
 *
 *   idle      no task given in this call
 *   sending   handed to DSH, which has not confirmed it yet
 *   queued    accepted; the main model is still at something else
 *   running   the turn that holds it is open
 *   waiting   the same, and DSH is asking the user something only a click answers
 *   finished  the turn ended by itself; `more` while commands or agents it left running in the background are at work,
 *             and DSH opens a turn by itself when they are done. Whether the task worked out is in what the main model said (`said`)
 *   failed    the turn ended with an error, or without reaching its end
 *   stopped   the turn was cancelled
 */

/** How much of the main model's last words is passed on. */
export const SAID_CHARS = 1500;
/** DSH confirms a prompt in milliseconds; a session that has to be read from disk first takes longer. */
export const ACCEPT_MS = 10_000;
/** How many of its last steps are shown. How many there will be nobody knows, the main model included. */
export const STEPS = 6;
/** How often it is looked whether what runs in the background still does. */
const LOOK_MS = 2_000;
export const OPEN_STATES = Object.freeze(['sending', 'queued', 'running', 'waiting']);

const textOf = (message) => (Array.isArray(message?.content) ? message.content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n').trim() : '');
const idsOf = (messages) => (Array.isArray(messages) ? messages : []).map((message) => message?.source?.rpcId).filter((id) => typeof id === 'string');

export class VoiceTask {
  /**
   * @param options.onChange - after every change of `view()`.
   * @param options.pending - `() => ids | undefined`: the request ids still in the session's queue, where DSH can say.
   * @param options.background - `(since) => n`: how many commands and agents of the session still run by themselves.
   * @param options.onRevoked - a prompt came, or came back, that was stopped before its turn.
   */
  constructor({ sessionId, onChange = () => {}, pending = () => undefined, background = () => 0, onRevoked = () => {}, now = Date.now, timers = globalThis }) {
    Object.assign(this, { sessionId, onChange, pending, background, onRevoked, now, timers });
    this.state = 'idle';
    /** Our prompts DSH has taken but no turn has claimed yet, and those it has not even confirmed. */
    this.parked = new Set();
    this.unconfirmed = new Map();
    /** Sent and not seen in the log so far, however long ago; `revoked` of them must not run any more. */
    this.unseen = new Set();
    this.revoked = new Set();
    this.asks = new Set();
    this.turn = undefined;
    this.ours = false;
    this.reset();
  }

  reset() { Object.assign(this, { title: '', step: 0, tool: undefined, program: false, steps: [], asked: 0, said: '', reason: undefined, startedAt: undefined, endedAt: undefined, more: false }); }

  get open() { return OPEN_STATES.includes(this.state); }
  /** The turn under way holds a task of ours: a new word belongs into it, not behind it. */
  get mine() { return this.ours && this.turn !== undefined; }

  view() {
    const { state, title, step, steps, asked, tool, said, reason, startedAt, endedAt, more } = this;
    return { state, title, step, steps, ...(asked ? { asked } : {}), ...(tool ? { tool } : {}), ...(said ? { said } : {}), ...(reason ? { reason } : {}), ...(startedAt ? { startedAt } : {}), ...(endedAt ? { endedAt } : {}), ...(more ? { more } : {}) };
  }

  /** The task under way in the session's open turn, or on its way there, by the last request of it; undefined while it waits behind something else. */
  get running() { return this.open && this.state !== 'queued' ? { id: this.last } : undefined; }

  become(state, more = {}) {
    Object.assign(this, { state, ...more });
    this.onChange(this.view());
  }

  /** The turn is over, but not all it began. Gone twice in a row counts as gone: DSH's next turn may begin in between. */
  look(gone = 0) {
    this.timers.clearTimeout(this.looking);
    this.looking = this.timers.setTimeout(() => {
      if (!this.more || this.state !== 'finished') return;
      if (this.background(this.startedAt)) this.look();
      else if (this.turn !== undefined || !gone) this.look(this.turn === undefined ? 1 : 0);
      else this.become('finished', { more: false, endedAt: this.now() });
    }, LOOK_MS);
    this.looking?.unref?.();
  }

  /** Where the state goes when nothing but the log decides. */
  settle() {
    if (this.asks.size && this.mine) this.become('waiting');
    else if (this.mine) this.become('running');
    else if (this.parked.size) this.become('queued');
  }

  /**
   * A task is on its way to DSH. The promise says whether DSH took it: `true` once the prompt is in the session's log,
   * `false` when that was not seen in time or `refuse` was called. A prompt seen later still counts.
   */
  send(requestId, title) {
    if (!this.open) this.reset();
    if (!this.title) this.title = title;
    this.startedAt ??= this.now();
    this.unseen.add(requestId);
    this.last = requestId;
    if (!this.open) this.become('sending'); else this.onChange(this.view());
    return new Promise((resolve) => {
      const timer = this.timers.setTimeout(() => this.answer(requestId, false), ACCEPT_MS);
      this.unconfirmed.set(requestId, { resolve, timer });
    });
  }

  answer(requestId, taken) {
    const waiting = this.unconfirmed.get(requestId);
    if (!waiting) return;
    this.unconfirmed.delete(requestId);
    this.timers.clearTimeout(waiting.timer);
    if (!taken && this.state === 'sending' && !this.unconfirmed.size) this.become('failed', { reason: 'not-taken', endedAt: this.now() });
    waiting.resolve(taken);
  }

  /** The page could not hand it over. */
  refuse(requestId) { this.unseen.delete(requestId); this.answer(requestId, false); }

  /** The user pressed stop: what is still on its way is not to run when it arrives, nor what DSH puts back into its queue. */
  revoke() { for (const id of [...this.unseen, ...this.parked]) this.revoked.add(id); }

  seen(id) {
    if (this.unseen.delete(id)) this.answer(id, true);
    if (this.revoked.delete(id)) this.onRevoked();
  }

  /** The queue was emptied or thinned out: what is no longer in it will not run. */
  dropped() {
    const left = this.pending();
    for (const id of [...this.parked]) if (!left?.includes(id)) this.parked.delete(id);
    if (this.state === 'queued' && !this.parked.size) this.become('stopped', { endedAt: this.now() });
  }

  /** One entry of the session's log, as DSH just wrote it. `prefix`: how our request ids start. */
  event(event, prefix) {
    const data = event?.data ?? {};
    const own = (messages) => idsOf(messages).filter((id) => id.startsWith(prefix));
    switch (event?.type) {
      case 'agent/inbox/spliced': {
        for (const id of own(data.inserted)) {
          this.parked.add(id);
          this.last = id;
          // Taken after all, later than it was waited for.
          if (!this.open) { this.reason = undefined; this.endedAt = undefined; }
          this.settle();
          this.seen(id);
        }
        // Looked at a moment later: DSH changes its queue around the time it writes this down.
        if (data.outcome === 'canceled' && this.parked.size) queueMicrotask(() => this.dropped());
        break;
      }
      case 'turn/start':
        this.turn = data.turn;
        this.ours = false;
        break;
      case 'user/message': {
        const ids = own([data]);
        // DSH goes on by itself with what the background brought: still the same task.
        const goesOn = !ids.length && this.more && !this.ours && this.state === 'finished' && data.source?.kind !== 'user';
        if (!ids.length && !goesOn) {
          // The user typed something of their own: what follows is about that.
          if (this.more && data.source?.kind === 'user' && !this.ours) this.become(this.state, { more: false });
          break;
        }
        this.more = false;
        for (const id of ids) { this.parked.delete(id); this.last = id; }
        this.ours = true;
        this.said = '';
        this.reason = undefined;
        this.endedAt = undefined;
        this.settle();
        for (const id of ids) this.seen(id);
        break;
      }
      case 'tool/call':
        if (!this.mine) break;
        this.step = data.step ?? this.step;
        this.program = data.name === 'run_code';
        this.uses(data.name);
        break;
      // In DSH's Agent mode every tool is called by a program: what it does is shown in its place, the same tool again only once.
      case 'tool/ptc-dispatch-start': {
        if (!this.mine || !this.program) break;
        const last = this.steps.at(-1);
        if (last?.step === this.step && last.tool === data.name) break;
        if (last?.step === this.step && last.tool === 'run_code') this.steps = this.steps.slice(0, -1);
        this.uses(data.name);
        break;
      }
      case 'assistant/message': {
        if (!this.mine) break;
        this.step = data.step ?? this.step;
        const text = textOf(data.message);
        if (text) this.said = text.length > SAID_CHARS ? `${text.slice(0, SAID_CHARS)}…` : text;
        this.settle();
        break;
      }
      case 'approval/asked': this.ask(`approval ${data.id}`, true); break;
      case 'approval/decided': this.ask(`approval ${data.id}`, false); break;
      case 'turn/end': {
        const { mine } = this;
        this.turn = undefined;
        this.ours = false;
        this.asks.clear();
        if (!mine) break;
        this.tool = undefined;
        if (this.parked.size) { this.settle(); break; }
        const { kind, error } = data.reason ?? {};
        const endedAt = this.now();
        if (kind === 'completed') { this.become('finished', { endedAt, more: this.background(this.startedAt) > 0 }); if (this.more) this.look(); }
        else if (kind === 'aborted') this.become('stopped', { endedAt });
        else this.become('failed', { endedAt, reason: String(error?.message ?? kind ?? 'unknown').slice(0, 300) });
        break;
      }
      default:
    }
  }

  /** A tool was started. Names only: what it was given may be anything, a password typed into a window too. */
  uses(name) {
    this.tool = typeof name === 'string' ? name.slice(0, 60) : undefined;
    if (this.tool) this.steps = [...this.steps, { step: this.step, tool: this.tool }].slice(-STEPS);
    this.settle();
  }

  /** DSH put a question or an approval to the user, or it was answered or withdrawn. */
  ask(id, open) {
    if (open) { this.asks.add(id); this.asked += 1; } else if (!this.asks.delete(id)) return;
    if (this.mine) this.settle();
  }

  close() { this.timers.clearTimeout(this.looking); for (const id of [...this.unconfirmed.keys()]) this.answer(id, false); }
}
