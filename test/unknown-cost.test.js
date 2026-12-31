/**
 * Calls that may have been charged without anyone knowing how much (a line that broke, a stop, an answer without its usage),
 * from the request to the page: the plugin itself on the local gateway, its own records, and the page fed with what the
 * plugin answers. They are counted apart, never as $0, never as "no price", and never compared with official prices.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CATALOG, MOCK_KEY, startMockGateway } from '../scripts/mock-gateway.mjs';
import { sumQuotes } from '../lib/image-compare.js';
import { chargeOf, summarize, usageRow } from '../lib/usage.js';
import { loadClient } from './support/browser.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-unknown-cost-'));
process.env.DSH_HOME = home;
delete process.env.MODELGO_API_KEY;
const { startPlugin } = await import('./support/host.js');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const file = path.join(home, 'plugin-data', 'dsh-modelgo-provider', 'usage-modelgo.jsonl');
const rows = () => { try { return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line)); } catch { return []; } };
const until = async (check, what) => { for (const end = Date.now() + 5000; ;) { const value = await check(); if (value) return value; if (Date.now() > end) throw new Error(`waited in vain for ${what}`); await new Promise((done) => { setTimeout(done, 5); }); } };

const PAGE = 'plugins.bundle.config#@model-go/dsh-modelgo-provider';
const VIEW = 'conversation.view#modelgo-session';
const TAIL = 'conversation.chat.turnTail#@model-go/dsh-modelgo-provider';
const picture = (model_id, price) => ({ ...CATALOG.at(-1), id: `cat-${model_id}`, model_id, name: model_id, output_modalities: ['image'], input_price: '0', output_price: '0', pricing: { input_per_1m: '0', output_per_1m: '0', cache_read_per_1m: '0', currency: 'USD', mode: 'per_call', per_call_price: price } });
const PAIR = ['doubao-seedream-5.0-pro', 'gpt-image-2'];
const BLIND = 'deepseek-v4-pro';
const EYE = 'gpt-5';
const text = { input_modalities: ['text'] };

/** The plugin on a gateway, and a wire for its chat calls that yields what `say(options)` gives. */
const withPlugin = (options, run) => async () => {
  const mock = await startMockGateway({ models: ['gpt-5', 'claude-sonnet-5', BLIND], listing: { [BLIND]: text }, catalog: [...CATALOG.filter((one) => one.model_id !== PAIR[1]), { ...CATALOG[0], id: 'blind', model_id: BLIND, ...text }, picture(PAIR[0], '0.02'), picture(PAIR[1], '0.03')], ...options });
  fs.rmSync(path.join(home, 'plugin-data'), { recursive: true, force: true });
  const plugin = startPlugin({ key: MOCK_KEY, config: { sites: { modelgo: { baseURL: mock.origin } }, imageCompare: { enabled: true }, vision: { enabled: true, model: EYE, instead: true } }, llm: { listProviders: () => [], listModels: async () => [] } });
  const it = { plugin, mock, say: () => [] };
  const { adapter } = plugin;
  const bind = adapter.bind.bind(adapter);
  adapter.bind = async (...args) => {
    const bound = await bind(...args);
    for (const one of [bound.inner, bound.eyes]) {
      one.stream = async function* stream(asked) { for (const chunk of await it.say(asked)) { if (chunk instanceof Error) throw chunk; yield chunk; } };
      one.resolveModel = async (provider, id) => ({ provider, id, name: id, inputModalities: id === BLIND ? ['text'] : ['text', 'image'], reasoning: { efforts: [] } });
    }
    return bound;
  };
  /** One call of a conversation; `after`: stop reading once this many chunks came. */
  it.chat = async (chunks, { model = 'gpt-5', sessionId = 's', messages = [], after } = {}) => {
    if (chunks) it.say = () => chunks;
    let n = 0;
    try { for await (const chunk of adapter.stream({ provider: 'modelgo', model, sessionId, messages })) { if (!chunk) break; n += 1; if (n === after) break; } } catch { /* a failed call */ }
  };
  it.start = (turn) => plugin.fire('session/event', { id: 's' }, { type: 'turn/start', data: { turn } });
  /** The page on what the plugin itself answers. Its short waits are over at once; those to look again in half a minute never are, or a slow answer would always be too late. */
  it.page = async (lang, events = []) => {
    const client = loadClient({ lang, events: { s: events }, timers: { setTimeout: (go, ms) => { if (!(ms > 1000)) setImmediate(go); return 1; }, clearTimeout: () => {} }, answer: (name, payload) => plugin.call(name, payload) });
    await until(() => client.slots.has(VIEW) && client.slots.has(PAGE), 'the page\'s parts');
    return client;
  };
  await plugin.call('pricing');
  await plugin.call('vision');
  try { await run(it); } finally { await plugin.dispose(); mock.close(); mock.drop(); }
};
const within = (node, check) => [node?.children].flat(Infinity).filter((one) => one && typeof one === 'object').flatMap((one) => [...(check(one) ? [one] : []), ...within(one, check)]);
const say = (node) => (Array.isArray(node) ? node.map(say).join(' ') : node && typeof node === 'object' ? say(node.children) : node === null || node === undefined || typeof node === 'boolean' ? '' : String(node)).replace(/\s+/g, ' ').trim();
/** Draws until `ready()` holds, however long the plugin takes to answer: the assertion after it says what is missing. */
const settled = async (view, ready) => { for (const end = Date.now() + 15_000; ;) { await view.settle(); if (ready() || Date.now() > end) return; await new Promise((done) => { setTimeout(done, 5); }); } };
const COST = /^(估算费用|Estimated cost)/;
const boxOf = (view, name) => say(view.find((node) => String(node.props.className) === `mgo-box mgo-box-${name}`)[0]);
const overview = async (it, lang) => {
  const view = (await it.page(lang)).mount(PAGE, { view: 'page' });
  await settled(view, () => view.find((node) => String(node.props.className).startsWith('mgo-glass mgo-tile')).some((node) => COST.test(say(node))));
  const tiles = view.find((node) => String(node.props.className).startsWith('mgo-glass mgo-tile')).map(say);
  return { view, text: view.text(), cost: tiles.find((one) => COST.test(one)), tiles };
};
const DONE = { type: 'finish', reason: { kind: 'stop' } };
const word = (value) => ({ type: 'text-delta', text: value });
const used = (inputTokens, outputTokens) => ({ type: 'usage', usage: { inputTokens, outputTokens } });
const failed = (code, status, kind = 'error') => ({ type: 'finish', reason: { kind, failure: { code, status, message: 'x' } } });
/** What the usage page and a session's tab say: they are in Chinese or English, whatever the browser speaks. */
const PAGE_MORE = (lang) => MORE[lang === 'zh' ? 'zh' : 'en'];
const MORE = { zh: (n) => `另有 ${n} 次调用费用未知，可能已收费`, en: (n) => `${n} more ${n === 1 ? 'call' : 'calls'} at an unknown cost, possibly charged`, ja: (n) => `ほかに費用不明の呼び出しが ${n} 回あります（課金された可能性あり）`, ko: (n) => `그 밖에 비용을 알 수 없는 호출 ${n}회(과금되었을 수 있음)` };

