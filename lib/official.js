/**
 * Vendors' own list prices, and how ModelGo's price compares with them.
 *
 * The list is `data/official-prices.json`, produced outside this plugin:
 *
 *   { "updated": "2026-12-21", "currency": "USD",
 *     "models": { "<ModelGo model_id>": { "input": 0.28, "output": 1.1, "cache_read": 0.028,
 *       "vendor": "DeepSeek", "vendor_model": "…", "source": "<url>" } } }
 *
 * `catalog_verified` holds, per model, the catalog list price a vendor
 * listing confirmed, as it was when checked: `{ currency, input, output,
 * cache_read? }` (a cache-read price only when the vendor lists one and it
 * agreed too). Models priced in CNY (GLM, Kimi, MiniMax, StepFun, Qwen) are kept
 * there in CNY, as read on the vendor's own mainland-China price page, with
 * `vendor`, `source`, `checked_on` and, for figures that page does not give,
 * `unconfirmed` (`["cache_read"]`): those are kept for a person to confirm one
 * day and never used as official ({@link confirmedOf}). `updated` is the day the
 * USD prices were checked; it says nothing of an entry in CNY.
 * `catalog_overstated`, kept by hand, names the models whose
 * struck-out price is above every vendor listing (scripts/official-prices.mjs).
 * Prices are per million tokens. {@link officialFor} picks the price a model's
 * discount is measured against: the list's entry first; else the catalog's
 * struck-out pre-promotion price, when it is above the billed one and not
 * overstated. Only the list's entries, and struck-out prices that are still
 * the price that was checked (same currency, each figure within
 * {@link CHECK_TOLERANCE}; or a CNY price at the catalog's own exchange rate,
 * below), are `official` ("官方价"); any other struck-out
 * price is the list price ("标价"), and the page says so. Money saved against
 * official prices counts official ones only, at the figures checked and on the
 * dimensions checked ({@link officialOnly}). Nothing here is guessed.
 *
 * A price checked in the catalog's currency is shown, compared and counted at
 * the figures checked, never at the catalog's own: the catalog's struck-out
 * price only tells whether it is still that price. So the struck-out price, the
 * discount and the money saved are one set of figures, even while the catalog's
 * drifts within the tolerance.
 *
 * A price checked in CNY has no USD figure of its own. The catalog's struck-out
 * price is that CNY price at a fixed rate the site changes from time to time
 * (6.7 until 2026-12-25, 6.6 the day after), so the rate is read back from the
 * catalog, vendor by vendor ({@link catalogRates}), and the catalog's USD figures, the ones the
 * website shows, are used. A model whose CNY price at that rate is not the
 * struck-out one has changed price: list price. The rate belongs to a whole
 * catalog, not to one model, so every caller asks through {@link officialsOf}.
 *
 * Whether a call is compared, and at what official cost, is decided when the
 * call is made ({@link officialAtCall}) and kept with it (lib/usage.js): what
 * the catalog says later never moves a recorded call in or out.
 *
 * The discount is ModelGo's actual price (promotion included, a peak window
 * billed as base × rate) over the vendor's, taken on input and output and the
 * higher of the two kept, so the figure shown holds for both. It is shown as
 * tenths ("2.7 折"), rounded up, so it never claims more than the prices give.
 */
import { readFileSync } from 'node:fs';
import { atBaseBand, ratesFor } from './pricing.js';

/**
 * Relative difference within which the catalog's struck-out price is still the
 * price that was checked, when both are in the same currency. Prices checked in
 * CNY against a USD catalog go by {@link CNY_RATE} instead. The same tolerance
 * as the check itself (scripts/official-prices-lib.mjs SAME_TOLERANCE).
 */
