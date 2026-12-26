/**
 * Official prices of the models priced in CNY, when the catalog's exchange rate
 * moves (lib/official.js catalogRate, officialsOf). The catalog keeps CNY prices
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
import { CNY_RATE, catalogRate, discountFor, loadOfficial, officialsOf, parseOfficial } from '../lib/official.js';
import { parseCatalog } from '../lib/pricing.js';
import { PICKS, bannerPrices, cents, compareRecord, eligible } from '../scripts/banner-prices-lib.mjs';

const SHIPPED = loadOfficial(new URL('../data/official-prices.json', import.meta.url));
const CNY = [...SHIPPED.verified].filter(([, seen]) => seen.currency === 'CNY');
const RATES = [6.7, 6.6, 6.5, 6.3];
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

test('at 6.7, 6.6, 6.5 and 6.3 every CNY model stays official, at the USD figures of that catalog', () => {
  const usd = [];
  for (const rate of RATES) {
    const items = catalogAt(rate);
    const table = tableOf(items);
    assert.equal(catalogRate(table.prices, SHIPPED), rate);
    const of = officialsOf(table, SHIPPED);
    for (const [id, seen] of CNY) {
      const got = of(id);
      const { promotion } = items.find((one) => one.model_id === id);
      assert.equal(got.official, true, `${id} at ${rate}`);
      assert.deepEqual([got.input, got.output], [Number(promotion.original_input_per_1m), Number(promotion.original_output_per_1m)], `${id}: the struck-out price the website shows`);
      assert.ok(Math.abs(got.cacheRead - seen.cacheRead / rate) < 1e-5, `${id}: cache read at the same rate`);
      assert.deepEqual([got.checkedOn, got.cny.input, got.cny.output, got.cny.rate], ['2026-12-26', seen.input, seen.output, rate]);
      assert.equal(got.cny.unconfirmed, id === 'minimax-m2.7' ? true : undefined, id);
    }
    usd.push(of('kimi-k3.1-pro').output);
    // The USD ones are asked nothing about a rate: the figures checked, as ever.
    assert.deepEqual(of('gpt-5.5'), { input: 5, output: 30, cacheRead: 0.5, from: 'catalog', official: true, currency: 'USD', checked: { input: 5, output: 30, cacheRead: 0.5 }, checkedOn: SHIPPED.updated });
  }
  assert.deepEqual(usd, [10.1493, 10.303, 10.4615, 10.7937]);
});

test('every part that asks gives the same answer at each rate: the Models page, the picker, a new call, Insight and the banner', async () => {
  const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000 };
  for (const rate of RATES) {
    // One vendor price has changed too: list price everywhere, or official nowhere.
    const items = catalogAt(rate, { 'glm-5.4': [9, 30, 2] });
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
      const official = id !== 'glm-5.4';
      assert.equal(entry.official, official, `${id} at ${rate}`);
      assert.deepEqual([page[id].official, page[id].discount.official, page[id].input], [official, official, entry.input], `${id}: the page`);
      assert.deepEqual(badges.get(id), modelBadge({ discount: discountFor(table.prices[id], entry) }), `${id}: the picker`);
      const call = calls.find((one) => one.model === id);
      const cost = entry.input + entry.output + entry.cacheRead;
      if (official) assert.ok(Math.abs(call.official - cost) < 1e-6, `${id}: a call, ${call.official} against ${cost}`);
      else assert.equal(call.official, undefined, `${id}: a call`);
      assert.equal(insight[id]?.o.input, official ? entry.input : undefined, `${id}: Insight`);
      assert.equal(banner.get(id)?.official, official ? cents(entry.output) : undefined, `${id}: the banner`);
    }
  }
});

test('a vendor price that changed is the list price, whichever figure moved; the others stay official', () => {
  const cache = 2;
  for (const rate of RATES) {
    for (const [why, to] of [['both', [9, 30, cache]], ['input alone', [8.5, 28, cache]], ['output alone', [8, 29, cache]], ['both by one factor', [8.8, 30.8, cache]], ['one per cent', [8.08, 28.28, cache]]]) {
      const table = tableOf(catalogAt(rate, { 'glm-5.3': to }));
      const got = officialsOf(table, SHIPPED)('glm-5.3');
      assert.equal(got.official, false, `${why} at ${rate}`);
      assert.equal(got.input, Number(four(to[0] / rate)), 'still shown, as the list price');
      assert.equal(officialIds(table).length, CNY.length + 1, `${why}: every other one`);
    }
  }
});

test('input and output at two rates: the list price', () => {
  const items = catalogAt(6.6).map((one) => (one.model_id === 'kimi-k3' ? item('kimi-k3', [20 / 6.6, 100 / 6.7, 2 / 6.6]) : one));
  const of = officialsOf(tableOf(items), SHIPPED);
  assert.equal(of('kimi-k3').official, false);
  assert.equal(of('kimi-k3.1-pro').official, true);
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
  assert.equal(rateOf(only(6.6, ['kimi-k3', 'glm-5.4'])), 6.6, 'two that agree');
  assert.equal(rateOf([...only(6.6, ['kimi-k3']), ...only(6.7, ['glm-5.4'])]), undefined, 'two that do not');
  // Halfway through a change of rate, as many each way: no guess. Once more than half have moved, the rest are the odd ones.
  const half = ['kimi-k3', 'glm-5.4'];
  const mixed = [...only(6.6, half), ...only(6.7, ['kimi-k2.6', 'glm-5'])];
  assert.deepEqual(officialIds(tableOf(mixed)), []);
  assert.deepEqual(officialIds(tableOf([...mixed, ...only(6.6, ['minimax-m4'])])).sort(), [...half, 'minimax-m4'].sort());
  // Not the vendor's own page: minimax-m2.7 follows the rate, it does not help to set it.
  assert.equal(rateOf(only(6.6, ['kimi-k3', 'minimax-m2.7'])), undefined);
  assert.equal(officialsOf(tableOf(only(6.6, [...half, 'minimax-m2.7'])), SHIPPED)('minimax-m2.7').official, true);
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
  const list = parseOfficial({ catalog_verified: { tiny: { currency: 'CNY', input: 0.13, output: 0.13 }, 'glm-5': { currency: 'CNY', input: 4, output: 18 }, 'glm-5.4': { currency: 'CNY', input: 8, output: 28 } } });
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
