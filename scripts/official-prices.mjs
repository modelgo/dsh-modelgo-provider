#!/usr/bin/env node
/**
 * Check the ModelGo catalog's list prices against the vendors' own prices,
 * and regenerate data/official-prices.json.
 *
 *   node scripts/official-prices.mjs            check: print the comparison and the discount spread, write nothing
 *   node scripts/official-prices.mjs --write    also regenerate data/official-prices.json, unless the guard objects
 *   node scripts/official-prices.mjs --write --force   regenerate even when it objects (after a person has looked)
 *
 * Supplements (vendor prices above the catalog's) are not yet confirmed against
 * the vendors' own pages, so --write keeps them in scripts/official-prices-pending.json,
 * which the plugin never reads, and preserves directly checked time-dependent vendor rates.
 * Prices in CNY (GLM, Kimi, MiniMax, StepFun, Qwen) are read on the vendors' own
 * pages by a person and kept in the list with their source and date; --write
 * leaves them, their dates included, as they are, and every run lists them with
 * whether the catalog's list price still is that price at the catalog's own
 * exchange rate, and whether models.dev's China listing is at the listings'.
 * --with-supplements writes them into the shipped list, once a person has
 * confirmed each one; --pending <file> moves the pending file.
 *
 * Options: --catalog <file|url> --models-dev <file|url> --litellm <file|url>
 * read a saved copy instead of the live source (the tests and offline runs);
 * --out <file> writes elsewhere (what is kept by hand comes from that file, or
 * from data/official-prices.json while there is none); --json <file> saves the full comparison.
 *
 * The catalog's list price is `promotion.original_*`, else `pricing.*`. Where
 * a vendor listing (models.dev or LiteLLM, see scripts/official-price-map.json)
 * confirms it, the plugin can use the catalog figure as the vendor price, and
 * the checked figures (per dimension, with their currency) go in `catalog_verified`. Where two independent listings
 * agree on a higher price than the catalog's, that price goes in `models` as
 * a supplement. Anything else is left out and reported. A struck-out price
 * above every listing is printed for a person to check; `catalog_overstated`
 * (no discount shown) is kept by hand, with the reason in the map, and
 * --write leaves it as it was.
 *
 * What a person has to act on comes last, after everything else.
 *
 * Exit status: 0 done; 1 the guard held the old file (a price moved more than
 * 20%, a model is gone, or a mapped listing could not be fetched); 2 a source,
 * or with --write the old file, could not be read; 3 done, but the catalog no
 * longer agrees with a checked price, or gives no single CNY rate. A models.dev
 * listing that differs is named there too, and leaves the status alone: it may
 * just be out of date. No workflow runs this script. No key is used and nothing is sent anywhere but GETs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCES, band, buildFile, compare, discount, guard, keptCny, listingCheck, officialFor, aboveListings, ratesOf, usdOff } from './official-prices-lib.mjs';
import { HOLIDAY_YEARS, listProblems } from '../lib/official.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function parseArgs(argv) {
  const opts = { write: false, force: false, withSupplements: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--write') opts.write = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--with-supplements') opts.withSupplements = true;
    else if (['--catalog', '--models-dev', '--litellm', '--out', '--pending', '--json', '--map', '--date'].includes(a)) opts[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = argv[++i];
    else { console.error(`unknown option ${a}`); process.exit(2); }
  }
  return opts;
}

async function getJson(where, label) {
  if (!/^https?:\/\//.test(where)) return JSON.parse(fs.readFileSync(where, 'utf8'));
  const res = await fetch(where, { headers: { accept: 'application/json', 'user-agent': 'dsh-modelgo-provider official-prices check' }, signal: AbortSignal.timeout(600_000) });
  if (!res.ok) throw new Error(`${label}: HTTP ${res.status} from ${where}`);
  return res.json();
}

async function catalogItems(where) {
  if (!/^https?:\/\//.test(where)) {
    const body = JSON.parse(fs.readFileSync(where, 'utf8'));
    return Array.isArray(body) ? body : body?.data?.items ?? [];
  }
  const items = [];
  let cursor;
  for (let page = 0; page < 20; page += 1) {
    const body = await getJson(`${where}?page_size=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, 'catalog');
    if (!Array.isArray(body?.data?.items)) throw new Error('catalog: no items in the response');
    items.push(...body.data.items);
    const next = body.data.has_more ? body.data.next_cursor : undefined;
    if (!next || String(next) === String(cursor)) break;
    cursor = String(next);
  }
  return items;
}

const pct = (r) => `${Math.round((1 - r) * 100)}%`;
const fmt = (p) => (p ? `${p.input}/${p.output}` : '-');

const cnyAt = (usd, rate) => Number((usd * rate).toFixed(2));

function report(rows, overstatedIds = new Set(), rate = undefined) {
  const by = (s) => rows.filter((r) => r.status === s);
  const lines = [];
  lines.push(`priced text models in the catalog: ${rows.length}`);
  for (const s of ['cny', 'cny_off', 'cny_split', 'cny_no_rate', 'cny_unconfirmed', 'match', 'disputed', 'mismatch', 'no_source', 'skip', 'unmapped']) lines.push(`  ${s}: ${by(s).length}`);
  const srcCount = (name) => rows.filter((r) => r.obs.some((o) => o.source === name)).length;
  lines.push(`listings found: models.dev ${srcCount('models.dev')}, litellm ${srcCount('litellm')}`);
  lines.push('', 'catalog list price differs from every vendor listing:');
  for (const r of by('mismatch')) {
    const o = officialFor(r);
    lines.push(`  ${r.id}: catalog ${fmt(r.list)} (${r.listFrom}); ${r.obs.map((x) => `${x.source}:${x.ref} ${fmt(x)}`).join('; ')} → ${o ? 'supplement' : 'left out'}`);
  }
  const unkept = by('mismatch').filter((r) => r.listFrom === 'promotion' && r.obs.some((o) => o.region === 'cn'));
  if (unkept.length) {
    lines.push('', "priced in CNY by the vendor and not checked by hand, so shown as the list price; to call it official, read the price on the vendor's page and add it to catalog_verified in CNY:");
    for (const r of unkept) lines.push(`  ${r.id}: catalog ${fmt(r.list)}${rate ? `, about CNY ${cnyAt(r.list.input, rate)}/${cnyAt(r.list.output, rate)} at its rate` : ''}`);
  }
  lines.push('', 'disputed: one listing confirms the catalog, another for the same region does not (left out):');
  for (const r of by('disputed')) lines.push(`  ${r.id}: catalog ${fmt(r.list)}; ${r.obs.map((x) => `${x.source}:${x.ref} ${fmt(x)}`).join('; ')}`);
  lines.push('', 'struck-out price above every vendor listing by more than 2%, to check by hand (not written; a CNY price nobody checked, converted at another rate, or a vendor promotion, can look like this):');
  for (const r of rows.filter(aboveListings)) lines.push(`  ${r.id}: catalog ${fmt(r.list)}; ${r.obs.map((x) => `${x.source}:${x.ref} ${fmt(x)}`).join('; ')}${overstatedIds.has(r.id) ? ' (already in catalog_overstated)' : ''}`);
  lines.push('', 'no first-party listing:');
  for (const r of [...by('skip'), ...by('no_source'), ...by('unmapped')]) lines.push(`  ${r.id} (${r.status})${r.reason ? `: ${r.reason}` : ''}`);
  const priced = rows.map((r) => ({ r, d: discount(r.actual, officialFor(r)) })).filter((x) => x.d);
  const bands = {};
  for (const { d } of priced) bands[band(d.ratio)] = (bands[band(d.ratio)] ?? 0) + 1;
  lines.push('', `discount against the vendor price, ${priced.length} models (ratio = the larger of input and output, at off-peak):`);
  for (const b of ['<2折', '2–3.9折', '4–6.9折', '≥7折']) lines.push(`  ${b}: ${bands[b] ?? 0}`);
  lines.push('  deepest:');
  for (const { r, d } of priced.sort((a, b) => a.d.ratio - b.d.ratio).slice(0, 8)) {
    lines.push(`    ${r.id}: input ${pct(d.input)} off, output ${pct(d.output)} off${r.peakRates.length ? `; peak ×${Math.max(...r.peakRates)} → ${pct(d.ratio * Math.max(...r.peakRates))} off` : ''}`);
  }
  return lines.join('\n');
}

/** The models with a peak schedule of the vendor's own: kept as they are, whatever the listings say, so each run names them for a person to check. */
function handChecks(scheduled, rows) {
  const ids = Object.keys(scheduled);
  if (!ids.length) return [];
  return ['', 'needs checking by hand (需人工核对): peak-schedule prices, kept as they are and never updated by this script. Compare each with the vendor page, then set checked_on:',
    ...ids.map((id) => {
      const [entry, row] = [scheduled[id], rows.find((r) => r.id === id)];
      const seen = (row?.obs ?? []).map((x) => `${x.source}:${x.ref} ${fmt(x)}`).join('; ');
      return `  ${id}: kept ${fmt(entry)}, checked on ${entry.checked_on ?? 'no date'}, ${entry.source ?? 'no source'}; ${row ? `catalog ${fmt(row.list)}; ${seen || 'no listing'}` : 'not in the catalog'}`;
    }),
    `  public holidays (off-peak) are known for ${HOLIDAY_YEARS.join(', ')}: add the next year to CN_HOLIDAYS in lib/official.js once it is announced. Peak-hour calls of other years are not compared.`];
}

