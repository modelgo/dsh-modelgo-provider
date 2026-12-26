import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  aboveListings, band, buildFile, catalogEntry, compare, corroborated, discount, guard, listingCheck, officialFor, readLitellm, readModelsDev,
} from '../scripts/official-prices-lib.mjs';
import { parseOfficial } from '../lib/official.js';

const script = fileURLToPath(new URL('../scripts/official-prices.mjs', import.meta.url));

const item = (id, vendor, pricing, extra = {}) => ({
  model_id: id, vendor, output_modalities: ['text'],
  pricing: { mode: 'token', currency: 'USD', ...pricing }, ...extra,
});
const promo = (input, output, cache) => ({ promotion: { original_input_per_1m: input, original_output_per_1m: output, original_cache_read_per_1m: cache } });

// One of each case the check has to tell apart.
const CATALOG = [
  item('gpt-a', 'OpenAI', { input_per_1m: '1.6', output_per_1m: '8', cache_read_per_1m: '0.16' }, promo('2', '10', '0.2')),
  item('gem-half', 'Google', { input_per_1m: '2', output_per_1m: '10' }),
  item('glm-cn', 'Z.ai', { input_per_1m: '0.4776', output_per_1m: '1.6716' }, promo('1.194', '4.1791', '0.2985')),
  item('ds', 'DeepSeek', { input_per_1m: '0.0746', output_per_1m: '0.2985' }, {
    ...promo('0.1493', '0.597'),
    pricing_rules: [{ dimension: 'peak_time', start_time: '09:00', end_time: '12:00', timezone: 'Asia/Shanghai', mode: 'multiplier', rate: '2', input_per_1m: '0.2985', output_per_1m: '1.194' }],
  }),
  item('mimo', 'Xiaomi', { input_per_1m: '0.1493', output_per_1m: '0.2985' }),
  item('qwen-x', 'Qwen', { input_per_1m: '0.75', output_per_1m: '2.25' }, promo('1.791', '5.3731')),
  item('jev', 'TypeSafe', { input_per_1m: '0.042', output_per_1m: '0' }),
  item('lost', 'OpenAI', { input_per_1m: '1', output_per_1m: '2' }),
  item('new-one', 'OpenAI', { input_per_1m: '1', output_per_1m: '2' }),
  { model_id: 'img', vendor: 'OpenAI', output_modalities: ['image'], pricing: { mode: 'token', input_per_1m: '5', output_per_1m: '0' } },
  { model_id: 'per-call', vendor: 'OpenAI', output_modalities: ['text'], pricing: { mode: 'per_call', per_call_price: '0.01' } },
];
const MODELS_DEV = {
  openai: { doc: 'https://platform.openai.com/docs/models', models: { 'gpt-a': { cost: { input: 2, output: 10, cache_read: 0.2 } } } },
  google: { doc: 'https://ai.google.dev/gemini-api/docs/models', models: { 'gem-half': { cost: { input: 4, output: 20, cache_read: 0.2 } } } },
  zhipuai: { doc: 'https://docs.bigmodel.cn/cn/guide/start/pricing', models: { 'glm-cn': { cost: { input: 1.19516, output: 4.18306 } } } },
  zai: { models: { 'glm-cn': { cost: { input: 1.4, output: 4.4 } } } },
  deepseek: { models: { ds: { cost: { input: 0.15, output: 0.6 } } } },
  xiaomi: { models: { mimo: { cost: { input: 0.14, output: 0.28 } } } },
  'alibaba-cn': { models: { 'qwen-x': { cost: { input: 1.497163, output: 4.491489 } } } },
};
const LITELLM = {
  'gpt-a': { input_cost_per_token: 0.000002, output_cost_per_token: 0.00001, cache_read_input_token_cost: 2e-7 },
  'gemini/gem-half': { input_cost_per_token: 0.000004, output_cost_per_token: 0.00002 },
  'zai/glm-cn': { input_cost_per_token: 0.0000014, output_cost_per_token: 0.0000044 },
  'deepseek/ds': { input_cost_per_token: 3e-7, output_cost_per_token: 0.0000012 },
  'xiaomi_mimo/mimo': { input_cost_per_token: 1.4e-7, output_cost_per_token: 2.8e-7 },
  'dashscope/qwen-x': { input_cost_per_token: 0.0000015, output_cost_per_token: 0.0000045 },
};
const MAP = {
  models: {
    'gpt-a': { vendor: 'OpenAI', models_dev: ['openai/gpt-a'], litellm: ['gpt-a'] },
    'gem-half': { vendor: 'Google', models_dev: ['google/gem-half'], litellm: ['gemini/gem-half'] },
    'glm-cn': { vendor: 'Z.ai', models_dev: ['zhipuai/glm-cn', 'zai/glm-cn'], litellm: ['zai/glm-cn'] },
    ds: { vendor: 'DeepSeek', models_dev: ['deepseek/ds'], litellm: ['deepseek/ds'] },
    mimo: { vendor: 'Xiaomi', models_dev: ['xiaomi/mimo'], litellm: ['xiaomi_mimo/mimo'] },
    'qwen-x': { vendor: 'Qwen', models_dev: ['alibaba-cn/qwen-x'], litellm: ['dashscope/qwen-x'] },
    jev: { vendor: 'TypeSafe', skip: 'no public listing' },
    lost: { vendor: 'OpenAI', models_dev: ['openai/lost'], litellm: [] },
  },
};
const SRC = { modelsDev: MODELS_DEV, litellm: LITELLM };
// The CNY prices a person read on the vendors' pages: glm-cn's is the catalog's at 6.7; the other two are there to tell the rate.
const cny = (input, output, more = {}) => ({ currency: 'CNY', input, output, source: 'https://example.invalid/pricing', checked_on: '2026-12-26', ...more });
const KEPT = { 'glm-cn': cny(8, 28, { cache_read: 2, vendor: 'Z.ai' }) };
const RATE = [
  item('cn-1', 'Kimi', { input_per_1m: '1', output_per_1m: '5' }, promo('1.9403', '10.1493')),
  item('cn-2', 'StepFun', { input_per_1m: '1', output_per_1m: '5' }, promo('2.9851', '14.9254')),
];
const KEPT_RATE = { ...KEPT, 'cn-1': cny(13, 68, { vendor: 'Kimi' }), 'cn-2': cny(20, 100, { vendor: 'StepFun' }) };
const all = compare([...CATALOG, ...RATE], MAP, SRC, KEPT_RATE);
const rows = all.filter((r) => !r.id.startsWith('cn-'));
const row = (id) => rows.find((r) => r.id === id);

