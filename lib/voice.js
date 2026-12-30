/**
 * Voice calls on the Host: whether they are on, the one call there may be, its sound and its state to the page and
 * back, and what today's calls cost. The key stays here: the page has the sound, the Host has the connection.
 *
 * Down to the page goes one answer that stays open, a JSON object per line (see lib/voice-call.js for what they say);
 * up from it come ordinary calls. Closing that answer ends the call: a page that is gone has no microphone.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { VoiceBar } from './voice-bar.js';
import { VoiceCall } from './voice-call.js';
import { QuickActions, askedHere, maybeHere, onlyWindows } from './voice-quick.js';
import { VoiceLink, askWhy, realtimeUrl } from './voice-link.js';
import { VoiceTask } from './voice-task.js';
import { redact } from './util.js';

export const IDLE_SECONDS = Object.freeze({ default: 90, min: 60, max: 300 });
/** One piece of sound at most: ten seconds, which a page that fell behind may send at once. */
export const MAX_SOUND = Math.ceil((16_000 * 2 * 10 * 4) / 3) + 4;
const LANGS = ['zh', 'en', 'ja', 'ko'];
const DAYS_KEPT = 31;
export const LINES_KEPT = 200;
/** A line now and then, so that both ends notice when the other is gone. */
const BEAT_MS = 10_000;

/** How long the start of a call waits to learn whether the window with it is on this computer; longer is no. */
const HERE_MS = 2_000;

