/**
 * Pictures for models that cannot see. While the user has it on, a chat model without picture input is announced as taking
 * pictures (lib/adapter.js), and before a request goes to it, each picture in it is read by a ModelGo model that can see and
 * replaced by what that model wrote. Models that see for themselves never come through here.
 *
 *   - What costs money: one call per new picture and user message, at most `perTurn` in a turn. New are the pictures of this
 *     turn: those the user just sent, and those a tool read since. An older one without notes is only mentioned. Everything
 *     read is kept (lib/vision-store.js), so later steps, later turns and a restart ask for nothing again.
 *   - Only a turn of a conversation spends anything. DSH's own calls (titles, summaries) use what is there.
 *   - A picture that could not be read never ends the turn: the model is told why, and tells the user. It is not tried again
 *     by itself; sending it again does.
 *   - Turned off, or another seeing model chosen: what has not gone out by then does not. It is asked before each picture
 *     and once more as the request leaves (lib/adapter.js `readPicture`). Such a picture has not failed: nothing is kept
 *     about it, and it is read when it comes up again in the same turn with reading on.
 *   - Another plugin may offer the same models with pictures already, under entries of its own, which stop working once these
 *     models say they take pictures. Until the user has chosen between the two, nothing is announced here (`Rival`).
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { WORDS, aside, askedOf, earlier, ownWords, question, told, untold } from './vision-text.js';

/** The `purpose` of a reading call, in the usage record too. */
export const PURPOSE = 'modelgo-vision';
/** How many pictures may be read in one turn. */
export const PER_TURN = Object.freeze({ min: 1, max: 50, default: 10 });
/**
 * Models to read with, best choice first. The first one the key can use is the default. Compared on 2026-12-30 with ten
 * drawn pictures (errors, code, a table, charts, a form, small print), twice each: the first copied everything and was the
 * fastest, at about $0.0002 a picture; the second put a misspelt word in code right; the third misread ids in small print.
 */
export const PREFERRED = Object.freeze(['deepseek-flash', 'qwen4-35b-a3b', 'glm-5.3-flash']);
/** Enough for a screen full of code. It also bounds what one picture can cost. */
export const MAX_TOKENS = 6000;
const TOGETHER = 4;
const WAIT_MS = 120_000;

const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0, 32);
/**
 * What starts a turn, by the source DSH gives a message: the user; since DSH 0.4 a sub-agent's task from the agent that sent it
 * (`user` before); a reminder; the next round of a goal. DSH's other messages (notices, reminders to the model) start none.
 */
const STARTS = new Set(['user', 'agent-message', 'schedule', 'goal']);
const starts = (message) => message.role === 'user' && STARTS.has(message.source?.kind) && !isNotice(message);
/** DSH's word that a schedule was changed elsewhere comes from the same source as a reminder that is due, but asks for nothing. */
const isNotice = ({ source, content }) => source.kind === 'schedule' && content?.[0]?.text?.startsWith('[SCHEDULE CHANGE]') === true;
const wordsOf = (message) => ownWords((Array.isArray(message.content) ? message.content : []).filter((block) => block?.type === 'text'));

/** Whether a message list holds a picture, in a message or in a tool's result. */
export const hasPicture = (messages) => (messages ?? []).some((message) => Array.isArray(message.content)
  && message.content.some((block) => block?.type === 'image' || (Array.isArray(block?.content) && block.content.some((inner) => inner?.type === 'image'))));

/** Why a reading failed, from DSH's code for it: one of lib/vision-text.js REASONS. */
export function whyOf(code, status) {
  const http = status ?? Number(/^HTTP_(\d{3})$/.exec(code ?? '')?.[1]);
  if (code === 'QUOTA' || http === 402) return 'funds';
  if (['AUTH', 'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL'].includes(code) || http === 401 || http === 403) return 'key';
  if (code === 'EMPTY_RESPONSE') return 'empty';
  if (code === 'TIMEOUT' || http === 408 || http === 504) return 'timeout';
  if (['RATE_LIMIT', 'SERVER'].includes(code) || http === 429 || http >= 500) return 'busy';
  if (code === 'TRANSPORT' || code === 'STREAM_CLOSED') return 'network';
  if (/^(IMAGE|ATTACHMENT|INVALID_(IMAGE|ATTACHMENT|REQUEST)|UNSUPPORTED|CONTEXT_WINDOW|CONTENT_REFUSED)/.test(code ?? '') || (http >= 400 && http < 500)) return 'picture';
  return 'other';
}
/** Failures the next picture would meet as well. */
const STOPS = new Set(['funds', 'key', 'network']);
/** The user's own doing, and over as soon as they say so: never kept as a picture's failure. */
const PASSING = new Set(['off', 'moved']);

