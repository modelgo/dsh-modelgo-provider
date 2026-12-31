/**
 * One question answered by two or three models at once, as text: started by a click on the plugin's page and by nothing
 * else. There is no tool for it, so a conversation's model cannot start one. A request carries the question alone: no
 * tools, no system prompt, nothing of any conversation.
 *
 * Each model gets one request. One that fails leaves the others alone, and none is ever sent again by itself, as it may
 * have been charged. The work goes on while no page is open.
 *
 * What a request costs is known once its usage arrives. A request that ends without one (stopped, cut off) is put down
 * by the text that came, marked as an estimate, and never as nothing.
 *
 * The last comparisons are kept on this computer, one file each: the question, the answers, no thinking.
 */
import fs from 'node:fs';
import path from 'node:path';
import { downIn, refusalIn } from './refusal.js';

export const PURPOSE = 'answer-compare';
export const MIN_MODELS = 2;
export const MAX_MODELS = 3;
export const MAX_QUESTION = 4000;
/** The most a model may write, thinking included, in tokens: what the page offers. */
export const CAPS = Object.freeze([2000, 4000, 8000]);
export const DEFAULT_CAP = 4000;
/** The low end of a quote: a short answer. */
export const SHORT_ANSWER = 300;
export const KEPT = 20;
/** No answer takes longer. */
const LONGEST_MS = 15 * 60 * 1000;
const RUN_ID = /^[a-f0-9]{16}$/;
const FILE = /^\d{13}-[a-f0-9]{16}\.json$/;
const HALF_WRITTEN = /^\d{13}-[a-f0-9]{16}\.json\.\d+\.tmp$/;
/** Writing one file takes no time: a half-written one this old was left by a DSH that was killed. */
const ABANDONED_MS = 60 * 1000;
/** A file dated later than this from now was written while the clock was ahead. */
const AHEAD_MS = 60 * 1000;
/** Prompts of the longest question run up to here: its characters, one token each, with the margin of a quote's high end. */
export const LONGEST_PROMPT = MAX_QUESTION * 1.5 + 50;

const refuse = (code, message) => Object.assign(new Error(message), { code });

/** Tokens of a text, estimated: a word of four letters, or one character of any other script. client.js counts the same way (`roughTokens`). */
export function roughTokens(text) {
  let other = 0;
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) > 0x7f) other += 1;
  return Math.ceil((text.length - other) / 4) + other;
}

/** What one request may cost: from a short answer to one that uses the whole cap. `rates` are per million tokens. client.js works out the same (`answerQuote`). */
export function quoteOf(rates, question, cap) {
  const tokens = roughTokens(question);
  return {
    currency: rates.currency,
    low: (tokens * rates.input + SHORT_ANSWER * rates.output) / 1e6,
    high: ((tokens * 1.5 + 50) * rates.input + cap * rates.output) / 1e6,
  };
}

/** Sum of ranges in one currency, or undefined when one is missing or in another. */
export function sumQuotes(quotes) {
  if (!quotes.length || quotes.some((quote) => !quote || quote.currency !== quotes[0].currency)) return undefined;
  return quotes.reduce((sum, { low, high }) => ({ ...sum, low: sum.low + low, high: sum.high + high }), { currency: quotes[0].currency, low: 0, high: 0 });
}
const same = (a, b) => a && b && a.currency === b.currency && ['low', 'high'].every((end) => Number.isFinite(b[end]) && Math.abs(a[end] - b[end]) <= a[end] * 1e-6);

/** Failures from before anything was sent. */
const UNSENT = { OFF: 'off', MISSING_CREDENTIAL: 'key', INVALID_CREDENTIAL: 'key', UNKNOWN_MODEL: 'gone', NO_ADAPTER: 'gone', UNSUPPORTED_OPTION: 'params', UNSUPPORTED_CONTENT: 'params' };

/**
 * Why there is no (whole) answer, as a word the page has a sentence for, and whether the request may have been charged.
 * Never the error's own text.
 */