const press = async ({ plugin }, id, models = PAIR) => {
  const { value } = await plugin.call('imageCompare');
  const expect = sumQuotes(models.map((name) => value.models.find((model) => model.id === name).quotes.square));
  const answer = await plugin.call('imageRunStart', { id: String(id).padStart(16, '0'), prompt: 'a cat', models, shape: 'square', expect });
  assert.ok(answer.ok, JSON.stringify(answer.error));
};
const over = (it) => until(async () => { const { run } = (await it.plugin.call('imageRunState')).value; return !run.running && run; }, 'the run to end');
const images = { models: ['gpt-5', BLIND, ...PAIR], listing: { [BLIND]: text, ...Object.fromEntries(PAIR.map((id) => [id, { output_modalities: ['image'], public_protocols: ['openai_images'] }])) } };

test('two pictures whose line broke: the overview does not say $0, in any language', withPlugin({ ...images, image: () => ({ hangUp: true }) }, async (it) => {
  await press(it, 1);
  assert.deepEqual((await over(it)).entries.map(({ charged }) => charged), [true, true]);
  await until(() => rows().length === 2, 'two records');
  assert.deepEqual(rows().map(({ g, x, c, uc }) => ({ g, x, c, uc })), Array(2).fill({ g: 0, x: 'error', c: undefined, uc: 1 }));
  const { value } = await it.plugin.call('usage');
  assert.deepEqual([value.total.calls, value.total.cost, value.total.unknown, value.total.unpriced, value.vsOfficial.calls, value.vsOfficial.uncounted], [2, 0, 2, 0, 0, 0]);
  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const { cost, view } = await overview(it, lang);
    assert.ok(cost.includes(PAGE_MORE(lang)(2)), `${lang}: ${cost}`);
    if (lang !== 'zh') assert.doesNotMatch(say(view.find((node) => node.props.id === 'mgo-panel-usage')[0]), /[ぁ-んァ-ヶ가-힣一-龥]/, `${lang}: one language on the page`);
    const [note] = view.find((node) => node.props.className === 'mgo-unknown');
    assert.match(note.props.title, lang === 'zh' ? /也包括旧版本里判断不了的记录，不代表新增扣款/ : /Records of earlier versions that do not tell are among them; it does not mean new charges/);
    assert.doesNotMatch(cost, /\$0/, lang);
    // By model and in the list of calls too.
    const recent = say(view.find((node) => String(node.props.className) === 'mgo-box mgo-box-recent')[0]);
    assert.doesNotMatch(recent, /\$|未定价|Not priced/, lang);
    assert.equal(recent.split(lang === 'zh' ? '费用未知' : 'Cost unknown').length - 1, 2, lang);
    const share = say(view.find((node) => String(node.props.className) === 'mgo-box mgo-box-distribution')[0]);
    assert.ok(share.includes(PAGE_MORE(lang)(1)) || share.includes(PAGE_MORE(lang)(2)), `${lang}: ${share}`);
  }
}));

