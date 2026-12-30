/**
 * One voice call. The realtime model is only ears and mouth: what the user wants done goes to DSH's main model as a
 * message in the session the call was started from, and what is said about it comes from that session's log
 * (lib/voice-task.js). Everything a display needs is in `view()` here on the Host, so that the bar inside the DSH
 * window is one display among possible others and holds no state of its own.
 *
 * What a display with a microphone and a loudspeaker gets (`emit`):
 *   { t: 'view', view }                the whole state, after each change
 *   { t: 'audio', n, data }            sound of answer number `n`, base64 PCM at RATE_OUT
 *   { t: 'cut', upTo, id? }            answers up to `upTo` are over: drop their sound, also what is still to come
 *   { t: 'do', requestId, mode, text } hand this to DSH as the user's message
 *   { t: 'bar', on }                   the floating bar (lib/voice-bar.js) is there and wants to know whether this window is in front, or it is gone
 *   { t: 'cancel', id? }               stopped, and there is no agent here to stop: DSH's own stop does it, for the task with that request
 *   { t: 'mic-on', turn }              the user turned the microphone on from the floating bar, as it stood at `turn`: only the page can
 *   { t: 'check', n }                  sound from before is about to be said again: is the microphone still on there? (`checked`)
 *   { t: 'end', reason, code? }        the call is over
 */
import { argumentsOf, OPEN_MS, RATE_IN, RATE_OUT } from './voice-link.js';
import { DELEGATE, NUDGE, ENDS_SOON, OPEN_WEBSITE, PROGRESS, QUICK_TOOLS, SAY_AGAIN, SET_VOLUME, STOP, TOOLS, answers, aside, claimsDone, instructions, notice, progressAnswer, promises } from './voice-words.js';

/**
 * A connection may be cut after about five minutes, whatever is going on in it. So a new one takes its place in time,
 * both counted from when the old one was opened: from `RENEW_MS` on as soon as nobody speaks, at `RENEW_LATEST_MS` in any case.
 */
export const RENEW_MS = 4 * 60_000;
export const RENEW_LATEST_MS = 4 * 60_000 + 40_000;
/** After a change in the middle of an answer, how long the old connection may take to finish it. */
export const DRAIN_MS = 10_000;
/** A change that failed is tried again after this long. */
const RENEW_AGAIN_MS = 10_000;
/** Quiet for this long is a pause in the talk. As much sound is sent again: speech the server had not noticed yet. */
const PAUSE_MS = 1_000;
/** After the end of a sentence the server owes an answer; after this long there will be none. */
const OWED_MS = 5_000;
export const RETRY_MS = Object.freeze([500, 1500, 4000]);
/** So many new connections at most until one has held for `STABLE_MS`: a server that takes the call and drops it is not called for ever. */
export const TRIES = 5;
export const STABLE_MS = 60_000;
/** How long a call may last, from the user's last click on start or go on. `CALL_WARN_MS` before that the bar and the voice say so. */
export const CALL_MS = 60 * 60_000;
export const CALL_WARN_MS = 5 * 60_000;
/** An answer or a sentence under way at that moment may take this much longer. */
const CALL_GRACE_MS = 15_000;
/** After the user cut an answer off, an answer the server started without having heard them is dropped too. */
export const DEAF_MS = 1500;
/** How long it must have been quiet before the call speaks up by itself. */
export const QUIET_MS = 700;
/** The page starts an answer a little later than its sound is sent, and so ends it later: so long it may still be heard. */
export const TAIL_MS = 100;
/** Sound kept to say again on a new connection; of a sentence still being said, all of it up to the second. */
export const KEEP_MS = 15_000;
export const KEEP_SENTENCE_MS = 90_000;
/** What a small thing needs is the user's own words, which the server may write down only after it began to answer. */
export const WORDS_MS = 3_000;
/** A small thing that takes longer than this is given up: until it is told the call says nothing. */
export const SMALL_MS = 6_000;
/** How long the page may take to say that its microphone is still on; without its word nothing from before is said again. */
export const CHECK_MS = 2_000;
/** Sound sent again is heard within this time: speech the server finds in it is no new sentence. */
const AGAIN_MS = 3_000;
/** The server says that it starts an answer within a fraction of a second. */
const CREATE_MS = 8_000;
/** DSH writes down that a turn was stopped at once; longer than this and the page says that it did not. */
export const STOP_MS = 5_000;
/** Nothing heard from the server for this long and it is asked for a sign of life; none within the second time and the line is dead. */
export const PING_MS = 8_000;
export const PONG_MS = 6_000;
/** What a new connection is told of the talk: this many of the last things said, each cut to so many characters. It does not grow with the call. */
export const TURNS = 10;
export const TURN_CHARS = 300;

/** ModelGo's public prices for the voice model, USD per million tokens (api.modelgo.ai, 2026-12-28). */
export const VOICE_PRICES = Object.freeze({ textIn: 0.2273, audioIn: 0.9091, textOut: 0.6818, audioOut: 1.8182 });

/** What one answer cost at those prices, from the usage the server gave with it; undefined when it gave none. */
export function costOf(usage) {
  const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
  if (!usage || typeof usage !== 'object') return undefined;
  const audioIn = count(usage.input_tokens_details?.audio_tokens);
  const audioOut = count(usage.output_tokens_details?.audio_tokens);
  // What is not said to be sound is text, so that nothing counted is left out.
  const textIn = Math.max(0, count(usage.input_tokens) - audioIn);
  const textOut = Math.max(0, count(usage.output_tokens) - audioOut);
  return (textIn * VOICE_PRICES.textIn + audioIn * VOICE_PRICES.audioIn + textOut * VOICE_PRICES.textOut + audioOut * VOICE_PRICES.audioOut) / 1e6;
}