test('the catalog list price is the promotion original when there is one, else the price itself', () => {
  const a = catalogEntry(CATALOG[0]);
  assert.deepEqual([a.list, a.listFrom, a.actual], [{ input: 2, output: 10, cache_read: 0.2 }, 'promotion', { input: 1.6, output: 8, cache_read: 0.16 }]);
  const g = catalogEntry(CATALOG[1]);
  assert.deepEqual([g.list, g.listFrom], [{ input: 2, output: 10 }, 'pricing']);
  assert.deepEqual(catalogEntry(CATALOG[3]).peakRates, [2]);
  // Same scope as the plugin's own pricing: no image output, no per-call.
  assert.equal(catalogEntry(CATALOG[9]), undefined);
  assert.equal(catalogEntry(CATALOG[10]), undefined);
  assert.equal(rows.length, 9);
});

test('listings are read in USD per million tokens, with their region', () => {
  assert.deepEqual(readModelsDev(MODELS_DEV, 'zhipuai/glm-cn'), { source: 'models.dev', ref: 'zhipuai/glm-cn', region: 'cn', input: 1.19516, output: 4.18306, url: 'https://docs.bigmodel.cn/cn/guide/start/pricing' });
  assert.equal(readModelsDev(MODELS_DEV, 'zai/glm-cn').region, 'global');
  assert.deepEqual(readLitellm(LITELLM, 'gpt-a'), { source: 'litellm', ref: 'gpt-a', region: 'global', input: 2, output: 10, cache_read: 0.2 });
  assert.equal(readModelsDev(MODELS_DEV, 'openai/nope'), undefined);
  assert.equal(readModelsDev(MODELS_DEV, 'no-slash'), undefined);
  assert.equal(readLitellm(LITELLM, 'nope'), undefined);
});