test('pictures refused outright cost nothing, those timed out or cancelled may have; one made is counted at its price beside them', withPlugin({ ...images, image: (_body, model) => (model === PAIR[0] ? { status: 402 } : { status: 504 }) }, async (it) => {
  await press(it, 1);
  await over(it);
  await until(() => rows().length === 2, 'two records');
  assert.deepEqual(Object.fromEntries(rows().map(({ m, c, uc }) => [m, [c, uc]])), { [PAIR[0]]: [0, 0], [PAIR[1]]: [undefined, 1] });
  const { value } = await it.plugin.call('usage');
  assert.deepEqual([value.total.unknown, value.total.unpriced, value.total.cost], [1, 0, 0]);
  assert.deepEqual(value.recent.map(({ cost, unknown }) => [cost, unknown]).sort(), [[0, undefined], [undefined, true]].sort());
}));

test('a cancelled comparison and "draw again" are counted the same way', withPlugin({ ...images, imageDelayMs: 300 }, async (it) => {
  await press(it, 1);
  await until(() => it.mock.seen.filter((one) => one.method === 'POST').length === 2, 'both requests');
  await it.plugin.call('imageRunCancel', { id: '1'.padStart(16, '0') });
  await until(() => rows().length === 2, 'two records');
  assert.deepEqual(rows().map(({ x, uc, c }) => [x, uc, c]), [['aborted', 1, undefined], ['aborted', 1, undefined]]);
  assert.equal((await it.plugin.call('usage')).value.total.unknown, 2);
  await over(it);
  await press(it, 2);
  await over(it);
  const { items: [{ file: name } = {}] = [], ...rest } = (await it.plugin.call('imageHistory')).value;
  const made = name ?? rest.files?.[0];
  const { quote } = (await it.plugin.call('imageRecord', { name: made })).value.record;
  await it.plugin.call('imageRunStart', { id: '3'.padStart(16, '0'), again: made, expect: quote });
  await until(() => it.mock.seen.filter((one) => one.method === 'POST').length === 5, 'the picture asked for again');
  await it.plugin.call('imageRunCancel', { id: '3'.padStart(16, '0') });
  await until(() => rows().length === 5, 'its record');
  assert.deepEqual([rows().at(-1).p, rows().at(-1).uc], ['image-again', 1]);
  const { cost } = await overview(it, 'zh');
  assert.match(cost, /\$0\.0500/, 'the two that were made');
  assert.ok(cost.includes(MORE.zh(3)), cost);
}));

