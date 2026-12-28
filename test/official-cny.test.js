/**
 * Official prices of the models priced in CNY, when the catalog's exchange rate
 * moves (lib/official.js catalogRates, officialsOf). The catalog keeps CNY prices
 * converted at a fixed rate the site changes now and then: 6.7, then 6.6 from
 * 2026-12-26. The same catalog is built here at four rates and read by every
 * part that asks whether a price is official.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startPlugin } from './support/host.js';
import { badgesFor, modelBadge } from '../lib/badges.js';
import { checkedPrices } from '../lib/insight-price.js';
import { CNY_RATE, catalogRate, catalogRates, discountFor, loadOfficial, officialAtCall, officialOnly, officialsOf, parseOfficial } from '../lib/official.js';
import { parseCatalog } from '../lib/pricing.js';
import { PICKS, bannerPrices, cents, compareRecord, eligible } from '../scripts/banner-prices-lib.mjs';

const SHIPPED = loadOfficial(new URL('../data/official-prices.json', import.meta.url));
const CNY = [...SHIPPED.verified].filter(([, seen]) => seen.currency === 'CNY');
const RATES = [6.7, 6.6, 6.5, 6.3];
/** The models with a price from the vendor itself: all but minimax-m2.7, whose prices are a third party's. */
const OFFICIAL = CNY.filter(([id]) => id !== 'minimax-m2.7');
const idsOf = (vendor) => OFFICIAL.filter(([, seen]) => seen.vendor === vendor).map(([id]) => id);
const but = (gone) => OFFICIAL.map(([id]) => id).filter((id) => id !== gone).sort();
/** The CNY prices of these models, times `factor`. */
const times = (ids, factor) => Object.fromEntries(CNY.filter(([id]) => ids.includes(id)).map(([id, seen]) => [id, [seen.input * factor, seen.output * factor, seen.cacheRead * factor]]));
const cnyOfficial = (items) => officialIds(tableOf(items)).filter((id) => SHIPPED.verified.get(id).currency === 'CNY').sort();
/** As the catalog writes a price: four decimals. */
const four = (value) => value.toFixed(4);
const OFF = 0.6;

/** A catalog item: struck out at `was` (USD, input / output / cache read), billed at `off` of it. */
const item = (id, [input, output, cacheRead], off = OFF) => ({
  model_id: id, output_modalities: ['text'],
  pricing: { mode: 'token', currency: 'USD', input_per_1m: four(input * off), output_per_1m: four(output * off), cache_read_per_1m: four(cacheRead * off) },
  promotion: { original_input_per_1m: four(input), original_output_per_1m: four(output), original_cache_read_per_1m: four(cacheRead) },
});
/** Every model checked in CNY, at `rate`, then the USD ones. `change` gives other CNY prices for some. */
const catalogAt = (rate, change = {}) => [
  ...CNY.map(([id, seen]) => item(id, (change[id] ?? [seen.input, seen.output, seen.cacheRead]).map((cny) => cny / rate))),
  item('gpt-5.5', [5, 30, 0.5], 0.79), item('claude-sonnet-5', [2, 10, 0.2], 0.85),
];
const tableOf = (items) => ({ ...parseCatalog(items), hidden: [], fetchedAt: 1 });
const officialIds = (table, list = SHIPPED) => { const of = officialsOf(table, list); return Object.keys(table.prices).filter((id) => of(id)?.official); };

