/**
 * One prompt drawn by two or three models at once, or one saved picture drawn
 * again: started by a click on the plugin's page and by nothing else. There is
 * no tool for it, so a conversation's model cannot start one.
 *
 * Each model gets one request. One that fails leaves the others alone, and none
 * is ever sent again by itself, as it may have been charged. The work goes on
 * while no page is open; the finished pictures are in the history either way.
 *
 * Beside the pictures only a note of the last run is written down (which models,
 * how far; no prompt), so that a page opened after DSH stopped in the middle can
 * say that those calls may have been charged.
 */
import fs from 'node:fs';
import path from 'node:path';
import { shapeArgs, SHAPES } from './image-price.js';

export const MIN_MODELS = 2;
export const MAX_MODELS = 3;
export const MAX_PROMPT = 4000;
const RUN_ID = /^[a-f0-9]{16}$/;
/** No request outlives this (lib/images.js); a note of a longer one is of a process that is gone. */
const STALE_MS = 15 * 60 * 1000;
/** How long DSH is kept from stopping for the calls it cut short to be counted. They end at once, as a rule. */
const CLOSE_MS = 2000;

const refuse = (code, message, details) => Object.assign(new Error(message), { code, ...details });

/**
 * Why a picture was not made, as a word the page has a sentence for, and whether the call may have been charged.
 * Never the error's own text.
 */
export function reasonOf(error) {
  const status = error?.status;
  if (error?.unsent) return { reason: error.unsent, charged: false };
  if (error?.refusal) return { reason: error.refusal, charged: false };
  // The service may have drawn it before refusing it, and may charge that (ModelGo's page on errors).
  if (error?.moderated) return { reason: 'content', charged: true };
  if (status === 402) return { reason: 'funds', charged: false };
  if (status === 401) return { reason: 'key', charged: false };
  if (status === 403) return { reason: 'forbidden', charged: false };
  if (status === 404) return { reason: 'gone', charged: false };
  if (status === 429) return { reason: 'busy', charged: false };
  if (error?.code === 'NO_IMAGE') return { reason: 'empty', charged: true };
  if (error?.code === 'NOT_SAVED') return { reason: 'disk', charged: true };
  if (error?.code === 'TIMEOUT' || error?.code === 'UNREACHABLE' || status === 408 || status === 504) return { reason: 'lost', charged: true };
  // Only a site that names the parameters says that it is them.
  if (error?.details?.length) return { reason: 'params', charged: false };
  if (status >= 400 && status < 500) return { reason: 'refused', charged: false };
  return { reason: 'failed', charged: true };
}

/** Two ranges the page would show alike. */
const same = (a, b) => a && b && a.currency === b.currency && ['low', 'high'].every((end) => Number.isFinite(a[end]) && Math.abs(a[end] - b[end]) < 1e-9);

/** Sum of ranges in one currency, or undefined when one is missing or in another. */
export function sumQuotes(quotes) {
  if (!quotes.length || quotes.some((quote) => !quote || quote.currency !== quotes[0].currency)) return undefined;
  return quotes.reduce((sum, { low, high }) => ({ ...sum, low: sum.low + low, high: sum.high + high }), { currency: quotes[0].currency, low: 0, high: 0 });
}

export class ImageRuns {
  /**
   * @param options.draw - `({ model, args, source, signal }) => { file, width, height, cost }`: one paid request, recorded by the host.
   * @param options.quote - `(model, args) => { currency, low, high } | undefined`, at this moment's prices; undefined when they cannot be relied on.
   *   The host waits for prices that are due in `models`.
   * @param options.models - `(signal) => ids` the key may use for images now.
   * @param options.enabled - whether the comparison is switched on now.
   * @param options.file - where the note of the last run is kept.
   */
  constructor({ draw, quote, models, enabled = () => true, file, onError = () => {}, now = Date.now, pid = process.pid }) {
    Object.assign(this, { draw, quote, models, enabled, file, onError, now, pid });
    this.run = undefined;
    this.starting = undefined;
    this.work = Promise.resolve();
  }

  running() { return Boolean(this.run?.entries.some((entry) => entry.state === 'running')); }

  /**
   * Start a run. The page sends the range its button showed: when the prices have moved since, nothing is sent
   * (`PRICE_CHANGED`) and the page shows the new one for another click.
   * @param request - `{ id, prompt, models, shape }`, or `{ id, again }` with a saved picture's record; and `expect`.
   */
  async start({ id, prompt, models, shape, again, expect }, signal) {
    if (typeof id !== 'string' || !RUN_ID.test(id)) throw refuse('BAD_REQUEST', 'id must name a run');
    // The same click arriving twice is one run.
    if (this.run?.id === id) return this.view();
    if (this.starting?.id === id) return this.starting.done;
    if (this.starting || this.running()) throw refuse('BUSY', 'pictures are being made already');
    const wanted = again
      ? [{ model: again.model, args: { ...again.params, prompt: again.prompt } }]
      : this.plan({ prompt, models, shape });
    const done = (async () => {
      const offered = await this.models(signal);
      // Nothing is waited for from here to the start of the run.
      signal?.throwIfAborted();
      if (!this.enabled()) throw refuse('OFF', 'image comparison is off');
      const gone = wanted.find(({ model }) => !offered.includes(model));
      if (gone) throw refuse('MODEL_GONE', `${gone.model} is not offered`);
      const quotes = wanted.map(({ model, args }) => this.quote(model, args));
      const total = sumQuotes(quotes);
      if (!total) throw refuse('NO_PRICE', 'the price is not known');
      if (!same(total, expect)) throw refuse('PRICE_CHANGED', 'the price has changed');
      this.run = {
        id, source: again ? 'again' : 'compare', prompt: wanted[0].args.prompt, ...(again ? {} : { shape }), startedAt: this.now(), total,
        entries: wanted.map(({ model }, i) => ({ model, state: 'running', quote: quotes[i] })),
        stop: new AbortController(),
      };
      this.note();
      const { run } = this;
      this.work = Promise.all(wanted.map(({ model, args }, i) => this.one(run, run.entries[i], { model, args })));
      return this.view();
    })();
    this.starting = { id, done };
    try { return await done; } finally { this.starting = undefined; }
  }