test('each catalog model gets one status', () => {
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.id, r.status])), {
    'gem-half': 'mismatch', // both sources say twice the catalog list price
    'glm-cn': 'cny', // the CNY price kept by hand, at the catalog's rate; no listing is asked
    'gpt-a': 'match',
    ds: 'mismatch', // the catalog's 0.1493 / 0.597 (a CNY price converted) is not DeepSeek's own USD 0.15 / 0.6
    jev: 'skip',
    lost: 'no_source',
    mimo: 'mismatch', // the only listings are the global USD ones, below the CNY-based list
    'new-one': 'unmapped',
    'qwen-x': 'mismatch', // China and global listings disagree with each other and with the catalog
  });
  assert.equal(row('glm-cn').conflict, true);
  assert.equal(row('gpt-a').conflict, false);
});

test('the vendor price: confirmed catalog figure, else a corroborated higher listing, else nothing', () => {
  assert.deepEqual([officialFor(row('gpt-a')).from, officialFor(row('gpt-a')).input], ['catalog', 2]);
  assert.deepEqual([officialFor(row('glm-cn')).input, row('glm-cn').rate], [1.194, 6.7]); // a CNY price at the catalog's rate: the catalog's own USD figure
  const g = officialFor(row('gem-half'));
  assert.deepEqual([g.from, g.input, g.output], ['supplement', 4, 20]);
  // Corroborated, but below the catalog list price: a cheaper region's price, not used.
  assert.ok(corroborated(row('mimo')));
  assert.equal(officialFor(row('mimo')), undefined);
  // Not corroborated (the China and global listings differ): not used.
  assert.equal(corroborated(row('qwen-x')), undefined);
  assert.equal(officialFor(row('qwen-x')), undefined);
  for (const id of ['ds', 'jev', 'lost', 'new-one']) assert.equal(officialFor(row(id)), undefined, id);
});

test('discount takes the shallower of input and output, and the four bands split at 7, 4 and 2', () => {
  assert.deepEqual(discount({ input: 1, output: 3 }, { input: 2, output: 4 }), { input: 0.5, output: 0.75, ratio: 0.75 });
  assert.equal(discount({ input: 1, output: 1 }, undefined), undefined);
  assert.equal(discount({ input: 1, output: 1 }, { input: 0, output: 1 }), undefined);
  assert.deepEqual([1, 0.7, 0.69, 0.4, 0.39, 0.2, 0.19, undefined].map(band), ['≥7折', '≥7折', '4–6.9折', '4–6.9折', '2–3.9折', '2–3.9折', '<2折', 'none']);
});

test('a regenerated file keeps the models named as overstated', () => {
  assert.deepEqual(buildFile(rows, { date: '2026-12-22', overstated: ['qwen4-max', 'mimo-v2-6-pro'] }).catalog_overstated, ['mimo-v2-6-pro', 'qwen4-max']);
  assert.equal(Object.hasOwn(buildFile(rows, { date: '2026-12-22', overstated: 'odd' }), 'catalog_overstated'), false, 'nothing usable, nothing written');
});

test('the file holds only supplements, and names the confirmed catalog prices', () => {
  const file = buildFile(rows, { date: '2026-12-21', kept: KEPT });
  assert.deepEqual(file, {
    updated: '2026-12-21',
    currency: 'USD',
    models: {
      'gem-half': {
        input: 4, output: 20, cache_read: 0.2, vendor: 'Google', vendor_model: 'gem-half',
        source: 'https://ai.google.dev/gemini-api/docs/models', via: 'https://models.dev/api.json',
        catalog_list: { input: 2, output: 10 },
      },
    },
    // The vendor's price as checked, each dimension apart: gpt-a's cache read agreed with the vendor's. The CNY prices are written back as they are.
    catalog_verified: {
      'glm-cn': KEPT['glm-cn'],
      'gpt-a': { currency: 'USD', input: 2, output: 10, cache_read: 0.2 },
    },
  });
  // Kept by hand: whatever the last file named stays, and nothing is added by the check.
  assert.deepEqual(buildFile(rows, { date: 'x', overstated: ['gpt-a', 'qwen-x', 'gpt-a'] }).catalog_overstated, ['gpt-a', 'qwen-x']);
});