test('at 6.7, 6.6, 6.5 and 6.3 every CNY model with a price from the vendor stays official, at the USD figures of that catalog', () => {
  const usd = [];
  for (const rate of RATES) {
    const items = catalogAt(rate);
    const table = tableOf(items);
    assert.equal(catalogRate(table.prices, SHIPPED), rate);
    const of = officialsOf(table, SHIPPED);
    for (const [id, seen] of OFFICIAL) {
      const got = of(id);
      const { promotion } = items.find((one) => one.model_id === id);
      assert.equal(got.official, true, `${id} at ${rate}`);
      assert.deepEqual([got.input, got.output], [Number(promotion.original_input_per_1m), Number(promotion.original_output_per_1m)], `${id}: the struck-out price the website shows`);
      if (seen.unconfirmed) assert.equal(got.cacheRead, undefined, `${id}: a cache read the vendor does not list`);
      else assert.ok(Math.abs(got.cacheRead - seen.cacheRead / rate) < 1e-5, `${id}: cache read at the same rate`);
      assert.deepEqual([got.checkedOn, got.cny.input, got.cny.output, got.cny.rate], ['2026-12-26', seen.input, seen.output, rate]);
    }
    assert.deepEqual([of('minimax-m2.7').official, of('minimax-m2.7').cny, of('minimax-m2.7').checkedOn], [false, undefined, undefined], 'the list price, with no day it was checked');
    usd.push(of('kimi-k3.1-pro').output);
    // The USD ones are asked nothing about a rate: the figures checked, as ever.
    assert.deepEqual(of('gpt-5.5'), { input: 5, output: 30, cacheRead: 0.5, from: 'catalog', official: true, currency: 'USD', checked: { input: 5, output: 30, cacheRead: 0.5 }, checkedOn: SHIPPED.updated });
  }
  assert.deepEqual(usd, [10.1493, 10.303, 10.4615, 10.7937]);
});

test('a hidden model has no say in the exchange rate', () => {
  const table = tableOf(catalogAt(6.6));
  const ids = [...SHIPPED.verified].filter(([id, seen]) => seen.currency === 'CNY' && table.prices[id]?.original).map(([id]) => id);
  assert.ok(ids.length > 2 && officialsOf(table, SHIPPED)(ids[0]).cny);
  // All but one vendor's models hidden: one vendor alone gives no rate.
  const vendor = SHIPPED.verified.get(ids[0]).vendor;
  const hidden = ids.filter((id) => SHIPPED.verified.get(id).vendor !== vendor);
  assert.equal(officialsOf({ ...table, hidden }, SHIPPED)(ids[0]).official, false);
});

test('every part that asks gives the same answer at each rate: the Models page, the picker, a new call, Insight and the banner', async () => {
  const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000 };
  for (const rate of RATES) {
    // One vendor's prices have changed too: list price everywhere, or official nowhere.
    const items = catalogAt(rate, times(idsOf('StepFun'), 1.1));
    const table = tableOf(items);
    const of = officialsOf(table, SHIPPED);
    process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-cny-'));
    globalThis.fetch = async (u) => {
      const url = String(u);
      if (url.includes('/v1/models')) return Response.json({ data: items.map(({ model_id }) => ({ id: model_id, public_protocols: ['openai_chat_completions'] })) });
      if (url.includes('site-announcements') || url.includes('include_hidden')) return Response.json({ data: { items: [] } });
      return Response.json({ data: { items } });
    };
    const plugin = startPlugin({ key: 'test-key-only' });
    const page = (await plugin.call('pricing')).value.official.models;
    for (const { model_id: model } of items) plugin.adapter.host.onUsage({ provider: 'modelgo', model, sessionId: 'S', time: Date.now(), usage });
    const { calls } = (await plugin.call('sessionUsage', { sessionId: 'S' })).value;
    await plugin.dispose();
    const badges = badgesFor({ ids: Object.keys(table.prices), table, list: SHIPPED, seen: new Set(Object.keys(table.prices)), now: 1 });
    const insight = checkedPrices(table, SHIPPED);
    const banner = new Map(eligible(items, SHIPPED).map((one) => [one.id, one]));
    for (const { model_id: id } of items) {
      const entry = of(id);
      const official = id !== 'minimax-m2.7' && !id.startsWith('step-');
      assert.equal(entry.official, official, `${id} at ${rate}`);
      assert.deepEqual([page[id].official, page[id].discount.official, page[id].input], [official, official, entry.input], `${id}: the page`);
      assert.deepEqual(badges.get(id), modelBadge({ discount: discountFor(table.prices[id], entry) }), `${id}: the picker`);
      const call = calls.find((one) => one.model === id);
      const cost = entry.input + entry.output + entry.cacheRead;
      // Every call here reads the cache: Qwen's, whose cache read is not known from the vendor, are not compared.
      const compared = official && !id.startsWith('qwen');
      if (compared) assert.ok(Math.abs(call.official - cost) < 1e-6, `${id}: a call, ${call.official} against ${cost}`);
      else assert.equal(call.official, undefined, `${id}: a call`);
      assert.equal(insight[id]?.o.input, official ? entry.input : undefined, `${id}: Insight`);
      assert.equal(banner.get(id)?.official, official ? cents(entry.output) : undefined, `${id}: the banner`);
    }
  }
});

