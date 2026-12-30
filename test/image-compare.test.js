/**
 * Comparing image models and what is kept beside each picture (lib/image-compare.js, lib/image-price.js, lib/images.js),
 * through the plugin itself against the local mock gateway.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CATALOG, MOCK_KEY, REFUSALS, samplePng, startMockGateway } from '../scripts/mock-gateway.mjs';
import { ImageRuns, reasonOf, sumQuotes } from '../lib/image-compare.js';
import { costOfImages, imageUsage, quoteImage, SHAPES, shapeArgs } from '../lib/image-price.js';
import { deleteImage, IMAGE_FILE, imageRequest, readImageRecord, saveImages, sniffImage } from '../lib/images.js';
import { parsePrice } from '../lib/pricing.js';
import { SiteError } from '../lib/util.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-image-compare-'));
process.env.DSH_HOME = home;
delete process.env.MODELGO_API_KEY;
const { startPlugin } = await import('./support/host.js');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const data = path.join(home, 'plugin-data', 'dsh-modelgo-provider');
const dir = path.join(data, 'images');
const files = () => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };
const pictures = () => files().filter((name) => IMAGE_FILE.test(name));
const usageRows = () => { try { return fs.readFileSync(path.join(data, 'usage-modelgo.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; } };
const until = async (check, what) => {
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise((done) => setTimeout(done, 5))) { const value = await check(); if (value) return value; }
  throw new Error(`timed out: ${what}`);
};

/** An image model as the catalog lists it. */
const listed = (model_id, { tiers, perCall, input = '0', output = '0' }) => ({
  ...CATALOG.at(-1), id: `cat-${model_id}`, model_id, name: model_id, output_modalities: ['image'], input_price: input, output_price: output,
  pricing: { input_per_1m: input, output_per_1m: output, cache_read_per_1m: '0', currency: 'USD', mode: perCall ? 'per_call' : 'token', per_call_price: perCall ?? '0' },
  ...(tiers ? { price_tiers: tiers } : {}),
});
const PRICES = [
  ...CATALOG,
  listed('doubao-seedream-5.0-pro', { tiers: [
    { bucket: 'image_output_small', price: '0.02', unit_en: 'image', label_en: 'Up to 2.61 MP' }, { bucket: 'image_output_large', price: '0.05', unit_en: 'image', label_en: 'Over 2.61 MP' }] }),
  listed('gemini-3-pro-image', { input: '2', output: '12', tiers: [{ bucket: 'image_output', price: '100', unit_en: 'M' }] }),
];
const MODELS = ['gpt-image-2', 'doubao-seedream-5.0-pro', 'gemini-3-pro-image'];
const at = (mock, imageCompare = { enabled: true }, rest = {}) => ({ sites: { modelgo: { baseURL: mock.origin } }, imageCompare, ...rest });
const withMock = (options, run) => async () => {
  const mock = await startMockGateway({ catalog: PRICES, ...options });
  fs.rmSync(path.join(home, 'plugin-data'), { recursive: true, force: true });
  // A test that fails must not leave a request waiting: the process would never end.
  try { await run(mock); } finally { mock.close(); mock.drop(); }
};
const id = (n) => n.toString(16).padStart(16, '0');
const paid = (mock) => mock.seen.filter((s) => s.method === 'POST');
/** What the page sends when its button is pressed: the sum of the ranges it shows. */
const totalOf = async (plugin, models, shape, prompt) => {
  const { value } = await plugin.call('imageCompare');
  return sumQuotes(models.map((name) => { const { perChar = 0, ...quote } = value.models.find((m) => m.id === name).quotes[shape]; return { ...quote, high: quote.high + perChar * prompt.length }; }));
};
const press = async (plugin, { n = 1, prompt = 'a cat', models = MODELS, shape = 'square', ...more } = {}) => plugin.call('imageRunStart', { id: id(n), prompt, models, shape, expect: await totalOf(plugin, models, shape, prompt), ...more });
const finished = (plugin) => until(async () => { const { run } = (await plugin.call('imageRunState')).value; return run && !run.running && run; }, 'the run to end');

// ------------------------------------------------------------------ what it costs
test('one picture\'s price: per image, by size, and a range for models billed by the token, peak hours included', () => {
  const shown = (item) => parsePrice(item).shown;
  const flat = shown(PRICES.find((item) => item.model_id === 'gpt-image-2'));
  assert.deepEqual(quoteImage(flat, 'gpt-image-2', { size: '1024x1024' }), { currency: 'USD', low: 0.04, high: 0.04 });
  const sized = shown(PRICES.find((item) => item.model_id === 'doubao-seedream-5.0-pro'));
  assert.equal(quoteImage(sized, 'doubao-seedream-5.0-pro', { size: '1024x1024' }).high, 0.02);
  assert.equal(quoteImage(sized, 'doubao-seedream-5.0-pro', { size: '2048x2048' }).low, 0.05);
  assert.deepEqual(quoteImage(sized, 'doubao-seedream-5.0-pro', {}), { currency: 'USD', low: 0.02, high: 0.05 }, 'no size: either');
  const token = shown(PRICES.find((item) => item.model_id === 'gemini-3-pro-image'));
  const range = quoteImage(token, 'gemini-3-pro-image', { resolution: '1K', prompt: 'x'.repeat(1000) });
  assert.ok(range.low > 0 && range.high > range.low);
  const open = quoteImage(token, 'gemini-3-pro-image', { resolution: '1K' });
  assert.ok(Math.abs(open.high + open.perChar * 1000 - range.high) < 1e-12, 'the page can add its prompt itself');
  const peaks = [{ start: '00:00', end: '24:00', timezone: 'UTC', rate: 2 }];
  assert.equal(quoteImage(undefined, 'x'), undefined);
  assert.equal(quoteImage({ currency: 'USD', input: 1, output: 5 }, 'x'), undefined, 'a chat price says nothing about a picture');
  const peak = shown({ ...PRICES.at(-2), pricing_rules: CATALOG.find((item) => item.model_id === 'peak-demo').pricing_rules });
  const [busy, calm] = ['2026-12-28T02:00:00Z', '2026-12-28T05:00:00Z'].map((time) => quoteImage(peak, 'doubao-seedream-5.0-pro', { size: '1024x1024' }, Date.parse(time)).high);
  assert.deepEqual([busy, calm], [0.04, 0.02], `peak hours count ${peaks.length}`);
});

