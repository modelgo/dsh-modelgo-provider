/** With little left: which models it still covers, what a refused call says and offers, coming back from topping up, and the line said beforehand. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MOCK_KEY, REFUSALS, startMockGateway } from '../scripts/mock-gateway.mjs';
import { firstModel, loadFirstChatRule, modelWithin, requestOf, setAside } from '../lib/first-chat.js';
import { KeyInfo, parseKeyInfo, spendable } from '../lib/key-info.js';
import { loadRecommendations } from '../lib/recommend.js';
import { Refusals, watched } from '../lib/refusal.js';
import { consoleLinks, resolveSites } from '../lib/sites.js';
import { member, personal } from './support/key-info.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-low-'));
process.env.DSH_HOME = home;
delete process.env.MODELGO_API_KEY;
const { startPlugin } = await import('./support/host.js');
const { loadClient } = await import('./support/browser.js');
const { chromePath, toHtml, measureFirstView } = await import('./support/render.js');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const RULE = loadFirstChatRule(new URL('../data/first-chat.json', import.meta.url));
const LIST = loadRecommendations(new URL('../data/recommendations.json', import.meta.url));
const IDS = [...new Set(LIST.scenes.flatMap((scene) => scene.models.map((row) => row.id)))];
const model = (id) => ({ id, name: id, maxTokens: 32_768, contextWindow: 1_000_000, input: ['text', 'image'] });
const given = (change = {}) => ({ rule: RULE, list: LIST, models: IDS.map(model), served: IDS, ...change });
const cost = (id, inputTokens = RULE.inputTokens) => setAside({ price: LIST.prices[id], maxTokens: 32_768, inputTokens });
const score = (id) => Math.max(...LIST.scenes.flatMap((scene) => scene.models.filter((row) => row.id === id).map((row) => row.basis.score)));
const LINKS = consoleLinks(resolveSites({})[0]);

// ------------------------------------------------------------ what it covers
test('what is left decides the first model when it is less than the rule; more changes nothing, and unknown neither', () => {
  const usual = firstModel(given());
  for (const canSpend of [undefined, 1000, cost(usual.id)]) assert.deepEqual(firstModel(given({ canSpend })), usual, String(canSpend));
  const canSpend = cost(usual.id) - 0.001;
  const less = firstModel(given({ canSpend }));
  assert.notEqual(less.id, usual.id);
  assert.ok(cost(less.id) <= canSpend);
  for (const id of IDS) if (score(id) > score(less.id)) assert.ok(cost(id) > canSpend, `${id} is better and covered`);
});

test('the model to go on with covers the same request, holds it and takes its pictures; none that does: nothing', () => {
  const request = { model: 'gpt-6.2-sol', inputTokens: 40_000, images: false };
  const go = (change = {}) => modelWithin(given({ canSpend: 0.3, request, ...change }));
  const picked = go();
  assert.ok(cost(picked.id, 40_000) <= 0.3 && picked.id !== request.model);
  assert.notEqual(go({ request: { ...request, model: picked.id } })?.id, picked.id, 'not the one that was refused');
  assert.ok(cost(go({ request: { ...request, inputTokens: 90_000 } }).id, 90_000) <= 0.3, 'a longer conversation');
  assert.equal(go({ request: { ...request, images: true }, models: IDS.map((id) => ({ ...model(id), input: ['text'] })) }), undefined, 'no model for pictures');
  assert.equal(go({ models: IDS.map((id) => ({ ...model(id), contextWindow: 32_000 })) }), undefined, 'too long for all');
  assert.equal(go({ canSpend: 0 }), undefined);
  assert.equal(go({ canSpend: 0.0001 }), undefined);
});

test('a request is measured by its lengths alone, instructions and tools included, and never on the low side', () => {
  const text = '你好 hello'.repeat(500);
  const request = requestOf({ model: 'm', system: 's'.repeat(4000), messages: [{ role: 'user', content: [{ type: 'text', text }, { type: 'image', attachment: {} }] }], tools: [{ name: 't', description: 'd'.repeat(8000) }], maxTokens: 9 });
  assert.ok(request.inputTokens >= (12_000 + Buffer.byteLength(text)) / 4 * 1.2);
  assert.deepEqual([request.model, request.images, request.maxTokens], ['m', true, 9]);
  assert.doesNotMatch(JSON.stringify(request), /hello/);
  const loop = {};
  loop.self = loop;
  assert.equal(requestOf({ model: 'm', messages: [loop] }), undefined);
});

test('what can be spent is known for a key whose balance is seen, from a fresh answer with an amount', () => {
  const read = (body, state = 'ok') => spendable({ state, info: parseKeyInfo(body) });
  assert.deepEqual(read(personal()), { canSpend: 30, currency: 'USD', limited: true });
  assert.deepEqual(read(personal({ can_spend: '88.1' })), { canSpend: 88.1, currency: 'USD', limited: false });
  for (const [body, state] of [[member()], [personal({ can_spend: null })], [personal(), 'stale']]) assert.equal(read(body, state), undefined);
  assert.equal(spendable({ state: 'hidden' }), undefined);
});

test('back from topping up the balance is asked for again at once, but not where the site said to wait', async (t) => {
  let answer = [200, personal()];
  const mock = await startMockGateway({ keyInfo: () => answer });
  t.after(() => mock.close());
  const at = { now: 1e12 };
  const info = new KeyInfo({ request: (_site, key) => ({ headers: { authorization: `Bearer ${key}` } }), now: () => at.now });
  const get = (options) => info.get({ baseURL: mock.origin, headers: {} }, MOCK_KEY, options);
  const asked = () => mock.seen.filter((call) => call.route === '/v1/key').length;
  await get();
  at.now += 6000;
  await get();
  assert.equal(asked(), 1);
  await get({ maxAgeMs: 5000 });
  await get({ maxAgeMs: 5000 });
  assert.equal(asked(), 2);
  answer = [429, {}, { 'retry-after': '120' }];
  at.now += 6000;
  assert.equal((await get({ maxAgeMs: 5000 })).state, 'stale');
  at.now += 6000;
  await get({ maxAgeMs: 5000 });
  assert.equal(asked(), 3);
});

// ----------------------------------------------------------- a refused call
const TAIL = 'conversation.chat.turnTail#@model-go/dsh-modelgo-provider';
const PAGE = 'plugins.bundle.config#@model-go/dsh-modelgo-provider';
const button = (view, words) => view.find((n, text) => n.type === 'button' && words.test(text))[0];
const link = (view, words) => view.find((n, text) => n.type === 'a' && words.test(text))[0];
const answerOf = (name) => { const [message, metadata, status = 402] = REFUSALS[name]; return { status, message: `${status}: ${JSON.stringify({ message, code: status, metadata })}` }; };
const pass = async (refusals, failure, request) => { for await (const out of watched([{ type: 'finish', reason: { kind: 'error', failure } }], (message, why) => refusals.note({ sessionId: 's1' }, message, why, request))) void out; };
const balance = (over) => ({ state: 'ok', rev: 'one', nextMs: 60_000, info: parseKeyInfo(personal(over)), topup: { zh: LINKS.zh.topup, en: LINKS.en.topup } });
const having = (available) => balance({ limit: null, budgets: [], can_spend: String(available), balance: { available: String(available), currency: 'USD', balance_status: 'ok' } });
const usd = (amount) => ({ amount, currency: 'USD' });

/** A turn that failed with one of the gateway's refusals, drawn, on a page with its own clock. */
const refused = async (name, { lang = 'zh', shortfall = {}, funds = () => having(0.5), select = async () => ({ ok: true }), prompt = true } = {}) => {
  const failure = answerOf(name);
  const refusals = new Refusals();
  await pass(refusals, failure);
  const did = [];
  const at = { now: 1_800_000_000_000 };
  const timers = [];
  const client = loadClient({
    lang, clock: () => at.now, services: ['connection', 'uiConversation', 'uiWorkspace'], workspace: { startSession() {} },
    timers: { setTimeout: (run, ms) => { timers.push({ run, at: at.now + ms, ms }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].run = undefined; } },
    session: { selectModel: async (request) => { did.push(['model', request.model]); return select(request); }, ...(prompt ? { prompt: async (request) => { did.push(['send', request.content[0].text]); return { ok: true }; } } : {}) },
    answer: async (method, payload) => {
      if (method === 'balance') { did.push(['balance', payload.fresh]); const value = await funds(); if (value instanceof Error) throw value; return { ok: true, value }; }
      return { ok: true, value: method === 'refusal' ? { by: refusals.of(payload, payload.text), retry: true } : method === 'links' ? LINKS : method === 'shortfall' ? (typeof shortfall === 'function' ? shortfall() : shortfall) : {} };
    },
  });
  await new Promise((done) => setImmediate(done));
  const data = new Map();
  for (const definition of client.definitions.filter((one) => !one.target)) {
    const event = { seq: 1, type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: failure } } };
    if (definition.match(event)?.role !== 'start') continue;
    const put = definition.buildLocationData({ state: definition.start({}, { event }, { previous: () => undefined }) }, 'turn', null);
    if (put) data.set(put.key, put.value);
  }
  const view = client.mount(TAIL, { sessionId: 's1', turn: { turn: 1, data } });
  await view.settle();
  /** Lets time pass on the page. */
  const pass30 = async (times = 1) => {
    for (let i = 0; i < times; i += 1) {
      at.now += 30_000;
      for (const timer of timers.filter((one) => one.run && one.at <= at.now)) { const { run } = timer; timer.run = undefined; run(); }
      await view.settle();
    }
  };
  return { ...client, view, did, pass30, looks: () => did.filter(([what, fresh]) => what === 'balance' && fresh).length };
};
const SHORT = { model: 'gpt-6.2-sol', left: { canSpend: 0.5, currency: 'USD', limited: false }, need: usd(1.3012), other: { id: 'gpt-6.1-terra', name: 'Terra' } };