export const CHECK_TOLERANCE = 0.02;
/**
 * The exchange rate a catalog converts CNY prices at, read back from it (CNY per USD).
 *
 * `tolerance`: how far apart two rates may be and still be one. The catalog
 * keeps four decimals, so a figure is off by up to 0.00005: 0.04% of the
 * smallest input price compared today ($0.1212), 0.25% of one at $0.02, twice
 * that between two such figures. 0.5% leaves room for that, and is a third of
 * the smallest change it has to notice: the rate moving by 0.1 (1.5%), or a
 * vendor's price by its smallest usual step (CNY 6.5 to 6.6).
 * `min`/`max`: a rate outside is a mistake somewhere, not a rate (USD/CNY
 * stayed between 6.0 and 7.4 from 2010 to 2025).
 * `vendors`: how many vendors have to give the same rate. One alone, however
 * many models it has, cannot be told from a vendor that moved all its prices by
 * the same factor.
 */
export const CNY_RATE = Object.freeze({ tolerance: 0.005, min: 6, max: 7.5, vendors: 2 });
/** Half a unit of the catalog's last decimal: what rounding alone may move a figure by. */
const CATALOG_STEP = 0.00005;
const oneRate = (a, b, tolerance = CNY_RATE.tolerance) => Math.abs(a - b) <= tolerance * Math.min(a, b);

const near = (a, b) => a !== undefined && b !== undefined && (a === b || Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b)) <= CHECK_TOLERANCE);

// DeepSeek's own USD schedule is independent of the ModelGo catalog's windows.
// https://api-docs.deepseek.com/quick_start/pricing/ (checked 2026-12-25).
// Public holidays in Beijing, inclusive MMDD ranges. Even a make-up weekend stays off-peak.
// https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html
// https://www.forestry.gov.cn/lyj/1/szxx/20261105/695102.html
const CN_HOLIDAYS = {
  2026: [[101, 103], [215, 223], [404, 406], [501, 505], [619, 621], [925, 927], [1001, 1007]],
  2027: [[101, 103], [205, 213], [403, 405], [501, 505], [609, 609], [915, 915], [1001, 1007]],
};
/** The years whose holidays are known; scripts/official-prices.mjs reminds of the next. */
export const HOLIDAY_YEARS = Object.freeze(Object.keys(CN_HOLIDAYS).map(Number));
const DEEPSEEK_RULE = 'deepseek-cn-v1';
function vendorMultiplier(official, time) {
  if (!official.peakRule) return 1;
  if (official.peakRule !== DEEPSEEK_RULE || !Number.isFinite(time)) return undefined;
  // Both windows fall on the same UTC and Beijing date: 01–04 and 06–10 UTC.
  const date = new Date(time);
  const hour = date.getUTCHours();
  if (!Number.isFinite(hour)) return undefined;
  if (hour < 1 || (hour >= 4 && hour < 6) || hour >= 10 || [0, 6].includes(date.getUTCDay())) return 1;
  const holidays = CN_HOLIDAYS[date.getUTCFullYear()];
  if (!holidays) return undefined; // Never assume a peak price without a holiday calendar.
  const day = (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
  return holidays.some(([from, to]) => from <= day && day <= to) ? 1 : 2;
}

/** The vendor's price at `time` turns on a holiday calendar that is not known: peak hours of a weekday in a year outside {@link HOLIDAY_YEARS}. */
export const lacksCalendar = (official, time) => official?.peakRule === DEEPSEEK_RULE && Number.isFinite(time) && vendorMultiplier(official, time) === undefined;

const num = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined);
const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** The prices an entry may name as not found on the vendor's own page (`unconfirmed`). */
const PRICE_FIELDS = ['input', 'output', 'cache_read'];

/**
 * What of a checked entry may be used as the vendor's price: nothing when its
 * input or output price is not from the vendor (`unconfirmed`), and no cache
 * read when that one is not, as if the vendor listed none.
 */
export function confirmedOf(seen) {
  if (!seen?.unconfirmed) return seen;
  if (seen.unconfirmed.some((field) => field !== 'cache_read')) return undefined;
  const { cacheRead: _, ...rest } = seen;
  return rest;
}