test('FLUX is priced by its mode and tier, before and after; what a real call reported falls inside the range shown', () => {
  const tiers = [['Fast 1K', '0.015'], ['Fast 1.5K', '0.024'], ['Quality 1K', '0.03'], ['Quality 1.5K', '0.042']].map(([label_en, price]) => ({ bucket: 'per_call', label_en, price, unit_en: 'image' }));
  const flux = parsePrice(listed('flux-3-1-image', { tiers })).shown;
  const args = shapeArgs('landscape', 'flux-3-1-image');
  assert.deepEqual(quoteImage(flux, 'flux-3-1-image', args), { currency: 'USD', low: 0.015, high: 0.015 });
  assert.equal(quoteImage(flux, 'flux-3-1-image', { ...args, quality: 'high', resolution: '1.5K' }).high, 0.042);
  assert.deepEqual(quoteImage(flux, 'flux-3-1-image', { resolution: '1K' }), { currency: 'USD', low: 0.015, high: 0.03 }, 'no mode: either');
  assert.equal(costOfImages(flux, 'flux-3-1-image', { images: [{ width: 1224, height: 816 }], args }).high, 0.015);
  // Tokens and prices of the calls made on 2026-12-30.
  for (const [model, input, output, tokensIn, tokensOut, shape] of [['minimax-h3-image', 2.1591, 3.5985, 3469, 4096, 'square'], ['minimax-h3-image-highspeed', 2.1818, 7.2727, 2514, 4056, 'landscape'], ['gpt-image-2', 4.2, 25.2, 19, 1372, 'portrait'], ['gemini-3.1-flash-lite-image', 0.2225, 26.7, 13, 1120, 'portrait']]) {
    const price = { currency: 'USD', input, output, imageOutput: true };
    const cost = costOfImages(price, model, { images: [{}], usage: { inputTokens: tokensIn, imageTokens: tokensOut, textTokens: 0 } }).high;
    const { low, high } = quoteImage(price, model, { ...shapeArgs(shape, model), prompt: 'x'.repeat(60) });
    assert.ok(low <= cost && cost <= high, `${model}: ${low} ${cost} ${high}`);
  }
});

test('a finished picture costs what its size or its tokens say', () => {
  const sized = parsePrice(PRICES.find((item) => item.model_id === 'doubao-seedream-5.0-pro')).shown;
  assert.equal(costOfImages(sized, 'doubao-seedream-5.0-pro', { images: [{ width: 2048, height: 2048 }], args: { size: '1024x1024' } }).high, 0.05, 'the size that came, not the one asked for');
  const token = parsePrice(PRICES.at(-1)).shown;
  const usage = imageUsage({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1000, thoughtsTokenCount: 100 } });
  assert.ok(Math.abs(costOfImages(token, 'gemini-3-pro-image', { images: [{}], usage }).high - (10 * 2 + 1000 * 100 + 100 * 12) / 1e6) < 1e-12);
  assert.equal(costOfImages(token, 'gemini-3-pro-image', { images: [{}] }), undefined, 'no tokens told: unknown, not made up');
  assert.deepEqual(imageUsage({ usage: { input_tokens: 7, output_tokens: 1000 } }), { inputTokens: 7, imageTokens: 1000, textTokens: 0 });
  assert.equal(imageUsage({ usage: { image_count: 1 } }), undefined);
});