test('one model whose price changed is the list price, by itself: its vendor loses its say in the rate, not its other models their official price', () => {
  const cache = 2;
  for (const rate of RATES) {
    for (const [why, to] of [['both', [9, 30, cache]], ['input alone', [8.5, 28, cache]], ['output alone', [8, 29, cache]], ['both by one factor', [8.8, 30.8, cache]], ['one per cent', [8.08, 28.28, cache]]]) {
      const table = tableOf(catalogAt(rate, { 'glm-5.3': to }));
      const got = officialsOf(table, SHIPPED)('glm-5.3');
      assert.equal(got.official, false, `${why} at ${rate}`);
      assert.equal(got.input, Number(four(to[0] / rate)), 'still shown, as the list price');
      assert.deepEqual([...catalogRates(table.prices, SHIPPED).split], ['Z.ai']);
      assert.deepEqual(cnyOfficial(catalogAt(rate, { 'glm-5.3': to })), but('glm-5.3'), `${why}: every other model`);
    }
  }
  // Kimi changes a model that is not on the banner: the one that is stays official, and the banner's check passes.
  const before = catalogAt(6.6);
  const after = catalogAt(6.6, { 'kimi-k3': [22, 110, 2.2] });
  assert.ok(!PICKS.includes('kimi-k3'));
  assert.deepEqual([officialsOf(tableOf(after), SHIPPED)('kimi-k3').official, officialsOf(tableOf(after), SHIPPED)('kimi-k3.1-pro').official], [false, true]);
  assert.deepEqual(compareRecord(bannerPrices(before, SHIPPED), after, SHIPPED).problems, []);
  // Input and output of one model at two rates: the same.
  const items = catalogAt(6.6).map((one) => (one.model_id === 'kimi-k3' ? item('kimi-k3', [20 / 6.6, 100 / 6.7, 2 / 6.6]) : one));
  assert.deepEqual(cnyOfficial(items), but('kimi-k3'));
});

test('a vendor that moves all its prices by one factor is not a change of rate', () => {
  const only = (ids, items) => items.filter(({ model_id: id }) => ids.includes(id));
  const glm = idsOf('Z.ai');
  assert.ok(glm.length >= 6);
  // The only vendor left with struck-out prices, all up 5%: nothing tells that from another rate, so none is official.
  assert.deepEqual(cnyOfficial(only(glm, catalogAt(6.6, times(glm, 1.05)))), []);
  // Nor when they did not move: one vendor alone never sets the rate.
  assert.deepEqual(cnyOfficial(only(glm, catalogAt(6.6))), []);
  // Most of the models, up 5%, beside two vendors that did not move: they set the rate, and only the one that moved falls back.
  const few = ['kimi-k3', 'minimax-m4'];
  assert.deepEqual(cnyOfficial(only([...glm, ...few], catalogAt(6.6, times(glm, 1.05)))), few);
  // Two models of one vendor, both 8% up.
  assert.deepEqual(cnyOfficial(only(['glm-5.3', 'glm-5.4'], catalogAt(6.6, times(glm, 1.08)))), []);
});

test('known limit: every price in the catalog 5% too high looks like another rate, and stays official', () => {
  // Nothing in the catalog tells the two apart. scripts/official-prices.mjs does, by setting its rate against models.dev's
  // (test/official-prices.test.js), and so does reading the vendors' pages, which that script asks for on every run.
  const all = catalogAt(6.6, times(CNY.map(([id]) => id), 1.05));
  assert.equal(catalogRate(tableOf(all).prices, SHIPPED), 6.286);
  assert.deepEqual(cnyOfficial(all), OFFICIAL.map(([id]) => id).sort());
});