test('a conversation: stopped, timed out, broken off or answered without usage may be charged; refused is not; each place that adds up says so', withPlugin({}, async (it) => {
  it.start(1);
  await it.chat([word('a'), used(1000, 100), DONE]);
  // DSH reports zeros for an answer that brought no usage, whether it ended well or not.
  await it.chat([word('a'), used(0, 0), DONE]);
  await it.chat([word('a'), word('b'), DONE], { after: 1 });
  await it.chat([used(0, 0), failed('TIMEOUT')]);
  await it.chat([word('a'), used(0, 0), failed('ABORTED', undefined, 'aborted')]);
  // Over the limit in the middle of an answer: that part was written.
  await it.chat([word('a'), used(0, 0), failed('RATE_LIMIT', 429)]);
  for (const [code, status] of [['QUOTA', 402], ['AUTH', 401], ['RATE_LIMIT', 429], ['INVALID_REQUEST', 400]]) await it.chat([used(0, 0), failed(code, status)]);
  await until(() => rows().length === 10, 'ten records');
  assert.deepEqual(rows().map((row) => row.uc), [undefined, 1, 1, 1, 1, 1, 0, 0, 0, 0]);
  assert.ok(rows().every((row) => row.tn === 1 && !(row.uc === 1 && 'c' in row)));
  const { value } = await it.plugin.call('usage');
  assert.deepEqual([value.total.calls, value.total.unknown, value.total.unpriced, value.vsOfficial.calls + value.vsOfficial.uncounted], [10, 5, 0, 1]);
  assert.deepEqual([value.byModel[0].unknown, value.bySession[0].unknown, value.series.points.at(-1).unknown], [5, 5, 5]);
  assert.doesNotMatch(JSON.stringify(value.recent.filter((row) => row.outcome === undefined && row.input === 0)), /"cost"/);
  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const { view, cost } = await overview(it, lang);
    assert.ok(cost.includes(PAGE_MORE(lang)(5)) && /\$0\.0022/.test(cost), `${lang}: ${cost}`);
    for (const box of ['distribution', 'sessions']) assert.ok(say(view.find((node) => String(node.props.className) === `mgo-box mgo-box-${box}`)[0]).includes(PAGE_MORE(lang)(5)), `${lang} ${box}`);
    const start = { type: 'turn/start', time: Date.now(), data: { turn: 1 } };
    const tab = (await it.page(lang, [start])).mount(VIEW, { sessionId: 's' });
    await settled(tab, () => /\d/.test(boxOf(tab, 'turns')));
    const tile = say(tab.find((node) => node.props.className === 'mgo-tile').find((node) => /估算费用|Estimated cost/.test(say(node))));
    assert.ok(tile.includes(PAGE_MORE(lang)(5)), `${lang}: ${tile}`);
    if (lang !== 'zh') assert.doesNotMatch(tab.text(), /[ぁ-んァ-ヶ가-힣一-龥]/, `${lang}: one language on the tab`);
    for (const box of ['models', 'turns']) assert.ok(say(tab.find((node) => String(node.props.className) === `mgo-box mgo-box-${box}`)[0]).includes(PAGE_MORE(lang)(5)), `${lang} ${box}`);
  }
}));