test('each shape is asked for in the words its model takes', () => {
  assert.deepEqual(shapeArgs('landscape', 'gemini-3-pro-image'), { aspect_ratio: '3:2', resolution: '1K' });
  assert.deepEqual(shapeArgs('portrait', 'gpt-image-2'), { size: '1024x1536', quality: 'medium' });
  assert.deepEqual(shapeArgs('square', 'doubao-seedream-5.5'), { size: '1024x1024' });
  assert.deepEqual(shapeArgs('landscape', 'flux-3-1-image'), { aspect_ratio: '3:2', resolution: '1K', quality: 'low' }, 'it refuses pixels');
  assert.deepEqual(imageRequest('openai_images', 'flux-3-1-image', { prompt: 'x', ...shapeArgs('landscape', 'flux-3-1-image') }), { model: 'flux-3-1-image', prompt: 'x', aspect_ratio: '3:2', resolution: '1K', quality: 'low' });
  // What it says is all the model has to go by: every value it may use, so that the next call is right.
  assert.throws(() => imageRequest('openai_images', 'flux-3-1-image', { prompt: 'x', size: '1536x1024' }), (error) => {
    for (const words of [/Nothing was sent/, /aspect_ratio \(21:9, .*3:2, .*1:1, .*2:3, .*9:21\)/, /resolution \(1K, 1\.5K, 2K, 2\.5K, 3\.5K, 4K\)/, /quality \(low .*high/]) assert.match(error.message, words);
    return true;
  });
  assert.throws(() => imageRequest('openai_images', 'gpt-image-2', { prompt: 'x', aspect_ratio: '3:2' }), (error) => /use size or quality/.test(error.message) && !/21:9/.test(error.message));
  assert.deepEqual(Object.keys(SHAPES), ['square', 'landscape', 'portrait']);
});

test('why a picture failed is one word of ours, and only a call that may have run says it may be charged', () => {
  const of = (status, code, more = {}) => Object.assign(new SiteError('raw text', code), { status, ...more });
  for (const [error, reason, charged] of [
    [of(402, 'QUOTA', { refusal: 'billing_insufficient' }), 'billing_insufficient', false], [of(402), 'funds', false], [of(401), 'key', false], [of(403), 'forbidden', false],
    [of(429), 'busy', false], [of(400), 'refused', false], [of(422), 'refused', false], [of(400, 'HTTP', { details: [{ param: 'size' }] }), 'params', false], [{ unsent: 'params' }, 'params', false],
    [of(404), 'gone', false], [of(408), 'lost', true], [of(400, 'HTTP', { moderated: true }), 'content', true], [of(403, 'AUTH', { moderated: true }), 'content', true], [of(500), 'failed', true], [of(504), 'lost', true], [of(undefined, 'TIMEOUT'), 'lost', true],
    [of(undefined, 'UNREACHABLE'), 'lost', true], [of(undefined, 'NO_IMAGE'), 'empty', true], [of(undefined, 'NOT_SAVED'), 'disk', true], [{ unsent: 'gone' }, 'gone', false], [undefined, 'failed', true],
  ]) assert.deepEqual(reasonOf(error), { reason, charged }, reason);
});

// ------------------------------------------------------------------ off
test('off, as it is by default: nothing can be started, no prompt is kept, and there is never a tool for it', withMock({}, async (mock) => {
  for (const imageCompare of [{}, { enabled: false }]) {
    const plugin = startPlugin({ key: MOCK_KEY, config: at(mock, imageCompare, { imageTool: { enabled: true, model: 'gpt-image-2' } }) });
    const { value } = await plugin.call('imageCompare');
    assert.deepEqual(value, { available: true, enabled: false, writable: true });
    const refused = await plugin.call('imageRunStart', { id: id(1), prompt: 'x', models: MODELS, shape: 'square' });
    assert.equal(refused.error.code, 'modelgo/OFF');
    assert.equal(paid(mock).length, 0);
    assert.deepEqual([...plugin.tools.keys()], ['modelgo_generate_image']);
  }
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock, {}, { imageTool: { enabled: true, model: 'gpt-image-2' } }) });
  await plugin.tools.get('modelgo_generate_image').execute({ prompt: 'a secret garden' }, { signal: new AbortController().signal, callId: 'c' });
  assert.equal(files().length, 1, 'the picture alone');
  const { value } = await plugin.call('imageHistory');
  assert.deepEqual([value.files.length, value.records, value.again], [1, {}, false]);
}));

test('on, the conversation\'s model still gets no way to compare, and its pictures keep their prompt; they are not in the usage records, as before', withMock({}, async (mock) => {
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock, { enabled: true }, { imageTool: { enabled: true, model: 'gpt-image-2' } }) });
  assert.deepEqual([...plugin.tools.keys()], ['modelgo_generate_image']);
  await plugin.tools.get('modelgo_generate_image').execute({ prompt: 'a garden', size: '1024x1024' }, { signal: new AbortController().signal, callId: 'c' });
  const [name] = pictures();
  const { value } = await plugin.call('imageHistory');
  const { time, ms, quote, ...kept } = value.records[name];
  assert.deepEqual(kept, { model: 'gpt-image-2', prompt: 'a garden', params: { size: '1024x1024' }, width: 768, height: 512, source: 'chat' });
  assert.ok(Date.now() - time < 60_000 && ms > 0);
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(usageRows().length, 0);
  assert.equal((await plugin.call('usage', { range: 'today' })).value.imageCalls, undefined);
}));

test('the switch is stored on its own', withMock({}, async (mock) => {
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock, {}) });
  assert.equal((await plugin.call('setImageCompare', { enabled: 'yes' })).ok, false);
  await plugin.call('setImageCompare', { enabled: true });
  assert.deepEqual(plugin.writes.map((w) => w.ops), [[{ op: 'set', path: ['imageCompare', 'enabled'], value: true }]]);
}));

// ------------------------------------------------------------------ on
test('three models draw one prompt: one request each, each picture kept with its prompt, each call in the usage records at its price', withMock({
  image: (_body, model) => (model.startsWith('gemini') ? { width: 1024, height: 1024, usage: { promptTokenCount: 5, candidatesTokenCount: 1120 } } : { width: 1024, height: 1024 }),
}, async (mock) => {
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
  const shown = (await plugin.call('imageCompare')).value;
  assert.deepEqual(shown.models.map((m) => [m.id, Object.keys(m.quotes)]), [['gpt-image-2', Object.keys(SHAPES)], ['doubao-seedream-5.0-pro', Object.keys(SHAPES)], ['unified-image-demo', []], ['gemini-3-pro-image', Object.keys(SHAPES)]]);
  const answer = await press(plugin);
  assert.equal(answer.ok, true, answer.raw);
  assert.deepEqual(answer.value.entries.map((e) => e.state), ['running', 'running', 'running']);
  const run = await finished(plugin);
  assert.deepEqual(run.entries.map((e) => [e.model, e.state, e.width]), MODELS.map((name) => [name, 'done', 1024]));
  assert.deepEqual(run.entries.slice(0, 2).map((e) => e.cost.high), [0.04, 0.02]);
  assert.deepEqual(paid(mock).map((s) => s.route).sort(), ['/v1/images/generations', '/v1/images/generations', '/v1beta/models/gemini-3-pro-image:generateContent']);
  assert.equal(pictures().length, 3);
  assert.equal(files().length, 6);
  if (process.platform !== 'win32') for (const name of files()) assert.equal(fs.statSync(path.join(dir, name)).mode & 0o777, 0o600, name);
  const rows = await until(() => usageRows().length >= 3 && usageRows(), 'three rows');
  assert.deepEqual(rows.map((r) => [r.p, r.g, r.cur]), Array(3).fill(['image-compare', 1, 'USD']));
  assert.ok(Math.abs(rows.reduce((sum, r) => sum + r.c, 0) - (0.04 + 0.02 + (5 * 2 + 1120 * 100) / 1e6)) < 1e-9);
  assert.doesNotMatch(JSON.stringify(rows), /a cat/);
  const usage = (await plugin.call('usage', { range: 'today' })).value;
  assert.deepEqual([usage.imageCalls, usage.total.calls, usage.timing?.timed ?? 0], [3, 3, 0], 'counted, but no part of the times of text answers');
  assert.doesNotMatch(fs.readFileSync(path.join(data, 'image-run.json'), 'utf8'), /a cat/, 'the note of a run has no prompt');
}));