export class Vision {
  /**
   * @param host.config - () => `{ enabled, model, perTurn }`.
   * @param host.store - lib/vision-store.js VisionStore.
   * @param host.rival - `{ clear() }`: whether no other plugin is in the way (`Rival`).
   * @param host.hidden - (id) => whether the user took a model out of the picker: not used unless chosen.
   */
  constructor({ config, store, rival, hidden, waitMs = WAIT_MS }) {
    Object.assign(this, { config, store, rival, hidden, waitMs, running: new Map(), turns: new Map(), used: false });
  }

  /** Turned on, with no other plugin in the way (`used`: it was, since the plugin was loaded). What was read is used then, also while no model can read more. */
  on() {
    const on = this.config().enabled && this.rival.clear();
    this.used ||= on;
    return on;
  }

  /** The model that reads for others now, from those served; undefined while it is off, waits for a choice, or cannot be used. */
  eye(items) { return this.on() ? eyeOf(items, this.config().model, this.hidden) : undefined; }

  /**
   * What DSH writes to a session. A turn begins with `turn/start`; the messages put at the end of the conversation after it are
   * the turn's own (`ids`), whoever they are from. One put in the place of older ones (a summary, a shortened result) is not.
   */
  sessionEvent(sessionId, event) {
    if (typeof sessionId !== 'string') return;
    if (event?.type === 'turn/start') this.keep(sessionId, { n: event.data?.turn, ids: new Set(), used: 0 });
    else if (event?.surfaceOp === 'append') {
      const id = event.data?.message?.id ?? event.data?.id;
      if (id !== undefined) this.turns.get(sessionId)?.ids.add(id);
    }
  }

  keep(sessionId, turn) {
    this.turns.delete(sessionId);
    this.turns.set(sessionId, turn);
    if (this.turns.size > 500) this.turns.delete(this.turns.keys().next().value);
    return turn;
  }

  /** What to say about a session: a row per call (`m`, `usage`), and one per request that brought new pictures (`by`: how many were read, found already read, or not read and why). */
  async said(sessionId) {
    await this.store.sync();
    return [...this.store.calls.values()].filter((row) => row.s === sessionId).map(({ k, n, s, ...row }) => row);
  }

  /** The text a picture stands for now, for DSH's estimate of a request's size. */
  textFor(attachmentId) { return this.store.latest.get(String(attachmentId))?.text ?? ''; }

  /** The number of the turn a session is in, as far as DSH said. */
  turnNumber(sessionId) { return this.turns.get(sessionId)?.n; }

  /** One finished call to the seeing model, as the adapter metered it: what it used, for the line under the turn's reply; `unknown` when it may have been charged and nobody said how much. */
  called({ model, sessionId, usage, time, timing, charge }) {
    const { inputTokens = 0, outputTokens = 0, cacheReadTokens, cacheWriteTokens } = usage ?? {};
    const row = this.note(sessionId, { m: model, at: time, ms: timing?.totalMs, usage: { inputTokens, outputTokens, ...(cacheReadTokens ? { cacheReadTokens } : {}), ...(cacheWriteTokens ? { cacheWriteTokens } : {}) }, ...(charge === 'unknown' ? { unknown: true } : {}) });
    if (row) void this.store.add([row]);
  }

  note(sessionId, row) {
    if (typeof sessionId !== 'string') return undefined;
    const u = this.turns.get(sessionId)?.n;
    return { k: 'c', n: randomUUID(), s: sessionId, ...(u === undefined ? {} : { u }), ...row };
  }