/** Refusals another try does not change. */
const FATAL = new Set(['KEY_REFUSED', 'NO_FUNDS', 'BUDGET', 'NO_MODEL', 'SESSION_REFUSED', 'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL']);
const bytesOf = (base64) => Math.floor((base64.length * 3) / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
/** Nobody speaks, for as long as `base64` lasts. */
const silence = (base64) => base64.replace(/[^=]/g, 'A');
const loud = ({ data }) => /[^A=]/.test(data);
const short = (text) => (text.length > TURN_CHARS ? `${text.slice(0, TURN_CHARS)}…` : text);

export class VoiceCall {
  /**
   * @param options.connect - `({ session, onEvent, onClose }) => VoiceLink`; its `close(why)` takes a word for the log.
   * @param options.task - the {@link VoiceTask} of the session; the call listens to it.
   * @param options.stopTask - stops the main model and empties its queue, on this computer.
   * @param options.quick - does small things at once: `(name, args, heard, still) => { output, did, gone }`, where `still()` tells whether it is still wanted; undefined where that is not possible.
   *   May be set until `start`. `quickOn()` tells whether the user still wants them.
   * @param options.onCost - `({ usd, uncounted })` after each answer.
   */
  constructor({ id, lang = 'zh', connect, task, stopTask, emit, onCost = () => {}, quick, quickOn = () => true, idleMs = 90_000, now = Date.now, timers = globalThis, log = () => {} }) {
    Object.assign(this, { id, lang, connect, task, stopTask, emit, onCost, quick, quickOn, idleMs, now, timers, log });
    this.phase = 'connecting';
    /** On only from the user's own click (`start`, `resume`); a page opens the microphone for nothing else. */
    this.mic = true;
    /** The microphone stays open and nothing of what it hears goes out: silence does, so that the server notices the end of a sentence. */
    this.muted = false;
    /** Counts what is done to the switch, so that an older word on it never counts against a newer one. */
    this.turn = 0;
    /** The turn and the time it was last turned off: what was heard before is said to nobody any more. */
    this.hushTurn = 0;
    this.hushedAt = -Infinity;
    /** The turn on which it was last turned on: a word "off" the page sent before that is an old one. */
    this.onTurn = 0;
    /** Questions to the page whether its microphone is still on: number to answer. */
    this.checks = new Map();
    this.asked = 0;
    this.over = false;
    this.problem = undefined;
    this.link = undefined;
    /** When the connection was opened, not when it took over: its time runs from there. */
    this.linkAt = 0;
    /** The connection before, while it finishes its answer: `{ link, until }`. */
    this.draining = undefined;
    /** The user's sentence has ended and no answer to it has begun, since then. */
    this.owedAt = undefined;
    /** Tasks on their way to DSH. */
    this.handing = 0;
    /** Answers are numbered over the whole call, whatever connection they came on. */
    this.count = 0;
    this.deadUpTo = 0;
    this.active = undefined;
    this.creating = undefined;
    /** What is to be said when it is possible: `tool`, `nudge` or `notice`, one of each at most. */
    this.wanted = new Map();
    /** Tool answers that wait for the answer that asked for them to end. */
    this.outputs = [];
    this.calls = new Set();
    /** What the user said last: a small thing is done for a sentence, and once for it. */
    this.sentence = undefined;
    this.sentences = new Map();
    this.spoken = [];
    this.again = 0;
    this.heardAt = 0;
    this.did = [];
    /** Small things under way: what they came to is told together. */
    this.doing = 0;
    this.userSpeaking = false;
    this.speechAt = 0;
    this.deafUntil = 0;
    this.playUntil = 0;
    /** Until when the page may still be heard: then there is something to stop. */
    this.soundsUntil = 0;
    this.lastActive = now();
    this.ring = [];
    this.history = [];
    this.heard = { text: '', final: true };
    this.said = { text: '', doubt: false };
    this.cost = { usd: 0, uncounted: 0 };
    this.startedAt = now();
    this.stopping = undefined;
    this.requests = 0;
    this.told = undefined;
    this.chain = Promise.resolve();
    this.timer = undefined;
    this.openedAt = new WeakMap();
    this.fresh();
    this.taskKey = this.keyOf(task.view());
    task.onChange = (view) => this.taskChanged(view);
  }

  /** The user clicked start or go on: the time a call may last, and the tries it has, count from here. */
  fresh() {
    this.limitAt = this.now() + CALL_MS;
    this.warned = false;
    this.tries = 0;
    this.upSince = this.now();
  }

  // ------------------------------------------------------------ what is shown
  view() {
    const speaking = this.phase === 'live' && this.now() < this.soundsUntil;
    return {
      id: this.id,
      phase: this.phase === 'live' ? (this.userSpeaking ? 'hearing' : speaking ? 'speaking' : 'listening') : this.phase,
      mic: this.mic,
      ...(this.muted ? { muted: true } : {}),
      // Allowed, and the page has not opened it yet.
      ...(this.turning && this.mic && !this.muted ? { opening: true } : {}),
      ...(this.turn ? { turn: this.turn } : {}),
      heard: this.heard,
      said: this.said,
      task: { ...this.task.view(), open: this.task.open, ...(this.stopping ? { stopping: this.stopping } : {}) },
      ...(this.did.length ? { did: this.did } : {}),
      cost: { ...this.cost },
      startedAt: this.startedAt,
      ...(this.warned ? { minutesLeft: this.minutesLeft() } : {}),
      ...(this.problem ? { problem: this.problem } : {}),
    };
  }

  minutesLeft() { return Math.max(1, Math.ceil((this.limitAt - this.now()) / 60_000)); }

  show() { if (!this.over) this.emit({ t: 'view', view: this.view() }); }

  // ------------------------------------------------------------ connection
  session(history) {
    return {
      modalities: ['text', 'audio'],
      instructions: this.words(history),
      turn_detection: { type: 'server_vad', threshold: 0.5, silence_duration_ms: 800 },
      audio: {
        input: { format: { type: 'pcm', sample_rate: RATE_IN } },
        output: { format: { type: 'pcm', sample_rate: RATE_OUT } },
      },
      tools: this.quick && this.quickOn() ? [...TOOLS, ...QUICK_TOOLS] : TOOLS,
    };
  }

  /** `history`: what was said before this connection; what is said on it, it knows. */
  words(history = this.linkHistory ?? []) { return instructions({ view: this.task.view(), lang: this.lang, history, quick: Boolean(this.quick) && this.quickOn() }); }

  open() {
    const openedAt = this.now();
    const link = this.connect({
      session: this.session(this.history.slice(-TURNS)),
      onEvent: (event) => {
        if (this.over) return;
        if (link === this.link) this.event(event, link); else if (link === this.draining?.link) this.drained(event);
      },
      onClose: () => {
        if (this.over) return;
        if (link === this.link) this.lost(); else if (link === this.draining?.link) this.endDrain();
      },
    });
    this.openedAt.set(link, openedAt);
    this.opening = link;
    return link;
  }

  /** The user clicked start. @throws with `code` when the voice model cannot be reached or refuses. */
  async start() {
    this.show();
    const link = this.open();
    try { await link.ready; } catch (error) {
      if (!this.over) this.end('refused', error?.code ?? 'UNREACHABLE');
      throw error;
    }
    if (this.over) { link.close(); return; }
    this.use(link);
    this.fresh();
    this.lastActive = this.now();
    this.live();
  }

  /** @param finish - let the connection before finish what it is answering. */
  use(link, finish = false) {
    const before = this.link;
    this.endDrain();
    this.link = link;
    this.opening = undefined;
    this.linkAt = this.openedAt.get(link) ?? this.now();
    // More may have been said since it was opened.
    this.linkHistory = this.history.slice(-TURNS);
    this.serverAt = this.now();
    this.pingAt = undefined;
    if (finish && before) this.draining = { link: before, until: this.now() + DRAIN_MS };
    else this.dropAnswer();
    if (!this.draining || !this.owed()) this.owedAt = undefined;
    // An answer to a tool call only means something to the connection that made the call: the rest is told as news.
    for (const { output } of this.outputs.splice(0)) this.want('notice', output.say);
    this.wanted.delete('tool');
    this.wanted.delete('nudge');
    this.unsend();
    if (!this.draining) before?.close('renewed');
  }

  /** News given to a connection that is gone was not told. */
  unsend() {
    const news = this.wanted.get('notice');
    if (news?.sent) { this.told = undefined; this.wanted.set('notice', { note: news.note }); }
  }

  /** What the old connection still says after the change: the rest of its answer, and what it heard before. */
  drained(event) {
    if (!/^(response\.|conversation\.item\.input_audio_transcription\.|error$)/.test(event.type)) return;
    this.handle(event, this.draining.link);
    if (this.draining && !this.active && !this.creating && this.owedAt === undefined) this.endDrain();
  }

  /** The old connection has finished, was talked over, is gone or took too long. */
  endDrain() {
    const { draining } = this;
    if (!draining) return;
    this.draining = undefined;
    draining.link.close('renewed');
    // It never came to answer: the sentence goes to the new connection, unless the user is already saying something else.
    const unheard = this.owedAt !== undefined && !this.active && !this.userSpeaking;
    this.dropAnswer();
    this.owedAt = undefined;
    this.unsend();
    if (unheard) void this.sayOver(this.speechAt - 500);
    this.linkHistory = this.history.slice(-TURNS);
    this.tellState();
    this.pump();
  }

  /** The sentence nobody answered goes to the connection there is now, once the page has said that its microphone is still on. */
  async sayOver(since) {
    const { link } = this;
    if (this.needsWord()) await this.confirmed();
    if (this.over || this.userSpeaking) return;
    if (this.link !== link || this.phase !== 'live' || !this.replay(since)) this.want('notice', SAY_AGAIN);
  }

  live() {
    this.phase = 'live';
    this.problem = undefined;
    // The state may have moved on while the connection was being made.
    this.tellState();
    this.show();
    this.tick();
  }

  /** `since`: from when on the server may not have heard what was sent. */
  lost(since = this.now()) {
    // A sentence it was hearing, or had not begun to answer, is said again as a whole.
    if (this.userSpeaking || this.owed()) since = Math.min(since, this.speechAt - 500);
    this.sayAgain = since < this.now() && (this.userSpeaking || this.owed());
    this.owedAt = undefined;
    this.endDrain();
    this.dropAnswer();
    if (this.phase === 'announcing') { this.problem = 'UNREACHABLE'; this.pause(); return; }
    this.lostAt = this.now();
    if (this.now() - this.upSince >= STABLE_MS) this.tries = 0;
    this.unheardAt = since;
    this.phase = 'reconnecting';
    this.show();
    void this.reconnect();
  }

  async reconnect() {
    let code;
    for (let i = 0; i < RETRY_MS.length && this.tries < TRIES; i += 1) {
      const wait = RETRY_MS[Math.min(this.tries, RETRY_MS.length - 1)];
      this.tries += 1;
      await new Promise((resolve) => { this.waiting = resolve; this.retryTimer = this.timers.setTimeout(resolve, wait); });
      if (this.over || this.phase !== 'reconnecting') return;
      const link = this.open();
      try { await link.ready; } catch (error) {
        if (this.over || this.phase !== 'reconnecting') return;
        code = error?.code ?? 'UNREACHABLE';
        if (FATAL.has(code)) break;
        continue;
      }
      // The page may have turned its microphone off without the Host having heard of it: nothing is said again before it was asked.
      if (!this.over && this.phase === 'reconnecting' && this.needsWord()) await this.confirmed();
      if (this.over || this.phase !== 'reconnecting') { link.close(); return; }
      if (link.closed) continue;
      this.use(link);
      this.upSince = this.now();
      const again = this.replay(this.unheardAt);
      // Nobody could be heard meanwhile: that time was no silence of the user's.
      this.lastActive += this.now() - this.lostAt;
      this.userSpeaking = this.sayAgain && again;
      if (this.userSpeaking) this.assumedAt = this.now();
      this.live();
      // The user is not left to think that it was heard.
      // What went with the microphone's switch, and was no sentence as far as anybody knows, is not asked for.
      if (!again && (this.sayAgain || this.unheardAt >= this.hushedAt)) this.want('notice', SAY_AGAIN);
      return;
    }
    // Each time there was a connection, and each time it was gone again.
    this.giveUp(code ?? 'UNSTABLE');
  }

  /** No voice any more. A task under way keeps its state and its stop button; without one the call is over. */
  giveUp(code) {
    this.problem = code;
    if (this.task.open) this.pause(); else this.end('lost', code);
  }

  /**
   * Say again what the server may not have heard, from `since` on. The same sound goes out twice at most: what breaks a
   * connection each time it is said would otherwise do so for ever, and might be charged each time.
   * @param counted - false for the last moment before a planned change, which is no sentence.
   * @returns false when it was said again before; then nothing of it is sent, for half a sentence may mean something else.
   *   Also when the microphone was turned off since: the sound from before that is gone, and only what came after it is sent.
   */
  replay(since, counted = true) {
    const pieces = this.ring.filter(({ at }) => at >= since);
    if (counted && pieces.some(({ sent }) => sent > 1)) return false;
    const gone = since < this.hushedAt;
    if (!gone && pieces.length && (this.userSpeaking || since <= this.heardAt)) this.again = this.now() + AGAIN_MS;
    for (const piece of pieces) { if (counted) piece.sent += 1; this.say(piece); }
    return !(gone && counted);
  }

  /** Whether anything that is kept could be heard. */
  needsWord() { return !this.muted && this.ring.some(loud); }

  /** Asks the page, now, whether its microphone is still on. If it is not, or says nothing, what was kept is gone. */
  async confirmed() {
    this.asked += 1;
    const n = this.asked;
    let timer;
    const on = await new Promise((resolve) => {
      this.checks.set(n, resolve);
      timer = this.timers.setTimeout(() => resolve(false), CHECK_MS);
      this.emit({ t: 'check', n });
    });
    this.timers.clearTimeout(timer);
    this.checks.delete(n);
    if (!on) this.forget();
  }

  /** The page's answer to a `check`: how its own switch stands, and what it knows of the one here. */
  checked(n, muted, turn) {
    const answer = this.checks.get(n);
    if (!answer) return;
    if (muted) this.heardOff(turn);
    answer(!muted && turn === this.turn);
  }

  /** What was heard until now is said to nobody any more. */
  forget() { this.ring = []; this.hushedAt = this.now(); }

  /** Before the connection is cut: a second one is opened, and takes over once it is ready. */
  async renew() {
    if (this.renewing) return;
    this.renewing = true;
    const link = this.open();
    try { await link.ready; } catch (error) {
      this.renewing = false;
      this.renewAfter = this.now() + RENEW_AGAIN_MS;
      this.log(`voice: not renewed: ${error?.code}`);
      return;
    }
    // Ready, but somebody is speaking: the change waits for a pause while there is time.
    const swap = async (asked = false) => {
      if (this.over || this.phase !== 'live') { this.renewing = false; link.close('not needed'); return; }
      if (link.closed) { this.renewing = false; this.renewAfter = this.now() + RENEW_AGAIN_MS; return; }
      const age = this.now() - this.linkAt;
      const pause = this.pausing();
      // Near the end an answer that has arrived whole and is only being played is pause enough.
      if (!pause && age < RENEW_LATEST_MS && !(this.calm() && age >= RENEW_LATEST_MS - 10_000)) { this.renewTimer = this.timers.setTimeout(() => void swap(), 200); return; }
      if (!asked && this.needsWord()) { await this.confirmed(); void swap(true); return; }
      this.renewing = false;
      const speaking = this.userSpeaking;
      // An answer under way, or owed to what was just said, is finished by the connection that heard the question.
      const finish = !speaking && ((this.active && this.active.n > this.deadUpTo) || Boolean(this.creating) || this.owed());
      this.use(link, finish);
      const again = this.replay(speaking ? this.speechAt - 500 : this.now() - (pause ? PAUSE_MS : 500), speaking);
      // Still so until the new connection has heard it for itself; nothing is said into the sentence meanwhile.
      if (speaking && again) this.assumedAt = this.now();
      if (!again) this.userSpeaking = false;
      this.live();
      if (!again) this.want('notice', SAY_AGAIN);
    };
    void swap();
  }

  // ------------------------------------------------------------ sound in
  /** The one way sound goes to the voice model, the first time or again. */
  say({ data }) { this.link.send('input_audio_buffer.append', { audio: this.muted ? silence(data) : data }); }

  /** Sound from the microphone, base64 PCM at RATE_IN, in order. `turn`: what the page knew of the switch when it was heard. */
  audio(data, turn = this.turn) {
    if (this.over || !this.mic) return;
    // The page sends silence by itself; what was still on its way is made so here, also when the switch is on again.
    if (this.muted || turn < this.hushTurn) data = silence(data);
    const at = this.now();
    const piece = { at, data, sent: 0 };
    this.ring.push(piece);
    let keep = at - KEEP_MS;
    if (this.userSpeaking || this.owed()) keep = Math.min(keep, this.speechAt - 500);
    if (this.phase === 'reconnecting') keep = Math.min(keep, this.unheardAt);
    keep = Math.max(keep, at - KEEP_SENTENCE_MS);
    while (this.ring.length && this.ring[0].at < keep) this.ring.shift();
    if (this.phase === 'live') { piece.sent = 1; this.say(piece); }
  }

  /**
   * The user turns the microphone off, or on again: that only if nothing was done to the switch since `turn`.
   * Off is obeyed from anybody, except from the page with a `turn` from before it turned it on: that one is late.
   */
  mute(on, turn) {
    if (this.over) return;
    if (on ? turn < this.onTurn : (turn ?? this.turn) !== this.turn || !this.muted) return;
    if (!on) this.onTurn = this.turn;
    this.turn += 1;
    this.muted = on;
    this.turning = !on;
    if (on) this.hush();
    this.show();
  }

  hush() { this.hushTurn = this.turn; this.forget(); }

  /** Its microphone is off, says the page along with something else, in case its word on that got lost. */
  heardOff(turn) { if (!this.muted && this.mic && turn === this.turn) this.mute(true); }

  /** Its microphone is open, says the page along with its sound. */
  heardOn(turn) { if (this.turning && turn === this.turn) { this.turning = false; this.show(); } }

  /** How the microphone stands: for the page, which goes by the highest `turn` it has seen. */
  get stand() { return { mic: this.mic, muted: this.muted, turn: this.turn }; }

  /** The user speaks over an answer. The page has already gone silent by itself; this makes the server stop too. */
  interrupt(id) {
    if (this.over) return;
    this.deafUntil = this.now() + DEAF_MS;
    this.lastActive = this.now();
    this.cut(id);
    if (this.draining) { this.owedAt = undefined; this.endDrain(); } else if (this.active || this.creating) this.link?.send('response.cancel');
    this.show();
  }

  cut(id) {
    this.deadUpTo = this.count;
    this.playUntil = this.now();
    this.soundsUntil = this.playUntil;
    this.emit({ t: 'cut', upTo: this.deadUpTo, ...(id === undefined ? {} : { id }) });
  }

  /** The connection that was speaking is gone, and the rest of its answer with it. What the page has of it may be played. */
  dropAnswer() {
    // News of which nothing was heard yet is told again.
    const asked = this.creating ?? (this.active && !this.active.sounded && this.active.n > this.deadUpTo ? this.active.asked : undefined);
    if (asked?.kind === 'notice') { this.told = undefined; if (!this.wanted.has('notice')) this.wanted.set('notice', { note: asked.note }); }
    if (this.active) {
      if (this.active.text && this.active.n > this.deadUpTo) this.remember('assistant', this.active.text);
      this.charge(undefined);
    }
    this.active = undefined;
    this.creating = undefined;
  }

  owed() { return this.owedAt !== undefined && this.now() - this.owedAt < OWED_MS; }

  /** Nobody speaks and nothing is under way; an answer that has arrived may still be playing. */
  calm() { return !this.active && !this.creating && !this.userSpeaking && !this.owed() && !this.handing && !this.outputs.length; }

  pausing() { return this.calm() && this.now() - Math.max(this.lastActive, this.playUntil) >= PAUSE_MS; }

  // ------------------------------------------------------------ what the server says
  event(event, link) {
    this.serverAt = this.now();
    this.pingAt = undefined;
    this.handle(event, link);
  }

  /** `link`: the connection it came on. */
  handle(event, link) {
    switch (event.type) {
      case 'input_audio_buffer.speech_started':
        this.hears(event.item_id);
        // A sentence said again to a new connection began when it began.
        if (this.assumedAt === undefined) this.speechAt = this.now();
        this.assumedAt = undefined;
        this.owedAt = undefined;
        this.userSpeaking = true;
        this.deafUntil = 0;
        // They are saying something else now, and hear about that.
        this.wanted.delete('nudge');
        this.nudged = false;
        this.lastActive = this.now();
        this.cut();
        this.endDrain();
        this.show();
        break;
      case 'input_audio_buffer.speech_stopped':
        this.assumedAt = undefined;
        this.userSpeaking = false;
        this.owedAt = this.now();
        // An answer asked for before that has not begun: of the next ones it cannot be told which is to this sentence.
        if (this.creating && this.sentence) this.sentence.mixed = true;
        this.heardAt = this.now();
        this.lastActive = this.now();
        this.show();
        break;
      case 'conversation.item.input_audio_transcription.delta':
        this.heard = { text: `${event.text ?? ''}${event.stash ?? ''}`, final: false };
        this.show();
        break;
      case 'conversation.item.input_audio_transcription.completed': {
        const text = String(event.transcript ?? '').trim();
        this.heard = { text, final: true };
        if (text) this.remember('user', text);
        this.wrote(event.item_id, text);
        this.show();
        break;
      }
      case 'response.created': this.created(event.response, link); break;
      case 'response.audio.delta': {
        const answer = this.answerOf(event.response_id);
        if (!answer || answer.n <= this.deadUpTo || typeof event.delta !== 'string') break;
        const from = Math.max(this.now(), this.playUntil);
        this.playUntil = from + (bytesOf(event.delta) / 2 / RATE_OUT) * 1000;
        this.soundsUntil = this.playUntil + TAIL_MS;
        this.lastActive = this.playUntil;
        this.emit({ t: 'audio', n: answer.n, data: event.delta });
        this.timers.clearTimeout(this.playTimer);
        this.playTimer = this.timers.setTimeout(() => { this.pump(); this.playTimer = this.timers.setTimeout(() => this.show(), TAIL_MS); }, this.playUntil - this.now() + 5);
        if (!answer.sounded) { answer.sounded = true; this.show(); }
        break;
      }
      case 'response.audio_transcript.delta': {
        const answer = this.answerOf(event.response_id);
        if (!answer || answer.n <= this.deadUpTo) break;
        answer.text += event.delta ?? '';
        this.speak(answer.text);
        break;
      }
      case 'response.audio_transcript.done': {
        const answer = this.answerOf(event.response_id);
        if (!answer || answer.n <= this.deadUpTo) break;
        answer.text = String(event.transcript ?? answer.text);
        this.speak(answer.text);
        break;
      }
      case 'response.function_call_arguments.done': this.tool(event, this.answerOf(event.response_id), link); break;
      case 'response.done': this.done(event.response, link); break;
      case 'error': this.trouble(event.error); break;
      default:
    }
  }

  answerOf(id) { return this.active?.id === id ? this.active : undefined; }

  speak(text) {
    const { state, more } = this.task;
    // What was done here is done, whatever the task is at.
    this.said = { text, doubt: !this.active?.asked?.did && (state !== 'finished' || more) && claimsDone(text) };
    this.show();
  }

  created(response, link) {
    this.count += 1;
    const asked = this.creating;
    this.creating = undefined;
    // `own`: to what the user said, not to something this call put in.
    // Only an answer to a sentence that has just ended may do small things: not one to news, to a tool, or to nothing at all.
    this.active = { id: response?.id, n: this.count, text: '', sounded: false, own: !asked, asked, called: false, sentence: !asked && this.owed() && !this.sentence?.mixed ? this.sentence : undefined };
    if (!asked) this.owedAt = undefined;
    // The server answers by itself, with everything it was given so far: a tool's result need not be asked for again.
    if (!asked) this.wanted.delete('tool');
    if (this.now() < this.deafUntil) {
      this.deadUpTo = this.count;
      this.emit({ t: 'cut', upTo: this.deadUpTo });
      link.send('response.cancel');
    }
  }

  done(response, link) {
    const answer = this.answerOf(response?.id);
    if (!answer) return;
    // A call whose own event got lost is still in the finished answer.
    for (const item of Array.isArray(response.output) ? response.output : []) if (item?.type === 'function_call') this.tool(item, answer, link);
    this.active = undefined;
    if (answer.text && answer.n > this.deadUpTo) this.remember('assistant', answer.text);
    this.checkPromise(answer);
    this.charge(costOf(response.usage));
    this.lastActive = Math.max(this.lastActive, this.now());
    this.show();
    this.pump();
  }

  /** An answer that was cut off comes without usage: it cannot be counted, and the page says so. */
  charge(usd) {
    if (usd === undefined) this.cost.uncounted += 1; else this.cost.usd += usd;
    this.onCost({ usd: usd ?? 0, uncounted: usd === undefined ? 1 : 0 });
  }

  /** "Right away" with nothing handed over is a promise nobody keeps: it is marked, and the voice model is made to keep it or take it back, once per thing the user said. */
  checkPromise(answer) {
    if (!answer.own || answer.called || answer.n <= this.deadUpTo || !promises(answer.text)) return;
    this.said = { text: answer.text, doubt: true };
    if (this.nudged) return;
    this.nudged = true;
    this.want('nudge');
  }

  trouble(error) {
    const text = `${error?.code ?? ''} ${error?.message ?? ''}`;
    if (/provider_unavailable/.test(text)) return; // the connection closes next, and that is what is acted on
    if (this.creating && /active response/i.test(text)) {
      const { kind, note } = this.creating;
      this.creating = undefined;
      if (!this.wanted.has(kind)) this.wanted.set(kind, { note, sent: true });
    } else if (this.creating && /new input/i.test(text)) this.creating = undefined;
    // Cancelling an answer that has just ended is refused, and harmless.
    this.log(`voice: the server says: ${text.slice(0, 200)}`);
  }

  remember(who, text) {
    this.history.push({ who, text: short(text) });
    if (this.history.length > TURNS * 2) this.history.splice(0, this.history.length - TURNS * 2);
  }

  // ------------------------------------------------------------ tools
  tool({ call_id: callId, name, arguments: text }, answer, link) {
    if (typeof callId !== 'string') return;
    if (answer) answer.called = true;
    if (this.calls.has(callId)) return;
    this.calls.add(callId);
    const reply = (output, did) => this.reply(link, callId, output, did);
    // Stop is obeyed whatever else is going on, also from an answer the user talked over.
    if (name === STOP) {
      if (!this.task.open) { reply(answers.nothingToStop); return; }
      this.halt();
      reply(answers.stopping);
      return;
    }
    // The user talked over the answer that asked for this: they are saying something else now, and the server has heard it.
    if (!answer || answer.n <= this.deadUpTo) { reply({ ...answers.notStarted, say: '用户又说话了，这次没有交出去。按用户最新的话来。' }); return; }
    if (name === PROGRESS) {
      this.told = this.keyOf(this.task.view());
      reply(progressAnswer(this.task.view()));
      return;
    }
    if (this.quick && QUICK_TOOLS.some((tool) => tool.function.name === name)) { this.small(name, argumentsOf(text), answer, reply); return; }
    if (name !== DELEGATE) { reply(answers.unknownTool); return; }
    const task = argumentsOf(text)?.task;
    if (typeof task !== 'string' || !task.trim()) { reply(answers.badArguments); return; }
    // The small things before it are an old story now.
    this.did = [];
    this.handing += 1;
    this.chain = this.chain.then(() => this.delegate(task.trim())).catch((error) => { this.log(`voice: ${error?.message}`); return answers.notStarted; })
      .then((output) => { this.handing -= 1; reply(output); });
  }

  // ------------------------------------------------------------ small things
  /** The server hears speech. In sound that was sent again it is the sentence it was, also with another number. */
  hears(id) {
    if (!this.sentence || (this.assumedAt === undefined && this.now() >= this.again)) this.sentence = { text: '', done: new Map(), waiting: [] };
    if (id === undefined) return;
    this.sentences.set(id, this.sentence);
    if (this.sentences.size > 20) this.sentences.delete(this.sentences.keys().next().value);
  }

  /** What was said is written down. */
  wrote(id, text) {
    const sentence = id === undefined ? this.sentence : this.sentences.get(id);
    if (!sentence || !text) return;
    if (sentence.text) this.spoken = this.spoken.filter((said) => said !== sentence.text);
    sentence.text = text;
    this.spoken.push(text);
    if (this.spoken.length > 10) this.spoken.shift();
    for (const go of sentence.waiting.splice(0)) go();
  }

  /** Do a small thing the user has just asked for; the same one a second time for the same words is the first one's answer. */
  small(name, args, answer, reply) {
    const { sentence } = answer;
    if (!sentence) { reply(answers.notNow); return; }
    const key = `${name} ${JSON.stringify(Object.entries(args ?? {}).sort())}`;
    // A sentence answered again on a new connection may ask for it in other words: "louder" is still one step, and a
    // website or a search is not opened twice. Within one answer each is what it says: they may have asked for two.
    const kind = name === SET_VOLUME ? name : name === OPEN_WEBSITE ? `${name} ${args?.search ? 'search' : 'address'}` : undefined;
    let done = sentence.done.get(key) ?? (kind ? [...sentence.done.values()].find((one) => one.kind === kind && one.n !== answer.n) : undefined);
    if (!done) { done = { kind, n: answer.n, output: this.does(name, args, answer, sentence) }; sentence.done.set(key, done); }
    this.handing += 1;
    this.doing += 1;
    void done.output.then((output) => { this.handing -= 1; this.doing -= 1; reply(output, output.done); });
  }

  async does(name, args, answer, sentence) {
    if (!sentence.text) await new Promise((resolve) => { sentence.waiting.push(resolve); this.timers.setTimeout(resolve, WORDS_MS); });
    // Meanwhile they may have said something else, pressed stop, hung up or switched it off; and so they may later, at each step of it.
    let late = false;
    const wanted = () => !late && !this.over && answer.n > this.deadUpTo;
    const still = () => wanted() && this.quickOn();
    if (!wanted()) return answers.notNow;
    if (!this.quickOn()) return answers.handOver;
    if (!sentence.text) return answers.notHeard;
    const at = this.spoken.lastIndexOf(sentence.text);
    let timer;
    const limit = new Promise((resolve) => { timer = this.timers.setTimeout(() => { late = true; resolve({ output: answers.tooLong }); }, SMALL_MS); });
    let result;
    // This sentence last, whatever was written down after it.
    try { result = await Promise.race([this.quick(name, args, this.spoken.slice(Math.max(0, at - 2), at + 1), still), limit]); } catch (error) { this.log(`voice: ${name}: ${error?.message}`); }
    this.timers.clearTimeout(timer);
    if (result?.gone) return wanted() ? answers.handOver : answers.notNow;
    const { output = answers.handOver, did } = result ?? {};
    if (did) {
      this.did = [...(this.didFor === sentence ? this.did : []), did].slice(-3);
      this.didFor = sentence;
      this.show();
    }
    return output;
  }

  async delegate(task) {
    if (this.over) return answers.notStarted;
    if (this.task.state === 'waiting') return answers.needsClick;
    this.requests += 1;
    const requestId = `${this.prefix}${this.requests}`;
    const change = this.task.mine;
    const halts = this.halts ?? 0;
    const taken = this.task.send(requestId, task.slice(0, 200));
    this.emit({ t: 'do', requestId, mode: change ? 'steer' : 'queue', text: task });
    const ok = await taken;
    if ((this.halts ?? 0) !== halts) return answers.revoked;
    if (!ok) return this.refused?.has(requestId) ? answers.notStarted : answers.unconfirmed;
    if (change) return answers.changed;
    // A free main model takes it out of the queue at once.
    for (let i = 0; i < 4 && this.task.state === 'queued'; i += 1) await new Promise((resolve) => { this.timers.setTimeout(resolve, 100); });
    return this.task.state === 'queued' ? answers.queued : this.task.open ? answers.started : progressAnswer(this.task.view());
  }

  /** How the request ids of this call's tasks start. */
  get prefix() { return `modelgo-voice/${this.id}/`; }

  /** The page's word on a `do`: only a refusal counts, that it worked is read in the log. */
  handed(requestId, ok) {
    if (ok) return;
    (this.refused ??= new Set()).add(requestId);
    this.task.refuse(requestId);
  }

  reply(link, callId, output, did = false) {
    if (this.over) return;
    if (link !== this.link || this.phase === 'reconnecting' || this.phase === 'paused') {
      if (output.status !== 'stopping') this.want('notice', output.say);
      return;
    }
    this.outputs.push({ callId, output, did });
    this.pump();
  }

  // ------------------------------------------------------------ speaking up
  want(kind, note) {
    if (!this.wanted.has(kind) || note) this.wanted.set(kind, { note });
    this.pump();
  }

  /** Send what is waiting, one answer at a time, never into the user's words. */
  pump() {
    if (this.over || !this.link || !['live', 'announcing'].includes(this.phase) || this.draining || this.active || this.creating || this.doing) return;
    if (this.outputs.length) {
      const did = this.outputs.every((one) => one.did);
      for (const { callId, output } of this.outputs.splice(0)) {
        this.link.send('conversation.item.create', { item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(output) } });
      }
      this.wanted.set('tool', { sent: true, did });
    }
    // While they are owed an answer nothing else is asked for: the server gives theirs by itself, and could not be told apart from another.
    if (this.userSpeaking || this.owed() || this.now() < this.deafUntil) return;
    if (this.wanted.has('tool')) { const { did } = this.wanted.get('tool'); this.wanted.delete('tool'); this.create('tool', undefined, did); return; }
    if (this.wanted.has('nudge')) {
      const { sent } = this.wanted.get('nudge');
      this.wanted.delete('nudge');
      if (!sent) this.link.send('conversation.item.create', { item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: NUDGE }] } });
      this.create('nudge');
      return;
    }
    const news = this.wanted.get('notice');
    if (!news || this.now() < this.playUntil || (this.phase === 'live' && this.now() - this.lastActive < QUIET_MS)) return;
    this.wanted.delete('notice');
    // Worked out now, not when it was asked for: the state may have moved on, and an old one is a lie.
    const view = this.task.view();
    if (!news.note && this.told === this.keyOf(view)) return;
    if (!news.sent) {
      this.told = this.keyOf(view);
      const text = news.note ? aside(view, news.note) : notice(view);
      this.link.send('conversation.item.create', { item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
    }
    this.create('notice', news.note);
  }

  create(kind, note, did = false) {
    this.creating = { kind, note, did, at: this.now() };
    if (!this.link.send('response.create')) this.creating = undefined;
  }

  // ------------------------------------------------------------ the task
  keyOf(view) { return `${view.state} ${view.startedAt ?? ''} ${view.endedAt ?? ''} ${view.state === 'waiting' ? view.asked : ''}${view.more ? ' more' : ''}`; }

  taskChanged(view) {
    if (this.over) return;
    if (!this.task.open && this.stopping) { this.stopping = undefined; this.timers.clearTimeout(this.stopTimer); }
    const key = this.keyOf(view);
    if (key !== this.taskKey) {
      const before = this.taskKey;
      this.taskKey = key;
      this.tellState();
      // Worth speaking up for. A stop the user asked for is not: they know, and the page shows it.
      if (view.state === 'waiting' || view.state === 'finished' || (view.state === 'failed' && view.reason !== 'not-taken') || (view.state === 'stopped' && !this.halted)) this.news();
      // An answer said that this was not confirmed.
      else if (before.startsWith('failed') && this.task.open) this.news();
      if (!this.task.open) this.halted = false;
    }
    this.show();
  }

  news() {
    if (this.phase === 'paused' && !this.problem) { void this.announce(); return; }
    this.want('notice');
  }

  /** The state goes into the model's instructions, where it cannot be talked away. */
  tellState() { return ['live', 'announcing'].includes(this.phase) && this.link?.send('session.update', { session: { instructions: this.words() } }); }

  /** Stop the main model, here and now; nothing is asked of a model or sent over the network. */
  halt() {
    if (!this.task.open) return;
    this.halted = true;
    this.halts = (this.halts ?? 0) + 1;
    this.stopping = 'asked';
    this.timers.clearTimeout(this.stopTimer);
    this.stopTimer = this.timers.setTimeout(() => { if (this.stopping) { this.stopping = 'stuck'; this.show(); } }, STOP_MS);
    this.task.revoke();
    try { this.stopTask(); } catch (error) { this.log(`voice: stop: ${error?.message}`); }
    this.show();
  }

  /** The stop key or button: silence, and the task ends. The call goes on. */
  stop(id) {
    if (this.over) return;
    this.wanted.clear();
    this.interrupt(id);
    this.halt();
    this.show();
  }

  // ------------------------------------------------------------ time
  tick() {
    this.timers.clearTimeout(this.timer);
    if (this.over || !['live', 'announcing'].includes(this.phase)) return;
    this.timer = this.timers.setTimeout(() => this.tick(), 250);
    if (this.creating && this.now() - this.creating.at > CREATE_MS) this.creating = undefined;
    if (this.draining && this.now() >= this.draining.until) this.endDrain();
    // The new connection heard no speech in what was said again: there is none any more.
    if (this.assumedAt !== undefined && this.now() - this.assumedAt >= 3_000) { this.assumedAt = undefined; this.userSpeaking = false; this.show(); }
    if (this.dead()) { const { link } = this; this.link = undefined; link.close('no answer'); this.lost(this.serverAt); return; }
    this.pump();
    const silent = !this.active && !this.creating && !this.userSpeaking && !this.outputs.length;
    if (this.phase === 'announcing') {
      if (silent && !this.wanted.size && this.now() - Math.max(this.lastActive, this.playUntil) > 1000) this.pause();
      return;
    }
    // A long sentence without an end is a stuck server or a radio in the room: it does not keep the call open for ever.
    const speaking = this.userSpeaking && this.now() - this.speechAt < 60_000;
    if (!speaking && !this.active && this.now() - this.lastActive >= this.idleMs) { if (this.task.open) this.pause(); else this.end('idle'); return; }
    const left = this.limitAt - this.now();
    if (left <= CALL_WARN_MS) {
      if (!this.warned) { this.warned = true; this.want('notice', ENDS_SOON); }
      // The task goes on without the call.
      if (left <= 0 && ((this.calm() && this.now() >= this.playUntil) || left <= -CALL_GRACE_MS)) { this.end('limit'); return; }
      if (this.minutesLeft() !== this.minutesSaid) { this.minutesSaid = this.minutesLeft(); this.show(); }
    }
    const age = this.now() - this.linkAt;
    if (!this.renewing && this.now() >= (this.renewAfter ?? 0) && ((age >= RENEW_MS && this.pausing()) || age >= RENEW_LATEST_MS - OPEN_MS)) void this.renew();
  }

  /** A network that went away closes nothing: the bar would say "listening" to nobody. Setting the same instructions again is answered, and costs nothing. */
  dead() {
    if (this.pingAt !== undefined) return this.now() - this.pingAt >= PONG_MS;
    if (this.now() - this.serverAt < PING_MS) return false;
    this.pingAt = this.now();
    return !this.tellState();
  }

  /** Microphone and connection off, the task still on the screen. With nothing left to follow the call is over. */
  pause() {
    this.timers.clearTimeout(this.timer);
    this.owedAt = undefined;
    this.assumedAt = undefined;
    this.endDrain();
    this.dropAnswer();
    this.wanted.clear();
    this.outputs = [];
    // What is still on its way was said before the pause, and is not for the connection after it.
    if (this.mic) this.turn += 1;
    this.hush();
    this.userSpeaking = false;
    this.mic = false;
    this.link?.close();
    this.link = undefined;
    if (!this.task.open) { this.end(this.problem ? 'lost' : 'idle', this.problem); return; }
    this.phase = 'paused';
    this.show();
    if (!this.problem && this.task.state === 'waiting' && this.told !== this.keyOf(this.task.view())) void this.announce();
  }

  /** From the pause: connect without the microphone, say what happened, and go back. */
  async announce() {
    this.phase = 'announcing';
    this.show();
    const link = this.open();
    try { await link.ready; } catch (error) {
      if (this.over || this.phase !== 'announcing') return;
      this.problem = error?.code ?? 'UNREACHABLE';
      this.pause();
      return;
    }
    if (this.over || this.phase !== 'announcing') { link.close(); return; }
    this.use(link);
    this.lastActive = this.now();
    this.tellState();
    this.want('notice');
    this.tick();
  }

  /** The user clicked to go on talking. `on`: with the microphone; without, it stays turned off as it was. */
  async resume(on = true) {
    if (this.over || !['paused', 'announcing'].includes(this.phase)) return;
    const held = this.phase === 'announcing' ? this.link : undefined;
    if (!held) this.opening?.close();
    this.mic = true;
    this.muted = !on;
    this.turning = on;
    if (on) this.onTurn = this.turn;
    this.turn += 1;
    if (!on) this.hush();
    this.fresh();
    this.problem = undefined;
    this.phase = 'connecting';
    this.show();
    if (!held) {
      const link = this.open();
      try { await link.ready; } catch (error) {
        if (this.over || this.phase !== 'connecting') return;
        this.giveUp(error?.code ?? 'UNREACHABLE');
        return;
      }
      if (this.over || this.phase !== 'connecting') { link.close(); return; }
      this.use(link);
    }
    this.lastActive = this.now();
    this.live();
  }

  /** `reason`: `user`, `idle`, `lost`, `refused`, `gone` (the page left), `limit` (`CALL_MS` is over) or `off` (switched off or unloaded). The task, if any, goes on. */
  end(reason, code) {
    if (this.over) return;
    this.over = true;
    this.phase = 'ended';
    this.mic = false;
    for (const timer of [this.timer, this.playTimer, this.stopTimer, this.retryTimer, this.renewTimer]) this.timers.clearTimeout(timer);
    this.waiting?.();
    for (const answer of this.checks.values()) answer(false);
    this.opening?.close();
    this.draining?.link.close();
    this.link?.close();
    this.link = undefined;
    this.ring = [];
    this.history = [];
    this.task.close();
    this.emit({ t: 'end', reason, ...(code ? { code } : {}), view: this.view() });
  }
}