test('only calls at an unknown cost: neither $0 nor "not priced"', withPlugin({}, async (it) => {
  await it.chat([word('a'), used(0, 0), DONE]);
  await until(() => rows().length === 1, 'the record');
  const { cost, text: all } = await overview(it, 'zh');
  assert.ok(cost.includes(MORE.zh(1)), cost);
  assert.doesNotMatch(all.replace(MORE.zh(1), ''), /未定价|缺少定价，未计入/);
  assert.doesNotMatch(cost, /\$0/);
}));

test('rows of earlier versions are read as they are, and what they do not say is not called free', () => {
  const t = Date.now() - 1000;
  const old = (more) => ({ t, m: 'gpt-5', s: 'a', i: 0, o: 0, cr: 0, cw: 0, d: 50, ...more });
  // As 0.15.1 wrote them, a zero estimate among them.
  assert.equal(chargeOf(old({ x: 'aborted', c: 0, cur: 'USD', oc: 0 })), 'unknown');
  assert.equal(chargeOf(old({ x: 'error', xc: 'TRANSPORT' })), 'unknown');
  assert.equal(chargeOf(old({ x: 'error' })), 'unknown', 'a failure without a code');
  assert.equal(chargeOf(old({ x: 'error', xc: 'SERVER', c: 0 })), 'unknown');
  assert.equal(chargeOf(old({ c: 0, cur: 'USD' })), 'unknown', 'ended well, with zeros for a usage that never came');
  assert.equal(chargeOf(old({ x: 'error', xc: 'RATE_LIMIT', ft: 20 })), 'unknown', 'something had been written');
  for (const xc of ['QUOTA', 'AUTH', 'RATE_LIMIT', 'HTTP_404']) assert.equal(chargeOf(old({ x: 'error', xc })), 'free', xc);
  assert.equal(chargeOf(old({ x: 'error', xc: 'HTTP_408' })), 'unknown');
  assert.equal(chargeOf(old({ x: 'aborted', i: 5 })), undefined, 'it said what it used');
  const sum = summarize([old({ x: 'aborted', c: 0, cur: 'USD', oc: 0 }), old({ x: 'error', xc: 'QUOTA' }), old({ i: 10, c: 0.5, cur: 'USD' }), old({ i: 10 })], { range: 'all', currency: 'USD' });
  assert.deepEqual([sum.total.calls, sum.total.unknown, sum.total.unpriced, sum.total.cost], [4, 1, 1, 0.5]);
  assert.deepEqual(usageRow({ time: t, model: 'm', charge: 'unknown', estimate: { cost: 0, currency: 'USD' }, official: 0, timing: { totalMs: 5 } }), { t, m: 'm', i: 0, o: 0, cr: 0, cw: 0, uc: 1, d: 5 }, 'an earlier version finds no zero in it either');
});

const message = (id, ...pictures) => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'look' }, ...pictures.map((attachmentId) => ({ type: 'image', attachment: { attachmentId, name: 'a.png', width: 10, height: 10 } }))] });
const START = (turn) => ({ type: 'turn/start', time: Date.now(), data: { turn } });
const REPLY = (turn, usage) => ({ type: 'assistant/message', time: Date.now(), data: { turn, step: 1, message: { source: { provider: 'modelgo', model: BLIND } }, usage } });
/** What stands under the reply of a turn, on a page of its own or a given one. */
const under = async (client, turn, usage, shows) => { // ready once the turn's amount is there, and `shows` with it
  const definition = client.definitions.find((one) => one.kind === 'modelgo-cost');
  const state = definition.update({ state: definition.start({}, { event: START(turn) }, { previous: () => undefined }) }, { event: REPLY(turn, usage) });
  const tail = client.mount(TAIL, { sessionId: 's', turn: { turn, data: new Map([['modelgo-cost', state]]) } });
  await settled(tail, () => tail.find((node) => node.props.className === 'mgo-cost-trigger').length > 0 && (!shows || shows.test(tail.text())));
  return tail;
};

