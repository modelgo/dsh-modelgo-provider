/**
 * The calls behind the plugin's settings page, and the route that shows saved
 * images. They are mounted on DSH's own `/api` channel, which admits only the
 * signed-in owner of this DSH; nothing here listens by itself. A key value is
 * never part of an answer.
 */
import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { CAPS, DEFAULT_CAP } from './answer-compare.js';
import { diagnose } from './diagnose.js';
import { SHAPES, shapeArgs } from './image-price.js';
import { GEMINI_IMAGE, IMAGE_FILE, deleteImage, mediaTypeOf, readImageRecord } from './images.js';
import { editPicker, heldBack, isDefaultPicker, isShown, normalizePicker, shownByDefault, standingStamp } from './picker.js';
import { newModels } from './new-models.js';
import { peakHint, windowsAt } from './peak.js';
import { withUtm } from './announcements.js';
import { discountFor, officialsOf } from './official.js';
import { HIDDEN_MAX_AGE_MS, catalogSource } from './pricing.js';
import { listStamp, recommend } from './recommend.js';
import { spendable } from './key-info.js';
import { consoleLinks } from './sites.js';
import { compare, valid } from './semver.js';
import { maskKey, redact } from './util.js';
import { voiceRoute } from './voice.js';

export const PREFIX = 'modelgo.';
/** How many of the website's offers the banner turns through. */
export const MAX_SHOWN = 5;
/** How long one save or removal of the key keeps the next waiting, at most. */
const KEY_STORE_MS = 10_000;
/** After topping up, an answer about the balance older than this is asked for again: about every half minute for one key, however many windows ask. */
const FRESH_MS = 28_000;