test('too little for this one: both amounts, and one click goes on with a model it covers', async () => {
  const it = await refused('reservation_exceeds_funds', { shortfall: SHORT });
  assert.match(it.view.text(), /余额 \$0\.50，这个模型一次约要先预留 \$1\.31.*充值后重试，或换成 Terra 继续/);
  assert.ok(link(it.view, /去充值/));
  button(it.view, /^换成 Terra 继续$/).props.onClick();
  button(it.view, /^换成 Terra 继续$/).props.onClick();
  await it.view.settle();
  assert.deepEqual(it.did, [['model', 'gpt-6.1-terra'], ['send', '继续']], 'the model first, then one message');
  const en = await refused('reservation_exceeds_funds', { lang: 'en', shortfall: SHORT });
  assert.match(en.view.text(), /balance is \$0\.50\. This model sets aside about \$1\.31.*continue with Terra/);
  assert.doesNotMatch(en.view.text(), /[\u4e00-\u9fff]/);
});

test('a model that could not be switched sends nothing, and says what to do', async () => {
  for (const select of [async () => ({ ok: false }), async () => { throw new Error('gone'); }]) {
    const it = await refused('reservation_exceeds_funds', { shortfall: SHORT, select });
    button(it.view, /^换成 Terra 继续$/).props.onClick();
    await it.view.settle();
    assert.deepEqual(it.did, [['model', 'gpt-6.1-terra']]);
    assert.match(it.view.text(), /没能换模型/);
    assert.equal(button(it.view, /^重试/).props.disabled, false);
  }
});