  /**
   * The messages of a request with every picture replaced by text.
   * @param request - `{ messages, sessionId, signal }`; `spend`, whether new pictures may be read.
   * @param see - `({ block, text, signal }) => { text, cut } `, one call to the seeing model; a failure throws `{ why }`.
   * @param eye - the seeing model's id; without one nothing new is read.
   * @param halted - () => why `eye` must not get a picture now: `off`, `moved`, or undefined.
   * @param where - (attachment) => the picture's path on this computer, for the model of the conversation only.
   */
  async replace({ messages, sessionId, signal, spend, eye, see, where, halted = () => undefined }) {
    await this.store.sync();
    const { epoch } = this.store;
    const spots = this.spots(messages);
    const turn = spend ? this.turnOf(sessionId, messages) : undefined;
    const from = turn && this.startOf(turn, messages);
    const rows = [];
    const wanted = new Map();
    for (const spot of spots) {
      const place = this.store.places.get(spot.at);
      if (place?.why) { spot.why = place.why; continue; }
      const key = place?.id ?? hash(WORDS, eye, spot.image.attachmentId, spot.asked);
      spot.key = key;
      spot.text = this.store.readings.get(key);
      if (spot.text) {
        if (!place) { rows.push({ k: 'p', at: spot.at, id: key }); spot.found = spot.message >= from; }
        continue;
      }
      if (!spend) continue;
      if (spot.message < from) { spot.old = true; continue; }
      // DSH left the picture out of the request: it is not read for it now.
      if (spot.offloaded) continue;
      if (!eye && !halted()) { spot.why = 'gone'; continue; }
      const lot = wanted.get(key) ?? wanted.set(key, { spots: [], message: spot.message }).get(key);
      lot.spots.push(spot);
      lot.message = Math.max(lot.message, spot.message);
    }
    let kept = new Set(spots.filter((spot) => spot.found).map((spot) => spot.key)).size;
    // The newest message first: when there are too many, the older ones are left out.
    const lots = [...wanted].sort(([, a], [, b]) => b.message - a.message);
    const { perTurn } = this.config();
    let stop;
    let read = 0;
    const failed = {};
    const readOne = async ([key, { spots: mine }]) => {
      // What the user decided while others were read comes first.
      let why = halted() ?? stop;
      if (!why && turn.used >= perTurn) why = 'limit';
      if (!why) {
        turn.used += 1;
        // Another conversation is having it read at this moment, and pays for it.
        const shared = this.running.has(key);
        try {
          const row = await this.once(key, { spot: mine[0], eye, see, signal, epoch });
          for (const spot of mine) spot.text = row;
          if (shared) kept += 1; else read += 1;
        } catch (error) {
          signal?.throwIfAborted();
          why = error?.why ?? 'other';
          // It never went out, so it does not count towards the turn's limit.
          if (PASSING.has(why)) turn.used -= 1;
          if (STOPS.has(why)) stop = why;
        }
      }
      if (why) failed[why] = (failed[why] ?? 0) + 1;
      for (const spot of mine) { if (why) spot.why = why; if (!PASSING.has(why)) rows.push({ k: 'p', at: spot.at, ...(why ? { why } : { id: key }) }); }
    };
    const waiting = lots[Symbol.iterator]();
    const results = await Promise.allSettled(Array.from({ length: Math.min(TOGETHER, lots.length) }, async () => { for (const lot of waiting) await readOne(lot); }));
    if (spend && !signal?.aborted && (kept || lots.length)) rows.push(this.note(sessionId, { by: eye ?? '', read, kept, failed, most: perTurn }));
    void this.store.add(rows.filter(Boolean), epoch);
    signal?.throwIfAborted();
    const broken = results.find((result) => result.status === 'rejected');
    if (broken) throw broken.reason;
    return this.rewrite(messages, spots, where);
  }

  /** Every picture of a request, in order: where it is, what the user had said, and which of its message's it is. */
  spots(messages) {
    const spots = [];
    let asked = '';
    messages.forEach((message, index) => {
      // Without any content it is DSH's "continue": what the user said before still holds.
      if (starts(message) && message.content?.length) asked = askedOf(wordsOf(message));
      const mine = [];
      const seen = new Map();
      const look = (blocks, path) => blocks.forEach((block, i) => {
        if (block?.type === 'image' && block.attachment) {
          const id = String(block.attachment.attachmentId);
          const nth = seen.get(id) ?? 0;
          seen.set(id, nth + 1);
          mine.push({ path: `${path}/${i}`, at: hash(message.id ?? `${index} ${asked}`, id, nth), image: block.attachment, offloaded: block.offloaded === true, block, asked, message: index });
        } else if (Array.isArray(block?.content)) look(block.content, `${path}/${i}`);
      });
      if (Array.isArray(message.content)) look(message.content, String(index));
      mine.forEach((spot, i) => { spot.nth = i + 1; spot.of = mine.length; });
      spots.push(...mine);
    });
    return spots;
  }