test('one that fails is told by itself, never sent again, and leaves the others alone', withMock({
  image: (_body, model) => ({ 'gpt-image-2': { status: 402, body: { error: { message: REFUSALS.billing_insufficient[0], code: 402, metadata: REFUSALS.billing_insufficient[1] } } }, 'gemini-3-pro-image': { status: 500, body: { error: { message: 'upstream secret detail' } } } })[model],
}, async (mock) => {
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
  await press(plugin);
  const run = await finished(plugin);
  assert.deepEqual(run.entries.map((e) => [e.state, e.reason, e.charged]), [['failed', 'billing_insufficient', false], ['done', undefined, undefined], ['failed', 'failed', true]]);
  assert.doesNotMatch(JSON.stringify(run), /secret detail|Top up/);
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(paid(mock).length, 3, 'one request each');
  assert.equal(pictures().length, 1);
  const rows = await until(() => usageRows().length >= 3 && usageRows(), 'three rows');
  const of = (name) => rows.find((r) => r.m === name);
  assert.deepEqual([of('gpt-image-2').c, of('gpt-image-2').x, of('gpt-image-2').xc, of('gpt-image-2').g], [0, 'error', 'QUOTA', 0], 'refused: nothing charged');
  assert.deepEqual([of('gemini-3-pro-image').c, of('gemini-3-pro-image').x], [undefined, 'error'], 'may have been charged: no amount is made up');
}));

test('a connection that ends says it may have been charged', withMock({ image: (_body, model) => (model === 'gpt-image-2' ? { hangUp: true } : undefined) }, async (mock) => {
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
  await press(plugin, { models: MODELS.slice(0, 2) });
  const run = await finished(plugin);
  assert.deepEqual([run.entries[0].reason, run.entries[0].charged, run.entries[1].state], ['lost', true, 'done']);
  assert.equal(paid(mock).filter((s) => s.model === 'gpt-image-2').length, 1);
}));

test('cancelling stops the ones still being made and says they may be charged; what is done stays', async () => {
  let open;
  const gate = new Promise((done) => { open = done; });
  await withMock({ image: async (_body, model) => { if (model !== 'gpt-image-2') await gate; return undefined; } }, async (mock) => {
    const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
    await press(plugin);
    await until(async () => (await plugin.call('imageRunState')).value.run.entries[0].state === 'done' && paid(mock).length === 3, 'the first to be done');
    assert.equal((await press(plugin, { n: 2 })).error.code, 'modelgo/BUSY');
    const { run } = (await plugin.call('imageRunCancel', { id: id(1) })).value;
    assert.deepEqual(run.entries.map((e) => [e.state, e.charged]), [['done', undefined], ['cancelled', true], ['cancelled', true]]);
    assert.equal(run.running, false);
    open();
    const rows = await until(() => usageRows().length >= 3 && usageRows(), 'three rows');
    assert.deepEqual(rows.filter((r) => r.x === 'aborted').map((r) => r.c), [undefined, undefined]);
    assert.equal(pictures().length, 1);
    await plugin.call('imageRunDismiss', { id: id(1) });
    assert.equal((await plugin.call('imageRunState')).value.run, undefined);
    assert.equal(fs.existsSync(path.join(data, 'image-run.json')), false);
  })();
});

test('DSH stopping in the middle: the next start says what was cut short and may be charged, until it is closed', async () => {
  let open;
  const gate = new Promise((done) => { open = done; });
  await withMock({ image: async () => { await gate; return undefined; } }, async (mock) => {
    const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
    await press(plugin, { models: MODELS.slice(0, 2) });
    await until(() => paid(mock).length === 2, 'both sent');
    await plugin.dispose();
    open();
    const next = startPlugin({ key: MOCK_KEY, config: at(mock) });
    const { run } = (await next.call('imageRunState')).value;
    assert.deepEqual([run.left, run.running, run.entries.map((e) => [e.state, e.charged])], [true, false, [['interrupted', true], ['interrupted', true]]]);
    await next.call('imageRunDismiss', { id: run.id });
    assert.equal((await startPlugin({ key: MOCK_KEY, config: at(mock) }).call('imageRunState')).value.run, undefined);
    assert.equal(paid(mock).length, 2, 'nothing is sent again');
  })();
});

test('a run left by a process that was killed is told; one still going in another process is not', () => {
  const file = path.join(home, 'note.json');
  const make = (over) => fs.writeFileSync(file, JSON.stringify({ id: id(9), pid: 999_999_9, startedAt: Date.now(), entries: [{ model: 'a', state: 'done' }, { model: 'b', state: 'running' }], ...over }));
  const runs = () => new ImageRuns({ file });
  make({});
  assert.deepEqual(runs().view().entries, [{ model: 'a', state: 'done' }, { model: 'b', state: 'interrupted', charged: true }]);
  make({ pid: process.ppid });
  assert.equal(runs().view(), undefined);
  make({ pid: process.ppid, startedAt: Date.now() - 3_600_000 });
  assert.equal(runs().view().left, true, 'no request lasts an hour');
  make({ entries: [{ model: 'a', state: 'done' }] });
  assert.equal(runs().view(), undefined);
  fs.writeFileSync(file, '{ broken');
  assert.equal(runs().view(), undefined);
});