test('figures that are not known, or that contradict the refusal, are left out; so is a model nobody can switch to', async () => {
  for (const shortfall of [{}, { model: 'm' }, { model: 'm', enough: true }]) {
    const { view } = await refused('reservation_exceeds_funds', { shortfall });
    assert.match(view.text(), /余额不够预留这次请求/);
    assert.doesNotMatch(view.text(), /\$|换成/);
  }
  const { view } = await refused('reservation_exceeds_funds', { shortfall: SHORT, prompt: false });
  assert.match(view.text(), /余额 \$0\.50.*充值后，在输入框里再发一次消息/);
  assert.equal(button(view, /换成/), undefined);
});

test('each refusal has its own words and its own next step', async () => {
  const quota = { ...SHORT, left: { ...SHORT.left, limited: true } };
  const cases = {
    billing_insufficient: [/余额已用完/, { topup: true }], reservation_exceeds_funds: [/余额 \$0\.50/, { topup: true, swap: true }], temporary_hold: [/被其他进行中的请求占用.*不用充值/, {}],
    api_key_limit_reached: [/消费限额不够.*这把密钥现在还能用 \$0\.50/, { swap: true, console: true }], key_budget_limit_reached: [/密钥的剩余预算不够/, { swap: true }],
    workspace_budget_limit_reached: [/所在空间的剩余预算不够/, { swap: true }], member_budget_limit_reached: [/剩余成员预算不够/, { swap: true }],
    billing_unavailable: [/计费服务暂时不可用.*和你的余额无关/, {}], service_unavailable: [/ModelGo 暂时不可用.*和你的余额无关/, {}],
  };
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(REFUSALS).sort(), 'every one the gateway has');
  for (const [name, [words, next]] of Object.entries(cases)) {
    const { view } = await refused(name, { shortfall: name === 'reservation_exceeds_funds' ? SHORT : quota });
    assert.match(view.text(), words, name);
    assert.deepEqual({ topup: Boolean(link(view, /去充值/)), swap: Boolean(button(view, /^换成/)), console: Boolean(link(view, /^控制台/)) }, { topup: false, swap: false, console: false, ...next }, name);
    assert.ok(button(view, /^重试/), name);
    if (!next.topup) assert.doesNotMatch(view.text(), /余额不足|余额不够|余额已用完|充值后/, name);
  }
});