  /** The turn a request belongs to, and how many pictures it has had read (`used`). Without a session each request is its own. */
  turnOf(sessionId, messages) {
    const turn = this.turns.get(sessionId);
    // DSH said when it began, so it also says when the next one does.
    if (turn?.n !== undefined) return turn;
    // It did not: the plugin came in the middle of a turn. The last message that can start one is taken for the start, also
    // when it was put in while the model worked: rather too little is read than something old. A summary can take that one out
    // of the request, which is still the same turn.
    const id = messages.findLast(starts)?.id;
    if (turn && (id === undefined || turn.id === id)) return turn;
    const fresh = { id, ids: new Set(), used: 0 };
    return sessionId === undefined ? fresh : this.keep(sessionId, fresh);
  }

  /** Where in a request its turn starts: everything before is old, and nothing is spent on it. */
  startOf(turn, messages) {
    // As DSH wrote it. With none of the turn's messages in the request, all of it is from before.
    if (turn.n !== undefined && turn.ids.size) {
      const first = messages.findIndex((message) => turn.ids.has(message.id));
      return first < 0 ? messages.length : first;
    }
    const last = messages.findLastIndex(starts);
    // A summary took out the start known from an earlier request, and all that was before it.
    if (last < 0) return turn.id === undefined ? messages.length : 0;
    return last;
  }

  /** One reading, shared by all who want it at the same moment; it is stopped when the last of them has gone. */
  async once(key, { spot, eye, see, signal, epoch }) {
    let run = this.running.get(key);
    if (!run) {
      const stop = new AbortController();
      run = { stop, waiting: 0 };
      run.done = (async () => {
        // Neither the file's name nor, by the adapter that sends it (lib/adapter.js `eyes`), its path: only the picture and the user's words.
        const { name, ...attachment } = spot.image;
        const block = { type: 'image', attachment };
        const late = AbortSignal.timeout(this.waitMs);
        try {
          const read = await see({ block, text: question(spot.asked), signal: AbortSignal.any([stop.signal, late]) });
          const text = read.text.trim();
          if (!text) throw Object.assign(new Error('no text'), { why: 'empty' });
          const row = { k: 'r', id: key, a: String(spot.image.attachmentId), m: eye, text, ...(read.cut ? { cut: true } : {}) };
          // Cleared meanwhile: not kept, but who waits for it still gets it.
          void this.store.add([row], epoch);
          return row;
        } catch (error) {
          if (late.aborted && !stop.signal.aborted) throw Object.assign(new Error('too slow'), { why: 'timeout' });
          throw error;
        } finally { if (this.running.get(key) === run) this.running.delete(key); }
      })();
      run.done.catch(() => {});
      this.running.set(key, run);
    }
    run.waiting += 1;
    let gone;
    try {
      signal?.throwIfAborted();
      return await Promise.race([run.done, new Promise((_, reject) => { gone = () => reject(signal.reason); signal?.addEventListener('abort', gone, { once: true }); })]);
    } finally {
      signal?.removeEventListener('abort', gone);
      run.waiting -= 1;
      if (!run.waiting) { run.stop.abort(new Error('nobody waits')); if (this.running.get(key) === run) this.running.delete(key); }
    }
  }

  rewrite(messages, spots, where = () => undefined) {
    const words = new Map(spots.map((spot) => {
      const read = spot.text;
      const about = [spot.image, spot.nth, spot.of, where(spot.image)];
      const text = read ? told({ text: read.text, model: read.m, cut: read.cut }, ...about)
        : spot.why ? untold(spot.why, ...about) : spot.old ? earlier(...about) : aside(...about);
      return [spot.path, text];
    }));
    const change = (blocks, path) => blocks.map((block, i) => {
      const text = words.get(`${path}/${i}`);
      if (text !== undefined) return { type: 'text', text };
      return Array.isArray(block?.content) ? { ...block, content: change(block.content, `${path}/${i}`) } : block;
    });
    return messages.map((message, index) => (hasPicture([message]) ? { ...message, content: change(message.content, String(index)) } : message));
  }

