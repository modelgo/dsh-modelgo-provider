/** A call on a clock the test moves, a connection it plays the server on, and a session log it writes. */
import { VoiceCall } from '../../lib/voice-call.js';
import { VoiceTask } from '../../lib/voice-task.js';
import { SiteError } from '../../lib/util.js';

export class Clock {
  constructor() { this.time = 1_800_000_000_000; this.due = new Map(); this.ids = 0; this.now = () => this.time; }
  setTimeout = (run, ms) => { this.ids += 1; this.due.set(this.ids, { at: this.time + Math.max(0, ms), run, n: this.ids }); return this.ids; };
  clearTimeout = (id) => { this.due.delete(id); };
  /** Move on by `ms`, running what falls due in its order, and what that promises in between. */
  async pass(ms) {
    const end = this.time + ms;
    await settle();
    for (;;) {
      const next = [...this.due].filter(([, { at }]) => at <= end).sort(([, a], [, b]) => a.at - b.at || a.n - b.n)[0];
      if (!next) break;
      this.due.delete(next[0]);
      this.time = Math.max(this.time, next[1].at);
      next[1].run();
      await settle();
    }
    this.time = end;
    await settle();
  }
}
export const settle = async () => { for (let i = 0; i < 20; i += 1) await null; };

/** 320 ms of silence as the server sends it. */
export const SOUND = Buffer.alloc(15360).toString('base64');

/**
 * @param options.openMs - how long a connection takes.
 * @param options.refuse - `(n) => code | undefined`: whether connection `n` (from 1) is refused.
 * @param options.limitMs - every connection is cut this long after it was opened, without a word.
 * @param options.behave - `(link, clock)`, for each connection: a server that acts by itself ({@link listener}).
 */
export function startCall({ limitMs = 0, behave, openMs = 0, refuse = () => undefined, idleMs = 90_000, lang = 'zh', accept = true, stops = true, background, quick, quickOn, silent = false } = {}) {
  const clock = new Clock();
  const links = [];
  const out = [];
  const costs = [];
  const log = [];
  let stopped = 0;
  let turn = 0;
  const queue = [];
  const task = new VoiceTask({ sessionId: 's1', now: clock.now, timers: clock, pending: () => queue.map((message) => message.source.rpcId), onRevoked: () => dsh.cancel(), ...(background ? { background } : {}) });
  const connect = ({ session, onEvent, onClose }) => {
    const n = links.length + 1;
    const code = refuse(n);
    const link = {
      n, session, sent: [], closed: false, openedAt: clock.now(), closedAt: undefined, cut: false,
      refused: Boolean(code), ready: code ? Promise.reject(new SiteError('refused', code)) : openMs ? new Promise((resolve) => { clock.setTimeout(resolve, openMs); }) : Promise.resolve(),
      send(type, body = {}) { if (link.closed) return false; link.sent.push({ type, ...body }); link.onSend?.(type, body); if (type === 'session.update' && !link.mute) queueMicrotask(() => link.event('session.updated')); return true; },
      /** The network is gone, and nobody says so. */
      mute: false,
      close(why) { if (!link.closed) { link.closed = true; link.closedAt = clock.now(); link.why = why; } },
      /** The server says. */
      event: (type, body = {}) => onEvent({ type, ...body }),
      drop() { link.closed = true; link.closedAt = clock.now(); link.cut = true; onClose(); },
      of: (type) => link.sent.filter((event) => event.type === type),
      outputs: () => link.of('conversation.item.create').filter(({ item }) => item.type === 'function_call_output').map(({ item }) => JSON.parse(item.output)),
      notices: () => link.of('conversation.item.create').filter(({ item }) => item.type === 'message').map(({ item }) => item.content[0].text),
      get words() { return link.of('session.update').at(-1)?.session.instructions ?? session.instructions; },
      /** Whole answers. */
      begin(id) { link.event('response.created', { response: { id } }); },
      sound(id, pieces = 1) { for (let i = 0; i < pieces; i += 1) link.event('response.audio.delta', { response_id: id, delta: SOUND }); },
      finish(id, { status = 'completed', usage = USAGE, output = [] } = {}) { link.event('response.done', { response: { id, status, output, usage: status === 'completed' ? usage : null } }); },
      say(id, text, pieces = 1) { link.begin(id); link.sound(id, pieces); link.event('response.audio_transcript.done', { response_id: id, transcript: text }); link.finish(id); },
      call(id, name, args, callId = `call_${id}`) {
        link.begin(id);
        link.event('response.function_call_arguments.done', { response_id: id, call_id: callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) });
        link.finish(id);
      },
    };
    link.ready.catch(() => {});
    links.push(link);
    if (limitMs) clock.setTimeout(() => { if (!link.closed) link.drop(); }, limitMs);
    behave?.(link, clock);
    return link;
  };
  /** DSH's side: what it writes in the session's log. */
  const dsh = {
    write(type, data) { log.push(type); task.event({ type, data }, call.prefix); },
    take(requestId, text = '') { const message = { content: [{ type: 'text', text }], source: { kind: 'user', rpcId: requestId } }; queue.push(message); dsh.write('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] }); },
    /** The next queued message opens a turn. */
    begin() { turn += 1; dsh.write('turn/start', { turn }); dsh.join(); },
    /** Everything queued goes into the turn under way. */
    join() { for (const message of queue.splice(0)) dsh.write('user/message', message); },
    tool(step, name) { dsh.write('tool/call', { turn, step, callId: `c${step}`, name, arguments: {} }); },
    says(text, step = 1) { dsh.write('assistant/message', { turn, step, message: { content: [{ type: 'text', text }] } }); },
    end(kind = 'completed', error) { dsh.write('turn/end', { turn, reason: { kind, ...(error ? { error } : {}) } }); },
    cancel() {
      stopped += 1;
      if (!stops) return;
      if (queue.length) { queue.length = 0; dsh.write('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' }); }
      if (task.turn !== undefined) dsh.end('aborted');
    },
  };
  const call = new VoiceCall({
    id: 'c1', lang, connect, task, idleMs, now: clock.now, timers: clock, stopTask: () => dsh.cancel(), onCost: (cost) => costs.push(cost), ...(quick ? { quick } : {}), ...(quickOn ? { quickOn } : {}),
    emit: (message) => {
      out.push(message);
      // The page answers at once, as one whose microphone is as the Host has it; `silent`: it does not.
      if (message.t === 'check' && !silent) call.checked(message.n, call.muted, call.turn);
      if (message.t === 'do' && accept) { dsh.take(message.requestId, message.text); if (message.mode === 'steer') dsh.join(); else if (task.turn === undefined) dsh.begin(); }
    },
  });
  return {
    clock, call, task, links, out, costs, dsh, log,
    get link() { return links.at(-1); },
    get stopped() { return stopped; },
    get view() { return call.view(); },
    of: (t) => out.filter((message) => message.t === t),
    /** One sentence as the real server tells of it: with a number, and its words, unless `text` is left out. */
    async sentence(text, { id = `item_${links.length}_${clock.time}`, link = links.at(-1) } = {}) {
      link.event('input_audio_buffer.speech_started', { item_id: id });
      await clock.pass(1000);
      link.event('input_audio_buffer.speech_stopped', { item_id: id });
      if (text) link.event('conversation.item.input_audio_transcription.completed', { item_id: id, transcript: text });
      return id;
    },
    async talk(ms = 1000) { const { link } = this; link.event('input_audio_buffer.speech_started'); await clock.pass(ms); link.event('input_audio_buffer.speech_stopped'); },
  };
}
export const USAGE = { input_tokens: 1000, output_tokens: 100, input_tokens_details: { text_tokens: 900, audio_tokens: 100 }, output_tokens_details: { text_tokens: 20, audio_tokens: 80 } };