test('a click is one run however often it arrives, and only at the price that was shown', withMock({}, async (mock) => {
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
  const moved = await plugin.call('imageRunStart', { id: id(1), prompt: 'a cat', models: MODELS, shape: 'square', expect: { currency: 'USD', low: 0.01, high: 0.01 } });
  assert.equal(moved.error.code, 'modelgo/PRICE_CHANGED');
  assert.equal((await plugin.call('imageRunStart', { id: id(1), prompt: 'a cat', models: MODELS, shape: 'square' })).error.code, 'modelgo/PRICE_CHANGED', 'nor without one');
  for (const bad of [{ prompt: ' ' }, { prompt: 'x'.repeat(4001) }, { models: MODELS.slice(0, 1) }, { models: [...MODELS, 'x'] }, { models: ['gpt-image-2', 'gpt-image-2'] }, { shape: 'round' }, { shape: 'constructor' }, { id: 'nope' }]) {
    assert.equal((await plugin.call('imageRunStart', { id: id(1), prompt: 'a cat', models: MODELS, shape: 'square', ...bad })).error.code, 'modelgo/BAD_REQUEST', JSON.stringify(bad).slice(0, 60));
  }
  const say = { id: id(1), prompt: 'a cat', shape: 'square', expect: { currency: 'USD', low: 0.04, high: 0.04 } };
  assert.equal((await plugin.call('imageRunStart', { ...say, models: ['gpt-image-2', 'gone-model'] })).error.code, 'modelgo/MODEL_GONE');
  assert.equal((await plugin.call('imageRunStart', { ...say, models: ['gpt-image-2', 'unified-image-demo'] })).error.code, 'modelgo/NO_PRICE');
  assert.equal(paid(mock).length, 0);
  const expect = await totalOf(plugin, MODELS, 'square', 'a cat');
  const twice = await Promise.all([1, 2].map(() => plugin.call('imageRunStart', { ...say, models: MODELS, expect })));
  assert.deepEqual(twice.map((a) => a.value.id), [id(1), id(1)]);
  await finished(plugin);
  await plugin.call('imageRunStart', { ...say, models: MODELS, expect });
  assert.equal(paid(mock).length, 3);
}));

/** Six hours on: the price table is due, and by then the catalog asks twice as much for gpt-image-2. */
const HOURS = 6 * 60 * 60 * 1000;
const dearer = () => PRICES.map((item) => (item.model_id === 'gpt-image-2' ? listed('gpt-image-2', { perCall: '0.08' }) : item));
/** The catalog's answers from here on; everything else goes through as ever. */
const catalogAnswers = (t, answer) => {
  const real = globalThis.fetch;
  return t.mock.method(globalThis, 'fetch', (url, init) => (String(url?.url ?? url).includes('/catalog/models') ? answer(url, init) : real(url, init)));
};
const down = async () => new Response('{"code":404}', { status: 404 });
const never = (_url, init) => new Promise((_done, fail) => { init?.signal?.addEventListener('abort', () => fail(init.signal.reason), { once: true }); });
const PAIR = ['gpt-image-2', 'doubao-seedream-5.0-pro'];
const quotesOf = async (plugin, name = 'gpt-image-2') => (await plugin.call('imageCompare')).value.models.find((m) => m.id === name).quotes.square;

test('a price table that is due is read again before anything is sent: at a new price nothing is, the tab and "draw again" included', async (t) => {
  const catalog = [...PRICES];
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await withMock({ catalog }, async (mock) => {
    const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
    assert.ok((await press(plugin, { models: PAIR })).ok);
    await finished(plugin);
    const expect = await totalOf(plugin, PAIR, 'square', 'a cat');
    const name = await until(async () => { for (const file of pictures()) if ((await readImageRecord(dir, file))?.model === 'gpt-image-2') return file; }, 'its picture');
    const before = (await plugin.call('imageRecord', { name })).value.record.quote;
    assert.equal(before.high, 0.04);
    assert.equal(paid(mock).length, 2);

    catalog.splice(0, catalog.length, ...dearer());
    t.mock.timers.tick(HOURS + 1);
    const refused = await plugin.call('imageRunStart', { id: id(2), prompt: 'a cat', models: PAIR, shape: 'square', expect });
    assert.equal(refused.error?.code, 'modelgo/PRICE_CHANGED');
    assert.equal((await quotesOf(plugin)).high, 0.08);

    // Back to the old price, and due again: the tab is the first to ask.
    catalog.splice(0, catalog.length, ...PRICES);
    t.mock.timers.tick(HOURS + 1);
    assert.equal((await quotesOf(plugin)).high, 0.04, 'what the tab shows on opening is the new reading');

    catalog.splice(0, catalog.length, ...dearer());
    t.mock.timers.tick(HOURS + 1);
    assert.equal((await plugin.call('imageRunStart', { id: id(3), again: name, expect: before })).error?.code, 'modelgo/PRICE_CHANGED');
    catalog.splice(0, catalog.length, ...PRICES);
    t.mock.timers.tick(HOURS + 1);
    assert.equal((await plugin.call('imageRecord', { name })).value.record.quote.high, 0.04, 'and what "draw again" shows');
    assert.equal(paid(mock).length, 2, 'nothing was sent at a price not shown');
  })();
});