/** The CNY prices, all kept by hand: the vendors' pages have no feed to read, so each run names every one with its page and date. */
function cnyChecks(kept, rows, rate, listings) {
  const ids = Object.keys(kept);
  if (!ids.length) return [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const elsewhere = new Map(listings.off.map((one) => [one.id, one.listing]));
  const says = (row) => {
    if (!row) return 'not in the catalog';
    const list = `catalog ${fmt(row.list)}`;
    if (row.status === 'cny_no_rate') return `${list}, no rate to tell by`;
    if (row.status === 'cny_unconfirmed') return `${list}; not used as the official price`;
    return row.status === 'cny_off' ? `${list} is NOT that price${aboutCny(row)}` : `${list} is that price`;
  };
  return ['', "needs checking by hand (需人工核对): CNY prices, kept as they are and never updated by this script. Compare each with the vendor page, then set checked_on:",
    rate ? `  the catalog converts CNY at ${rate} per USD today` : '  the catalog gives no single CNY rate today: none of these is shown as the official price',
    ...ids.sort().map((id) => {
      const [entry, row] = [kept[id], byId.get(id)];
      const listing = elsewhere.get(id);
      return `  ${id}: CNY ${fmt(entry)}, cache read ${entry.cache_read ?? '-'}, checked on ${entry.checked_on ?? 'no date'}, ${entry.source ?? 'no source'}${entry.unconfirmed?.length ? `; not on the vendor's page: ${entry.unconfirmed.join(', ')}` : ''}; ${says(row)}${listing ? `; ${listing.source}:${listing.ref} ${fmt(listing)} is another price` : ''}`;
    })];
}

const aboutCny = (row) => (row.rate ? ` (about CNY ${cnyAt(row.list.input, row.rate)}/${cnyAt(row.list.output, row.rate)})` : '');

/**
 * What a person has to act on, printed last: `act` (the exit status says so too)
 * and `look`, what models.dev's listings suggest, which may be out of date.
 */
function attention({ rows, rates, listings, file }) {
  const cny = rows.filter((r) => r.cny);
  const act = [];
  if (cny.some((r) => r.status === 'cny_no_rate')) {
    const said = [...rates.given].map(([vendor, rate]) => `${vendor} ${rate.toFixed(3)}`).join(', ');
    act.push(`no single CNY rate in the catalog (${said || 'no vendor gives one'}; at least two vendors, and more than half, have to agree): no CNY price is shown as the official one`);
  }
  for (const vendor of rates.split) act.push(`${vendor}: its struck-out prices give more than one rate, so all of its CNY prices are shown as the list price`);
  for (const r of cny.filter((one) => one.status === 'cny_off')) act.push(`${r.id}: catalog ${fmt(r.list)}${aboutCny(r)} is not the CNY ${fmt(r.cny)} checked on ${r.cny.checked_on ?? 'no date'}: not official until ${r.cny.source ?? "the vendor's page"} is read again and the entry updated`);
  for (const { id, checked, row } of usdOff(rows, file)) act.push(`${id}: catalog ${fmt(row.list)} ${row.currency} is not the ${fmt(checked)} ${checked.currency ?? 'USD'} checked: shown as the list price`);
  const look = listings.off.map(({ id, listing }) => {
    const row = cny.find((r) => r.id === id);
    return `${id}: ${listing.source}:${listing.ref} ${fmt(listing)} is about CNY ${cnyAt(listing.input, listings.rate)}/${cnyAt(listing.output, listings.rate)} at the listings' common rate of ${listings.rate}, not the ${fmt(row.cny)} kept: see ${row.cny.source ?? "the vendor's page"}`;
  });
  if (listings.gap !== undefined) look.push(`the catalog converts CNY at ${rates.rate}, models.dev at about ${listings.rate}, ${Math.abs(listings.gap * 100).toFixed(1)}% apart: either the rate moved, or every price in the catalog did by one factor, which the catalog alone cannot tell; compare a few with the vendors' pages`);
  if (cny.length && listings.rate === undefined) look.push("models.dev's China listings give no common rate: they were not compared with the CNY prices kept");
  return { act, look };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const found = {};
  const code = await check(opts, found);
  const { act, look } = found.rows ? attention(found) : { act: [], look: [] };
  if (act.length) console.log(['', 'NEEDS ACTION (需处理): the catalog and the prices checked no longer agree', ...act.map((line) => `  ${line}`)].join('\n'));
  if (look.length) console.log(['', "worth a look on the vendor's page (建议复核):", ...look.map((line) => `  ${line}`)].join('\n'));
  return code || (act.length ? 3 : 0);
}

/** The check itself; `found` is given what {@link attention} reads. */
async function check(opts, found) {
  const shippedFile = path.join(root, 'data', 'official-prices.json');
  const out = path.resolve(opts.out ?? shippedFile);
  const pending = path.resolve(opts.pending ?? path.join(root, 'scripts', 'official-prices-pending.json'));
  let items, sources, map;
  try {
    map = JSON.parse(fs.readFileSync(opts.map ?? path.join(here, 'official-price-map.json'), 'utf8'));
    [items, sources] = await Promise.all([
      catalogItems(opts.catalog ?? SOURCES.catalog),
      Promise.all([getJson(opts.modelsDev ?? SOURCES.modelsDev, 'models.dev'), getJson(opts.litellm ?? SOURCES.litellm, 'litellm')])
        .then(([modelsDev, litellm]) => ({ modelsDev, litellm })),
    ]);
  } catch (error) {
    console.error(`could not read a source: ${error.message}`);
    return 2;
  }
  // The last file: --out's, or the shipped one while --out names a new file. One
  // that is missing or cannot be read stops --write, rather than have it write a
  // file without what is kept by hand (the CNY prices, catalog_overstated).
  let last;
  let from;
  let unreadable;
  try {
    from = fs.existsSync(out) ? out : shippedFile;
    last = JSON.parse(fs.readFileSync(from, 'utf8'));
    if (!last || typeof last !== 'object' || Array.isArray(last)) throw new Error('not an object');
    // A field of the wrong type (the hand-kept list not a list of ids, a price that is a string): the
    // plugin reads such a file as broken, and its contents are unknown, so a rewrite does not drop them.
    const problems = listProblems(last);
    if (problems.length) throw new Error(problems.slice(0, 3).join('; '));
  } catch (error) {
    last = undefined;
    unreadable = error.message;
  }
  const cny = keptCny(last);
  const rates = ratesOf(items, cny);
  const rows = compare(items, map, sources, cny);
  if (unreadable) console.error(`${path.relative(root, from)} cannot be read (${unreadable}); its CNY prices and catalog_overstated are unknown.`);
  const kept = Array.isArray(last?.catalog_overstated) ? last.catalog_overstated.filter((id) => typeof id === 'string' && id) : [];
  console.log(report(rows, new Set(kept), rates.rate));
  const listings = listingCheck(rows);
  Object.assign(found, { rows, rates, listings, file: last });
  // Aggregators can report either the peak or off-peak price. Keep directly
  // verified schedules separate from flat catalog matches and pending supplements.
  const scheduled = Object.fromEntries(Object.entries(last?.models ?? {}).filter(([, entry]) => entry.peak_rule));
  const byHand = handChecks(scheduled, rows);
  byHand.push(...cnyChecks(cny, rows, rates.rate, listings));
  if (byHand.length) console.log(byHand.join('\n'));
  if (opts.json) fs.writeFileSync(opts.json, `${JSON.stringify(rows, null, 1)}\n`);
  if (!opts.write) return 0;
  if (unreadable) { console.error('Nothing written: fix or restore the file first (git checkout), then run again.'); return 2; }

  const date = opts.date ?? new Date().toISOString().slice(0, 10);
  const next = buildFile(rows, { date, overstated: kept, kept: cny });
  for (const id of Object.keys(scheduled)) {
    delete next.catalog_verified[id];
    delete next.models[id];
  }
  const missing = rows.filter((r) => r.status === 'no_source' && !Object.hasOwn(scheduled, r.id)).map((r) => r.id);
  let prev = last;
  // The guard sees the supplements wherever they were kept last time.
  let held;
  try { held = JSON.parse(fs.readFileSync(pending, 'utf8')); } catch { /* none pending */ }
  if (prev && held?.models) prev = { ...prev, models: { ...held.models, ...(prev.models ?? {}) } };
  const shipped = { ...next, models: { ...next.models, ...scheduled } };
  const problems = guard(prev, shipped, missing);
  if (problems.length) {
    console.error(`\n${problems.length} change(s) need a person to look:`);
    for (const p of problems) console.error(`  ${p.id}: ${p.kind}${p.field ? ` ${p.field} ${p.from} → ${p.to}` : ''}`);
    if (!opts.force) { console.error(`${path.relative(root, out)} left as it was; rerun with --force once checked.`); return 1; }
  }
  found.file = shipped;
  if (opts.withSupplements) {
    fs.writeFileSync(out, `${JSON.stringify(shipped, null, 2)}\n`);
    console.log(`\nwrote ${path.relative(root, out)}: ${Object.keys(next.models).length} supplement(s), ${Object.keys(next.catalog_verified).length} catalog list prices confirmed`);
    return 0;
  }
  fs.writeFileSync(out, `${JSON.stringify({ ...next, models: scheduled }, null, 2)}\n`);
  fs.writeFileSync(pending, `${JSON.stringify({
    note: 'Not read by the plugin. Vendor prices above the catalog list price, checked against models.dev and LiteLLM only; confirm each on the vendor page (and with the backend) before moving it into data/official-prices.json.',
    updated: next.updated, currency: next.currency, models: next.models,
  }, null, 2)}\n`);
  const checked = Object.values(next.catalog_verified);
  console.log(`\nwrote ${path.relative(root, out)}: ${checked.length} list prices, ${Object.keys(cny).length} of them in CNY kept by hand (${checked.filter((c) => c.cache_read !== undefined).length} with a checked cache-read price); catalog_overstated ${JSON.stringify(next.catalog_overstated ?? [])}; ${Object.keys(next.models).length} supplement(s) kept in ${path.relative(root, pending)}`);
  return 0;
}

process.exitCode = await main();