test('a picture read: the amount under the reply, that of its turn on the session\'s tab and the session\'s total are one', withPlugin({}, async (it) => {
  const usage = { inputTokens: 10_000, outputTokens: 0 };
  it.say = ({ model }) => (model === EYE ? [word('notes'), used(2000, 100), DONE] : [word('ok'), { type: 'usage', usage }, DONE]);
  for (const turn of [1, 2]) {
    it.start(turn);
    // The second turn has a picture, the first none.
    await it.chat(undefined, { model: BLIND, messages: [message(`m${turn}`, ...(turn === 2 ? ['p'] : []))] });
  }
  await until(() => rows().length === 3, 'three records');
  assert.deepEqual(rows().map(({ m, p, tn }) => [m, p, tn]), [[BLIND, undefined, 1], [EYE, 'modelgo-vision', 2], [BLIND, undefined, 2]]);
  const events = [START(1), REPLY(1, usage), START(2), REPLY(2, usage)];
  const client = await it.page('zh', events);
  const [main, eye] = [10_000 * 1.25 / 1e6, (2000 * 1.25 + 100 * 10) / 1e6];
  const usd = (n) => `$${n.toFixed(4)}`;
  assert.ok((await under(client, 2, usage, /看了/)).text().includes(usd(main + eye)), 'under the reply');
  const tab = client.mount(VIEW, { sessionId: 's' });
  await settled(tab, () => /\d/.test(boxOf(tab, 'turns')));
  const tile = say(tab.find((node) => node.props.className === 'mgo-tile').find((node) => /估算费用/.test(say(node))));
  assert.ok(tile.includes(usd(2 * main + eye)), tile);
  const turns = say(tab.find((node) => String(node.props.className) === 'mgo-box mgo-box-turns')[0]);
  const second = turns.slice(turns.indexOf('第 2 轮'), turns.indexOf('第 1 轮'));
  assert.ok(second.includes(usd(main + eye)) && second.includes(EYE), second);
  assert.ok(turns.slice(turns.indexOf('第 1 轮')).includes(usd(main)), 'the turn without a picture as before');
  const shares = [...turns.matchAll(/(\d+)%/g)].map(([, n]) => Number(n));
  assert.ok(Math.abs(shares.reduce((a, b) => a + b, 0) - 100) <= 1, `the turns make up the whole: ${shares}`);
}));

test('a picture read without a word on its usage: its cost is unknown under the reply, in the turn and in the total, never free', withPlugin({}, async (it) => {
  const usage = { inputTokens: 10_000, outputTokens: 0 };
  it.start(1);
  it.say = ({ model }) => (model === EYE ? [word('notes'), DONE] : [word('ok'), { type: 'usage', usage }, DONE]);
  await it.chat(undefined, { model: BLIND, messages: [message('m', 'p')] });
  await until(() => rows().length === 2, 'two records');
  for (const [lang, one] of [['zh', '费用未知'], ['en', 'Cost unknown'], ['ja', '費用不明'], ['ko', '비용 알 수 없음']]) {
    const client = await it.page(lang, [START(1), REPLY(1, usage)]);
    const said = (await under(client, 1, usage, /看了|looked at/)).text();
    assert.ok(said.includes(`gpt-5 ${lang === 'zh' ? '看了 1 张' : 'looked at 1'} · ${one}`), `${lang}: ${said}`);
    assert.ok(said.includes('*') || said.includes(MORE[lang](1)), 'and the amount beside it is not the whole');
    assert.doesNotMatch(said, /没有再花钱|no further cost/);
    const tab = client.mount(VIEW, { sessionId: 's' });
    await settled(tab, () => /\d/.test(boxOf(tab, 'turns')));
    assert.ok(say(tab.find((node) => String(node.props.className) === 'mgo-box mgo-box-turns')[0]).includes(PAGE_MORE(lang)(1)), lang);
    const { cost } = await overview(it, lang);
    assert.ok(cost.includes(PAGE_MORE(lang)(1)), cost);
  }
  // The same picture and words again: nothing is asked, and only then it says so.
  it.start(2);
  await it.chat(undefined, { model: BLIND, messages: [message('n', 'p')] });
  const again = (await under(await it.page('zh', [START(2)]), 2, usage, /之前的识别结果/)).text();
  assert.match(again, /1 张用了之前的识别结果，没有再花钱/);
  assert.doesNotMatch(again, /费用未知，可能|看了/);
}));