test('a price table that is due and cannot be read: nothing is sent, the page is told why, and the next good reading puts it right', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await withMock({}, async (mock) => {
    const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
    assert.ok((await press(plugin, { models: PAIR })).ok);
    await finished(plugin);
    const expect = await totalOf(plugin, PAIR, 'square', 'a cat');
    const [name] = pictures();
    const { quote } = (await plugin.call('imageRecord', { name })).value.record;
    const say = (n) => ({ id: id(n), prompt: 'a cat', models: PAIR, shape: 'square', expect });

    const { mock: outage } = catalogAnswers(t, down);
    t.mock.timers.tick(HOURS + 1);
    assert.equal((await plugin.call('imageRunStart', say(2))).error?.code, 'modelgo/NO_PRICE');
    assert.equal((await plugin.call('imageRunStart', say(3))).error?.code, 'modelgo/NO_PRICE', 'nor on a second click, with the failed reading just made');
    assert.equal((await plugin.call('imageRunStart', { id: id(4), again: name, expect: quote })).error?.code, 'modelgo/NO_PRICE');
    const { value } = await plugin.call('imageCompare');
    assert.equal(value.pricesUnread, true);
    assert.deepEqual(value.models.flatMap((m) => Object.keys(m.quotes)), [], 'no old price is shown for a new one');
    assert.equal((await plugin.call('imageRecord', { name })).value.record.quote, undefined);
    assert.equal(paid(mock).length, 2);

    outage.restore();
    t.mock.timers.tick(61_000);
    const { value: later } = await plugin.call('imageCompare');
    assert.equal(later.pricesUnread, undefined);
    assert.ok((await plugin.call('imageRunStart', say(5))).ok);
    await finished(plugin);
    assert.equal(paid(mock).length, 4);
  })();
});

test('a price table that is due and slow to come: the click waits some seconds, then says so with nothing sent', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await withMock({}, async (mock) => {
    const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
    const expect = await totalOf(plugin, PAIR, 'square', 'a cat');
    catalogAnswers(t, never);
    t.mock.timers.tick(HOURS + 1);
    const began = performance.now();
    const answers = await Promise.all([plugin.call('imageRunStart', { id: id(1), prompt: 'a cat', models: PAIR, shape: 'square', expect }), plugin.call('imageCompare')]);
    const took = performance.now() - began;
    assert.equal(answers[0].error?.code, 'modelgo/NO_PRICE');
    assert.equal(answers[1].value.pricesUnread, true);
    assert.ok(took < 12_000, `${took} ms`);
    // The pictures themselves wait for no price.
    const asked = performance.now();
    assert.ok((await plugin.call('imageHistory')).ok);
    assert.ok(performance.now() - asked < 2000);
    assert.equal(paid(mock).length, 0);
    await plugin.dispose();
  })();
});

test('switched off right after the click, while the key is still being read: nothing is sent, "draw again" included', withMock({}, async (mock) => {
  let gate;
  const slow = { credentials: { resolve: async () => { await gate?.(); return { value: MOCK_KEY }; } } };
  const plugin = startPlugin({ config: at(mock), extra: slow });
  const expect = await totalOf(plugin, PAIR, 'square', 'a cat');
  /** The nth reading of the key from now is held until the switch is off. */
  const offAtKey = async (nth, payload) => {
    let reads = 0;
    let open;
    let held;
    const reached = new Promise((done) => { held = done; });
    const wait = new Promise((done) => { open = done; });
    gate = async () => { reads += 1; if (reads >= nth) { held(); await wait; } };
    const answer = plugin.call('imageRunStart', payload);
    await reached;
    plugin.configure(at(mock, { enabled: false }));
    open();
    gate = undefined;
    return answer;
  };
  const say = (n) => ({ id: id(n), prompt: 'a cat', models: PAIR, shape: 'square', expect });
  assert.equal((await offAtKey(1, say(1))).error?.code, 'modelgo/OFF');
  assert.equal(paid(mock).length, 0);

  // Started, and the key read once more for each request: still before anything is sent.
  plugin.configure(at(mock));
  assert.ok((await offAtKey(2, say(2))).ok);
  assert.deepEqual((await finished(plugin)).entries.map(({ state, reason, charged }) => [state, reason, charged]), PAIR.map(() => ['failed', 'off', false]));
  assert.equal(paid(mock).length, 0);
  assert.deepEqual(usageRows(), [], 'what was not sent is not counted');

  plugin.configure(at(mock));
  assert.ok((await plugin.call('imageRunStart', say(3))).ok);
  await finished(plugin);
  const [name] = pictures();
  const { quote } = (await plugin.call('imageRecord', { name })).value.record;
  assert.equal((await offAtKey(1, { id: id(4), again: name, expect: quote })).error?.code, 'modelgo/OFF');
  assert.equal(paid(mock).length, 2);
}));

test('drawing a saved picture again: its price first, one request with the same prompt, model and size', withMock({}, async (mock) => {
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
  await press(plugin, { models: ['doubao-seedream-5.0-pro', 'gpt-image-2'], shape: 'portrait' });
  await finished(plugin);
  const { value } = await plugin.call('imageHistory');
  assert.equal(value.again, true);
  const name = value.files.find((file) => value.records[file].model === 'doubao-seedream-5.0-pro');
  const { record } = (await plugin.call('imageRecord', { name })).value;
  assert.deepEqual([record.quote.high, record.source], [0.02, 'compare']);
  assert.equal((await plugin.call('imageRunStart', { id: id(2), again: name, expect: { currency: 'USD', low: 1, high: 1 } })).error.code, 'modelgo/PRICE_CHANGED');
  await plugin.call('imageRunStart', { id: id(3), again: name, expect: record.quote });
  const run = await finished(plugin);
  assert.deepEqual([run.source, run.entries.length, run.entries[0].state], ['again', 1, 'done']);
  const { model, prompt, size } = paid(mock).at(-1).body;
  assert.deepEqual([paid(mock).length, model, prompt, size], [3, 'doubao-seedream-5.0-pro', 'a cat', '1024x1536']);
  assert.equal((await until(() => usageRows().length >= 3 && usageRows(), 'three rows')).at(-1).p, 'image-again');
  assert.equal((await plugin.call('imageHistory')).value.records[run.entries[0].file].source, 'again');
}));