const refuse = (code, message) => Object.assign(new Error(message), { code });
const dayOf = (time) => { const at = new Date(time); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`; };

/** What voice calls cost per day of this computer's calendar. Amounts and counts only. */
export class VoiceSpend {
  constructor({ file, now = Date.now, onError = () => {} }) { Object.assign(this, { file, now, onError, waiting: new Map() }); }

  read() {
    try {
      const { days } = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return days && typeof days === 'object' ? days : {};
    } catch { return {}; }
  }

  add({ usd = 0, uncounted = 0, calls = 0 }) {
    const day = dayOf(this.now());
    const sum = this.waiting.get(day) ?? { usd: 0, uncounted: 0, calls: 0 };
    this.waiting.set(day, { usd: sum.usd + usd, uncounted: sum.uncounted + uncounted, calls: sum.calls + calls });
    this.timer ??= setTimeout(() => this.flush(), 2000);
    this.timer.unref?.();
  }

  merged() {
    const days = this.read();
    for (const [day, more] of this.waiting) {
      const had = days[day] ?? {};
      days[day] = Object.fromEntries(['usd', 'uncounted', 'calls'].map((name) => [name, (Number(had[name]) || 0) + more[name]]));
    }
    return days;
  }

  today() { return { usd: 0, uncounted: 0, calls: 0, ...this.merged()[dayOf(this.now())] }; }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.waiting.size) return;
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      const days = Object.fromEntries(Object.entries(this.merged()).sort(([a], [b]) => (a < b ? 1 : -1)).slice(0, DAYS_KEPT));
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ days }), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
      this.waiting.clear();
    } catch (error) { fs.rmSync(tmp, { force: true }); this.onError(error); }
  }
}

/**
 * Stop the voice task, and only that. What waits in the queue from this call is taken out; what the user typed stays
 * there, as it does with DSH's own stop button. The turn under way is stopped only if it is the voice task's.
 */
export function stopVoice(agent, task, prefix, later = queueMicrotask) {
  if (typeof agent?.cancel !== 'function') return;
  // Without a way to take out one message, everything goes: a task of ours that stayed would begin by itself.
  if (typeof agent.inbox?.remove !== 'function') { agent.cancel({ kind: 'user' }); return; }
  const cancel = () => agent.cancel({ kind: 'user' }, { keepInbox: true });
  const takeOut = () => {
    const waiting = [...agent.inbox.nextTurn, ...agent.inbox.nextStep].filter((message) => String(message?.source?.rpcId).startsWith(prefix));
    for (const { id } of waiting) agent.inbox.remove(id);
    if (waiting.length) later(() => task.dropped());
    return waiting.length > 0;
  };
  const { mine } = task;
  const taken = takeOut();
  if (mine) cancel();
  // DSH writes down that it took a message a moment before it shows in the queue. Still not there: its turn is just beginning.
  if (task.parked.size && (mine || !taken)) later(() => { if (!takeOut() && !mine && task.parked.size) cancel(); });
}

/**
 * A page from before the update, still open: it does not know how to go on after a pause, nor that the microphone was
 * turned off elsewhere. It has no words for this either, but shows the title of a call's last task: so that says it.
 */
const RELOAD = Object.freeze({
  zh: '请先刷新页面。插件已更新，刷新后再开始语音通话。',
  en: 'Reload this page first. The plugin was updated; start the voice call after that.',
  ja: '先にページを再読み込みしてください。プラグインが更新されたため、音声通話はそのあとで始めてください。',
  ko: '먼저 페이지를 새로 고치세요. 플러그인이 업데이트되었으니 그다음에 음성 통화를 시작하세요.',
});
const oldPage = (lang) => new Response(`${JSON.stringify({ t: 'end', reason: 'refused', code: 'RELOAD', view: { task: { state: 'reload', open: false, title: RELOAD[lang], step: 0, steps: [] } } })}\n`, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } });

export class Voice {
  /**
   * @param host - `config()` ({ enabled, idleSeconds }), `site()`, `requireKey(site)`, `headers(site)`,
   *   `agent(sessionId)` (DSH's agent of a session, when it is loaded), `begin()` (work an update waits for; returns its end),
   *   `background(sessionId, since)` (how much still runs there by itself; optional), `log(line)`, `file` (where the day's cost is kept),
   *   `here()` ({ server, remote }: where DSH takes calls; without it nothing is done on this computer), `run` and `lookup` (for lib/voice-quick.js; optional), `linesFile` (where the end of each connection is noted; optional),
   *   `bar` (starts the program of the floating bar, see lib/voice-bar.js; without it there is none).
   */
  constructor(host) {
    this.host = host;
    this.spend = new VoiceSpend({ file: host.file, onError: (error) => host.log(`voice: cost not kept: ${error?.code ?? 'FAILED'}`) });
    this.actions = new QuickActions({ run: host.run, lookup: host.lookup });
    this.call = undefined;
    this.asks = 0;
  }

  /** Without a WebSocket that takes headers (Node 22 and later have one) there is nobody to call. */
  get supported() { return typeof globalThis.WebSocket === 'function'; }

  /** Whether a task by voice is possible on this computer: they are on, or were in the last month. */
  get used() { return this.host.config().enabled || Object.values(this.spend.merged()).some(({ calls }) => calls > 0); }

  /** Whether small things can be done at once: DSH is on a Mac and takes calls from it alone. Whether the window is there too is seen when a call begins. */
  get quickPossible() { try { return maybeHere({ platform: this.host.platform, env: this.host.env, ...this.host.here?.() }); } catch { return false; } }

  /** Whether DSH and the window `request` came from are on this Mac; if so, how to look again. Not sure is no. */
  async sameMac(request) {
    if (!this.quickPossible || !askedHere(request)) return undefined;
    const { port } = this.host.here().server;
    const check = () => onlyWindows(this.actions.run, port).catch(() => false);
    return await check() ? check : undefined;
  }

  /** The floating bar of the call that is open, where it can be: switched on, and the window with the call on this Mac. */
  async showBar() {
    const { call } = this;
    if (!call || !this.host.bar) return;
    if (!this.host.config().bar) { if (this.bar) { this.bar.close(); this.bar = undefined; call.emit({ t: 'bar', on: false }); } return; }
    // Looked at once per call: it is this window's call until it ends.
    if (!await (call.here ??= this.sameMac(call.request).catch(() => undefined))) return;
    if (this.bar || this.call !== call || !this.host.config().bar) return;
    this.bar = new VoiceBar({
      start: this.host.bar, lang: call.lang, log: (line) => this.host.log(line),
      view: () => call.view(), act: (action, turn) => this.pressed(call, action, turn),
      // Nobody needs to know any more where the window is.
      lost: () => queueMicrotask(() => { if (!call.over) call.emit({ t: 'bar', on: false }); }),
    });
    // From here on, and only then, the page says whether its window is in front.
    call.emit({ t: 'bar', on: true });
  }

  /** Pressed on the floating bar. A stop is what the page's stop key asks for, from there on the same. */
  pressed(call, action, turn) {
    if (call.over) return;
    if (action === 'stop') { this.act({ callId: call.id, action: 'stop' }); return; }
    if (action === 'mic-off') { call.mute(true); return; }
    // On is up to the window with the call, which is told so in the one answer only it has. What was pressed is what the
    // bar showed: if anything was done to the switch since, it was not for that.
    if (turn === call.turn && (!call.mic || call.muted)) call.emit({ t: 'mic-on', turn });
  }

  /** For a call from `request`: what does small things, or undefined where it is not sure that the window is on this computer. */
  async quickFor(request) {
    const check = await this.sameMac(request);
    if (!check) return undefined;
    void this.actions.list().catch(() => {});
    // Looked at each time: another computer may have come in since.
    return async (name, args, heard, still) => (this.quickPossible && await check() ? this.actions.act(name, args, heard, still) : undefined);
  }

  info() {
    const { enabled, idleSeconds, quick, bar } = this.host.config();
    return { supported: this.supported, enabled, idleSeconds, quick: { possible: this.quickPossible, enabled: quick }, bar: { possible: Boolean(this.host.bar) && this.quickPossible, enabled: bar }, today: this.spend.today(), ...(this.call ? { call: { ...this.call.view(), sessionId: this.call.task.sessionId } } : {}) };
  }

  /** The user clicked start. `request`: what the page sent, to tell where it is. @returns the open answer; how the connection went is in it. */
  open({ sessionId, lang, mic } = {}, signal, request) {
    if (typeof sessionId !== 'string' || !sessionId) throw refuse('BAD_REQUEST', 'sessionId is required');
    if (!this.supported) throw refuse('UNSUPPORTED', 'this DSH runs on a Node.js without WebSocket');
    if (!this.host.config().enabled) throw refuse('OFF', 'voice calls are off');
    if (this.call) throw refuse('BUSY', 'a voice call is already open');
    this.lang = LANGS.includes(lang) ? lang : 'en';
    if (mic !== true) return oldPage(this.lang);
    const site = this.host.site();
    const id = randomUUID().replaceAll('-', '').slice(0, 16);
    const encoder = new TextEncoder();
    let sink;
    let beat;
    const emit = (message) => {
      try { sink?.enqueue(encoder.encode(`${JSON.stringify(message)}\n`)); } catch { sink = undefined; }
      if (message.t === 'end') over(); else if (message.t === 'view') this.bar?.tell();
    };
    const pending = () => {
      const inbox = this.host.agent(sessionId)?.inbox;
      try { return [...inbox.nextTurn, ...inbox.nextStep].map((message) => message?.source?.rpcId); } catch { return undefined; }
    };
    const stopTask = () => stopVoice(this.host.agent(sessionId), task, `modelgo-voice/${id}/`);
    const background = (since) => { try { return this.host.background?.(sessionId, since) ?? 0; } catch { return 0; } };
    const task = new VoiceTask({ sessionId, pending, background, onRevoked: stopTask });
    const call = new VoiceCall({
      id, task, stopTask, emit, lang: this.lang, idleMs: this.host.config().idleSeconds * 1000,
      connect: ({ session, onEvent, onClose }) => this.connect(site, { session, onEvent, onClose }),
      onCost: (cost) => this.spend.add(cost),
      quickOn: () => this.host.config().quick,
      log: (line) => this.host.log(line),
    });
    const release = this.host.begin();
    const leave = () => call.end('gone');
    const over = () => {
      clearInterval(beat);
      signal?.removeEventListener('abort', leave);
      if (this.call === call) { this.call = undefined; this.pass = undefined; this.bar?.close(); this.bar = undefined; }
      release();
      this.spend.flush();
      try { sink?.close(); } catch { /* the page closed it */ }
      sink = undefined;
    };
    this.call = call;
    const body = new ReadableStream({
      start: (controller) => { sink = controller; },
      cancel: () => { sink = undefined; leave(); },
    });
    beat = setInterval(() => emit({ t: 'beat' }), BEAT_MS);
    beat.unref?.();
    signal?.addEventListener('abort', leave, { once: true });
    // Whoever may ask DSH anything can learn the call's number. This is in no other answer, no log and not on the bar:
    // without it nobody turns the microphone on, and only the window that opened the call has it.
    this.pass = randomUUID();
    emit({ t: 'hello', callId: id, pass: this.pass });
    call.request = request;
    void this.showBar();
    const begin = async () => {
      if (this.host.config().quick) {
        let timer;
        const late = new Promise((resolve) => { timer = setTimeout(resolve, HERE_MS); });
        call.quick = await Promise.race([this.quickFor(request).catch(() => undefined), late]);
        clearTimeout(timer);
        if (call.over) return;
      }
      await call.start();
    };
    begin().then(() => { if (!call.over) this.spend.add({ calls: 1 }); }, () => { /* said in the open answer */ });
    if (signal?.aborted) leave();
    return new Response(body, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
  }

  /** A link that reads the key when it is made: one saved meanwhile is used from the next connection on. */
  connect(site, { session, onEvent, onClose }) {
    const holder = { closed: false, send: () => false };
    holder.close = (word) => { holder.closed = true; holder.link?.close(word); };
    holder.ready = (async () => {
      const key = await this.host.requireKey(site);
      if (holder.closed) throw refuse('STOPPED', 'the call ended');
      const url = realtimeUrl(site);
      const headers = { ...site.headers, ...this.host.headers(site), authorization: `Bearer ${key}` };
      const link = new VoiceLink({ url, headers, session, onEvent, onClose: () => { holder.closed = true; onClose(); }, why: () => askWhy(url, headers), secret: key, log: (line) => this.note(line) });
      holder.link = link;
      await link.ready;
      holder.send = (type, body) => link.send(type, body);
      return holder;
    })();
    holder.ready.catch(() => {});
    return holder;
  }

  /** DSH shows a plugin's log nowhere by itself, so how each connection ended is kept in a small file: when, how long, by whom, the close code. */
  note(line) {
    const { linesFile: file } = this.host;
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${new Date().toISOString()} ${redact(line)}\n`, { mode: 0o600 });
      const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
      if (lines.length > LINES_KEPT * 2) fs.writeFileSync(file, `${lines.slice(-LINES_KEPT).join('\n')}\n`, { mode: 0o600 });
    } catch (error) { this.host.log(`voice: line not noted: ${error?.code ?? 'FAILED'}`); }
  }

  current(callId) {
    if (!this.call || this.call.id !== callId) throw refuse('NO_CALL', 'this call is over');
    return this.call;
  }

  /** The next piece of the microphone's sound; `turn`: what the page knew of the microphone's switch; `muted`: it is off there; `on`: it is on, and this is its sound. @returns how it stands here. */
  sound({ callId, data, turn, muted, on } = {}) {
    const call = this.current(callId);
    if (typeof data !== 'string' || !data || data.length > MAX_SOUND || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw refuse('BAD_REQUEST', 'data must be base64 PCM');
    const known = Number.isInteger(turn) ? turn : 0;
    if (muted === true) call.heardOff(known);
    if (on === true) call.heardOn(known);
    call.audio(data, known);
    return call.stand;
  }

  /** Turning the microphone on, or on again after a pause, is for the window that opened the call; off is for everybody. */
  mine(pass) { if (typeof pass !== 'string' || pass !== this.pass) throw refuse('NOT_YOURS', 'only the window with the call turns its microphone on'); }

  /** What the user did, and the page's word on a `do`. Apart from the sound, so that a stop never waits behind it. */
  act({ callId, action, id, requestId, ok, focused, hidden, at, pass, turn, on, n, muted } = {}) {
    const call = this.current(callId);
    const mark = typeof id === 'string' ? id : undefined;
    switch (action) {
      case 'interrupt': call.interrupt(mark); break;
      // Whether there was an agent to stop here. Without one the page is told to ask DSH the way its own stop button does:
      // that ends whatever is under way in the conversation, so only for a voice task, and not while that one still waits.
      case 'stop': {
        const reached = typeof this.host.agent(call.task.sessionId)?.cancel === 'function';
        const { running } = call.task;
        call.stop(mark);
        if (!reached && running) call.emit({ t: 'cancel', ...(running.id === undefined ? {} : { id: running.id }) });
        return { reached };
      }
      // Asked by the page just before it does so: whether that is still what is under way.
      case 'cancelling': { const { running } = call.task; return { still: Boolean(running) && (mark === undefined || mark === running.id) }; }
      // Answered with how the microphone stands by now: a call that cannot go on says so within a moment.
      case 'resume': {
        this.mine(pass);
        if (turn === call.turn) void call.resume(on === true);
        return call.stand;
      }
      case 'mute': call.mute(true, Number.isInteger(turn) ? turn : undefined); return call.stand;
      case 'unmute': this.mine(pass); if (Number.isInteger(turn)) call.mute(false, turn); return call.stand;
      // The answer to a `check`: that it is still on is for the same window to say.
      case 'checked': this.mine(pass); call.checked(n, muted !== false, turn); break;
      // Whether the window with the call was in front at that time: while it is, the floating bar is not needed.
      case 'front': { const now = Date.now(); this.bar?.front({ focused: focused === true, hidden: hidden === true, at: Number.isFinite(at) ? Math.min(at, now) : now }); break; }
      case 'end': call.end('user'); break;
      case 'handed': call.handed(String(requestId), ok === true); break;
      default: throw refuse('BAD_REQUEST', 'unknown action');
    }
    return {};
  }

  // ------------------------------------------------------------ from DSH
  sessionEvent(session, event) { if (this.call && session?.id === this.call.task.sessionId) this.call.task.event(event, this.call.prefix); }

  /** DSH puts a question to the user. @returns call it when the question is gone. */
  question(sessionId) {
    const task = this.call?.task;
    if (!task || task.sessionId !== sessionId) return undefined;
    this.asks += 1;
    const id = `question ${this.asks}`;
    task.ask(id, true);
    return () => task.ask(id, false);
  }

  /** Switched off, or the plugin is unloaded. */
  close() { this.call?.end('off'); this.spend.flush(); }
}

/** The one route whose answer stays open. `check(request, name)`: the rules every page call follows (lib/panel.js). */
export function voiceRoute(voice, { prefix, lifetime, check }) {
  const name = 'voice';
  return {
    path: `/api/${prefix}${name}`,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const { problem, envelope } = await check(request, `${prefix}${name}`);
      if (problem) return problem;
      try { return voice.open(envelope.payload ?? {}, lifetime ? AbortSignal.any([request.signal, lifetime].filter(Boolean)) : request.signal, request); } catch (error) {
        return Response.json({ type: 'server-response', rpcId: envelope.rpcId, result: { ok: false, error: { code: `modelgo/${error?.code ?? 'FAILED'}`, message: redact(error?.message ?? error), details: {} } } });
      }
    },
  };
}