/** The currency most of a table's prices are in; a site prices in one. */
const currencyOf = (table) => {
  const counts = new Map();
  for (const price of Object.values(table.prices)) counts.set(price.currency, (counts.get(price.currency) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
};

/** The longest wait for DSH to pass on a switch that was just written. */
const SETTLE_MS = 1000;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const UPDATE_ID = /^[a-f0-9]{16}$/;

/**
 * DSH looks for a request it already has again right before queueing it since 0.2.2-rc.2. Before that it looks once,
 * then waits: two windows at the same moment could queue two messages (dsh-api-session-controller `prompt`).
 */
export const promptsOnce = (dsh) => valid(dsh) && compare(dsh, '0.2.2-rc.2') >= 0;

const refuse = (code, message) => Object.assign(new Error(message), { code });

/**
 * @param host - what index.js supplies: `site()`, `picker()`, `standing(site)` (which models are off by default, lib/picker.js; optional), `imageTool()`, `toolsAvailable()`,
 *   `findKey(site)`, `requireKey(site)`, `catalog`, `modelsFor(site, key)`, `settings()`,
 *   `settingsNs`, `versions()`, `range`, `imagesDir`, `pricing(site, options)`,
 *   `usage` ({ enabled(), summary(options; `sessionId` keeps one session's rows), clear(), file }), `peakHint` ({ enabled(), now() }),
 *   `pickerMarks` ({ enabled(), style() }: the logos and labels in the model picker, and the logos' stylesheet; optional),
 *   `official()` (vendors' own prices, lib/official.js; optional),
 *   `newModels` ({ enabled(), seen (lib/new-models.js SeenModels), now() }; optional),
 *   `recommendations()` (the models-by-use list, lib/recommend.js; optional),
 *   `firstChat({ signal })` (what a first conversation starts with, lib/first-chat.js; optional),
 *   `setFirst({ opened, signal })` (gives new conversations a model where nobody ever chose one; optional),
 *   `shortfall(where, text, { signal, fresh })` (what was left and what a refused call needed; optional),
 *   `reserve(id, items, table)` (what a usual first question sets aside with a model; optional),
 *   `keyInfo(site, key, { signal, maxAgeMs })` (what the key may still spend, lib/key-info.js; optional),
 *   `keyRev(site, key)` (which credential that is, saying nothing about it; optional, with `keyInfo`),
 *   `refusalOf(where, text)` (why ModelGo refused one of this plugin's calls, lib/refusal.js; optional),
 *   `usableCount(site, key, { signal })` (chat models the key may use, shown or not; optional),
 *   `catalogReading(site)` and `catalogRest(site, signal)` (whether the catalog is being read, and the end of that; optional),
 *   `updater` (lib/updates.js Updater; optional),
 *   `insight` ({ enabled(), summary(options), session(id, { signal }), texts(id, want, { signal }), lastSaid(ids, { signal }), team(id, { signal }), clear(), off(), obey() }, lib/insight-store.js; optional),
 *   `imageCompare` ({ enabled(), runs (lib/image-compare.js ImageRuns), quote(model, args) }; optional),
 *   `announcements(site)` (the website's offers in force now, lib/announcements.js; optional),
 *   `voice` (lib/voice.js Voice; optional),
 *   `answers` ({ enabled(), runs (lib/answer-compare.js AnswerRuns), offer(signal), carry({ run, entry, near }) }; optional),
 *   `vision` ({ config(), rival(), unsure(), eyeOf(items, model), obey(), kept(), said(sessionId), clear() }, lib/vision.js; optional).
 */
export function createPanel(host) {
  /** Words from the logs. Insight cleared or turned off while they were read (`{ cleared }`): none of them, and which of the two it was. */
  let keyTurns = 0;
  let storing;
  const insightAnswer = (read) => (!host.insight.enabled() ? { found: false, enabled: false } : read && !read.cleared && !read.unopened ? { found: true, ...read } : { found: false, ...read });
  const writable = () => host.settings()?.writable !== false && typeof host.settings()?.mutate === 'function';
  const write = async (ops) => {
    const settings = host.settings();
    if (typeof settings?.mutate !== 'function') throw refuse('READ_ONLY', 'this DSH has no settings service');
    await settings.mutate(host.settingsNs, ops);
  };

  /** A saved picture's record, with what drawing it again costs now while that is on. */
  const recordFor = async (name, again, waited) => {
    const record = await readImageRecord(host.imagesDir, name);
    if (record && again) await waited?.();
    const quote = record && again ? host.imageCompare.quote(record.model, { ...record.params, prompt: record.prompt }) : undefined;
    return record && { ...record, ...(quote ? { quote } : {}) };
  };

  // Saves go one at a time: each is worked out from what the one before stored.
  let saving = Promise.resolve();
  const inTurn = (task) => {
    const run = saving.then(task);
    saving = run.catch(() => {});
    return run;
  };

  /** What the page compares to know that the models on screen were listed by an older reading; `pending`, that another is on its way. */
  const marksOf = async (site) => {
    // Asked first: a read that ends in between is then announced once too often, never missed.
    const pending = host.catalogReading?.(site) === true;
    return { version: standingStamp(await host.standing?.(site)), pending };
  };

  const listed = async (signal) => {
    const site = host.site();
    const { items, prices, served } = await host.modelsFor(site, await host.requireKey(site), { signal });
    return { site, items, prices, served };
  };

  /**
   * The new-model reading: what the key can use (chat models, and image models
   * while the host has tools), checked against the catalog and the stored list.
   * Any read that fails ends it with `{ ready: false }`, before anything is written.
   */
  const freshNow = async (signal) => {
    const site = host.site();
    let state;
    try { state = await host.pricing(site, { signal }); } catch { return { ready: false }; }
    if (!state?.enabled || !state.table?.fresh) return { ready: false };
    let chat;
    let images = [];
    try {
      chat = (await listed(signal)).items.map(({ model }) => model.id);
      if (host.toolsAvailable?.()) {
        const read = await host.catalog.imageModels(site, await host.requireKey(site), { signal });
        // An image model whose protocols could not be read is left out of that list: a partial read, so nothing is said or stored.
        if (read.unread) return { ready: false };
        images = read.models.map((m) => m.id);
      }
    } catch { return { ready: false }; }
    const usable = [...chat, ...images];
    // A catalog that lists none of these models is not a reading (an empty answer, another site's catalog):
    // stored as a first run it would make every model new once the catalog is back.
    if (!usable.some((id) => Object.hasOwn(state.table.fresh, id))) return { ready: false };
    let seen;
    try { seen = await host.newModels.seen.read(); } catch { return { ready: false }; }
    const found = newModels({ seen, usable, fresh: state.table.fresh, now: host.newModels.now?.() ?? Date.now() });
    // The first reading stores everything not announced, so the next launch is known by the list alone.
    // The catalog lists a usable model (checked above), so this is a real reading: the list is made even when the baseline is empty.
    if (found.firstRun) { try { await host.newModels.seen.add(found.baseline, { create: true }); } catch { /* tried again next time */ } }
    return { ready: true, ...found, images: new Set(images), fresh: state.table.fresh };
  };

  return {
    /** Everything the model section draws. */
    async models(_payload, signal) {
      const picker = host.picker();
      const { site, items, prices, served } = await listed(signal);
      const standing = await host.standing?.(site);
      return {
        // Which list this is; the price answer names the one its scenes (`byUse`) were worked out from.
        stamp: listStamp(items.map(({ model }) => model), served),
        // Which models are off by default, as this list has them; the price answer says the same of its own moment (`marks`).
        marks: standingStamp(standing),
        currency: prices ? currencyOf(prices) : undefined,
        models: items.map(({ model, cut, offLeftOut }) => ({
          id: model.id,
          // What the picker says without a custom name: the config file's name, else the id.
          defaultName: model.name,
          name: picker.names[model.id] ?? '',
          shown: isShown(picker, model.id, standing),
          // Not shown in the model marketplace: `heldBack` while that alone keeps it off, `byDefault` what "Restore defaults" gives.
          ...(standing?.unlisted.has(model.id) ? { unlisted: true, heldBack: heldBack(picker, model.id, standing), byDefault: shownByDefault(model.id, standing) } : {}),
          text: model.input.includes('text'),
          image: model.input.includes('image'),
          contextWindow: model.contextWindow,
          // The user's own `maxTokens`, when less of it is sent: `{ asked, sent, why }` (lib/profiles.js).
          ...(cut ? { outputCut: cut } : {}),
          // Why an `off` in the user's own `reasoningLevels` is not offered: `never`, `unknown` or `alone`.
          ...(offLeftOut ? { offLeftOut } : {}),
          ...(prices?.prices[model.id] ? { price: prices.prices[model.id] } : {}),
        })),
        showNew: picker.showNew,
        untouched: isDefaultPicker(picker) && !standing?.earlier,
        pinned: site.models.length,
        writable: writable(),
        ...(host.peakHint ? { peakHint: host.peakHint.enabled() } : {}),
        ...(host.pickerMarks ? { pickerMarks: host.pickerMarks.enabled() } : {}),
      };
    },

    /**
     * New models for this key: `models` to count in the sidebar (empty while the
     * switch is off), and `recent`, every usable model to tag as new. Nothing to
     * say while the catalog, the model list or the stored list cannot be read.
     */
    async newModels(_payload, signal) {
      if (!host.newModels) return { available: false };
      const notice = host.newModels.enabled();
      const writable = host.settings()?.writable !== false && typeof host.settings()?.mutate === 'function';
      const found = await freshNow(signal);
      if (!found.ready) return { available: true, notice, writable, models: [], recent: [] };
      const row = (id) => ({ id, image: found.images.has(id), ...(found.fresh[id]?.releasedAt ? { releasedAt: found.fresh[id].releasedAt } : {}) });
      return { available: true, notice, writable, firstRun: found.firstRun, models: notice ? found.ids.map(row) : [], recent: found.recent.map(row) };
    },

    /** The Models tab was opened: the counted models join the stored list and are not counted again. */
    async dismissNew(payload, signal) {
      if (!host.newModels) return {};
      const ids = Array.isArray(payload?.ids) ? payload.ids.filter((id) => typeof id === 'string' && id) : [];
      if (!ids.length) throw refuse('BAD_REQUEST', 'ids must name the models closed');
      // With no list yet, the reading writes it first; else the list would hold these alone and every other model would look new.
      if (!(await host.newModels.seen.read())) {
        const found = await freshNow(signal);
        if (!found.ready) throw refuse('NOT_READY', 'the model list cannot be read right now');
      }
      await host.newModels.seen.add(ids);
      // The picker's "New" labels follow the same list.
      host.newModels.onSeen?.();
      return {};
    },

    /**
     * This plugin's own updates (lib/updates.js): the running version, a newer
     * one when there is, what the host lets the page do about it, and how the
     * last update went. Looks for a new version when the last look is out of date:
     * a day old, or due for a second look within the hour (lib/updates.js `look`).
     */
    async updates() {
      if (!host.updater) return { mode: 'none' };
      await host.updater.check().catch(() => undefined);
      return { ...(await host.updater.view()), writable: writable() };
    },

    /** "Check now": look for a new version whatever the day's check said. */
    async updateCheck() {
      if (!host.updater) return { mode: 'none' };
      await host.updater.check({ force: true });
      return { ...(await host.updater.view()), writable: writable() };
    },

    /**
     * The page is about to hand an update to the host. The host is asked again first, and only the
     * version it offers now may begin (`STALE` otherwise, for a button the page drew earlier); the
     * answer names the version and the registry to hand over. This one answer releases the update: it is
     * written down before it is given, and refused when it cannot be, or when the page has left.
     * The id is the page's own, so that it can take the update back without this answer (`updateCancel`).
     */
    async updateBegin(payload, signal) {
      const to = payload?.to;
      if (!host.updater || typeof to !== 'string' || !VERSION.test(to)) throw refuse('BAD_REQUEST', 'to must name a version');
      if (payload.id !== undefined && (typeof payload.id !== 'string' || !UPDATE_ID.test(payload.id))) throw refuse('BAD_REQUEST', 'id must name an update');
      // Only on a look that worked just now (`UNCHECKED` otherwise): never the offer or registry from before.
      const look = await host.updater.check({ force: true });
      return host.updater.begin(to, { auto: false, look, signal, ...(payload.id !== undefined ? { id: payload.id } : {}) });
    },

    /** The page gave the update up before it called the host: not under way, and not a failure. */
    async updateCancel(payload) {
      if (!host.updater || typeof payload?.id !== 'string' || !UPDATE_ID.test(payload.id)) throw refuse('BAD_REQUEST', 'id must name an update');
      if (!(await host.updater.cancel(payload.id))) throw refuse('UNSAVED', 'the update record could not be written');
      return {};
    },

    /**
     * The host's answer to the page's update: its stage, whether anything changed, and the restore; sent
     * to this copy or, after a live reload, to the next one. `UNSAVED` when it did not reach the disk: the page keeps it.
     */
    async updateFinish(payload) {
      const to = payload?.to;
      if (!host.updater || typeof to !== 'string' || !VERSION.test(to)) throw refuse('BAD_REQUEST', 'to must name a version');
      const word = (value, max = 40) => (typeof value === 'string' && /^[\w.-]+$/.test(value) ? value.slice(0, max) : undefined);
      const application = word(payload?.application) ?? 'failed';
      const code = word(payload?.code, 80);
      const step = word(payload?.step);
      const restore = word(payload?.restore);
      const kind = word(payload?.kind);
      // The update's id from updateBegin: an answer for any other update (a late one included) is dropped.
      const id = typeof payload?.id === 'string' && UPDATE_ID.test(payload.id) ? payload.id : undefined;
      const kept = await host.updater.finish(to, {
        ...(step ? { step } : {}),
        result: { application, ...(typeof payload?.changed === 'boolean' ? { changed: payload.changed } : {}), ...(code ? { error: { code } } : {}), ...(kind ? { packageResult: { kind } } : {}) },
        ...(restore ? { restore: { application: restore } } : payload?.restore !== undefined ? { restore: {} } : {}),
      }, { id });
      if (!kept) throw refuse('UNSAVED', 'the answer could not be written');
      return host.updater.view();
    },

    /** "Updated to vX", or a failure line, was closed. */
    async updateDismiss() {
      if (host.updater) await host.updater.dismissDone();
      return {};
    },

    /** The "Update automatically" switch. */
    async saveAutoUpdate(payload) {
      await write([{ op: 'set', path: ['autoUpdate', 'enabled'], value: payload?.enabled !== false }]);
      return {};
    },

    /** The setting that turns the sidebar count off (and back on). */
    async saveNewNotice(payload) {
      await write([{ op: 'set', path: ['newModelNotice', 'enabled'], value: payload?.enabled !== false }]);
      return {};
    },

    /** Whether the model picker has its logos and labels; the logos' stylesheet only for a page that has none (`style: true`). */
    async pickerMarks(payload) {
      if (!host.pickerMarks) return {};
      const enabled = host.pickerMarks.enabled();
      return { enabled, ...(enabled && payload?.style === true ? { style: host.pickerMarks.style() } : {}) };
    },

    /** The switch for the logos and labels in the model picker. */
    async savePickerMarks(payload) {
      if (typeof payload?.enabled !== 'boolean') throw refuse('BAD_REQUEST', 'enabled must be a boolean');
      if (!writable()) throw refuse('READ_ONLY', 'the model picker setting cannot be changed');
      await write([{ op: 'set', path: ['pickerMarks', 'enabled'], value: payload.enabled }]);
      return {};
    },

    /** Persistent preference. Muting a single peak period stays on the client. */
    async savePeakHint(payload) {
      if (typeof payload?.enabled !== 'boolean') throw refuse('BAD_REQUEST', 'enabled must be a boolean');
      if (!writable()) throw refuse('READ_ONLY', 'peak hints cannot be changed');
      await write([{ op: 'set', path: ['peakHint', 'enabled'], value: payload.enabled }]);
      return {};
    },

    /**
     * Store a change to which models are shown: `changes` (id → on or off), `names` (id → name) and `showNew`, each
     * only when the user changed it. `reset` forgets the stored choice first; alone, altogether. The page never sends
     * its whole list: that may be older than what is stored or in use now, and would change models nobody touched.
     */
    async saveModels(payload, signal) {
      const { changes, names, showNew, reset } = payload ?? {};
      const fields = (value, type) => value === undefined || (value !== null && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((v) => typeof v === type));
      if (payload?.shown !== undefined) throw refuse('BAD_REQUEST', 'this page is from an older version of the plugin; reload it');
      if (!fields(changes, 'boolean') || !fields(names, 'string') || (showNew !== undefined && typeof showNew !== 'boolean')) throw refuse('BAD_REQUEST', 'changes, names or showNew is malformed');
      const edited = changes !== undefined || names !== undefined || showNew !== undefined;
      if (!edited && reset !== true) throw refuse('BAD_REQUEST', 'nothing to change');
      return inTurn(async () => {
        const at = ['sites', host.site().id, 'picker'];
        if (!edited) { await write([{ op: 'unset', path: at }]); return {}; }
        const { site, items } = await listed(signal);
        const standing = await host.standing?.(site);
        const [previous, known] = reset === true ? [normalizePicker(), standing && { ...standing, earlier: false }] : [host.picker(), standing];
        await write([{ op: 'set', path: at, value: editPicker(previous, { changes, names, showNew }, items.map(({ model }) => model.id), known) }]);
        return {};
      });
    },

    /** How many chat models the stored key may use, shown or not: only none of them is a matter of the key's permissions. */
    async usable(_payload, signal) {
      const site = host.site();
      return { count: await host.usableCount(site, await host.requireKey(site), { signal }) };
    },

    /** Answers when the catalog reads on their way have ended, for a page whose price answer said `marks.pending`. */
    async catalogRest(_payload, signal) {
      await host.catalogRest?.(host.site(), signal);
      return {};
    },

    /** The image tool's switch and the models it could use. */
    async image(_payload, signal) {
      const { enabled, model } = host.imageTool();
      const base = { available: host.toolsAvailable(), enabled, model: model ?? '', dir: host.imagesDir };
      if (!base.available) return { ...base, models: [] };
      const site = host.site();
      try {
        const { models, unread } = await host.catalog.imageModels(site, await host.requireKey(site), { signal });
        // Who never chose keeps the default from before Gemini was listed: the first model of the other two protocols.
        const first = models.find((m) => m.protocol !== GEMINI_IMAGE) ?? models[0];
        return { ...base, models: models.map((m) => m.id), ...(first ? { defaultModel: first.id } : {}), unread };
      } catch (error) {
        // The switch must stay within reach: a tool that costs money can be turned off without the site.
        return { ...base, models: [], problem: { code: String(error?.code ?? 'FAILED'), message: redact(error?.message ?? error) } };
      }
    },

    /**
     * Saved pictures, newest first, twelve at a time, read on demand and offline: file names, and what is kept beside
     * each (`records`, lib/images.js readImageRecord), with the price of drawing it again (`quote`) while that is on
     * and the prices held are not due: the list waits for no price, `imageRecord` does.
     * A picture without a record has none here.
     */
    async imageHistory(payload) {
      let files;
      try {
        files = await readdir(host.imagesDir, { withFileTypes: true });
      } catch (error) {
        if (error.code === 'ENOENT') return { files: [], total: 0 };
        throw refuse('READ_FAILED', 'Could not list saved images');
      }
      const names = files.filter((file) => file.isFile() && IMAGE_FILE.test(file.name)).map((file) => file.name).sort().reverse();
      const start = Number.isSafeInteger(payload?.offset) && payload.offset > 0 ? payload.offset : 0;
      const shown = names.slice(start, start + 12);
      const again = host.imageCompare?.enabled() === true;
      const records = {};
      await Promise.all(shown.map(async (name) => { const record = await recordFor(name, again); if (record) records[name] = record; }));
      return { files: shown, total: names.length, records, again };
    },

    /** What is kept beside one saved picture, as `imageHistory` gives it. */
    async imageRecord(payload, signal) {
      const name = typeof payload?.name === 'string' ? payload.name : '';
      const again = host.imageCompare?.enabled() === true;
      const record = await recordFor(name, again, () => host.imageCompare.freshPrices(signal));
      return { again, ...(record ? { record } : {}) };
    },

    /** Delete one saved picture and what is kept beside it. */
    async deleteImage(payload) {
      const name = typeof payload?.name === 'string' ? payload.name : '';
      if (!IMAGE_FILE.test(name)) throw refuse('BAD_REQUEST', 'name must be a saved image');
      try { await deleteImage(host.imagesDir, name); } catch (error) { throw refuse('DELETE_FAILED', `could not delete it (${error?.code ?? 'FAILED'})`); }
      return {};
    },

    /** The comparison: its switch, what each image model costs per shape, and the run under way or last made. */
    async imageCompare(_payload, signal) {
      if (!host.imageCompare) return { available: false };
      const enabled = host.imageCompare.enabled();
      const base = { available: true, enabled, writable: writable(), run: host.imageCompare.runs.view() };
      if (!enabled) return base;
      const site = host.site();
      // The reading that is due is waited for: a price shown here is what the user decides by.
      const fresh = await host.imageCompare.freshPrices(signal);
      if (fresh === undefined) return { ...base, pricesOff: true, models: [] };
      const { models } = await host.catalog.imageModels(site, await host.requireKey(site), { signal });
      const quotes = (model) => Object.fromEntries(Object.keys(SHAPES).map((shape) => [shape, host.imageCompare.quote(model, shapeArgs(shape, model))]).filter(([, quote]) => quote));
      return { ...base, ...(fresh ? {} : { pricesUnread: true }), models: models.map(({ id }) => ({ id, quotes: quotes(id) })) };
    },

    async setImageCompare(payload) {
      if (!host.imageCompare) throw refuse('UNSUPPORTED', 'no image comparison here');
      if (typeof payload?.enabled !== 'boolean') throw refuse('BAD_REQUEST', 'enabled must be a boolean');
      await inTurn(() => write([{ op: 'set', path: ['imageCompare', 'enabled'], value: payload.enabled }]));
      return {};
    },

    /** Paid: one request per model. Asked for by a click on the page and by nothing else. */
    async imageRunStart(payload, signal) {
      if (!host.imageCompare?.enabled()) throw refuse('OFF', 'image comparison is off');
      const { id, prompt, models, shape, again: name, expect } = payload ?? {};
      if (name === undefined) return host.imageCompare.runs.start({ id, prompt, models, shape, expect }, signal);
      const again = await readImageRecord(host.imagesDir, String(name));
      if (!again) throw refuse('NO_RECORD', 'no prompt is kept with this image');
      return host.imageCompare.runs.start({ id, again, expect }, signal);
    },

    async imageRunState() { return { run: host.imageCompare?.runs.view() }; },

    async imageRunCancel(payload) { return { run: host.imageCompare?.runs.cancel(payload?.id) }; },

    async imageRunDismiss(payload) { host.imageCompare?.runs.dismiss(payload?.id); return {}; },

    async saveImage(payload) {
      const enabled = payload?.enabled === true;
      const model = typeof payload?.model === 'string' ? payload.model.trim() : '';
      if (enabled && !model) throw refuse('BAD_REQUEST', 'choose an image model first');
      await write([{ op: 'set', path: ['imageTool'], value: { enabled, ...(model ? { model } : {}) } }]);
      return {};
    },

    /**
     * The list prices the page and the conversation estimate with: the price of
     * every model served to this key, and which of them have none. Works
     * without a key too, for the models the catalog lists.
     */
    async pricing(payload, signal) {
      const site = host.site();
      let state;
      try {
        state = await host.pricing(site, { signal, force: payload?.refresh === true });
      } catch (error) {
        // No message: it carries the catalog's full address. The code, HTTP status and host are enough to tell what failed.
        return {
          enabled: true,
          problem: {
            code: String(error?.code ?? 'FAILED'),
            ...(Number.isInteger(error?.status) ? { status: error.status } : {}),
            ...(typeof error?.catalogUrl === 'string' ? { source: catalogSource(error.catalogUrl) } : {}),
          },
          marks: await marksOf(site),
        };
      }
      if (!state.enabled) return { enabled: false };
      const { table, url } = state;
      let served;
      let mine;
      let listFailed = false;
      try { mine = await listed(signal); served = mine.items.map(({ model }) => model.id); } catch (error) { listFailed = error?.code !== 'MISSING_CREDENTIAL'; }
      // Without a key, the catalog's own list: models it keeps hidden are priced only for those who are served them.
      const hidden = new Set(table.hidden ?? []);
      const ids = served ?? Object.keys(table.prices).filter((id) => !hidden.has(id));
      // `expired`: a hidden model whose price was read too long ago to use; not one the website does not have.
      const why = new Map([...(table.expired ?? []).map((id) => [id, 'expired']), ...table.unpriced.map((u) => [u.id, u.reason])]);
      const models = mine?.items.map(({ model }) => model);
      const byUse = mine ? recommend({ list: host.recommendations?.(), models, served: mine.served, table, now: Date.now() }) : undefined;
      // Struck-out prices (official, or the catalog's list price), for the models that have one, and the
      // discount at the usual (off-peak) price, as the website shows it. Whether a model is in its peak hours is
      // not said here: the answer stays on screen past the next edge, so the page works that out from `prices`.
      const list = host.official?.();
      const officialOf = officialsOf(table, list);
      const official = {};
      // Every catalog model, not only the served chat models: the Images tab shows picture models' discounts too.
      // Picture models are not estimated; their display price (`shown`) only finds their struck-out price and discount.
      for (const id of new Set([...ids, ...Object.keys(table.prices).filter((id) => !hidden.has(id)), ...Object.keys(table.shown ?? {})])) {
        const price = table.prices[id] ?? table.shown?.[id];
        if (price?.perCall !== undefined) {
          // Per image: one price against one, through the same discountFor as per million tokens.
          const was = price.original?.perCall;
          if (!was || list?.broken || list?.overstated?.has(id) || hidden.has(id)) continue;
          // A per-image price is never in the checked list (the check reads prices per million tokens): the list price.
          const confirmed = false;
          const discount = discountFor({ currency: price.currency, input: price.perCall, output: price.perCall }, { input: was, output: was }, { currency: price.currency });
          official[id] = { perCall: was, from: 'catalog', official: confirmed, ...(discount ? { discount: { ...discount, official: confirmed } } : {}) };
          continue;
        }
        const entry = officialOf(id, price);
        if (!entry) continue;
        // The discount says which price it is against: official (checked) or the catalog's list price.
        const discount = discountFor(price, entry, { currency: price?.currency });
        official[id] = { ...entry, ...(discount ? { discount: { ...discount, official: entry.official } } : {}) };
      }
      return {
        enabled: true,
        url,
        source: catalogSource(url),
        fetchedAt: table.fetchedAt,
        currency: currencyOf(table),
        prices: Object.fromEntries(ids.filter((id) => table.prices[id]).map((id) => [id, table.prices[id]])),
        // For estimates only: calls made earlier with a model this key is not served (another key, a model since withdrawn).
        // Without a key, not the models the catalog keeps hidden.
        others: Object.fromEntries(Object.entries(table.prices).filter(([id]) => !ids.includes(id) && (served !== undefined || !hidden.has(id)))),
        unpriced: ids.filter((id) => !table.prices[id]).map((id) => ({ id, reason: why.get(id) ?? 'unlisted' })),
        keyed: served !== undefined,
        // Models by use, checked against this very table; absent when there is nothing to show.
        // The page's "recommended" mark, filter and button go by this too, and by nothing else.
        ...(byUse ? { byUse, reserves: Object.fromEntries([...new Set(byUse.scenes.flatMap((scene) => scene.models.map((row) => row.id)))].map((id) => [id, host.reserve?.(id, mine.items, table)]).filter(([, reserve]) => reserve)) } : {}),
        ...(mine ? { stamp: listStamp(models, mine.served) } : {}),
        official: { currency: list?.currency ?? 'USD', ...(list?.since ? { since: list.since } : {}), models: official },
        // Prices of models the public catalog keeps hidden: when they were read, and until when the page may estimate with them.
        ...(table.hidden?.length && Number.isFinite(table.hiddenAt) ? { hidden: { ids: table.hidden, at: table.hiddenAt, expiresAt: table.hiddenAt + HIDDEN_MAX_AGE_MS } } : {}),
        // Display prices of models never estimated (picture models): per call, or per million tokens with a struck-out price.
        shown: table.shown ?? {},
        // Last, so nothing read meanwhile is missed.
        marks: await marksOf(site),
        ...(listFailed ? { listFailed: true } : {}),
      };
    },

    /**
     * The "ModelGo usage" page for `payload.range` (with `from`/`to` for a
     * custom range): totals, the split by model and session, timing, and the
     * latest calls. Off with cost estimates.
     */
    async usage(payload) {
      if (!host.usage?.enabled()) return { enabled: false, ...(host.usage?.called ? { called: await host.usage.called() } : {}) };
      const summary = await host.usage.summary({ range: payload?.range, from: payload?.from, to: payload?.to });
      // The currency the calls were priced in (lib/usage.js summarize), not a fixed one.
      return { enabled: true, file: host.usage.file, ...summary, currency: summary.currency ?? 'USD' };
    },

    /**
     * One session's calls, for the "ModelGo" tab at the top of that session:
     * every kept call with `payload.sessionId`, summed as the usage page does,
     * and `calls`, the same calls one by one with their estimate, which the tab
     * matches against the conversation's own events (each with `official`, its cost at a checked
     * official price, when it has one); `vsOfficial`, the session's saving against official prices,
     * summed as the usage page sums it for this session; `inputs`, where its input went (lib/usage.js inputsOf). `catalog` says whether
     * prices could be read. Off with cost estimates; no session id, nothing to show.
     */
    async sessionUsage(payload) {
      if (!host.usage?.enabled()) return { enabled: false };
      const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
      if (!sessionId) throw refuse('BAD_REQUEST', 'sessionId is required');
      const summary = await host.usage.summary({ range: 'all', sessionId });
      return { enabled: true, currency: summary.currency ?? 'USD', sessionId, total: summary.total, byModel: summary.byModel, shareBy: summary.shareBy, vsOfficial: summary.vsOfficial, timing: summary.timing, inputs: summary.inputs, recent: summary.recent, since: summary.since, calls: summary.calls ?? [], catalog: summary.catalog ?? 'ok', unwritten: summary.unwritten ?? 0 };
    },

    /**
     * Whether `payload.model` is in a peak window now, and which shown models
     * cost less at this moment. Off with cost estimates or the hint's switch.
     * `windows`: the peak windows the answer rests on, `on` or not, for the page to ask again when one opens or closes.
     */
    async peakHint(payload, signal) {
      if (!host.peakHint?.enabled()) return { enabled: false };
      const model = typeof payload?.model === 'string' ? payload.model : '';
      const site = host.site();
      const read = await host.pricing(site, { signal }).catch(() => undefined);
      const prices = read?.table?.prices;
      if (!model || !prices?.[model]) return { enabled: true, peak: false };
      // The models the picker shows; without a working key there are none to suggest.
      let candidates = [];
      try {
        const picker = host.picker();
        const { items } = await listed(signal);
        const standing = await host.standing?.(site);
        candidates = items.filter(({ model: m }) => isShown(picker, m.id, standing)).map(({ model: m }) => ({ id: m.id, name: picker.names[m.id] ?? m.name }));
      } catch { /* the hint still names the window */ }
      const now = host.peakHint.now?.() ?? Date.now();
      const hint = peakHint({ prices, model, candidates, now });
      // Off peak nothing is offered, so only the model's own windows matter.
      const windows = windowsAt([model, ...(hint.peak ? candidates.map(({ id }) => id) : [])].map((id) => prices[id]), now);
      return { enabled: true, ...hint, ...(windows.length ? { windows } : {}) };
    },

    /** Forget every recorded call. */
    async usageClear() {
      if (!host.usage) return { cleared: false };
      // A file that could not be deleted: said, with the error's code only (its message holds a path).
      try { await host.usage.clear(); } catch (error) { return { cleared: false, problem: { code: String(error?.code ?? 'FAILED') } }; }
      return { cleared: true };
    },

    /**
     * The Insight tab for `payload.range` (`from`/`to` for a custom one; `filter`, which sessions to list): every session on
     * this computer, whatever its provider (lib/insight-summary.js). Answers with what is read so far; `progress.running` says
     * more is being read behind it. `force` looks at the logs again at once; `poll`, the page only asks how far it is: a reading
     * that another DSH process has stopped by clearing is not started again then, and the answer says `cleared`.
     */
    async insight(payload) {
      if (!host.insight) return { available: false };
      if (!host.insight.enabled()) {
        // Switched off since it was last looked at: nothing kept stays. Off all along: another profile's files are left alone.
        await host.insight.obey();
        return { available: true, enabled: false, writable: writable() };
      }
      const { range, from, to, filter, force, poll } = payload ?? {};
      const named = typeof filter?.kind === 'string' && typeof filter.name === 'string' ? { kind: filter.kind, name: filter.name } : undefined;
      return { available: true, enabled: true, writable: writable(), ...await host.insight.summary({ range, from, to, filter: named, force: force === true, poll: poll === true }) };
    },

    /** One session's own figures and lists, read from its log for this answer and not stored; `found: false` when DSH does not have it. */
    async insightSession(payload, signal) {
      if (!host.insight?.enabled()) return { found: false, enabled: false };
      const id = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
      if (!id) throw refuse('BAD_REQUEST', 'sessionId is required');
      return insightAnswer(await host.insight.session(id, { signal }));
    },

    /**
     * Some of a session's own words, read from DSH's log for this answer and kept nowhere: `seqs`, messages by their place in
     * the log (`tool`: which tool of a request header), or `last` with `sessionIds`: each one's title and what the user last said.
     * `more`: the reading stopped before it was all found; `over`: there was more text than one answer holds.
     */
    async insightText(payload, signal) {
      if (!host.insight?.enabled()) return { found: false, enabled: false };
      const { sessionId, sessionIds, seqs, tool, last } = payload ?? {};
      if (last === true) {
        return insightAnswer(await host.insight.lastSaid((Array.isArray(sessionIds) ? sessionIds : []).filter((one) => typeof one === 'string' && one).slice(0, 24), { signal }));
      }
      if (typeof sessionId !== 'string' || !sessionId || !Array.isArray(seqs)) throw refuse('BAD_REQUEST', 'sessionId and seqs are required');
      return insightAnswer(await host.insight.texts(sessionId, { seqs, tool }, { signal }));
    },

    /** The agents that worked together on a session (whichever of them is asked for), each read from its own log for this answer. */
    async insightTeam(payload, signal) {
      if (!host.insight?.enabled()) return { found: false, enabled: false };
      const id = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
      if (!id) throw refuse('BAD_REQUEST', 'sessionId is required');
      return insightAnswer(await host.insight.team(id, { signal }));
    },

    /** Switch the Insight tab's reading on or off; off also deletes what was kept. */
    async setInsight(payload) {
      const enabled = payload?.enabled !== false;
      await inTurn(() => write([{ op: 'set', path: ['insight', 'enabled'], value: enabled }]));
      if (enabled) return { cleared: false };
      try { await host.insight?.off(); } catch (error) { return { cleared: false, problem: { code: String(error?.code ?? 'FAILED') } }; }
      return { cleared: true };
    },

    /** Delete what the Insight tab kept; the next look at the tab reads the logs again. */
    async insightClear() {
      if (!host.insight) return { cleared: false };
      try { await host.insight.clear(); } catch (error) { return { cleared: false, problem: { code: String(error?.code ?? 'FAILED') } }; }
      return { cleared: true };
    },

    /** Voice calls: whether they are on and possible here, what today's cost, and the call that is open. */
    async voiceInfo() {
      return host.voice ? { available: true, writable: writable(), ...host.voice.info() } : { available: false };
    },

    /** Switch voice calls on or off; off ends the call that is open. `quick`: whether they do small things on this computer at once; `bar`: whether the floating bar is shown. */
    async setVoice(payload) {
      if (!host.voice) throw refuse('UNSUPPORTED', 'no voice calls here');
      const set = ['enabled', 'quick', 'bar'].filter((name) => typeof payload?.[name] === 'boolean');
      if (!set.length) throw refuse('BAD_REQUEST', 'enabled, quick or bar is required');
      await inTurn(() => write(set.map((name) => ({ op: 'set', path: ['voice', name], value: payload[name] }))));
      if (payload.enabled === false) host.voice.close(); else void host.voice.showBar();
      return {};
    },

    /**
     * Pictures for models that cannot see: the switch, the models that can read for them (`models`) and those it is for
     * (`blind`), the one in use (`model`; `gone` when the chosen one is not to be had) and whether another plugin is in the way
     * (`rival`), or may be (`unsure`).
     */
    async vision(_payload, signal) {
      if (!host.vision) return { available: false };
      const { enabled, model, instead, perTurn } = host.vision.config();
      const base = { available: true, writable: writable(), enabled, instead, perTurn, preferred: host.vision.preferred, kept: await host.vision.kept() };
      let items;
      try { ({ items } = await listed(signal)); } catch (error) {
        // The switch stays within reach without the site: what costs money can always be turned off.
        return { ...base, model, models: [], blind: [], problem: String(error?.code ?? 'FAILED') };
      }
      const ids = (sees) => items.filter((item) => item.model.input.includes('image') === sees).map((item) => item.model.id);
      const used = host.vision.eyeOf(items, model);
      return { ...base, model: used ?? model, ...(used ? {} : { gone: true }), models: ids(true), blind: ids(false), rival: await host.vision.rival(), ...(host.vision.unsure() ? { unsure: true } : {}) };
    },

    /** Turn it on or off, or choose the model that looks. Only a model the user chose is written down: without one, the first good one the key can use looks. */
    async setVision(payload, signal) {
      if (!host.vision) throw refuse('UNSUPPORTED', 'no picture reading here');
      const { enabled, model, instead } = payload ?? {};
      const wrong = (value, type) => value !== undefined && typeof value !== type;
      if (wrong(enabled, 'boolean') || wrong(model, 'string') || wrong(instead, 'boolean') || [enabled, model, instead].every((value) => value === undefined)) throw refuse('BAD_REQUEST', 'enabled, model or instead is required');
      if (!writable()) throw refuse('READ_ONLY', 'the setting cannot be changed');
      if (model !== undefined || enabled) {
        const { items } = await listed(signal);
        if (!host.vision.eyeOf(items, model ?? host.vision.config().model)) throw refuse('NO_MODEL', 'this key cannot use that model for pictures');
      }
      // Choosing between two plugins holds until it is turned off.
      const set = { ...(enabled === undefined ? {} : { enabled }), ...(model === undefined ? {} : { model }), ...(enabled === false ? { instead: false } : instead === undefined ? {} : { instead }) };
      await inTurn(() => write(Object.entries(set).map(([name, value]) => ({ op: 'set', path: ['vision', name], value }))));
      await host.vision.obey();
      return {};
    },

    /** What was read for one session, for the lines under its replies. */
    async visionSaid(payload) {
      const id = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
      if (!id) throw refuse('BAD_REQUEST', 'sessionId is required');
      return { on: host.vision?.config().enabled === true, rows: host.vision ? await host.vision.said(id) : [] };
    },

    /** Forget every reading kept on this computer. */
    async visionClear() {
      if (!host.vision) return { cleared: false };
      try { await host.vision.clear(); } catch (error) { return { cleared: false, problem: { code: String(error?.code ?? 'FAILED') } }; }
      return { cleared: true };
    },

    async voiceSound(payload) {
      if (!host.voice) throw refuse('NO_CALL', 'no voice calls here');
      return host.voice.sound(payload ?? {});
    },

    async voiceAct(payload) {
      if (!host.voice) throw refuse('NO_CALL', 'no voice calls here');
      return host.voice.act(payload ?? {});
    },

    /** The answer comparison: whether it is on, and what the tab shows of what is under way. Nothing is asked of the site. */
    async answers() {
      if (!host.answers) return { available: false };
      const enabled = host.answers.enabled();
      let kept = 0;
      try { kept = host.answers.runs.names().length; } catch { /* the folder cannot be read: the history says so */ }
      return { available: true, enabled, writable: writable(), kept, ...(enabled ? { run: host.answers.runs.view() } : {}) };
    },

    async setAnswers(payload) {
      if (!host.answers) throw refuse('UNSUPPORTED', 'no answer comparison here');
      if (typeof payload?.enabled !== 'boolean') throw refuse('BAD_REQUEST', 'enabled must be a boolean');
      await inTurn(() => write([{ op: 'set', path: ['answerCompare', 'enabled'], value: payload.enabled }]));
      // Off: nothing goes on that the page no longer shows.
      if (!payload.enabled) host.answers.runs.stopAll();
      // DSH hands the plugin its new configuration a moment after it is written; the page may ask for the models at once.
      for (const end = Date.now() + SETTLE_MS; host.answers.enabled() !== payload.enabled && Date.now() < end;) await new Promise((done) => { setTimeout(done, 20); });
      return {};
    },

    /** The models to choose from with their prices, the ones chosen at first, and the caps on offer. */
    async answerModels(_payload, signal) {
      if (!host.answers?.enabled()) throw refuse('OFF', 'answer comparison is off');
      const base = { caps: CAPS, cap: DEFAULT_CAP };
      if (!host.usage.enabled()) return { ...base, pricesOff: true, models: [], picked: [] };
      return { ...base, ...await host.answers.offer(signal) };
    },

    /** Paid: one request per model. Asked for by a click on the page and by nothing else. */
    async answerStart(payload, signal) {
      if (!host.answers?.enabled()) throw refuse('OFF', 'answer comparison is off');
      const { id, question, models, cap, expect } = payload ?? {};
      return host.answers.runs.start({ id, question, models, cap, expect }, signal);
    },

    /** How far it is; only the text the page does not have yet (`seen`, by model). */
    async answerState(payload) { return { run: host.answers?.runs.view({ id: payload?.id, seen: payload?.seen }) }; },

    /** Stop one model, or all of them without one. */
    async answerStop(payload) {
      const { id, model } = payload ?? {};
      if (model !== undefined && typeof model !== 'string') throw refuse('BAD_REQUEST', 'model must be a string');
      host.answers?.runs.stop(id, model);
      return {};
    },

    /** The comparisons kept on this computer; also while the feature is off, so that they can still be deleted. */
    async answerHistory() { return { runs: host.answers?.runs.history() ?? [] }; },

    async answerClear() { host.answers?.runs.clear(); return {}; },

    /** A new conversation that holds the question and one answer (lib/answer-session.js); without `sessionId`, `reason` says why not. Costs nothing. */
    async answerContinue(payload) {
      const run = host.answers?.runs.find(payload?.id);
      const entry = run?.entries.find((one) => one.model === payload?.model);
      if (!entry?.text || entry.state === 'running') throw refuse('NO_ANSWER', 'there is no such answer');
      return host.answers.carry({ run, entry, near: typeof payload.near === 'string' ? payload.near : undefined });
    },

    /** Where the page's console links go, per place and language (lib/sites.js). */
    async links() {
      return consoleLinks(host.site());
    },

    /**
     * The website's offers and launches for the banner, at most {@link MAX_SHOWN}:
     * each item's text in both languages (checked on the Host, lib/announcements.js),
     * its link with the plugin's campaign tags, and its model only when this key
     * can use it and the public catalog lists it (a hidden model is no way in).
     * Nothing to read, or nothing read yet: no items; the banner keeps its own lines.
     */
    async announcements(_payload, signal) {
      const site = host.site();
      const read = await host.announcements?.(site).catch(() => undefined);
      // The page gone or the plugin unloading while that was read: nothing more is started.
      signal?.throwIfAborted();
      const items = (read?.items ?? []).slice(0, MAX_SHOWN);
      if (!items.length) return { items: [] };
      let usable = new Set();
      try {
        // Only models the gateway's own list gave: a configured model kept for chat while that list cannot be read is no way in.
        const got = await listed(signal);
        const served = new Set(got.served ?? []);
        usable = new Set(got.items.map(({ model }) => model.id).filter((id) => served.has(id)));
      } catch { /* the texts still show */ }
      signal?.throwIfAborted();
      const state = usable.size ? await host.pricing?.(site, { signal }).catch(() => undefined) : undefined;
      signal?.throwIfAborted();
      // Only what the public catalog lists: before it is read (or with prices off) no model is a way in,
      // and a model held only as a hidden price never is.
      const fresh = state?.table?.fresh ?? {};
      const hidden = new Set(state?.table?.hidden ?? []);
      const open = (id) => usable.has(id) && Object.hasOwn(fresh, id) && !hidden.has(id);
      return {
        items: items.map((item) => ({
          id: item.id,
          kind: item.kind,
          text: { zh: item.zh, en: item.en },
          ...(item.url ? { url: withUtm(item.url, item.id) } : {}),
          ...(item.model && open(item.model) ? { model: item.model } : {}),
        })),
      };
    },

    /**
     * What the page's "start" button opens a conversation with: `{ yours }`, the default model where it can be used, or
     * `{ model }`, a recommended one (`instead`: of the default that cannot); neither when there is none, `off` when ModelGo is switched off.
     */
    async firstChat(_payload, signal) { return (await host.firstChat?.({ signal })) ?? {}; },

    /** The page's word that a key was saved in it, that there is more to spend, or that DSH's chat page opened: new conversations get a model if nobody ever chose one (index.js `setFirst`). */
    async firstModel(payload, signal) { return (await host.setFirst?.({ opened: payload?.opened === true, signal })) ?? {}; },

    /**
     * The order of saving and removing the key, over every open page: the last one asked for is the one that holds.
     * `take` a turn when it is asked for; `store` before DSH is told, which waits for one under way and says whether to `go`
     * on (not when another turn was taken since); `done` after.
     */
    async keyTurn(payload) {
      const { step, turn } = payload ?? {};
      if (step === 'take') return { turn: keyTurns += 1 };
      if (step === 'done') { if (storing?.turn === turn) storing.end(); return {}; }
      while (storing) await storing.ended;
      if (turn !== keyTurns) return { go: false };
      const mine = Promise.withResolvers();
      // A page that went away in between holds nobody up for long.
      const timer = setTimeout(() => storing?.end(), KEY_STORE_MS);
      timer.unref?.();
      storing = { turn, ended: mine.promise, end: () => { clearTimeout(timer); storing = undefined; mine.resolve(); } };
      return { go: true };
    },

    /** The credential reference the site's key is read from (`apiKeyEnv`): where the page saves and removes it. A name, never a value. */
    async keyRef() { return { ref: host.site().apiKeyEnv }; },

    /**
     * What the top of the page says about the key in use: the key, masked. Its name, limits and
     * the balance are `balance`, asked apart so that the key shows without waiting for the site;
     * `rev` in both says which credential was read, so that the page never puts two keys' answers together.
     */
    async account() {
      const site = host.site();
      const key = await host.findKey(site);
      if (key.code === 'MISSING_CREDENTIAL') return { key: { set: false } };
      if (!key.value) return { key: { set: true, problem: key.code } };
      return { key: { set: true, masked: maskKey(key.value), source: key.source }, rev: host.keyRev?.(site, key.value) };
    },

    /**
     * The key's name, what it may still spend and, for a personal key, the balance (lib/key-info.js):
     * `state` is `ok`, `stale` or `hidden`, with why it is hidden left unsaid, as the page shows nothing then, except
     * `refused`: the key itself was not accepted. `topup` is where this gateway's balance is topped up, when that is known.
     * `left` is what can be spent now, where that is known for certain. `payload.fresh`: back from topping up, so an answer kept here does not do.
     */
    async balance(payload, signal) {
      if (!host.keyInfo) return { state: 'hidden' };
      const site = host.site();
      const key = await host.findKey(site);
      if (!key.value) return { state: 'hidden' };
      const links = consoleLinks(site);
      const answer = await host.keyInfo(site, key.value, { signal, ...(payload?.fresh === true ? { maxAgeMs: FRESH_MS } : {}) });
      const left = spendable(answer);
      return { ...answer, ...(left ? { left } : {}), topup: { zh: links.zh.topup, en: links.en.topup } };
    },

    /**
     * Whether a failure the page sees was ModelGo refusing one of this plugin's own calls for want of money
     * (lib/refusal.js `Refusals`): asked with the failure's text as it stands and where it happened. `by` is left out
     * when it was not noted. `retry`: whether this DSH takes the same request once, however it arrives.
     */
    async refusal(payload) {
      const by = host.refusalOf?.({ sessionId: payload?.sessionId, callId: payload?.callId }, payload?.text);
      return by ? { by, retry: promptsOnce(host.versions().dsh) } : {};
    },

    /**
     * The figures of such a refusal, asked apart as they take a moment: `{ rev, model, available, left, need, other }`, each only
     * where it is known; `enough` when what is left covers the call by now. `{ changed: true }` alone: another key or site is
     * in use since. `payload.fresh`: about to be acted on, so the models are read again.
     */
    async shortfall(payload, signal) {
      return (await host.shortfall?.({ sessionId: payload?.sessionId, callId: payload?.callId }, payload?.text, { signal, fresh: payload?.fresh === true })) ?? {};
    },

    async diagnose(_payload, signal) {
      const site = host.site();
      return diagnose({
        site, key: await host.findKey(site), catalog: host.catalog, picker: host.picker(), standing: await host.standing?.(site), signal,
        imageTool: { available: host.toolsAvailable(), ...host.imageTool() }, versions: host.versions(), range: host.range,
      });
    },
  };
}

/** The rules of every call the page makes. @returns the envelope, or the answer to a request that breaks them. */
async function readCall(request, method) {
  // A JSON content type cannot be sent cross-site without a preflight.
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return { problem: new Response('expected JSON', { status: 415 }) };
  let envelope;
  try { envelope = await request.json(); } catch { return { problem: new Response('expected JSON', { status: 400 }) }; }
  if (envelope?.type !== 'client-request' || typeof envelope.rpcId !== 'string' || envelope.method !== method) return { problem: new Response('invalid envelope', { status: 400 }) };
  return { envelope };
}

/** One call as an exact route, in the envelope `ctx.connection.rpc.call()` speaks in the browser. */
function callRoute(name, handle, lifetime) {
  const method = `${PREFIX}${name}`;
  return {
    path: `/api/${method}`,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const { problem, envelope } = await readCall(request, method);
      if (problem) return problem;
      let result;
      try {
        // The page leaving, or the plugin being unloaded, stops what the call is waiting for.
        const signal = lifetime ? AbortSignal.any([request.signal, lifetime].filter(Boolean)) : request.signal;
        result = { ok: true, value: await handle(envelope.payload, signal) };
      } catch (error) {
        result = { ok: false, error: { code: `modelgo/${error?.code ?? 'FAILED'}`, message: redact(error?.message ?? error), details: {} } };
      }
      return Response.json({ type: 'server-response', rpcId: envelope.rpcId, result });
    },
  };
}

/** A saved image by its file name. Only names this plugin produces, only from its own folder. */
function imageRoute(dir) {
  return {
    path: `/api/${PREFIX}file`,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch(request) {
      const name = new URL(request.url).searchParams.get('name') ?? '';
      const headers = { 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' };
      if (!IMAGE_FILE.test(name)) return new Response('not found', { status: 404, headers });
      try {
        const file = await open(path.join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        // Asked for each time it is shown, as it may have been deleted. A name stands for one picture for good.
        const kept = { ...headers, 'cache-control': 'private, no-cache', etag: `"${name}"` };
        let data;
        try {
          if (!(await file.stat()).isFile()) return new Response('not found', { status: 404, headers });
          if (request.headers.get('if-none-match') === kept.etag) return new Response(null, { status: 304, headers: kept });
          data = await file.readFile();
        } finally {
          await file.close();
        }
        return new Response(data, { headers: { ...kept, 'content-type': mediaTypeOf(name) } });
      } catch {
        return new Response('not found', { status: 404, headers });
      }
    },
  };
}

/**
 * The page's routes.
 * @param lifetime - an AbortSignal aborted when the plugin is unloaded: calls in flight then stop their reads.
 * @param voice - voice calls (lib/voice.js), whose sound and state come in one answer that stays open.
 */
export function panelRoutes(panel, imagesDir, lifetime, voice) {
  return [
    ...Object.entries(panel).map(([name, handle]) => callRoute(name, handle, lifetime)), imageRoute(imagesDir),
    ...(voice ? [voiceRoute(voice, { prefix: PREFIX, lifetime, check: readCall })] : []),
  ];
}