test('a picture that cannot be stored says so, and that it may be charged', withMock({}, async (mock) => {
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(dir, 'in the way');
  await press(plugin, { models: MODELS.slice(0, 2) });
  const run = await finished(plugin);
  assert.deepEqual(run.entries.map((e) => [e.reason, e.charged]), [['disk', true], ['disk', true]]);
  assert.equal((await until(() => usageRows().length >= 2 && usageRows(), 'rows'))[0].g, 1, 'the calls count all the same');
}));

test('with estimates off nothing can be compared, as no price can be shown', withMock({}, async (mock) => {
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock, { enabled: true }, { pricing: { enabled: false } }) });
  const { value } = await plugin.call('imageCompare');
  assert.deepEqual([value.pricesOff, value.models], [true, []]);
  assert.equal((await plugin.call('imageRunStart', { id: id(1), prompt: 'x', models: MODELS, shape: 'square', expect: { currency: 'USD', low: 0, high: 0 } })).error.code, 'modelgo/NO_PRICE');
  assert.equal(paid(mock).length, 0);
}));

test('a refusal over the content, a model that is not there and a request that timed out are each told as what they are', async () => {
  const answers = {
    content: { status: 400, body: { error: { message: 'raw words', type: 'image_generation_user_error', code: 'content_policy_violation' } } },
    nested: { status: 400, body: { error: { message: 'raw words', code: 400, metadata: { error_class: 'provider_invalid', reason: 'moderation_blocked' } } } },
    gone: { status: 404, body: { error: { message: 'raw words', code: 404 } } },
    lost: { status: 408, body: { error: { message: 'raw words', code: 408 } } },
    refused: { status: 400, body: { error: { message: 'raw words', code: 400, metadata: { error_class: 'provider_invalid' } } } },
  };
  for (const [name, reason, charged] of [['content', 'content', true], ['nested', 'content', true], ['gone', 'gone', false], ['lost', 'lost', true], ['refused', 'refused', false]]) {
    await withMock({ image: () => answers[name] }, async (mock) => {
      const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
      await press(plugin, { models: MODELS.slice(0, 2) });
      const run = await finished(plugin);
      assert.deepEqual(run.entries.map((e) => [e.reason, e.charged]), Array(2).fill([reason, charged]), name);
      assert.doesNotMatch(JSON.stringify(run), /raw words/);
      const rows = await until(() => usageRows().length >= 2 && usageRows(), 'rows');
      assert.deepEqual(rows.map((r) => r.c), Array(2).fill(charged ? undefined : 0), `${name}: no amount where it may have been charged`);
    })();
  }
});

test('switched off while pictures are being made: they are kept, their prompt is not', async () => {
  let open;
  const gate = new Promise((done) => { open = done; });
  await withMock({ image: async () => { await gate; return undefined; } }, async (mock) => {
    const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
    await press(plugin, { models: MODELS.slice(0, 2) });
    await until(() => paid(mock).length === 2, 'both sent');
    plugin.configure(at(mock, { enabled: false }));
    open();
    const run = await finished(plugin);
    assert.deepEqual(run.entries.map((e) => e.state), ['done', 'done']);
    assert.equal(files().length, 2);
    assert.equal(pictures().length, 2, 'pictures alone');
  })();
});

test('the switch is asked at the moment a record would be written', async () => {
  const folder = fs.mkdtempSync(path.join(home, 'keep-'));
  const png = { data: samplePng(8, 8), ...sniffImage(samplePng(8, 8)) };
  // Off once the picture itself is on disk.
  const keep = () => fs.readdirSync(folder).length === 0;
  await saveImages(folder, [png], { record: { model: 'm', args: { prompt: 'mine' }, source: 'compare', keep } });
  assert.deepEqual(fs.readdirSync(folder).filter((name) => name.endsWith('.json')), []);
  assert.equal(fs.readdirSync(folder).length, 1);
});

test('unloading stops the pictures being made, and their calls are in the usage records by the time it is over', async () => {
  let open;
  const gate = new Promise((done) => { open = done; });
  let dropped = 0;
  await withMock({ image: async () => { await gate; return undefined; } }, async (mock) => {
    mock.server.on('request', (_req, res) => res.on('close', () => { if (!res.writableFinished) dropped += 1; }));
    const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
    await press(plugin, { models: MODELS.slice(0, 2) });
    await until(() => paid(mock).length === 2, 'both sent');
    const began = performance.now();
    await plugin.dispose();
    assert.ok(performance.now() - began < 1500, 'at once, not at the limit');
    assert.deepEqual(usageRows().map((r) => [r.p, r.x, r.c]), Array(2).fill(['image-compare', 'aborted', undefined]));
    await until(() => dropped === 2, 'both requests to be given up');
    open();
    await new Promise((done) => setTimeout(done, 50));
    assert.deepEqual(files(), [], 'nothing comes of them later');
  })();
});

test('a picture that never ends does not hold DSH up when it stops', async () => {
  const runs = new ImageRuns({ file: path.join(home, 'stuck.json'), draw: () => new Promise(() => {}), models: async () => ['a', 'b'], quote: () => ({ currency: 'USD', low: 1, high: 1 }) });
  await runs.start({ id: id(1), prompt: 'x', models: ['a', 'b'], shape: 'square', expect: { currency: 'USD', low: 2, high: 2 } });
  const began = performance.now();
  await runs.close(50);
  const took = performance.now() - began;
  assert.ok(took >= 40 && took < 1000, `${took}`);
  assert.deepEqual(runs.view().entries.map((e) => e.state), ['interrupted', 'interrupted']);
  await new ImageRuns({ file: path.join(home, 'none.json') }).close(60_000);
});