  async clear() { await this.store.clear(); }
}

/**
 * The model to read with, from the models served: the chosen one, or else the first good one that the user has not hidden.
 * A chosen one that cannot be had is none: another one may cost more, so that is the user's to say.
 */
export function eyeOf(items, chosen, hidden = () => false) {
  const sees = new Set(items.filter(({ model }) => model.input.includes('image')).map(({ model }) => model.id));
  if (chosen) return sees.has(chosen) ? chosen : undefined;
  return PREFERRED.find((id) => sees.has(id) && !hidden(id));
}

/** Plugins that need a moment to load are looked for this long after the start at the earliest. */
export const SETTLE_MS = 10_000;

/**
 * Whether another plugin already offers this plugin's models with pictures. Such a plugin asks which models take no
 * pictures and puts up entries of its own for them, so it can only be seen while nothing is announced here. The answer is
 * therefore kept in a file: after a restart, nothing is announced before the other plugin had its turn.
 */
export class Rival {
  /**
   * @param options.file - where the answer is kept.
   * @param options.look - async () => whether another plugin is there now.
   * @param options.chosen - () => whether the user chose this plugin's reading all the same.
   * @param options.changed - called when `clear()` answers differently.
   */
  constructor({ file, look, chosen, changed = () => {}, onError = () => {}, now = Date.now, settleMs = SETTLE_MS }) {
    Object.assign(this, { file, look, chosen, changed, onError, now, settleMs, since: now(), state: undefined, settled: false });
    try { const { state } = JSON.parse(readFileSync(file, 'utf8')); if (state === 'clear' || state === 'there') this.state = state; } catch { /* none kept */ }
  }

  /** Nothing in the way, as far as is known. */
  clear() { return this.chosen() || this.state === 'clear'; }
  there() { return this.state === 'there'; }
  /** The last look came to nothing, because the other plugin or this one's own list gave no answer: looked at again next time. */
  unsure() { return !this.clear() && !this.there() && this.failed === true; }

  /** Every plugin has loaded: an agent was made, or the user is on the page. */
  settle() { this.settled = true; }

  /** Look again. While nothing says that all plugins have loaded, "nobody there" is no answer. */
  check() {
    return this.checking ??= (async () => {
      try {
        // The entries are there only while nothing is announced here: once clear, or chosen, there is nothing to see.
        if (this.clear()) return;
        const found = await this.look();
        this.failed = false;
        if (!found && !this.settled && this.now() - this.since < this.settleMs) return;
        const state = found ? 'there' : 'clear';
        if (state === this.state) return;
        this.state = state;
        this.changed();
        await this.save(state);
      } catch (error) { this.failed = true; this.onError(error); }
      // Out here, after the assignment above: with nothing to look for, all of this is over before it.
    })().finally(() => { this.checking = undefined; });
  }

  async save(state) {
    await mkdir(path.dirname(this.file), { recursive: true });
    const next = `${this.file}.${randomUUID()}.tmp`;
    try { await writeFile(next, JSON.stringify({ state }), { mode: 0o600 }); await rename(next, this.file); } catch (error) { await rm(next, { force: true }); throw error; }
  }

  /** Turned off: the next time it is turned on, another plugin may have come since. */
  async forget() {
    this.state = undefined;
    await rm(this.file, { force: true }).catch((error) => this.onError(error));
  }
}

/**
 * Whether one of the host's other providers offers our text-only models with pictures.
 * Only providers whose name says that they are about ModelGo or about seeing are asked: no other one gets a request for this.
 * Throws when one of them could not say and no other one does: that is no answer.
 * @param llm - DSH's model service. @param own - our provider ids. @param blind - ids of our models without picture input.
 */
export async function rivalIn(llm, { own, blind }) {
  if (!blind.size) return false;
  let silent;
  for (const info of llm.listProviders?.() ?? []) {
    const id = typeof info === 'string' ? info : info?.id;
    if (!id || own.includes(id) || !/modelgo|vision|看图|识图|视觉/i.test(`${id} ${info?.name ?? ''}`)) continue;
    let models = [];
    try { models = await llm.listModels(id); } catch (error) { silent = error; }
    if (models.some((model) => blind.has(model?.id) && model.inputModalities?.includes('image'))) return true;
  }
  if (silent) throw silent;
  return false;
}