test('a price that is not from the vendor is never official: the whole model, or a Qwen call that reads the cache', () => {
  const table = tableOf(catalogAt(6.6));
  const of = officialsOf(table, SHIPPED);
  const cost = (id, usage) => officialAtCall(table.prices[id], officialOnly(of(id)), { outputTokens: 1000, ...usage }, Date.now());
  assert.equal(cost('minimax-m2.7', { inputTokens: 1000 }), undefined);
  for (const id of idsOf('Qwen')) {
    assert.ok(cost(id, { inputTokens: 1000 }) > 0, `${id}: input and output are the vendor's`);
    assert.equal(cost(id, { inputTokens: 1000, cacheReadTokens: 1 }), undefined, `${id}: left out whole, not in part`);
  }
  assert.ok(cost('glm-5.4', { inputTokens: 1000, cacheReadTokens: 1 }) > 0);
});

test('a cache read that is not the CNY one at the same rate is left out; input and output stay official', () => {
  const of = officialsOf(tableOf(catalogAt(6.6, { 'kimi-k3': [20, 100, 2.1] })), SHIPPED);
  assert.deepEqual([of('kimi-k3').official, of('kimi-k3').cacheRead], [true, undefined]);
  // Within the fourth decimal: CNY 0.1 at 6.6 is 0.01515, listed as 0.0152.
  assert.equal(of('minimax-m3.1-flash').cacheRead, 0.0151515);
});

test('a catalog that does not tell one rate has none, and no CNY price is official in it', () => {
  const only = (rate, ids) => catalogAt(rate).filter(({ model_id: id }) => ids.includes(id));
  const rateOf = (items) => catalogRate(tableOf(items).prices, SHIPPED);
  assert.equal(rateOf(only(6.6, ['kimi-k3'])), undefined, 'one model alone');
  assert.deepEqual(officialIds(tableOf(only(6.6, ['kimi-k3', 'gpt-5.5']))), ['gpt-5.5'], 'the USD one is not concerned');
  assert.equal(rateOf(only(6.6, ['kimi-k3', 'kimi-k3.1-pro'])), undefined, 'two of one vendor');
  assert.equal(rateOf(only(6.6, ['kimi-k3', 'glm-5.4'])), 6.6, 'two vendors that agree');
  assert.equal(rateOf([...only(6.6, ['kimi-k3']), ...only(6.7, ['glm-5.4'])]), undefined, 'two that do not');
  // Halfway through a change of rate, as many vendors each way: no guess. Once more than half have moved, the rest are the odd ones.
  const half = ['kimi-k3', 'glm-5.4'];
  const mixed = [...only(6.6, half), ...only(6.7, ['minimax-m4', 'step-5'])];
  assert.deepEqual(officialIds(tableOf(mixed)), []);
  assert.deepEqual(officialIds(tableOf([...mixed, ...only(6.6, ['qwen4-max'])])).sort(), [...half, 'qwen4-max'].sort());
  // Models do not count, vendors do: five of Kimi's and GLM's at 6.7 do not outvote three vendors at 6.6.
  const three = ['minimax-m4', 'step-5', 'qwen4-max'];
  assert.deepEqual(officialIds(tableOf([...only(6.7, ['kimi-k3', 'kimi-k2.6', 'glm-5', 'glm-5.1', 'glm-5.4']), ...only(6.6, three)])).sort(), [...three].sort());
  // A vendor caught halfway itself has no say either way; those of its prices that are at the others' rate are official.
  const caught = [...only(6.6, ['glm-5.4', 'step-5', 'kimi-k3']), ...only(6.7, ['kimi-k2.6'])];
  assert.deepEqual(officialIds(tableOf(caught)).sort(), ['glm-5.4', 'kimi-k3', 'step-5']);
  // Not the vendor's own price: minimax-m2.7 does not help to set the rate, nor follow it.
  assert.equal(rateOf(only(6.6, ['kimi-k3', 'minimax-m2.7'])), undefined);
  assert.equal(officialsOf(tableOf(only(6.6, [...half, 'minimax-m2.7'])), SHIPPED)('minimax-m2.7').official, false);
  // Outside the range no rate is believed, however many agree.
  for (const [rate, ok] of [[5.9, false], [CNY_RATE.min, true], [CNY_RATE.max, true], [7.6, false]]) assert.equal(rateOf(catalogAt(rate)), ok ? rate : undefined, rate);
  // A catalog in CNY needs none: the figures are compared as they are.
  const cny = tableOf(catalogAt(1).map((one) => ({ ...one, pricing: { ...one.pricing, currency: 'CNY' } })));
  assert.equal(catalogRate(cny.prices, SHIPPED), undefined);
  assert.equal(officialsOf(cny, SHIPPED)('kimi-k3').official, true);
  // No list, or a broken one.
  assert.equal(catalogRate(tableOf(catalogAt(6.6)).prices, undefined), undefined);
  assert.equal(officialsOf(tableOf(catalogAt(6.6)), { ...parseOfficial(undefined), broken: true })('kimi-k3'), undefined);
});