/**
 * A server for `behave` that listens for itself. Sound is a label here: `U<sentence>-<piece>` is speech, anything else
 * silence; eight pieces of silence end a sentence. Each sentence it heard is answered with `pieces(sentence)` pieces of
 * sound, one each 100 ms. `heard` has what each connection heard and answered.
 */
export function listener({ pieces = () => 3, thinkMs = 300 } = {}) {
  const heard = [];
  const behave = (link, clock) => {
    let speech;
    let quiet = 0;
    let answer;
    let count = 0;
    const respond = (what, size) => {
      count += 1;
      const mine = { id: `L${link.n}R${count}`, what, sent: 0, size };
      answer = mine;
      link.event('response.created', { response: { id: mine.id } });
      const more = () => {
        if (link.closed || answer !== mine) return;
        if (mine.sent < size) { mine.sent += 1; link.sound(mine.id); clock.setTimeout(more, 100); return; }
        answer = undefined;
        link.event('response.audio_transcript.done', { response_id: mine.id, transcript: `答${what}` });
        link.finish(mine.id);
        if (typeof what === 'number') heard.find((one) => one.link === link.n && one.sentence === what).answered = true;
      };
      more();
    };
    const cancel = () => { if (!answer) return; const { id } = answer; answer = undefined; link.finish(id, { status: 'cancelled' }); };
    link.onSend = (type, body) => {
      if (type === 'response.cancel') cancel();
      if (type === 'response.create' && !answer) clock.setTimeout(() => { if (!link.closed && !answer) respond('news', 3); }, thinkMs);
      if (type !== 'input_audio_buffer.append') return;
      const [, sentence, piece] = /^U(\d+)-(\d+)$/.exec(body.audio) ?? [];
      if (sentence !== undefined) {
        quiet = 0;
        if (!speech) { speech = { link: link.n, sentence: Number(sentence), pieces: [], answered: false }; cancel(); queueMicrotask(() => link.event('input_audio_buffer.speech_started')); }
        speech.pieces.push(Number(piece));
      } else if (speech) {
        quiet += 1;
        if (quiet < 8) return;
        const done = speech;
        speech = undefined;
        heard.push(done);
        queueMicrotask(() => {
          link.event('input_audio_buffer.speech_stopped');
          link.event('conversation.item.input_audio_transcription.completed', { transcript: `第${done.sentence}句` });
          clock.setTimeout(() => { if (!link.closed && !speech) respond(done.sentence, pieces(done.sentence)); }, thinkMs);
        });
      }
    };
  };
  return { behave, heard };
}