test('a struck-out price above every vendor listing by more than 2% is a candidate for a person to check, nothing more', () => {
  // qwen-x: struck out at 1.791 / 5.3731; the listings say about 1.5 / 4.5.
  assert.equal(aboveListings(row('qwen-x')), true);
  // Confirmed, or within 2% of a listing: not overstated.
  assert.equal(aboveListings(row('gpt-a')), false);
  assert.equal(aboveListings(row('glm-cn')), false);
  assert.equal(aboveListings(row('ds')), false, 'one listing has it (the other is higher)');
  // Below the listings: the catalog understates, the discount shown is smaller than the real one.
  assert.equal(aboveListings(row('gem-half')), false);
  // Not a struck-out price (no promotion): nothing is shown against it anyway.
  assert.equal(aboveListings(row('mimo')), false);
  // No listing to compare with: not named (the backend's own check, not this one).
  for (const id of ['jev', 'lost', 'new-one']) assert.equal(aboveListings(row(id)), false, id);
  // Higher on one side only is enough: the badge takes the less generous side, but the struck-out pair is shown whole.
  const half = { ...row('gpt-a'), list: { input: 2, output: 10.5 } };
  assert.equal(aboveListings(half), true);
  assert.deepEqual(buildFile([], { date: 'x', overstated: [] }).catalog_overstated, [], 'none kept is an empty list, not a missing field');
});

test('the guard holds a price move over 20%, a model gone, and a listing not fetched', () => {
  const prev = buildFile(rows, { date: '2026-12-20', kept: KEPT });
  const same = buildFile(rows, { date: '2026-12-21', kept: KEPT });
  assert.deepEqual(guard(prev, same), []);
  assert.deepEqual(guard(undefined, same), []);

  const small = structuredClone(same);
  small.models['gem-half'].input = 4.8; // +20% exactly: allowed
  assert.deepEqual(guard(prev, small), []);
  const big = structuredClone(same);
  big.models['gem-half'].output = 25; // +25%
  delete big.models['gem-half'].cache_read;
  assert.deepEqual(guard(prev, big), [
    { id: 'gem-half', kind: 'changed', field: 'output', from: 20, to: 25 },
    { id: 'gem-half', kind: 'changed', field: 'cache_read', from: 0.2, to: undefined },
  ]);

  const gone = structuredClone(same);
  delete gone.models['gem-half'];
  delete gone.catalog_verified['gpt-a'];
  assert.deepEqual(guard(prev, gone, ['lost']), [
    { id: 'gem-half', kind: 'gone' },
    { id: 'gpt-a', kind: 'gone' },
    { id: 'lost', kind: 'unfetched' },
  ]);

  // The catalog fixing its own list price moves a model from the supplement to verified: fine.
  const fixed = structuredClone(same);
  delete fixed.models['gem-half'];
  fixed.catalog_verified['gem-half'] = { currency: 'USD', input: 4, output: 20 };
  assert.deepEqual(guard(prev, fixed), []);
});