// -------------------------------------------------------- back from topping up
test('back from the billing page: asked at once, then every half minute, five minutes at most; nothing is said to have failed', async () => {
  const it = await refused('reservation_exceeds_funds', { shortfall: SHORT });
  link(it.view, /去充值/).props.onClick();
  await it.view.settle();
  assert.equal(it.looks(), 0, 'not while they are away');
  await it.pass30(3);
  assert.equal(it.looks(), 0);
  it.hidden();
  it.visible();
  await it.view.settle();
  assert.equal(it.looks(), 1);
  assert.match(it.view.text(), /正在查看充值是否到账/);
  await it.pass30();
  assert.equal(it.looks(), 2);
  assert.match(it.view.text(), /还没收到充值。付款遇到问题？.*查看账单.*feedback@modelgo\.com.*仍在自动查看/);
  assert.equal(link(it.view, /查看账单/).props.href, LINKS.zh.topupFailed);
  assert.equal(link(it.view, /feedback/).props.href, 'mailto:feedback@modelgo.com');
  await it.pass30(20);
  assert.ok(it.looks() >= 10 && it.looks() <= 11, `${it.looks()} looks in five minutes`);
  assert.match(it.view.text(), /还没收到充值。付款遇到问题？.*已停止自动查看/);
  assert.doesNotMatch(it.view.text(), /失败/);
  const before = it.looks();
  button(it.view, /^再查一次$/).props.onClick();
  await it.view.settle();
  assert.equal(it.looks(), before + 1);
});

test('arrived: said so, with the retry in front; still too little: said too, with the new figures', async () => {
  for (const [left, words, amount] of [[20.5, /已到账，可以重试/, undefined], [0.9, /余额 \$0\.90.*已到账，但还不够这一次/, 0.9]]) {
    let now = 0.5;
    const it = await refused('reservation_exceeds_funds', { funds: () => having(now), shortfall: () => (now === 0.5 ? SHORT : amount ? { ...SHORT, left: { ...SHORT.left, canSpend: amount } } : { model: 'm', enough: true }) });
    link(it.view, /去充值/).props.onClick();
    await it.view.settle();
    now = left;
    it.onWindow('focus');
    await it.view.settle();
    assert.match(it.view.text(), words);
    assert.equal(/primary/.test(button(it.view, /^重试/).props.className), !amount);
    const looks = it.looks();
    await it.pass30(3);
    assert.equal(it.looks(), looks, 'no more looks');
  }
});