test('where the price cannot be told apart, the usage records take the dearer end', withMock({
  catalog: [...PRICES, listed('flux-3-1-image', { tiers: [['Fast 1K', '0.015'], ['Quality 1K', '0.03']].map(([label_en, price]) => ({ bucket: 'per_call', label_en, price, unit_en: 'image' })) })],
  models: ['gpt-5', 'flux-3-1-image'], listing: { 'flux-3-1-image': { output_modalities: ['image'], public_protocols: ['openai_images'] } }, unlisted: { 'flux-3-1-image': ['openai_images'] },
}, async (mock) => {
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock) });
  await plugin.call('imageCompare');
  const png = { data: samplePng(8, 8), ...sniffImage(samplePng(8, 8)) };
  // Made in a conversation, where the model named no quality.
  const [kept] = await saveImages(dir, [png], { record: { model: 'flux-3-1-image', args: { prompt: 'mine', resolution: '1K' }, source: 'chat' } });
  const name = path.basename(kept.path);
  const { quote } = (await plugin.call('imageRecord', { name })).value.record;
  assert.deepEqual([quote.low, quote.high], [0.015, 0.03]);
  const started = await plugin.call('imageRunStart', { id: id(1), again: name, expect: quote });
  assert.equal(started.ok, true, started.raw);
  const run = await finished(plugin);
  assert.deepEqual([run.entries[0].state, run.entries[0].cost], ['done', { currency: 'USD', low: 0.015, high: 0.03 }]);
  assert.equal((await until(() => usageRows().length && usageRows(), 'a row'))[0].c, 0.03);
}));

// ------------------------------------------------------------------ what is kept beside a picture
test('old pictures are listed without a prompt, damaged records count as none, and deleting takes both files, also while off', withMock({}, async (mock) => {
  const png = { data: samplePng(8, 8), ...sniffImage(samplePng(8, 8)) };
  const [old] = await saveImages(dir, [png], { now: new Date(2026, 0, 1) });
  const [kept] = await saveImages(dir, [png], { now: new Date(2026, 0, 2), record: { model: 'gpt-image-2', args: { prompt: 'mine', size: '1024x1024', n: 1 }, source: 'compare', ms: 12.6 } });
  const [bad] = await saveImages(dir, [png], { now: new Date(2026, 0, 3) });
  fs.writeFileSync(`${bad.path}.json`, '{"prompt": 5}');
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock, { enabled: false }) });
  const names = [bad, kept, old].map((image) => path.basename(image.path));
  const { value } = await plugin.call('imageHistory');
  assert.deepEqual([value.files, Object.keys(value.records), value.total], [names, [names[1]], 3]);
  assert.deepEqual(value.records[names[1]], { model: 'gpt-image-2', prompt: 'mine', params: { size: '1024x1024' }, time: new Date(2026, 0, 2).getTime(), ms: 13, width: 8, height: 8, source: 'compare' });
  const get = (name) => plugin.routes.get('/api/modelgo.file').fetch(new Request(`http://dsh/api/modelgo.file?name=${encodeURIComponent(name)}`));
  assert.equal((await get(`${names[1]}.json`)).status, 404, 'a record is never served as a file');
  for (const name of [undefined, '', '../usage-modelgo.jsonl', `../images/${names[0]}`, `${names[1]}.json`]) assert.equal((await plugin.call('deleteImage', { name })).error.code, 'modelgo/BAD_REQUEST', String(name));
  assert.equal((await plugin.call('deleteImage', { name: names[1] })).ok, true);
  assert.equal((await plugin.call('deleteImage', { name: names[1] })).ok, true, 'gone already is gone');
  assert.deepEqual(files(), [names[2], names[0], `${names[0]}.json`]);
}));

test('a browser asks DSH for a picture every time it shows it, and is told when it is gone', withMock({}, async (mock) => {
  const png = { data: samplePng(8, 8), ...sniffImage(samplePng(8, 8)) };
  const [one] = await saveImages(dir, [png], {});
  const name = path.basename(one.path);
  const plugin = startPlugin({ key: MOCK_KEY, config: at(mock, {}) });
  const get = (headers = {}) => plugin.routes.get('/api/modelgo.file').fetch(new Request(`http://dsh/api/modelgo.file?name=${name}`, { headers }));
  const first = await get();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'private, no-cache');
  const etag = first.headers.get('etag');
  assert.ok(etag);
  const again = await get({ 'if-none-match': etag });
  assert.deepEqual([again.status, (await again.arrayBuffer()).byteLength], [304, 0], 'the same file is not sent twice');
  assert.equal((await get({ 'if-none-match': '"other"' })).status, 200);
  await plugin.call('deleteImage', { name });
  const gone = await get({ 'if-none-match': etag });
  assert.deepEqual([gone.status, gone.headers.get('cache-control')], [404, 'private, no-store']);
}));

test('a record that is a link, a folder or too large is not followed; one that cannot be written never costs the picture', { skip: process.platform === 'win32' }, async () => {
  const folder = fs.mkdtempSync(path.join(home, 'rec-'));
  const name = 'modelgo-20260101-000000-abcdef-1.png';
  const secret = path.join(folder, 'secret.json');
  fs.writeFileSync(secret, JSON.stringify({ model: 'm', prompt: 'p' }));
  fs.symlinkSync(secret, path.join(folder, `${name}.json`));
  assert.equal(await readImageRecord(folder, name), undefined);
  fs.writeFileSync(path.join(folder, name), 'x');
  await deleteImage(folder, name);
  assert.ok(fs.existsSync(secret), 'only the link goes');
  fs.mkdirSync(path.join(folder, `${name}.json`));
  assert.equal(await readImageRecord(folder, name), undefined);
  fs.rmdirSync(path.join(folder, `${name}.json`));
  fs.writeFileSync(path.join(folder, `${name}.json`), JSON.stringify({ model: 'm', prompt: 'p'.repeat(300_000) }));
  assert.equal(await readImageRecord(folder, name), undefined);
  await assert.rejects(deleteImage(folder, '../secret.json'));
});