test('the script checks offline, writes, and keeps the old file when the guard objects', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-prices-'));
  const put = (name, value) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(value)); return f; };
  // A map without the unfetchable model, so the first run is clean.
  const map = structuredClone(MAP);
  delete map.models.lost;
  const run = (extra, { md = MODELS_DEV, ll = LITELLM } = {}) => spawnSync(process.execPath, [
    script, '--catalog', put('catalog.json', { data: { items: CATALOG } }), '--models-dev', put('md.json', md), '--litellm', put('ll.json', ll),
    '--map', put('map.json', map), '--out', path.join(dir, 'out.json'), '--pending', path.join(dir, 'pending.json'), '--date', '2026-12-21', ...extra,
  ], { encoding: 'utf8' });

  // What is kept by hand comes from the last file; here there is nothing of the kind.
  const empty = { updated: '2026-12-01', currency: 'USD', models: {}, catalog_verified: {}, catalog_overstated: [] };
  put('out.json', empty);
  const check = run([]);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /match: 1/);
  assert.match(check.stdout, /not checked by hand[^\n]*\n  glm-cn: catalog 1\.194\/4\.1791/, 'a China listing confirms nothing: a person has to read the page');
  assert.doesNotMatch(check.stdout, /needs checking by hand/, 'no peak-schedule price: nothing to say');
  assert.match(check.stdout, /gem-half: catalog 2\/10 \(pricing\).*→ supplement/);
  assert.match(check.stdout, /to check by hand[^\n]*\n  qwen-x: catalog 1\.791\/5\.3731/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'out.json'), 'utf8')), empty);

  const first = run(['--write']);
  assert.equal(first.status, 0, first.stderr);
  const written = fs.readFileSync(path.join(dir, 'out.json'), 'utf8');
  assert.deepEqual(JSON.parse(written).models, {}, 'the shipped list holds no unconfirmed supplement');
  assert.deepEqual(JSON.parse(written).catalog_overstated, [], 'the check names candidates; it writes none');
  // A list kept by hand survives --write as it is.
  fs.writeFileSync(path.join(dir, 'out.json'), JSON.stringify({ ...JSON.parse(written), catalog_overstated: ['gpt-a'] }));
  const kept = run(['--write']);
  assert.equal(kept.status, 0, kept.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'out.json'), 'utf8')).catalog_overstated, ['gpt-a']);
  const scheduled = { input: 0.15, output: 0.6, cache_read: 0.003, peak_rule: 'deepseek-cn-v1', checked_on: '2026-12-25' };
  fs.writeFileSync(path.join(dir, 'out.json'), JSON.stringify({ ...JSON.parse(written), models: { ds: scheduled } }));
  for (const flags of [['--write'], ['--write', '--with-supplements']]) {
    const write = run(flags);
    assert.equal(write.status, 0, write.stderr);
    const out = JSON.parse(fs.readFileSync(path.join(dir, 'out.json'), 'utf8'));
    assert.deepEqual(out.models.ds, scheduled);
    assert.equal(out.catalog_verified.ds, undefined);
    // Never skipped in silence: a price only a person can check is named on every run.
    assert.match(write.stdout, /needs checking by hand \(需人工核对\)[^\n]*\n  ds: kept 0\.15\/0\.6, checked on 2026-12-25/);
    assert.match(write.stdout, /public holidays[^\n]*2026, 2027/);
  }
  fs.writeFileSync(path.join(dir, 'out.json'), written);
  const pendingFile = () => JSON.parse(fs.readFileSync(path.join(dir, 'pending.json'), 'utf8'));
  assert.deepEqual(Object.keys(pendingFile().models), ['gem-half'], 'it waits in the pending file');

  // Google's price doubles in both sources: held, file untouched, exit 1.
  const md = structuredClone(MODELS_DEV);
  md.google.models['gem-half'].cost = { input: 8, output: 40, cache_read: 0.4 };
  const ll = { ...LITELLM, 'gemini/gem-half': { input_cost_per_token: 0.000008, output_cost_per_token: 0.00004 } };
  const held = run(['--write'], { md, ll });
  assert.equal(held.status, 1);
  assert.match(held.stderr, /gem-half: changed input 4 → 8/);
  assert.equal(fs.readFileSync(path.join(dir, 'out.json'), 'utf8'), written);

  const forced = run(['--write', '--force'], { md, ll });
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(pendingFile().models['gem-half'].input, 8);
  const confirmed = run(['--write', '--force', '--with-supplements'], { md, ll });
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'out.json'), 'utf8')).models['gem-half'].input, 8, 'once confirmed, into the shipped list');

  // An old file that cannot be read: --write stops instead of writing one without its hand-kept list.
  fs.writeFileSync(path.join(dir, 'out.json'), '{"catalog_overstated": [');
  const unreadable = run(['--write']);
  assert.equal(unreadable.status, 2, unreadable.stdout);
  assert.match(unreadable.stderr, /out\.json.*cannot be read/);
  assert.equal(fs.readFileSync(path.join(dir, 'out.json'), 'utf8'), '{"catalog_overstated": [', 'left as it was');
  fs.writeFileSync(path.join(dir, 'out.json'), '[]');
  assert.equal(run(['--write']).status, 2, 'not an object: the same');
  // The hand-kept list there but not a list: not dropped by the rewrite either.
  fs.writeFileSync(path.join(dir, 'out.json'), '{"models": {}, "catalog_overstated": "qwen4-max"}');
  assert.equal(run(['--write']).status, 2, 'a catalog_overstated that is not a list');
  assert.equal(fs.readFileSync(path.join(dir, 'out.json'), 'utf8'), '{"models": {}, "catalog_overstated": "qwen4-max"}');

  // Every source local, so a catalog that cannot be read never waits on the network.
  const broken = spawnSync(process.execPath, [
    script, '--catalog', path.join(dir, 'missing.json'), '--models-dev', put('md.json', MODELS_DEV), '--litellm', put('ll.json', LITELLM),
    '--map', put('map.json', map), '--out', path.join(dir, 'out.json'), '--pending', path.join(dir, 'pending.json'), '--date', '2026-12-21',
  ], { encoding: 'utf8' });
  assert.equal(broken.status, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('only what was checked is written: a cache read the vendor prices differently, or a catalog in another currency, is not', () => {
  const cache = compare([item('gpt-a', 'OpenAI', { input_per_1m: '1.6', output_per_1m: '8', cache_read_per_1m: '0.16' }, promo('2', '10', '50'))], MAP, SRC);
  assert.equal(cache[0].status, 'match', 'input and output agree');
  assert.deepEqual(buildFile(cache, { date: 'x' }).catalog_verified, { 'gpt-a': { currency: 'USD', input: 2, output: 10 } }, 'the struck-out cache read 50 against the vendor\'s 0.2: not checked');
  const cny = compare([item('gpt-a', 'OpenAI', { currency: 'CNY', input_per_1m: '1.6', output_per_1m: '8' }, promo('2', '10'))], MAP, SRC);
  assert.notEqual(cny[0].status, 'match', 'a CNY figure is never the USD listing\'s');
  assert.deepEqual(buildFile(cny, { date: 'x' }).catalog_verified, {});
  // The guard reads a file from before 0.10, whose catalog_verified was a list of names.
  const now = buildFile(rows, { date: 'x' });
  assert.deepEqual(guard({ models: {}, catalog_verified: ['gpt-a'] }, now), []);
});

test('CNY prices are kept by hand: every run lists each with its page and date, says when the catalog no longer agrees, and never rewrites them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-cny-'));
  const put = (name, value) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(value)); return f; };
  const out = path.join(dir, 'out.json');
  const map = structuredClone(MAP);
  delete map.models.lost;
  const catalog_verified = { ...KEPT_RATE, 'glm-cn': { ...KEPT['glm-cn'], unconfirmed: ['cache_read'] }, 'cn-gone': cny(1, 2) };
  const run = (items, extra = []) => {
    fs.writeFileSync(out, JSON.stringify({ updated: '2026-12-01', currency: 'USD', models: {}, catalog_verified, catalog_overstated: [] }));
    return spawnSync(process.execPath, [script, '--catalog', put('catalog.json', items), '--models-dev', put('md.json', MODELS_DEV), '--litellm', put('ll.json', LITELLM),
      '--map', put('map.json', map), '--out', out, '--pending', path.join(dir, 'pending.json'), '--date', '2026-12-27', ...extra], { encoding: 'utf8' });
  };
  // At 6.5 the catalog's figures are 3% from models.dev's: the CNY prices are still those.
  const at = (rate, [i, o]) => promo(String(Number((i / rate).toFixed(4))), String(Number((o / rate).toFixed(4))));
  const moved = (rate, glm = [8, 28]) => [
    item('glm-cn', 'Z.ai', { input_per_1m: '0.4', output_per_1m: '1.6' }, at(rate, glm)),
    item('cn-1', 'Kimi', { input_per_1m: '1', output_per_1m: '5' }, at(rate, [13, 68])),
    item('cn-2', 'StepFun', { input_per_1m: '1', output_per_1m: '5' }, at(rate, [20, 100])),
  ];
  const fine = run(moved(6.5), ['--write']);
  assert.equal(fine.status, 0, fine.stderr);
  assert.match(fine.stdout, /needs checking by hand \(需人工核对\): CNY prices[^\n]*\n  the catalog converts CNY at 6\.5 per USD today/);
  assert.match(fine.stdout, /\n  glm-cn: CNY 8\/28, cache read 2, checked on 2026-12-26, https:\/\/example\.invalid\/pricing; not on the vendor's page: cache_read; catalog 1\.2308\/4\.3077 is that price\n/);
  assert.match(fine.stdout, /\n  cn-gone: CNY 1\/2[^\n]*not in the catalog/);
  assert.doesNotMatch(fine.stdout, /NEEDS ACTION|is another price/);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')).catalog_verified, catalog_verified);
  // The vendor, and the catalog with it, now asks CNY 9 / 30: named, and left for a person.
  const off = run(moved(6.5, [9, 30]), ['--write']);
  assert.equal(off.status, 3, 'done, but not in silence');
  assert.match(off.stdout, /glm-cn: [^\n]*is NOT that price \(about CNY 9\/30\)/);
  const last = off.stdout.trimEnd().split('\n\n').at(-1);
  assert.match(last, /^(NEEDS ACTION|worth a look)/, 'after everything else, the file written included');
  assert.match(off.stdout, /\nNEEDS ACTION[^\n]*\n[^]*  glm-cn: catalog 1\.3846\/4\.6154 \(about CNY 9\/30\) is not the CNY 8\/28 checked on 2026-12-26/);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')).catalog_verified['glm-cn'].input, 8);
  const none = run(moved(6.5).slice(0, 1));
  assert.match(none.stdout, /gives no single CNY rate today/);
  assert.equal(none.status, 3);
  assert.match(none.stdout, /\nNEEDS ACTION[^\n]*\n  no single CNY rate in the catalog \(Z\.ai 6\.500; /);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The catalog's and models.dev's figures of three vendors' CNY prices, each at a rate and a factor of its own. */
const listed = ({ catalog = 6.6, listing = 6.69, up = {} } = {}) => {
  const kept = { 'glm-a': cny(8, 28, { vendor: 'Z.ai' }), 'glm-b': cny(4, 18, { vendor: 'Z.ai' }), 'kimi-a': cny(20, 100, { vendor: 'Kimi' }), 'step-a': cny(7, 20, { vendor: 'StepFun' }) };
  const at = (value, rate, factor = 1) => Number((value * factor / rate).toFixed(4));
  const items = Object.entries(kept).map(([id, p]) => item(id, p.vendor, { input_per_1m: '0.1', output_per_1m: '0.2' }, promo(String(at(p.input, catalog, up.catalog)), String(at(p.output, catalog, up.catalog)))));
  const models = Object.fromEntries(Object.entries(kept).map(([id, p]) => [id, { cost: { input: at(p.input, listing, up[p.vendor] ?? up[id]), output: at(p.output, listing, up[p.vendor] ?? up[id]) } }]));
  const map = { models: Object.fromEntries(Object.entries(kept).map(([id, p]) => [id, { vendor: p.vendor, models_dev: [`stepfun/${id}`], litellm: [] }])) };
  return { kept, items, map, sources: { modelsDev: { stepfun: { models } }, litellm: {} } };
};
const listingOf = (options) => { const { kept, items, map, sources } = listed(options); return listingCheck(compare(items, map, sources, kept)); };

test('models.dev\'s China listings are compared at their common rate: a vendor that moved all its prices by one factor shows', () => {
  assert.deepEqual(listingOf(), { rate: 6.69, off: [] });
  for (const factor of [1.05, 0.93, 1.2]) {
    assert.deepEqual(listingOf({ up: { 'Z.ai': factor } }).off.map(({ id }) => id), ['glm-a', 'glm-b'], `the vendor, ×${factor}`);
    assert.deepEqual(listingOf({ up: { 'glm-a': factor } }).off.map(({ id }) => id), ['glm-a'], `one model, ×${factor}`);
  }
  // models.dev converts at the rate of the day each was entered: 1% is that, not a price.
  assert.deepEqual(listingOf({ up: { 'Z.ai': 1.01 } }).off, []);
  // Two vendors, one of them moved: which one cannot be told.
  const { kept, items, map, sources } = listed({ up: { 'Z.ai': 1.05 } });
  assert.deepEqual(listingCheck(compare(items, map, sources, kept).filter(({ id }) => id !== 'step-a')), { off: [] });
});

test('a whole catalog 5% too high, which it cannot tell from another rate, shows against models.dev\'s rate', () => {
  assert.equal(listingOf({ up: { catalog: 1.05 } }).gap.toFixed(3), '-0.060');
  assert.equal(listingOf({ catalog: 6.5 }).gap, undefined, 'the usual distance between the two');
});

test('what needs a person comes last and sets the exit status; a listing that differs is named and does not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-act-'));
  const put = (name, value) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(value)); return f; };
  const run = ({ kept, items, map, sources }, checked = {}) => spawnSync(process.execPath, [script, '--catalog', put('catalog.json', items), '--models-dev', put('md.json', sources.modelsDev), '--litellm', put('ll.json', {}),
    '--map', put('map.json', map), '--out', put('out.json', { updated: '2026-12-01', currency: 'USD', models: {}, catalog_verified: { ...kept, ...checked }, catalog_overstated: [] }), '--pending', path.join(dir, 'pending.json')], { encoding: 'utf8' });
  const quiet = run(listed());
  assert.deepEqual([quiet.status, /NEEDS ACTION|worth a look/.test(quiet.stdout)], [0, false], quiet.stdout);
  const look = run(listed({ up: { 'Z.ai': 1.05 } }));
  assert.equal(look.status, 0);
  assert.match(look.stdout, /\nworth a look[^\n]*\n  glm-a: [^\n]*about CNY 8\.4\/29\.4 at the listings' common rate[^\n]*\n  glm-b: [^\n]*\n$/);
  assert.match(run(listed({ up: { catalog: 1.05 } })).stdout, /\nworth a look[^\n]*\n  the catalog converts CNY at 6\.286, models\.dev at about 6\.69[^\n]*\n$/);
  // One price of a vendor's moved: that one is named, and the vendor's other one is still official.
  const one = listed();
  one.items[1] = item('glm-b', 'Z.ai', { input_per_1m: '0.1', output_per_1m: '0.2' }, promo('0.7', '3.1'));
  const split = run(one);
  assert.equal(split.status, 3);
  assert.match(split.stdout, /\nNEEDS ACTION[^\n]*\n  glm-b: [^\n]*\n$/);
  assert.match(split.stdout, /\n  glm-a: [^\n]*is that price\n/);
  // Too few vendors left to tell the rate: the one without a say is named.
  const two = listed();
  two.items = [one.items[0], one.items[1], two.items[2]];
  assert.match(run(two).stdout, /\n  no single CNY rate in the catalog \(Kimi 6\.600; no say from Z\.ai, whose own prices give more than one; /);
  // A price checked in USD that the catalog moved away from.
  const usd = listed();
  usd.items.push(item('gpt-a', 'OpenAI', { input_per_1m: '1', output_per_1m: '5' }, promo('3', '15')));
  const moved = run(usd, { 'gpt-a': { currency: 'USD', input: 2, output: 10 } });
  assert.equal(moved.status, 3);
  assert.match(moved.stdout, /\n  gpt-a: catalog 3\/15 USD is not the 2\/10 USD checked: shown as the list price\n$/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('--out naming a new file keeps the CNY prices, from the shipped list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-new-'));
  const put = (name, value) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(value)); return f; };
  const { items, map, sources } = listed();
  const out = path.join(dir, 'new.json');
  const run = (extra) => spawnSync(process.execPath, [script, '--catalog', put('catalog.json', items), '--models-dev', put('md.json', sources.modelsDev), '--litellm', put('ll.json', {}),
    '--map', put('map.json', map), '--out', out, '--pending', path.join(dir, 'pending.json'), '--date', '2026-12-30', '--write', ...extra], { encoding: 'utf8' });
  // Against the shipped list this little catalog has lost most models: held, as it would be in place.
  assert.equal(run([]).status, 1);
  assert.equal(fs.existsSync(out), false);
  run(['--force']);
  const shipped = JSON.parse(fs.readFileSync(new URL('../data/official-prices.json', import.meta.url), 'utf8'));
  const written = JSON.parse(fs.readFileSync(out, 'utf8'));
  const inCny = (file) => Object.fromEntries(Object.entries(file.catalog_verified).filter(([, one]) => one.currency === 'CNY'));
  assert.equal(Object.keys(inCny(written)).length, 23);
  assert.deepEqual(inCny(written), inCny(shipped));
  assert.deepEqual(written.models, shipped.models);
  // Written on the 30th, the CNY prices are still those of the day a person read them, and the page's date with them.
  assert.equal(written.updated, '2026-12-30');
  assert.equal(parseOfficial(written).since, '2026-12-25');
  fs.rmSync(dir, { recursive: true, force: true });
});