/**
 * The list, validated: entries without a positive input and output price are dropped.
 * @returns `{ updated, since?, currency, models, verified, overstated }`: `verified` a Map of id → `{ currency, input, output, cacheRead?, vendor?, checkedOn?, unconfirmed? }`
 *   (the checked price), `overstated` a Set of ids; all empty for anything unreadable.
 *   `since` is the earliest day any price used as official was checked on: each was checked then or later.
 *   Left out when one of them has no day.
 */
export function parseOfficial(body) {
  const currency = text(body?.currency)?.toUpperCase() ?? 'USD';
  const models = {};
  const entries = body && typeof body.models === 'object' && body.models ? Object.entries(body.models) : [];
  for (const [id, entry] of entries) {
    const input = num(entry?.input);
    const output = num(entry?.output);
    if (!id || !input || !output) continue;
    const cacheRead = num(entry.cache_read);
    const cacheWrite = num(entry.cache_write);
    models[id] = {
      input,
      output,
      ...(cacheRead === undefined ? {} : { cacheRead }),
      ...(cacheWrite === undefined ? {} : { cacheWrite }),
      ...(entry.peak_rule !== undefined ? { peakRule: entry.peak_rule } : {}),
      ...(text(entry.checked_on) ? { checkedOn: text(entry.checked_on) } : {}),
      ...(text(entry.vendor) ? { vendor: text(entry.vendor) } : {}),
      ...(text(entry.vendor_model) ? { vendorModel: text(entry.vendor_model) } : {}),
      ...(/^https?:\/\//i.test(text(entry.source) ?? '') ? { source: text(entry.source) } : {}),
    };
  }
  const ids = (value) => new Set((Array.isArray(value) ? value : []).filter((id) => typeof id === 'string' && id));
  // The checked prices; an old list of names (no prices) checks nothing.
  const verified = new Map();
  const checked = body?.catalog_verified;
  if (checked && typeof checked === 'object' && !Array.isArray(checked)) {
    for (const [id, entry] of Object.entries(checked)) {
      const input = num(entry?.input);
      const output = num(entry?.output);
      if (!id || !input || !output) continue;
      const cacheRead = num(entry.cache_read);
      const unconfirmed = Array.isArray(entry.unconfirmed) ? entry.unconfirmed.filter((field) => PRICE_FIELDS.includes(field)) : [];
      verified.set(id, {
        currency: text(entry.currency)?.toUpperCase() ?? currency, input, output, ...(cacheRead === undefined ? {} : { cacheRead }),
        ...(text(entry.vendor) ? { vendor: text(entry.vendor) } : {}),
        ...(text(entry.checked_on) ? { checkedOn: text(entry.checked_on) } : {}),
        ...(unconfirmed.length ? { unconfirmed } : {}),
      });
    }
  }
  const overstated = ids(body?.catalog_overstated);
  const updated = text(body?.updated);
  const days = [
    ...Object.values(models).map((entry) => entry.checkedOn ?? updated),
    ...[...verified.values()].filter(confirmedOf).map((entry) => entry.checkedOn ?? (entry.currency === 'CNY' ? undefined : updated)),
  ];
  const since = days.length && days.every((day) => /^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) ? days.sort()[0] : undefined;
  return { ...(updated ? { updated } : {}), ...(since ? { since } : {}), currency, models, verified, overstated };
}

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isPrice = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isText = (value) => typeof value === 'string' && value.trim() !== '';

/**
 * Every field the file gives with a type other than its own, as `<field>: <why>`
 * ([] when there is none). A field left out is fine; one given wrong is not
 * guessed around: {@link loadOfficial} then reads the whole file as broken, and
 * scripts/official-prices.mjs will not write over it.
 */
export function listProblems(body) {
  if (!isObject(body)) return ['the file: not an object'];
  const problems = [];
  const given = (name) => Object.hasOwn(body, name);
  if (given('updated') && !isText(body.updated)) problems.push('updated: not a text');
  if (given('currency') && !isText(body.currency)) problems.push('currency: not a text');
  if (given('models')) {
    if (!isObject(body.models)) problems.push('models: not an object');
    else {
      for (const [id, entry] of Object.entries(body.models)) {
        if (!isObject(entry)) { problems.push(`models.${id}: not an object`); continue; }
        for (const field of ['input', 'output']) if (!isPrice(entry[field])) problems.push(`models.${id}.${field}: not a price`);
        for (const field of ['cache_read', 'cache_write']) if (Object.hasOwn(entry, field) && !isPrice(entry[field])) problems.push(`models.${id}.${field}: not a price`);
        if (Object.hasOwn(entry, 'peak_rule') && entry.peak_rule !== DEEPSEEK_RULE) problems.push(`models.${id}.peak_rule: unknown schedule`);
        for (const field of ['vendor', 'vendor_model', 'source', 'checked_on']) if (Object.hasOwn(entry, field) && typeof entry[field] !== 'string') problems.push(`models.${id}.${field}: not a text`);
      }
    }
  }
  if (given('catalog_verified')) {
    if (!isObject(body.catalog_verified)) problems.push('catalog_verified: not an object');
    else {
      for (const [id, entry] of Object.entries(body.catalog_verified)) {
        if (!isObject(entry)) { problems.push(`catalog_verified.${id}: not an object`); continue; }
        if (Object.hasOwn(entry, 'currency') && !isText(entry.currency)) problems.push(`catalog_verified.${id}.currency: not a text`);
        for (const field of ['input', 'output']) if (!isPrice(entry[field])) problems.push(`catalog_verified.${id}.${field}: not a price`);
        if (Object.hasOwn(entry, 'cache_read') && !isPrice(entry.cache_read)) problems.push(`catalog_verified.${id}.cache_read: not a price`);
        for (const field of ['vendor', 'source', 'checked_on']) if (Object.hasOwn(entry, field) && !isText(entry[field])) problems.push(`catalog_verified.${id}.${field}: not a text`);
        if (Object.hasOwn(entry, 'unconfirmed') && !(Array.isArray(entry.unconfirmed) && entry.unconfirmed.every((field) => PRICE_FIELDS.includes(field)))) problems.push(`catalog_verified.${id}.unconfirmed: not a list of prices`);
      }
    }
  }
  if (given('catalog_overstated')) {
    if (!Array.isArray(body.catalog_overstated)) problems.push('catalog_overstated: not a list');
    else if (!body.catalog_overstated.every(isText)) problems.push('catalog_overstated: an entry that is not a model id');
  }
  return problems;
}

/**
 * Read the list from a file. A file that is missing, not JSON or not an
 * object is `broken`: not an empty list, whose missing `catalog_overstated`
 * would bring back a discount the shipped list withholds. So is one with a
 * field of the wrong type ({@link listProblems}): a currency that is a number,
 * a name in `catalog_overstated` that is not a text, a price that is a string.
 * {@link officialFor} gives nothing against a broken list, so no discount and
 * no saving is shown until the file reads again. A valid file without an
 * optional field is a list like any other.
 */
export function loadOfficial(file) {
  let body;
  try {
    body = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { ...parseOfficial(undefined), broken: true };
  }
  if (listProblems(body).length) return { ...parseOfficial(undefined), broken: true };
  return parseOfficial(body);
}

/** The rate at which a USD price is a CNY one: undefined unless input and output give the same, inside {@link CNY_RATE}'s range. */
function rateBetween(cny, usd, tolerance) {
  if (!(usd?.input > 0) || !(usd?.output > 0)) return undefined;
  const [input, output] = [cny.input / usd.input, cny.output / usd.output];
  // The range with the tolerance around it: at its very edge the fourth decimal may put a figure outside (commonRate asks again).
  const sound = (rate) => rate >= CNY_RATE.min * (1 - CNY_RATE.tolerance) && rate <= CNY_RATE.max * (1 + CNY_RATE.tolerance);
  return sound(input) && sound(output) && oneRate(input, output, tolerance) ? output : undefined;
}

/** Whether a USD price is the CNY one at `rate` (a catalog's, from {@link catalogRate}). */
export function atRate(cny, usd, rate, tolerance) {
  const own = rate === undefined ? undefined : rateBetween(cny, usd, tolerance);
  return own !== undefined && oneRate(own, rate, tolerance) && oneRate(cny.input / usd.input, rate, tolerance);
}

/**
 * The one rate a set of USD prices converts CNY ones at, asked vendor by vendor.
 *
 * A vendor gives a rate when every price of its own gives the same (input and
 * output alike, {@link rateBetween}); one that does not is `split` and has no
 * say, for or against. The rate is the one that at least {@link CNY_RATE}`.vendors`
 * vendors, and more than half of those that give one, agree on. A vendor
 * counts once however many models it has: one that moves all its prices by the
 * same factor looks like a change of rate, but only by itself. Names are taken
 * alike whatever their case and the spaces around them, so that one vendor
 * written two ways never has two votes.
 * @param entries - `{ vendor, cny: { input, output }, usd: { input, output } }`; those without a vendor are not asked.
 * @returns `{ rate?, split, given }`: `rate` in CNY per USD, to three decimals (past those it is
 *   the catalog's rounding); `split` a Set of vendors; `given` a Map of vendor → its own rate.
 */
export function commonRate(entries, tolerance = CNY_RATE.tolerance) {
  const vendors = new Map();
  const names = new Map();
  for (const one of entries) {
    const key = one.vendor?.trim().toLowerCase();
    if (!key) continue;
    if (!names.has(key)) { names.set(key, one.vendor.trim()); vendors.set(names.get(key), []); }
    vendors.get(names.get(key)).push(one);
  }
  // Over all prices together, so that the largest figures, the least rounded, count most.
  const pooled = (list) => list.reduce((sum, one) => sum + one.cny.output, 0) / list.reduce((sum, one) => sum + one.usd.output, 0);
  const split = new Set();
  const given = new Map();
  for (const [vendor, list] of vendors) {
    const rates = list.map((one) => rateBetween(one.cny, one.usd, tolerance));
    if (rates.includes(undefined) || !oneRate(Math.min(...rates), Math.max(...rates), tolerance)) split.add(vendor);
    else given.set(vendor, pooled(list));
  }
  let most = [];
  for (const rate of given.values()) {
    const same = [...given.keys()].filter((vendor) => oneRate(given.get(vendor), rate, tolerance));
    if (same.length > most.length) most = same;
  }
  if (most.length < CNY_RATE.vendors || most.length * 2 <= given.size) return { split, given };
  const rate = Math.round(pooled(most.flatMap((vendor) => vendors.get(vendor))) * 1000) / 1000;
  return { ...(rate >= CNY_RATE.min && rate <= CNY_RATE.max ? { rate } : {}), split, given };
}

/**
 * The exchange rate a USD catalog converts CNY prices at, by {@link commonRate}
 * over every model with a price checked in CNY and a struck-out USD price.
 * While too few vendors agree (one vendor alone, a catalog halfway through a
 * change of rate) there is no `rate` and no CNY price is official. A
 * `split` vendor only loses its say: once there is a rate, each model is judged
 * by itself ({@link atRate}). A model whose input or output price is
 * `unconfirmed` is not asked.
 *
 * What the catalog alone cannot tell: every price in it off by one factor looks
 * just like another rate. scripts/official-prices.mjs sets the rate against
 * models.dev's to notice that; the vendors' pages settle it.
 * @param prices - the public catalog's prices, `{ id: price }` (lib/pricing.js parsePrice), without the hidden models'.
 * @param list - from {@link parseOfficial}.
 */
export function catalogRates(prices, list) {
  const entries = [];
  for (const [id, seen] of list?.verified instanceof Map ? list.verified : []) {
    if (seen.currency !== 'CNY' || list.overstated?.has(id) || !confirmedOf(seen)) continue;
    const price = prices?.[id];
    if (!price?.original || (price.currency ?? 'USD') !== 'USD') continue;
    entries.push({ vendor: seen.vendor, cny: seen, usd: price.original });
  }
  return commonRate(entries);
}

/** {@link catalogRates}' rate alone: CNY per USD, or undefined. */
export const catalogRate = (prices, list) => catalogRates(prices, list).rate;

/**
 * The official prices of one catalog: `(id, price) => entry`, {@link officialFor}
 * with what only the whole table tells (the hidden models, the exchange rate).
 * The one way in for the page, the picker, the usage record, Insight and the
 * README banner, so that a price is official in all of them or in none.
 * @param table - a price table (`{ prices, hidden? }`, lib/pricing.js).
 */
export function officialsOf(table, list) {
  const hidden = new Set(table?.hidden ?? []);
  // The rate is the public list's: a hidden model has no say in it.
  const listed = hidden.size ? Object.fromEntries(Object.entries(table.prices ?? {}).filter(([id]) => !hidden.has(id))) : table?.prices;
  const options = { hidden, rate: catalogRate(listed, list) };
  return (id, price = table?.prices?.[id]) => officialFor(id, price, list, options);
}

/**
 * The price a model's discount is measured against, in order: the list's
 * entry, else the catalog's struck-out pre-promotion price (lib/pricing.js
 * keeps it only when higher). A model the list names as overstated gets nothing
 * at all, whatever else the list holds. One the catalog keeps hidden gets the
 * struck-out price as the list price, never as official and never the list's
 * entry: its discount shows, and no saving is counted.
 * Ask through {@link officialsOf}, which fills in the options.
 * @param price - the model's ModelGo price from parsePrice() (or a picture model's display price), or undefined.
 * @param list - from {@link parseOfficial}.
 * @param options.hidden - ids of the models the public catalog keeps hidden (an array or a Set).
 * @param options.rate - the catalog's CNY rate ({@link catalogRates}); without it no price checked in CNY is official in a USD catalog.
 * @returns `{ input, output, cacheRead?, cacheWrite?, vendor?, vendorModel?, source?, from, official, currency, checked?, checkedOn?, cny? }`,
 *   `from` being `list` or `catalog`, `official` whether it is the vendor's
 *   checked price (the list's, or a struck-out one that is still the price
 *   checked). For a checked catalog price, `input`/`output`/`cacheRead` are the
 *   figures checked (for one checked in CNY, the catalog's USD ones and the
 *   cache read at the same rate), `checked` the same per dimension,
 *   `checkedOn` the day, and `cny` what was checked in CNY:
 *   `{ input, output, rate }`; or undefined.
 */
export function officialFor(id, price, list, { hidden, rate } = {}) {
  // The shipped list could not be read: nothing is compared, rather than everything (lib/official.js loadOfficial).
  if (list?.broken) return undefined;
  if (list?.overstated?.has(id)) return undefined;
  const currency = price?.currency ?? 'USD';
  if (hidden && (typeof hidden.has === 'function' ? hidden.has(id) : Array.isArray(hidden) && hidden.includes(id))) {
    return price?.original ? { ...price.original, from: 'catalog', official: false, currency } : undefined;
  }
  const entry = list?.models?.[id];
  const on = list?.updated ? { checkedOn: list.updated } : {};
  if (entry && currency === (list.currency ?? 'USD')) return { ...on, ...entry, from: 'list', official: true, currency };
  if (!price?.original) return undefined;
  const was = price.original;
  const seen = confirmedOf(list?.verified instanceof Map ? list.verified.get(id) : undefined);
  // The list's own day is that of the USD check: a CNY entry without one of its own has none.
  const day = seen?.checkedOn ? { checkedOn: seen.checkedOn } : seen?.currency === 'CNY' ? {} : on;
  if (seen?.currency === 'CNY' && currency === 'USD' && atRate(seen, was, rate)) {
    const read = seen.cacheRead === undefined ? undefined : seen.cacheRead / rate;
    // The cache read is told by its rounding too: at $0.0152 the fourth decimal alone is 0.3%.
    const still = read !== undefined && was.cacheRead !== undefined && Math.abs(read - was.cacheRead) <= Math.max(CATALOG_STEP, CNY_RATE.tolerance * read) + 1e-12;
    const checked = { input: was.input, output: was.output, ...(still ? { cacheRead: Number(read.toPrecision(6)) } : {}) };
    return { ...checked, from: 'catalog', official: true, currency, checked, ...day, cny: { input: seen.input, output: seen.output, rate } };
  }
  // Official only while it is the price that was checked: same currency, input and output both within the tolerance.
  const still = seen && seen.currency === currency && near(was.input, seen.input) && near(was.output, seen.output);
  if (!still) return { ...was, from: 'catalog', official: false, currency };
  const cacheRead = seen.cacheRead !== undefined && near(was.cacheRead, seen.cacheRead) ? seen.cacheRead : undefined;
  const checked = { input: seen.input, output: seen.output, ...(cacheRead === undefined ? {} : { cacheRead }) };
  // Shown, compared and counted at the figures checked: the catalog's own only said it is still that price.
  return { ...checked, from: 'catalog', official: true, currency, checked, ...day };
}

/**
 * {@link officialFor}'s answer when it is an official price, else undefined:
 * what money saved is counted against. For a checked catalog price, the
 * figures checked and only the dimensions checked, so a call that used
 * another (a cache read nobody checked) is left out by {@link officialCost}.
 */
export const officialOnly = (entry) => {
  if (!entry?.official) return undefined;
  if (entry.from !== 'catalog') return entry;
  return entry.checked ? { ...entry.checked, from: 'catalog', official: true, currency: entry.currency } : undefined;
};

/** The four badge tiers, by tenths: 7 and up, 4 to 6.9, 2 to 3.9, under 2. */
export function tierOf(tenths) {
  if (tenths >= 7) return 'clear';
  if (tenths >= 4) return 'blue';
  if (tenths >= 2) return 'teal';
  return 'band';
}

/**
 * ModelGo's price against the vendor's, at `time`.
 * @param price - a ModelGo price from parsePrice().
 * @param official - one entry of {@link parseOfficial}'s `models`.
 * @param options.currency - the official list's currency.
 * @param options.time - when (epoch ms); inside a peak window the peak price counts.
 * @returns `undefined` when there is nothing honest to show (no official price,
 *   another currency, not cheaper); else `{ ratio, tenths, off, tier, input, output, peak }`.
 */
export function discountFor(price, official, { currency = 'USD', time } = {}) {
  if (!price || !official || !(official.input > 0) || !(official.output > 0)) return undefined;
  if ((price.currency ?? 'USD') !== currency) return undefined;
  // Several service tiers, and which one a call uses is not known: no definite discount (the same rule as officialAtCall).
  if (price.lowestTier || price.serviceTiers) return undefined;
  const rates = ratesFor(price, { prompt: 0, time });
  // Without a timestamp the model picker compares both providers' off-peak rates.
  const multiplier = time === undefined ? 1 : vendorMultiplier(official, time);
  if (!multiplier) return undefined;
  const ratio = Math.max(rates.input / official.input, rates.output / official.output) / multiplier;
  if (!Number.isFinite(ratio) || ratio >= 1) return undefined;
  // Tenths rounded up: 0.2666 is 2.7, never 2.6. The catalog keeps prices to
  // four decimals (0.4000001 / 0.597 is 0.670017), so the ratio is first read
  // to 0.1%: a ratio that is 0.67 at the catalog's precision stays 6.7.
  const tenths = Math.ceil(Math.round(ratio * 1e3) / 10) / 10;
  if (tenths >= 10) return undefined;
  return {
    ratio,
    tenths,
    off: Math.round(100 - tenths * 10),
    tier: tierOf(tenths),
    input: rates.input,
    output: rates.output,
    ...(rates.peak ? { peak: true } : {}),
  };
}

/**
 * What one recorded call would have cost at the official price ({@link officialFor}), or `undefined`
 * when the list lacks a price the call needed (a cache read or write the
 * vendor's entry does not price). The call is then left out, not guessed.
 * @param row - a usage row (`i`, `o`, `cr`, `cw`).
 */
export function officialCost(official, row) {
  if (!official) return undefined;
  if (row.cr > 0 && official.cacheRead === undefined) return undefined;
  if (row.cw > 0 && official.cacheWrite === undefined) return undefined;
  const multiplier = vendorMultiplier(official, row.t);
  if (!multiplier) return undefined;
  return multiplier * (row.i * official.input + row.o * official.output + (row.cr ? row.cr * official.cacheRead : 0) + (row.cw ? row.cw * official.cacheWrite : 0)) / 1_000_000;
}

/**
 * The official prices with one for cache writes, where the vendor's was not checked (no `catalog_verified` entry has it).
 *
 * While ModelGo bills cache writes at its input price or less (a price the catalog leaves out is estimated at the input
 * price), they are compared as the input they are: at the official input price. This rests on vendors charging no less
 * for the tokens of a cache write than for input; the saving can then only come out too small. Where ModelGo charges
 * more for them, comparing at the input price would count that surcharge as a loss, and the vendor's own is not known:
 * the price stays out, and the call with it.
 *
 * Some price lists give a cache write price of 0 where it is the storage of the cache that is free for a limited time
 * (GLM, for one), not the tokens written: official cache write prices must not be taken from such a list as they are.
 */
function withWrites(price, official) {
  if (official.cacheWrite !== undefined) return official;
  // The band from zero, the only one compared. Prices scaled by a ratio may be off in the last digit.
  const { input, cacheWrite } = ratesFor(price);
  return cacheWrite <= input * (1 + 1e-9) ? { ...official, cacheWrite: official.input } : official;
}

/**
 * What a call being made now would cost at the official price, decided at
 * that moment and stored with the call (lib/usage.js `oc`), or undefined when
 * it cannot honestly be compared:
 *
 *   - the model has no official price ({@link officialOnly}), or it is in
 *     another currency than the ModelGo price;
 *   - the call is not billed at the base price: it hits a context band that
 *     does not start at zero (by `min` and the band actually hit, not the
 *     band's place), or the catalog gives a billed dimension several service
 *     tiers (lib/pricing.js atBaseBand). Each side follows its own peak schedule;
 *   - a dimension it used has no price set on the ModelGo side (a cache read
 *     the catalog leaves out is not free; a free model's is), or none checked
 *     on the official side. Cache writes alone may do without a checked price:
 *     see {@link withWrites}.
 * @param price - the model's ModelGo price from parsePrice(), as it is now.
 * @param official - {@link officialOnly}'s answer for it, as it is now.
 * @param usage - DSH `TokenUsage` of the call.
 * @param time - call start in epoch ms, required for time-dependent vendor rates.
 */
export function officialAtCall(price, official, usage, time) {
  if (!price || !official) return undefined;
  if ((official.currency ?? 'USD') !== (price.currency ?? 'USD')) return undefined;
  const row = { t: time, i: usage?.inputTokens ?? 0, o: usage?.outputTokens ?? 0, cr: usage?.cacheReadTokens ?? 0, cw: usage?.cacheWriteTokens ?? 0 };
  if (!atBaseBand(price, row.i + row.cr + row.cw)) return undefined;
  if (row.cr > 0 && price.cacheReadUnset) return undefined;
  // A checked official cache-write price is not set against one ModelGo's catalog does not give.
  if (row.cw > 0 && price.cacheWriteAssumed && official.cacheWrite !== undefined) return undefined;
  const cost = officialCost(row.cw > 0 ? withWrites(price, official) : official, row);
  return Number.isFinite(cost) ? cost : undefined;
}

/**
 * What a recorded call is compared at: the official cost stored with it when
 * it was made (`row.oc`), never one worked out again from today's catalog.
 * The other arguments are kept for callers of the 0.9 signature and not used.
 */
export function officialCallCost(_price, _official, row) {
  return Number.isFinite(row?.oc) ? row.oc : undefined;
}