  plan({ prompt, models, shape }) {
    const text = typeof prompt === 'string' ? prompt.trim() : '';
    if (!text || text.length > MAX_PROMPT) throw refuse('BAD_REQUEST', `prompt must have 1 to ${MAX_PROMPT} characters`);
    if (!Object.hasOwn(SHAPES, shape ?? '')) throw refuse('BAD_REQUEST', 'shape is not one offered');
    if (!Array.isArray(models) || new Set(models).size !== models.length || models.length < MIN_MODELS || models.length > MAX_MODELS || models.some((model) => typeof model !== 'string' || !model)) {
      throw refuse('BAD_REQUEST', `choose ${MIN_MODELS} to ${MAX_MODELS} different models`);
    }
    return models.map((model) => ({ model, args: { prompt: text, ...shapeArgs(shape, model) } }));
  }

  async one(run, entry, { model, args }) {
    const began = this.now();
    let end;
    try {
      const made = await this.draw({ model, args, source: run.source, signal: run.stop.signal });
      end = { state: 'done', ...made };
    } catch (error) {
      // Stopped by the user, or by DSH unloading the plugin: either way the request had been sent.
      if (run.stop.signal.aborted) end = { state: run.stopped ?? 'cancelled', charged: true };
      else end = { state: 'failed', ...reasonOf(error) };
    }
    // What was stopped is already told; an answer that still made it is told after all.
    if (entry.state !== 'running' && end.state !== 'done') return;
    Object.assign(entry, { charged: undefined }, end, { ms: this.now() - began });
    this.note();
  }

  /** Stop waiting for what is still being made. The gateway may finish and charge it all the same. */
  cancel(id) {
    if (this.run && this.run.id === id && this.running()) this.stop('cancelled');
    return this.view();
  }

  stop(state) {
    const { run } = this;
    run.stopped = state;
    run.stop.abort(new Error(state));
    for (const entry of run.entries) if (entry.state === 'running') Object.assign(entry, { state, charged: true, ms: this.now() - run.startedAt });
    this.note();
  }

  /**
   * The plugin is being unloaded: what is under way ends here, and the note says so.
   * @returns settled once the calls cut short, or cancelled just before, have been counted; after `limitMs` at the latest.
   */
  async close(limitMs = CLOSE_MS) {
    if (this.running()) this.stop('interrupted');
    let timer;
    const limit = new Promise((done) => { timer = setTimeout(done, limitMs); });
    try { await Promise.race([this.work, limit]); } finally { clearTimeout(timer); }
  }

  /** The run as the page shows it: this process's, else the note of the last one if it was cut short; undefined without any. */
  view() {
    const { run } = this;
    if (run) {
      const { id, source, prompt, shape, startedAt, total, entries } = run;
      return { id, source, prompt, ...(shape ? { shape } : {}), total, elapsed: this.now() - startedAt, running: this.running(), entries: entries.map((entry) => ({ ...entry })) };
    }
    return this.left();
  }

  /** A run of another process: only worth telling when it ended in the middle. */
  left() {
    let noted;
    try { noted = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return undefined; }
    if (!noted || typeof noted !== 'object' || typeof noted.id !== 'string' || !Array.isArray(noted.entries)) return undefined;
    const entries = noted.entries.filter((entry) => typeof entry?.model === 'string' && typeof entry.state === 'string').map(({ model, state }) => ({ model, state }));
    if (!entries.some(({ state }) => state === 'running' || state === 'interrupted')) return undefined;
    // Still at it in another DSH window's process: not ours to tell about.
    if (entries.some(({ state }) => state === 'running') && noted.pid !== this.pid && this.alive(noted)) return undefined;
    return { id: noted.id, running: false, left: true, entries: entries.map(({ model, state }) => ({ model, state: state === 'running' ? 'interrupted' : state, ...(state === 'running' || state === 'interrupted' ? { charged: true } : {}) })) };
  }

  alive({ pid, startedAt }) {
    if (!Number.isInteger(pid) || pid <= 0 || !(this.now() - startedAt < STALE_MS)) return false;
    try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
  }

  /** The user has read what is on screen: nothing of it stays, here or on disk. */
  dismiss(id) {
    if (this.running()) return;
    if (this.run && this.run.id !== id) return;
    this.run = undefined;
    try { fs.unlinkSync(this.file); } catch (error) { if (error?.code !== 'ENOENT') this.onError(error); }
  }

  /** Written at once, not queued: on unload there is no later. */
  note() {
    const { id, startedAt, entries } = this.run;
    const temporary = `${this.file}.${this.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temporary, JSON.stringify({ id, pid: this.pid, startedAt, entries: entries.map(({ model, state }) => ({ model, state })) }), { mode: 0o600 });
      fs.renameSync(temporary, this.file);
    } catch (error) { this.onError(error); }
  }
}