test('the catalog\'s own rounding never costs a model its official price, down to two cents per million', () => {
  const list = parseOfficial({ catalog_verified: { tiny: { currency: 'CNY', vendor: 'T', input: 0.13, output: 0.13 }, 'glm-5': { currency: 'CNY', vendor: 'A', input: 4, output: 18 }, 'glm-5.4': { currency: 'CNY', vendor: 'B', input: 8, output: 28 } } });
  for (let rate = 6.02; rate <= 7.48; rate += 0.01) {
    const at = (id, a, b) => item(id, [a / rate, b / rate, 0.001]);
    const table = tableOf([at('tiny', 0.13, 0.13), at('glm-5', 4, 18), at('glm-5.4', 8, 28)]);
    assert.deepEqual(officialIds(table, list).sort(), ['glm-5', 'glm-5.4', 'tiny'], rate.toFixed(2));
  }
});

test('the banner at each rate: today\'s figures can be drawn, and one drawn at another rate says what to redraw', () => {
  const drawn = RATES.map((rate) => ({ rate, items: catalogAt(rate), record: bannerPrices(catalogAt(rate), SHIPPED) }));
  for (const { rate, items, record } of drawn) {
    assert.equal(record.rate, rate);
    assert.deepEqual(record.rows.map(({ id }) => id), [...PICKS]);
    assert.deepEqual(compareRecord(record, items, SHIPPED).problems, [], `drawn at ${rate}, read at ${rate}`);
    for (const other of drawn.filter((one) => one.rate !== rate)) {
      const { problems } = compareRecord(record, other.items, SHIPPED);
      assert.ok(problems.length >= 1 && problems.every((line) => /^kimi-k3\.1-pro: (official|modelgo|off) is [\d.]+ on the banner, [\d.]+ today$/.test(line)), `${rate} against ${other.rate}: ${problems.join('; ')}`);
    }
  }
});

test('a call keeps the official cost of the rate it was made at; the next one, after the rate moved, has its own', async () => {
  process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-cny-kept-'));
  let items = catalogAt(6.7);
  globalThis.fetch = async (u) => {
    const url = String(u);
    if (url.includes('/v1/models')) return Response.json({ data: [{ id: 'qwen3.8-max', public_protocols: ['openai_chat_completions'] }] });
    if (url.includes('site-announcements') || url.includes('include_hidden')) return Response.json({ data: { items: [] } });
    return Response.json({ data: { items } });
  };
  const plugin = startPlugin({ key: 'test-key-only' });
  const costs = async () => (await plugin.call('sessionUsage', { sessionId: 'S' })).value.calls.map((call) => call.official).sort((a, b) => a - b);
  const record = (time) => plugin.adapter.host.onUsage({ provider: 'modelgo', model: 'qwen3.8-max', sessionId: 'S', time, usage: { inputTokens: 1_000_000 } });
  await plugin.call('pricing');
  record(Date.now() - 1000);
  assert.deepEqual(await costs(), [1.791]);
  items = catalogAt(6.5);
  await plugin.call('pricing', { refresh: true });
  assert.deepEqual(await costs(), [1.791], 'the call already made');
  record(Date.now());
  assert.deepEqual(await costs(), [1.791, 1.8462]);
  await plugin.dispose();
});

test('one vendor written two ways has one vote', () => {
  const written = { ...SHIPPED, verified: new Map([...SHIPPED.verified].map(([id, seen]) => [id, ['glm-5', 'glm-5.1', 'glm-5.2'].includes(id) ? { ...seen, vendor: ' Z.AI ' } : seen])) };
  const glm = idsOf('Z.ai');
  const { prices } = tableOf(catalogAt(6.6, times(glm, 1.05)).filter(({ model_id: id }) => glm.includes(id)));
  const { rate, given } = catalogRates(prices, written);
  assert.deepEqual([rate, given.size], [undefined, 1]);
});