test('a picture read from the cache alone counts under the reply as it does in its turn', withPlugin({}, async (it) => {
  const usage = { inputTokens: 10_000, outputTokens: 0 };
  it.start(1);
  it.say = ({ model }) => (model === EYE ? [word('notes'), { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 400_000 } }, DONE] : [word('ok'), { type: 'usage', usage }, DONE]);
  await it.chat(undefined, { model: BLIND, messages: [message('m', 'p')] });
  await until(() => rows().length === 2, 'two records');
  const eye = rows().find(({ m }) => m === EYE).c;
  assert.ok(eye > 0.01);
  const both = `$${(rows().find(({ m }) => m === BLIND).c + eye).toFixed(4)}`;
  const client = await it.page('zh', [START(1), REPLY(1, usage)]);
  const said = (await under(client, 1, usage, /看了/)).text();
  assert.ok(said.includes(`看了 1 张 · 约 $${eye.toFixed(4)}`) && said.includes(both), said);
  const tab = client.mount(VIEW, { sessionId: 's' });
  await settled(tab, () => /\d/.test(boxOf(tab, 'turns')));
  assert.ok(boxOf(tab, 'turns').includes(both), boxOf(tab, 'turns'));
}));

test('a reply stopped before its usage came says that its cost is unknown, not $0', withPlugin({}, async (it) => {
  for (const [lang, one] of [['zh', '费用未知'], ['en', 'Cost unknown']]) {
    const said = (await under(await it.page(lang), 1, { inputTokens: 0, outputTokens: 0 })).text();
    assert.ok(said.includes(one), said);
    assert.doesNotMatch(said, /\$0|未定价|Not priced/);
  }
}));

test('reading turned on in another window: an open conversation shows its cost with the next turn, and asks once a turn while it is off', withPlugin({}, async (it) => {
  const usage = { inputTokens: 10_000, outputTokens: 0 };
  const config = (enabled) => it.plugin.configure({ sites: { modelgo: { baseURL: it.mock.origin } }, vision: { enabled, model: EYE, instead: true } });
  config(false);
  it.say = ({ model }) => (model === EYE ? [word('notes'), used(2000, 100), DONE] : [word('ok'), { type: 'usage', usage }, DONE]);
  const client = await it.page('zh');
  const asked = () => client.calls.filter(({ method }) => method === 'modelgo.visionSaid').length;
  await under(client, 1, usage);
  await until(() => asked() === 1, 'the first question');
  await under(client, 1, usage);
  await new Promise((done) => { setTimeout(done, 100); });
  assert.equal(asked(), 1, 'off: nothing more within a turn, and nothing by itself');
  config(true);
  it.start(2);
  await it.chat(undefined, { model: BLIND, messages: [message('m', 'p')] });
  const said = (await under(client, 2, usage, /看了/)).text();
  assert.equal(asked(), 2);
  assert.match(said, /gpt-5 看了 1 张/);
  assert.ok(said.includes(`$${((10_000 * 1.25 + 2000 * 1.25 + 100 * 10) / 1e6).toFixed(4)}`), said);
}));