export function reasonOf(failure) {
  const { code } = failure ?? {};
  const status = failure?.status ?? Number(/^(?:[\w.-]{1,40} API error \()?(\d{3})\b/.exec(failure?.message ?? '')?.[1] ?? NaN);
  const refusal = refusalIn(failure);
  if (refusal) return { reason: refusal, charged: false };
  if (Object.hasOwn(UNSENT, code ?? '')) return { reason: UNSENT[code], charged: false };
  if (status === 403) return { reason: 'forbidden', charged: false };
  if (code === 'AUTH' || status === 401) return { reason: 'key', charged: false };
  if (code === 'QUOTA' || status === 402) return { reason: 'funds', charged: false };
  if (code === 'RATE_LIMIT' || status === 429) return { reason: 'busy', charged: false };
  if (status === 408 || status === 504) return { reason: 'lost', charged: true };
  if (code === 'INVALID_REQUEST' || (status >= 400 && status < 500)) return { reason: 'params', charged: false };
  const down = downIn(failure);
  if (down) return { reason: down, charged: true };
  if (code === 'SERVER' || status >= 500) return { reason: 'failed', charged: true };
  return { reason: 'lost', charged: true };
}

const word = (value) => typeof value === 'string' && value !== '';
const amount = (value) => Number.isFinite(value) && value >= 0;
const optional = (value, check) => value === undefined || check(value);
const flag = (value) => optional(value, (one) => typeof one === 'boolean');
const STATES = new Set(['running', 'done', 'failed', 'stopped', 'interrupted']);
const currency = (value) => typeof value === 'string' && /^[A-Z][A-Z0-9]{1,9}$/.test(value);
const wholeQuote = (quote) => currency(quote?.currency) && amount(quote.low) && amount(quote.high);
const wholeEntry = (entry) => word(entry?.model) && STATES.has(entry.state) && typeof entry.text === 'string' && wholeQuote(entry.quote) && amount(entry.thinking)
  && optional(entry.cost, (cost) => amount(cost?.cost) && currency(cost.currency)) && ['ms', 'firstMs', 'outputMs', 'output'].every((name) => optional(entry[name], amount))
  && optional(entry.reason, word) && ['cut', 'about', 'free', 'unsent'].every((name) => flag(entry[name]));
/** Whether a kept comparison has every field the page shows, each of its kind: a file edited or damaged is passed over. */
const whole = (run) => RUN_ID.test(run?.id) && word(run.question) && amount(run.startedAt) && run.startedAt <= 8.64e15 && optional(run.total, wholeQuote)
  && Array.isArray(run.entries) && run.entries.length > 0 && run.entries.every(wholeEntry) && new Set(run.entries.map((entry) => entry.model)).size === run.entries.length;

export class AnswerRuns {
  /**
   * @param options.ask - `({ model, question, cap, signal, sending }) => chunks`: one paid request, as DSH's adapters stream it. It calls `sending`
   *   right before the request goes out: until then, reading the key and the models, nothing can be charged.
   * @param options.rates - `(model) => { currency, input, output } | undefined`, per million tokens at this moment.
   * @param options.models - `(signal) => ids` the key may use for conversations now.
   * @param options.record - `({ model, time, usage, timing }) => { cost, currency } | undefined`: counts a finished request, and what it cost.
   * @param options.enabled - whether the user has it switched on, asked again before every request.
   * @param options.dir - where the last comparisons are kept.
   */
  constructor({ ask, rates, models, record, dir, enabled = () => true, onError = () => {}, now = Date.now, pid = process.pid, longestMs = LONGEST_MS }) {
    Object.assign(this, { ask, rates, models, record, dir, enabled, onError, now, pid, longestMs });
    this.run = undefined;
    this.starting = undefined;
    this.closed = false;
    /** The answers whose request went out. */
    this.sent = new WeakSet();
  }

  /** Time since the start, never below nothing: the clock may have been set back. */
  since(run) { return Math.max(0, this.now() - run.startedAt); }

  running() { return Boolean(this.run?.entries.some((entry) => entry.state === 'running')); }

  /**
   * Start a comparison. The page sends the range its button showed: when the prices have moved since, nothing is sent
   * (`PRICE_CHANGED`) and the page shows the new one for another click.
   */
  async start({ id, question, models, cap, expect }, signal) {
    if (typeof id !== 'string' || !RUN_ID.test(id)) throw refuse('BAD_REQUEST', 'id must name a run');
    // The same click arriving twice is one run.
    if (this.run?.id === id) return this.view();
    if (this.starting?.id === id) return this.starting.done;
    if (this.closed || this.starting || this.running()) throw refuse('BUSY', 'answers are being written already');
    const text = typeof question === 'string' ? question.trim() : '';
    if (!text || text.length > MAX_QUESTION) throw refuse('BAD_REQUEST', `question must have 1 to ${MAX_QUESTION} characters`);
    if (!CAPS.includes(cap)) throw refuse('BAD_REQUEST', `cap must be one of ${CAPS.join(', ')}`);
    if (!Array.isArray(models) || models.length < MIN_MODELS || models.length > MAX_MODELS || new Set(models).size !== models.length || models.some((model) => typeof model !== 'string' || !model)) {
      throw refuse('BAD_REQUEST', `choose ${MIN_MODELS} to ${MAX_MODELS} different models`);
    }
    const starting = { id };
    this.starting = starting;
    starting.done = (async () => {
      const offered = await this.models(signal);
      const gone = models.find((model) => !offered.includes(model));
      if (gone) throw refuse('MODEL_GONE', `${gone} is not offered`);
      const quotes = models.map((model) => { const rates = this.rates(model); return rates && quoteOf(rates, text, cap); });
      const total = sumQuotes(quotes);
      if (!total) throw refuse('NO_PRICE', 'the price is not known');
      if (!same(total, expect)) throw refuse('PRICE_CHANGED', 'the price has changed');
      signal?.throwIfAborted();
      if (this.closed) throw refuse('BUSY', 'the plugin is being unloaded');
      // Reading the key, the models and the prices takes time: it may have been switched off meanwhile.
      if (starting.cancelled || !this.enabled()) throw refuse('OFF', 'answer comparison is off');
      this.run = {
        id, question: text, cap, startedAt: this.now(), total,
        entries: models.map((model, i) => ({ model, state: 'running', quote: quotes[i], text: '', thinking: 0 })),
      };
      this.stops = models.map(() => new AbortController());
      this.save();
      const { run, stops } = this;
      for (const [i, entry] of run.entries.entries()) void this.one(run, entry, stops[i].signal);
      return this.view();
    })();
    try { return await starting.done; } finally { this.starting = undefined; }
  }

  async one(run, entry, stop) {
    const signal = AbortSignal.any([stop, AbortSignal.timeout(this.longestMs)]);
    let usage;
    let failure;
    let code;
    let cut = false;
    try {
      if (!this.enabled()) throw refuse('OFF', 'answer comparison is off');
      for await (const chunk of this.ask({ model: entry.model, question: run.question, cap: run.cap, signal, sending: () => this.sent.add(entry) })) {
        if (entry.state !== 'running') return;
        this.sent.add(entry);
        const type = chunk?.type;
        if (type === 'text-delta' || type === 'reasoning-delta') entry.outputMs ??= this.since(run);
        if (type === 'text-delta' && chunk.text) {
          entry.firstMs ??= this.since(run);
          entry.text += chunk.text;
        } else if (type === 'reasoning-delta') entry.thinking += roughTokens(String(chunk.text ?? ''));
        else if (type === 'usage' && chunk.usage) usage = chunk.usage;
        else if (type === 'finish') {
          const { kind } = chunk.reason ?? {};
          if (kind === 'max-tokens') cut = true;
          if (kind === 'error' || kind === 'aborted') { failure = reasonOf(chunk.reason.failure); code = chunk.reason.failure?.code; }
        }
      }
    } catch (error) { failure = reasonOf(error); code = error?.code; }
    // The model finished without a word: an answer like any other, only empty.
    if (code === 'EMPTY_RESPONSE') failure = undefined;
    this.settle(run, entry, failure ? { state: 'failed', ...failure, code } : { state: 'done', cut }, usage);
  }

  /** One answer is over, once: what it used is counted, and the comparison is written down as it now stands. */
  settle(run, entry, { state, reason, charged = true, cut, code }, usage) {
    if (entry.state !== 'running') return;
    const ms = this.since(run);
    // It never went out: there is no call to count.
    if (state !== 'done' && !this.sent.has(entry)) {
      Object.assign(entry, { state, ms, unsent: true, free: true, about: false, output: 0, ...(reason ? { reason } : {}) });
      this.save();
      return;
    }
    const wrote = Boolean(entry.text || entry.thinking);
    // Refused outright: nothing was used. Without a count, what is known to have been sent and received.
    // A request that failed may report nothing but zeros, or what had been counted before it was cut off: neither is what it used.
    const seen = { inputTokens: roughTokens(run.question), outputTokens: roughTokens(entry.text) + entry.thinking };
    const counted = usage && (state === 'done' || (usage.outputTokens > 0 && usage.outputTokens >= seen.outputTokens)) && usage.inputTokens + usage.outputTokens > 0 ? usage : undefined;
    const about = !counted && (charged || wrote);
    const used = counted ?? (about ? { ...usage, inputTokens: Math.max(seen.inputTokens, usage?.inputTokens ?? 0), outputTokens: seen.outputTokens } : { inputTokens: 0, outputTokens: 0 });
    let cost;
    try {
      cost = this.record({
        model: entry.model, time: run.startedAt, usage: used,
        timing: { firstMs: entry.outputMs, totalMs: ms, ...(state === 'done' ? {} : { outcome: state === 'failed' ? 'error' : 'aborted', code }) },
      });
    } catch (error) { this.onError(error); }
    Object.assign(entry, {
      state, ms, free: !counted && !about, about,
      ...(reason ? { reason } : {}), ...(cut ? { cut } : {}), ...(cost ? { cost } : {}),
      output: used.outputTokens, thinking: counted ? Math.min(counted.reasoningTokens ?? entry.thinking, used.outputTokens) : entry.thinking,
    });
    this.save();
  }

  /** Stop waiting for one model, or for all. The gateway may have charged what it wrote so far. */
  stop(id, model, state = 'stopped') {
    const { run } = this;
    if (!run || run.id !== id) return;
    for (const [i, entry] of run.entries.entries()) {
      if (entry.state !== 'running' || (model !== undefined && entry.model !== model)) continue;
      this.settle(run, entry, { state });
      this.stops[i].abort(new Error(state));
    }
  }

  /** Everything under way, a comparison that is still being prepared too. */
  stopAll(state) {
    if (this.starting) this.starting.cancelled = true;
    if (this.run) this.stop(this.run.id, undefined, state);
  }

  /** The plugin is being unloaded: what is under way ends here, counted and written down. */
  close() {
    this.closed = true;
    this.stopAll('interrupted');
  }

  /**
   * The comparison as the page shows it.
   * @param seen - how much of each text the page has already, for the run it names: only the rest is sent.
   */
  view({ id, seen } = {}) {
    const { run } = this;
    if (!run) return undefined;
    const from = (i) => (id === run.id && Number.isInteger(seen?.[i]) && seen[i] >= 0 && seen[i] <= run.entries[i].text.length ? seen[i] : 0);
    return {
      ...run, elapsed: this.since(run), running: this.running(), ...(this.unsaved ? { unsaved: true } : {}),
      entries: run.entries.map((entry, i) => ({ ...entry, from: from(i), text: entry.text.slice(from(i)) })),
    };
  }

  // ------------------------------------------------------------------ kept on this computer
  /** Written at once, not queued: on unload there is no later. */
  save() {
    const { run } = this;
    const own = `${String(run.startedAt).padStart(13, '0')}-${run.id}.json`;
    const file = path.join(this.dir, own);
    const temporary = `${file}.${this.pid}.tmp`;
    try {
      // Written before and gone now: the user cleared the comparisons, in another DSH. It is not put back.
      if (this.written === run.id && !fs.existsSync(file)) return;
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(temporary, JSON.stringify({ ...run, pid: this.pid }), { mode: 0o600 });
      fs.renameSync(temporary, file);
      this.written = run.id;
      this.unsaved = false;
      for (const name of this.names().filter((one) => one !== own).slice(KEPT - 1)) fs.rmSync(path.join(this.dir, name), { force: true });
    } catch (error) { this.unsaved = true; this.onError(error); }
  }

  /** The files, newest first; those dated in the future, by a clock that was ahead, after all others. Half-written ones left behind go. */
  names() {
    let all;
    try { all = fs.readdirSync(this.dir); } catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
    for (const name of all.filter((one) => HALF_WRITTEN.test(one))) {
      const file = path.join(this.dir, name);
      try { if (Date.now() - fs.statSync(file).mtimeMs > ABANDONED_MS) fs.rmSync(file, { force: true }); } catch { /* gone already, or not ours to delete */ }
    }
    const files = all.filter((name) => FILE.test(name)).sort().reverse();
    const ahead = (name) => Number(name.slice(0, 13)) > this.now() + AHEAD_MS;
    return [...files.filter((name) => !ahead(name)), ...files.filter(ahead)];
  }

  read(name) {
    let run;
    try { run = JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8')); } catch { return undefined; }
    if (!whole(run)) return undefined;
    const { pid, ...rest } = run;
    // One that was under way in a process that is gone: it was cut short there.
    const live = pid !== this.pid && this.alive(run);
    return { ...rest, entries: run.entries.map((entry) => (entry.state !== 'running' ? entry : live ? { ...entry, elsewhere: true } : { ...entry, state: 'interrupted', about: true })) };
  }

  alive({ pid, startedAt }) {
    if (!Number.isInteger(pid) || pid <= 0 || this.now() - startedAt > this.longestMs) return false;
    try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
  }

  /** The kept comparisons, newest first, without the one on screen. */
  history() {
    return this.names().slice(0, KEPT).map((name) => this.read(name)).filter((run) => run && run.id !== this.run?.id);
  }

  find(id) {
    if (!RUN_ID.test(id ?? '')) return undefined;
    if (this.run?.id === id) return this.run;
    const name = this.names().find((one) => one.endsWith(`-${id}.json`));
    return name && this.read(name);
  }

  /** Delete every comparison kept, the one on screen too. */
  clear() {
    if (this.starting || this.running()) throw refuse('BUSY', 'answers are being written');
    // Half-written ones of a process that stopped are among them.
    let names = [];
    try { names = fs.readdirSync(this.dir).filter((name) => FILE.test(name) || HALF_WRITTEN.test(name)); } catch (error) { if (error?.code !== 'ENOENT') throw refuse('CLEAR_FAILED', String(error?.code)); }
    try { for (const name of names) fs.rmSync(path.join(this.dir, name), { force: true }); } catch (error) { throw refuse('CLEAR_FAILED', String(error?.code)); }
    this.run = undefined;
  }
}

/**
 * The models chosen before the user chooses: up to three in everyday use (`everyday`, best known first), always with one a small
 * balance pays for. The gateway sets the whole cap aside before a call, so what counts is the high end.
 * @param models - `[{ id, high }]`, the priced models with the most one answer may cost.
 * @param balance - what the account has left, when known.
 */
export function preselect({ models, everyday, balance }) {
  const high = new Map(models.map((model) => [model.id, model.high]));
  const known = [...new Set(everyday)].filter((id) => high.has(id));
  const byCost = (ids) => [...ids].sort((a, b) => high.get(a) - high.get(b));
  const pool = known.length >= MIN_MODELS ? known : [...known, ...byCost([...high.keys()].filter((id) => !known.includes(id)))];
  const picked = pool.slice(0, MAX_MODELS);
  const cheap = byCost(pool)[0];
  if (cheap && !picked.includes(cheap)) picked[picked.length - 1] = cheap;
  // Not even that one: the cheapest there is.
  if (balance !== undefined && picked.length && !picked.some((id) => high.get(id) <= balance)) {
    const [least] = byCost(high.keys());
    if (!picked.includes(least)) picked[picked.length - 1] = least;
  }
  return picked;
}