test('out of view nothing is asked; a balance that cannot be seen, or another key, is not waited for', async () => {
  const it = await refused('billing_insufficient');
  link(it.view, /去充值/).props.onClick();
  it.hidden();
  await it.pass30(4);
  assert.equal(it.looks(), 0);
  for (const [first, then, words] of [[having(0), { ...balance(), info: parseKeyInfo(member()) }, /这里查不到余额。充值完成后，直接重试/], [having(0), { state: 'hidden' }, /这里查不到余额/], [having(0), { ...having(50), rev: 'two' }, /^(?!.*(到账|没收到)).*余额已用完/]]) {
    let value = first;
    const one = await refused('billing_insufficient', { funds: () => value });
    link(one.view, /去充值/).props.onClick();
    await one.view.settle();
    value = then;
    one.visible();
    await one.view.settle();
    assert.match(one.view.text(), words);
    const looks = one.looks();
    await one.pass30(3);
    assert.equal(one.looks(), looks);
  }
  const lost = await refused('billing_insufficient', { funds: () => new Error('offline') });
  link(lost.view, /去充值/).props.onClick();
  lost.visible();
  await lost.view.settle();
  await lost.pass30();
  assert.match(lost.view.text(), /还没收到充值/, 'a look that got no answer is not the end');
});

// ---------------------------------------------------------- the ModelGo page
const ROWS = ['dear', 'cheap', 'mid'];
const page = async ({ funds, reserve = usd(0.19), start = 'yours', lang = 'zh', localStorage } = {}) => {
  const answers = {
    models: { writable: true, models: ROWS.map((id) => ({ id, name: '', defaultName: id, shown: true, text: true })), stamp: 's' },
    pricing: { enabled: true, currency: 'USD', keyed: true, unpriced: [], fetchedAt: 1_766_000_000_000, prices: Object.fromEntries(ROWS.map((id) => [id, { input: 1, output: 2, cacheRead: 0, cacheWrite: 1, currency: 'USD' }])), official: { models: {} }, stamp: 's',
      byUse: { checked: '2026-12-30', scenes: [{ id: 'code', models: ROWS.map((id, i) => ({ id, position: ['best', 'balanced', 'budget'][i], figures: { score: 9 }, facts: [] })) }] },
      reserves: { dear: usd(1), cheap: usd(0.05), mid: usd(0.2) } },
    usage: { enabled: true, currency: 'USD', kept: 0, retentionDays: 90 }, image: { available: false, models: [] }, account: { key: { set: true, masked: 'mgk_ab…a3f9' }, rev: 'one' }, links: LINKS,
    firstChat: { [start]: { mine: true, id: 'terra', name: 'Terra', reserve } },
  };
  const client = loadClient({ lang, localStorage, answer: async (name) => ({ ok: true, value: name === 'balance' ? funds : answers[name] ?? {} }) });
  await new Promise((done) => setImmediate(done));
  const view = client.mount(PAGE, { view: 'page' });
  await view.settle();
  const cards = () => view.find((n) => n.props.className === 'mgo-use-item').map((n) => view.find((m) => m.type === 'b' && m.props.title && JSON.stringify(n).includes(`"title":"${m.props.title}"`))[0].props.title);
  return { ...client, view, cards, low: () => view.find((n) => /mgo-low/.test(n.props.className ?? '')).length, marks: () => view.find((n) => n.props.className === 'mgo-use-low').length };
};
const known = (available, over = {}) => { const value = having(available); return { ...value, left: spendable(value), ...over }; };

test('recommended models the balance covers come first, the others say so; with enough, or not knowing, nothing changes', async () => {
  const some = await page({ funds: known(0.1) });
  assert.deepEqual(some.cards(), ['cheap', 'dear', 'mid']);
  assert.equal(some.marks(), 2);
  assert.match(some.view.text(), /当前余额可能不够一次请求/);
  for (const funds of [known(1), known(50), { ...having(0.1) }, { state: 'hidden' }, { ...balance(), info: parseKeyInfo(member()) }]) {
    const it = await page({ funds });
    assert.deepEqual([it.cards(), it.marks()], [ROWS, 0], 'exactly enough counts as enough');
  }
  assert.deepEqual((await page({ funds: known(0.01) })).cards(), ROWS, 'none covered: the usual order');
});

test('before it happens: one line on the page, closed for good until the balance has covered it again', async () => {
  const kept = new Map();
  const localStorage = { getItem: (name) => kept.get(name) ?? null, setItem: (name, value) => kept.set(name, value), removeItem: (name) => kept.delete(name) };
  const it = await page({ funds: known(0.1), localStorage });
  assert.match(it.view.text(), /余额 \$0\.10，可能不够 Terra 一次请求：约要先预留 \$0\.19/);
  it.view.find((n) => n.props['aria-label'] === '知道了，不再提醒')[0].props.onClick();
  await it.view.settle();
  assert.equal(it.low(), 0);
  assert.equal((await page({ funds: known(0.1), localStorage })).low(), 0, 'not on the next visit');
  await page({ funds: known(5), localStorage });
  assert.equal((await page({ funds: known(0.1), localStorage })).low(), 1, 'topped up and low again');
  assert.doesNotMatch(JSON.stringify([...kept]), /0\.1|mgk_/);
  for (const options of [{ funds: known(0.19) }, { funds: known(0) }, { funds: having(0.1) }, { funds: { state: 'hidden' } }, { funds: known(0.1), reserve: null }]) assert.equal((await page(options)).low(), 0);
  const limited = await page({ funds: known(0.1, { left: { canSpend: 0.1, currency: 'USD', limited: true } }) });
  assert.match(limited.view.text(), /这把密钥现在还能用 \$0\.10/);
  assert.equal(limited.view.find((n, text) => n.type === 'a' && /去充值/.test(text)).length, 1, 'only the one beside the balance');
});

// -------------------------------------------------------------- the plugin
test('the plugin answers with what was left, what the call needed and a model that fits, for its own conversation alone', async (t) => {
  let left = '0.1';
  const mock = await startMockGateway({ models: IDS, keyInfo: () => [200, personal({ limit: null, budgets: [], can_spend: left, balance: { available: left, currency: 'USD', balance_status: 'ok' } })],
    catalog: IDS.map((id) => ({ id, model_id: id, name: id, output_modalities: ['text'], pricing: { input_per_1m: String(LIST.prices[id].input), output_per_1m: String(LIST.prices[id].output), cache_read_per_1m: '0', currency: 'USD', mode: 'token', per_call_price: '0' } })) });
  t.after(() => mock.close());
  const it = startPlugin({ key: MOCK_KEY, config: { pricing: { enabled: true, catalogURL: `${mock.origin}/api/v1/catalog/models` }, sites: { modelgo: { baseURL: mock.origin } } } });
  t.after(() => it.dispose());
  const failure = answerOf('reservation_exceeds_funds');
  it.adapter.host.onRefusal({ sessionId: 's1', message: failure.message, refusal: 'reservation_exceeds_funds', request: { model: 'claude-fable-5.2', inputTokens: 21_000, images: false } });
  // A call of DSH's own beside it, refused with the same words.
  it.adapter.host.onRefusal({ sessionId: 's1', message: failure.message, refusal: 'reservation_exceeds_funds' });
  const ask = async (sessionId = 's1') => (await it.call('shortfall', { sessionId, text: failure.message })).value;
  const value = await ask();
  assert.deepEqual([value.model, value.left], ['claude-fable-5.2', { canSpend: 0.1, currency: 'USD', limited: false }]);
  assert.ok(value.need.amount > 0.1);
  assert.ok(IDS.includes(value.other.id) && value.other.id !== 'claude-fable-5.2');
  assert.deepEqual(await ask('s2'), {});
  const { reserves } = (await it.call('pricing')).value;
  assert.ok(reserves[value.other.id].amount > 0);
  assert.deepEqual((await it.call('balance')).value.left, value.left);
});

// --------------------------------------------------------------- the layout
test('the notice and the mark stay inside their box, narrow and wide', { skip: chromePath() ? false : 'no Chrome on this machine' }, async () => {
  const some = await page({ funds: known(0.1) });
  const css = some.sheets.map((sheet) => sheet.textContent).join('\n');
  const html = toHtml(some.view.find((n) => n.props.className === 'mgo-page'));
  for (const { width, bottoms } of await measureFirstView(chromePath(), { css, cases: { page: html }, widths: [690, 480], selectors: { page: ['.mgo-low', '.mgo-funds'] } })) {
    assert.ok(bottoms['.mgo-low'] > bottoms['.mgo-funds'] && bottoms['.mgo-low'] - bottoms['.mgo-funds'] < 150, `${width}: ${JSON.stringify(bottoms)}`);
  }
});
