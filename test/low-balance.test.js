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
import { BILLING_DOWN, DOWN, Refusals, downIn, refusalOf, watched } from '../lib/refusal.js';
import { consoleLinks, resolveSites } from '../lib/sites.js';
import { member, personal } from './support/key-info.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-low-'));
process.env.DSH_HOME = home;
delete process.env.MODELGO_API_KEY;
const { startPlugin } = await import('./support/host.js');
const { loadClient } = await import('./support/browser.js');
const { chromePath, toHtml, measureFirstView, measurePages } = await import('./support/render.js');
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
const EMPTY = { available: 0, left: { canSpend: 0, currency: 'USD', limited: false } };
const primary = (node) => /primary/.test(node.props.className);

/** A turn that failed with one of the gateway's refusals, drawn, on a page with its own clock. */
const refused = async (name, { lang = 'zh', shortfall = {}, funds = () => having(0.5), select = async () => ({ ok: true }), prompt = true, sent = async () => ({ ok: true }), rows = {} } = {}) => {
  const failure = answerOf(name);
  const refusals = new Refusals();
  await pass(refusals, failure);
  const did = [];
  const at = { now: 1_800_000_000_000 };
  const timers = [];
  const client = loadClient({
    lang, events: { s1: [] }, clock: () => at.now, services: ['connection', 'uiConversation', 'uiWorkspace', 'sessions'], workspace: { startSession() {} },
    sessionList: { getSnapshot: () => ({ byId: rows }), subscribe: () => () => {} },
    timers: { setTimeout: (run, ms) => { timers.push({ run, at: at.now + ms, ms }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].run = undefined; } },
    session: { selectModel: async (request) => { did.push(['model', request.model]); return select(request); }, ...(prompt ? { prompt: async (request) => { did.push(['send', request.content[0].text]); return sent(request); } } : {}) },
    answer: async (method, payload) => {
      if (method === 'balance') { did.push(['balance', payload.fresh]); const value = await funds(); if (value instanceof Error) throw value; return { ok: true, value }; }
      return { ok: true, value: method === 'refusal' ? { by: refusals.of(payload, payload.text), retry: true } : method === 'links' ? LINKS : method === 'shortfall' ? (typeof shortfall === 'function' ? shortfall(payload) : shortfall) : {} };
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
  const pass30 = async (times = 1, drawn = true) => {
    for (let i = 0; i < times; i += 1) {
      at.now += 30_000;
      for (const timer of timers.filter((one) => one.run && one.at <= at.now)) { const { run } = timer; timer.run = undefined; run(); }
      if (drawn) await view.settle(); else await new Promise((done) => setImmediate(done));
    }
  };
  return { ...client, view, did, pass30, rows, at, looks: () => did.filter(([what, fresh]) => what === 'balance' && fresh).length };
};
const SHORT = { model: 'gpt-6.2-sol', available: 0.5, left: { canSpend: 0.5, currency: 'USD', limited: false }, need: usd(1.3012), other: { id: 'gpt-6.1-terra', name: 'Terra' } };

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

test('only a balance that is seen and is not above zero is said to be used up; else the words stay open, and nobody is sent to top up first', async () => {
  for (const name of ['billing_insufficient', 'reservation_exceeds_funds']) {
    for (const shortfall of [{}, { model: 'm' }, { rev: 'one' }]) {
      const { view } = await refused(name, { shortfall });
      assert.match(view.text(), /余额或额度不够这次请求.*团队的密钥时，请联系管理员/);
      assert.doesNotMatch(view.text(), /\$|换成|已用完|充值后/);
      assert.equal(primary(link(view, /去充值/)), false);
    }
    const seen = await refused(name, { shortfall: { available: 3, enough: true } });
    assert.match(seen.view.text(), /余额或额度不够这次请求/);
    for (const available of [0, -2]) {
      const { view } = await refused(name, { shortfall: { ...EMPTY, available } });
      assert.match(view.text(), /余额已用完/);
      assert.equal(primary(link(view, /去充值/)), true);
    }
    const en = await refused(name, { lang: 'en' });
    assert.match(en.view.text(), /balance or a limit does not cover this request.*ask your admin/i);
    assert.doesNotMatch(en.view.text(), /used up|[\u4e00-\u9fff]/);
  }
  const { view } = await refused('reservation_exceeds_funds', { shortfall: SHORT, prompt: false });
  assert.match(view.text(), /余额 \$0\.50.*充值后，在输入框里再发一次消息/);
  assert.equal(button(view, /换成/), undefined);
});

test('a reason that is not known, or no text, is still only the class', () => {
  const known = refusalOf(402, { metadata: { app_error_id: 4021 } });
  for (const reason of ['future_reason', false, null, [], {}, 7]) assert.equal(refusalOf(402, { metadata: { app_error_id: 4021, reason } }), known);
});

test('the balance is enough and the key\'s limit is not: the limit is named, nobody is sent to top up', async () => {
  const limited = { ...SHORT, available: 20, left: { ...SHORT.left, limited: true } };
  const it = await refused('reservation_exceeds_funds', { shortfall: limited });
  assert.match(it.view.text(), /这把密钥现在还能用 \$0\.50.*\$1\.31.*限额或预算.*控制台调高/);
  assert.equal(link(it.view, /去充值/), undefined);
  assert.ok(link(it.view, /^控制台/));
  const none = await refused('billing_insufficient', { shortfall: { available: 20, left: { canSpend: 0, currency: 'USD', limited: true } } });
  assert.match(none.view.text(), /限额或预算/);
  assert.equal(link(none.view, /去充值/), undefined);
  // Neither covers it: both count.
  const both = await refused('reservation_exceeds_funds', { shortfall: { ...limited, available: 0.9 } });
  assert.equal(primary(link(both.view, /去充值/)), false);
});

test('two amounts that would read the same are not put side by side', async () => {
  for (const [a, b] of [[0.499999999, 0.5], [0.00121, 0.00122], [0.00001, 0.00002]]) {
    const it = await refused('reservation_exceeds_funds', { shortfall: { ...SHORT, left: { ...SHORT.left, canSpend: a }, need: usd(b) } });
    assert.match(it.view.text(), /余额略低于需要预留的金额/, `${a} ${b}`);
    assert.doesNotMatch(it.view.text(), /\$/);
  }
  const line = await page({ funds: known(0.499999999), reserve: usd(0.5) });
  assert.match(line.view.text(), /余额略低于需要预留的金额/);
});

test('another key or site since: no amount, no other model, no top-up button; only what kind of refusal it was', async () => {
  let now = SHORT;
  const it = await refused('reservation_exceeds_funds', { shortfall: () => now });
  assert.match(it.view.text(), /\$0\.50.*换成 Terra/);
  now = { changed: true };
  it.emit('credentials/reference-updated', {});
  await it.view.settle();
  assert.match(it.view.text(), /余额或额度不够这次请求/);
  assert.doesNotMatch(it.view.text(), /\$|换成|去充值|控制台/);
});

test('"arrived" is not kept for another key or site', async () => {
  for (const event of ['credentials/reference-updated', 'settings/document-updated']) {
    let funds = having(0.5);
    const it = await refused('reservation_exceeds_funds', { funds: () => funds, shortfall: () => (funds.rev === 'one' ? { ...SHORT, enough: true } : { changed: true }) });
    link(it.view, /去充值/).props.onClick();
    await it.view.settle();
    funds = having(30);
    it.visible();
    await it.view.settle();
    assert.match(it.view.text(), /可用余额增加了/);
    funds = { ...having(0.1), rev: 'two' };
    it.emit(event, {});
    await it.view.settle();
    assert.doesNotMatch(it.view.text(), /增加了|重试。/);
  }
});

// ------------------------------------------------- going on with another model
const slowly = () => { const gate = Promise.withResolvers(); return { select: () => gate.promise, answer: gate.resolve }; };
const NEXT = { seq: 2, type: 'turn/start', data: { turn: 2 } };
const QUEUED = { seq: 2, type: 'agent/inbox/spliced', data: { target: 'queue', start: 0, removedCount: 0, inserted: [{}] } };

test('the model was switched but the conversation went on meanwhile: nothing is sent, and that is said', async () => {
  for (const [name, meanwhile] of Object.entries({ turn: (it) => it.append('s1', NEXT), queue: (it) => it.append('s1', QUEUED), running: (it) => { it.rows.s1 = { running: true }; }, gone: (it) => it.view.unmount() })) {
    const { select, answer } = slowly();
    const it = await refused('reservation_exceeds_funds', { shortfall: SHORT, select });
    button(it.view, /^换成 Terra 继续$/).props.onClick();
    await it.view.settle();
    meanwhile(it);
    answer({ ok: true });
    await new Promise((done) => setImmediate(done));
    if (name !== 'gone') await it.view.settle();
    assert.deepEqual(it.did, [['model', 'gpt-6.1-terra']], name);
    if (name !== 'gone') assert.match(it.view.text(), /已换成 Terra，这次没有重发/, name);
  }
});

test('at the click the models are read once more: one that is gone, hidden or no longer covered is not switched to', async () => {
  let now = SHORT;
  const asked = [];
  const it = await refused('reservation_exceeds_funds', { shortfall: (payload) => { asked.push(payload.fresh); return now; } });
  now = { ...SHORT, other: undefined };
  button(it.view, /^换成 Terra 继续$/).props.onClick();
  await it.view.settle();
  assert.equal(asked[1], true);
  assert.deepEqual(it.did, []);
  assert.match(it.view.text(), /能换的模型刚刚有变化，没有切换/);
  assert.equal(button(it.view, /^换成/), undefined);
});

test('a switch that gets no answer ends after fifteen seconds, and an answer after that sends nothing', async () => {
  const { select, answer } = slowly();
  const it = await refused('reservation_exceeds_funds', { shortfall: SHORT, select });
  button(it.view, /^换成 Terra 继续$/).props.onClick();
  await it.view.settle();
  await it.pass30();
  assert.match(it.view.text(), /换模型没有等到回应/);
  assert.equal(button(it.view, /^重试/).props.disabled, false);
  answer({ ok: true });
  await new Promise((done) => setImmediate(done));
  await it.view.settle();
  assert.deepEqual(it.did, [['model', 'gpt-6.1-terra']]);
  assert.match(it.view.text(), /已换成 Terra，这次没有重发/);
});

test('a switch that succeeds after the user has sent the retry does not say that nothing was sent', async () => {
  const { select, answer } = slowly();
  const it = await refused('reservation_exceeds_funds', { shortfall: SHORT, select });
  button(it.view, /^换成 Terra 继续$/).props.onClick();
  await it.view.settle();
  await it.pass30();
  button(it.view, /^重试/).props.onClick();
  await it.view.settle();
  answer({ ok: true });
  await it.view.settle();
  assert.deepEqual(it.did.map(([what]) => what), ['model', 'send']);
  assert.doesNotMatch(it.view.text(), /没有重发/);
  it.append('s1', NEXT);
  await it.view.settle();
  assert.equal(it.view.text(), '');
});

test('switched, but the retry did not go out: the model is said to have changed, for new sessions too', async () => {
  const it = await refused('reservation_exceeds_funds', { shortfall: SHORT, sent: async () => ({ ok: false }) });
  button(it.view, /^换成 Terra 继续$/).props.onClick();
  await it.view.settle();
  assert.match(it.view.text(), /模型已经换成 Terra，新会话也会默认用它/);
  assert.equal(button(it.view, /^换成/), undefined);
  assert.equal(button(it.view, /^重试/).props.disabled, false);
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
    const { view } = await refused(name, { shortfall: name === 'reservation_exceeds_funds' ? SHORT : name === 'billing_insufficient' ? EMPTY : quota });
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
  assert.match(it.view.text(), /还没收到充值。付款遇到问题？.*已停止自动查看。点“再查一次”会继续自动查看 5 分钟/);
  assert.doesNotMatch(it.view.text(), /失败/);
  const before = it.looks();
  button(it.view, /^再查一次$/).props.onClick();
  await it.view.settle();
  assert.equal(it.looks(), before + 1);
});

test('more to spend is told as that, not as a payment; "try again" for certain only where the figures say it is enough', async () => {
  const more = { ...SHORT, left: { ...SHORT.left, canSpend: 0.9 }, available: 0.9 };
  for (const [left, then, words, front] of [
    [20.5, { available: 20.5, enough: true }, /可用余额增加了，可以重试/, true],
    [0.55, { model: 'm', available: 0.55 }, /可用余额增加了，可以试试重试/, true],
    [0.9, more, /余额 \$0\.90.*可用余额增加了，但还不够这一次/, false],
    [3, { ...SHORT, available: 3, left: { ...SHORT.left, limited: true } }, /限额或预算.*可用余额增加了。/, false],
  ]) {
    let now = 0.5;
    const it = await refused('reservation_exceeds_funds', { funds: () => having(now), shortfall: () => (now === 0.5 ? SHORT : then) });
    link(it.view, /去充值/).props.onClick();
    await it.view.settle();
    now = left;
    it.onWindow('focus');
    await it.view.settle();
    assert.match(it.view.text(), words);
    assert.doesNotMatch(it.view.text(), /已到账/);
    assert.equal(primary(button(it.view, /^重试/)), front);
    if (left === 3) assert.equal(link(it.view, /去充值/), undefined, 'the limit is what is in the way');
    const looks = it.looks();
    await it.pass30(3);
    assert.equal(it.looks(), looks, 'no more looks');
  }
  // It was refused although the figures said enough: they cannot promise it this time.
  let now = 5;
  const doubted = await refused('reservation_exceeds_funds', { funds: () => having(now), shortfall: () => ({ available: now, enough: true }) });
  link(doubted.view, /去充值/).props.onClick();
  await doubted.view.settle();
  now = 9;
  doubted.visible();
  await doubted.view.settle();
  assert.match(doubted.view.text(), /可以试试重试/);
});

test('five minutes are five minutes, and nothing is asked once nobody looks at it', async () => {
  const start = async () => { const it = await refused('reservation_exceeds_funds', { shortfall: SHORT }); link(it.view, /去充值/).props.onClick(); await it.view.settle(); it.visible(); await it.view.settle(); return it; };
  const late = await start();
  late.hidden();
  await late.pass30(20);
  late.visible();
  await late.view.settle();
  assert.equal(late.looks(), 2, 'back after ten minutes: once more, and that was it');
  assert.match(late.view.text(), /还没收到充值.*已停止自动查看/);
  await late.pass30(3);
  late.onWindow('focus');
  await late.view.settle();
  assert.equal(late.looks(), 2);
  const gone = await start();
  gone.view.unmount();
  await gone.pass30(4, false);
  assert.equal(gone.looks(), 1);
});

/** Left from a refused turn with `first` at hand; `then` is what a look answers from there on. */
const left = async (first, options) => {
  const at = { funds: first };
  const it = await refused('reservation_exceeds_funds', { shortfall: SHORT, ...options, funds: () => at.funds });
  link(it.view, /去充值/).props.onClick();
  await it.view.settle();
  return { ...it, at, look: async (then) => { at.funds = then; it.onWindow('focus'); await it.view.settle(); } };
};

test('the gateway out of reach once is not the end of it: the top-up is still seen', async () => {
  const it = await left(having(0.5));
  await it.look({ state: 'hidden', rev: 'one' });
  assert.doesNotMatch(it.view.text(), /这里查不到余额|还没收到/);
  it.at.funds = having(20);
  await it.pass30();
  assert.match(it.view.text(), /可用余额增加了/);
});

test('paid after the five minutes had passed: the one look on coming back finds it, or says it cannot tell', async () => {
  for (const [then, words] of [[having(11), /可用余额增加了/], [new Error('offline'), /^(?!.*还没收到).*暂时查不到余额.*已停止自动查看/]]) {
    const it = await left(having(0.5));
    await it.look(having(0.5));
    it.hidden();
    await it.pass30(14);
    it.at.funds = then;
    it.visible();
    await it.view.settle();
    assert.match(it.view.text(), words);
    assert.equal(it.looks(), 2);
  }
});

test('more to spend, but the figures of the call cannot be read: told as that, and never left at "checking"', async () => {
  let fails = false;
  const it = await left(having(0.5), { shortfall: () => { if (fails) throw new Error('x'); return SHORT; } });
  fails = true;
  await it.look(having(20));
  assert.match(it.view.text(), /可用余额增加了，可以试试重试/);
  assert.doesNotMatch(it.view.text(), /正在查看/);
  assert.equal(primary(button(it.view, /^重试/)), true);
});

test('a look that is never answered ends with the five minutes, and its late answer changes nothing', async () => {
  const it = await left(having(0.5));
  const gate = Promise.withResolvers();
  await it.look(gate.promise);
  await it.pass30(9);
  assert.match(it.view.text(), /正在查看/);
  await it.pass30(2);
  assert.match(it.view.text(), /暂时查不到余额.*已停止自动查看/);
  assert.equal(it.looks(), 1);
  gate.resolve(having(0.5));
  await it.view.settle();
  assert.match(it.view.text(), /暂时查不到余额.*已停止自动查看/);
  it.at.funds = having(20);
  button(it.view, /^再查一次$/).props.onClick();
  await it.view.settle();
  assert.match(it.view.text(), /可用余额增加了/);
});

test('a look that was never answered while they were away does not take the one on coming back', async () => {
  const it = await left(having(0.5));
  await it.look(new Promise(() => {}));
  it.hidden();
  await it.pass30(14);
  it.at.funds = having(20);
  it.visible();
  await it.view.settle();
  assert.match(it.view.text(), /可用余额增加了/);
  assert.equal(it.looks(), 2);
});

test('not read at the click but later: the balance is given as it is now, not as unknown, and not as nothing received', async () => {
  const it = await left(new Error('offline'));
  await it.look(having(22));
  await it.pass30();
  assert.match(it.view.text(), /现在的可用余额约 \$22\.00.*仍在自动查看/);
  assert.doesNotMatch(it.view.text(), /暂时查不到|还没收到/);
  it.at.funds = new Error('offline');
  await it.pass30();
  assert.match(it.view.text(), /暂时查不到余额/);
  it.at.funds = having(30);
  await it.pass30();
  assert.match(it.view.text(), /可用余额增加了/);
});

test('several windows ask the gateway about one key once in half a minute', async (t) => {
  const mock = await startMockGateway({ keyInfo: () => [200, personal()] });
  t.after(() => mock.close());
  const real = Date.now;
  const from = real();
  let second = 0;
  Date.now = () => from + second * 1000;
  t.after(() => { Date.now = real; });
  const it = startPlugin({ key: MOCK_KEY, config: { sites: { modelgo: { baseURL: mock.origin } } } });
  t.after(() => it.dispose());
  for (; second <= 60; second += 5) await it.call('balance', { fresh: true });
  assert.equal(mock.seen.filter((call) => call.route === '/v1/key').length, 3);
});

test('out of view nothing is asked; a balance that cannot be seen, or another key, is not waited for', async () => {
  const it = await refused('billing_insufficient', { shortfall: EMPTY });
  link(it.view, /去充值/).props.onClick();
  it.hidden();
  await it.pass30(4);
  assert.equal(it.looks(), 0);
  for (const [first, then, words] of [[having(0), { ...balance(), info: parseKeyInfo(member()) }, /这里查不到余额。充值完成后，直接重试/], [having(0), { state: 'hidden' }, /^(?!.*(增加|没收到)).*余额已用完/], [having(0), { ...having(50), rev: 'two' }, /^(?!.*(增加|没收到)).*余额已用完/]]) {
    let value = first;
    const one = await refused('billing_insufficient', { funds: () => value, shortfall: EMPTY });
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
  // Offline, or not known at the click: nothing can be said about a top-up, and that is not the end.
  for (const [first, then] of [[having(0), new Error('offline')], [having(0), { state: 'hidden', rev: 'one' }], [{ ...having(0), state: 'stale' }, { state: 'hidden', rev: 'one' }], [having(0), { ...having(0), state: 'stale' }]]) {
    let value = first;
    const lost = await refused('billing_insufficient', { funds: () => value, shortfall: EMPTY });
    link(lost.view, /去充值/).props.onClick();
    await lost.view.settle();
    value = then;
    lost.visible();
    await lost.view.settle();
    await lost.pass30();
    assert.match(lost.view.text(), /暂时查不到余额.*仍在自动查看/);
    assert.doesNotMatch(lost.view.text(), /还没收到充值/);
    assert.equal(lost.looks(), 2);
  }
});

// ---------------------------------------------------------- the ModelGo page
const ROWS = ['dear', 'cheap', 'mid'];
const page = async ({ funds, reserve = usd(0.19), start = 'yours', id = 'terra', short, lang = 'zh', localStorage, answers: over = {} } = {}) => {
  const answers = {
    models: { writable: true, models: ROWS.map((id) => ({ id, name: '', defaultName: id, shown: true, text: true })), stamp: 's' },
    pricing: { enabled: true, currency: 'USD', keyed: true, unpriced: [], fetchedAt: 1_766_000_000_000, prices: Object.fromEntries(ROWS.map((id) => [id, { input: 1, output: 2, cacheRead: 0, cacheWrite: 1, currency: 'USD' }])), official: { models: {} }, stamp: 's',
      byUse: { checked: '2026-12-30', scenes: [{ id: 'code', models: ROWS.map((id, i) => ({ id, position: ['best', 'balanced', 'budget'][i], figures: { score: 9 }, facts: [] })) }] },
      reserves: { dear: usd(1), cheap: usd(0.05), mid: usd(0.2) } },
    usage: { enabled: true, currency: 'USD', kept: 0, retentionDays: 90 }, image: { available: false, models: [] }, account: { key: { set: true, masked: 'mgk_ab…a3f9' }, rev: 'one' }, links: LINKS,
    firstChat: { [start]: { mine: true, id, name: 'Terra', reserve, ...(short ? { short } : {}) } },
  };
  const client = loadClient({ lang, localStorage, services: ['connection', 'uiConversation', 'uiWorkspace'], workspace: { startSession() {} }, session: { selectModel: async () => ({ ok: true }) }, answer: async (name) => ({ ok: true, value: name === 'balance' ? funds : over[name] ?? answers[name] ?? {} }) });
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

test('topped up from the page: what the main button starts with is read again, and a default is asked for once more', async () => {
  const funds = known(0.01);
  const answers = { firstChat: { model: { id: 'cheap', name: 'Cheap', reserve: usd(0.19), short: true } } };
  const it = await page({ funds, answers });
  const count = (name) => it.calls.filter((call) => call.method.endsWith(name)).length;
  assert.match(it.view.text(), /Cheap/);
  const before = [count('.firstChat'), count('.firstModel')];
  link(it.view, /去充值/).props.onClick();
  await it.view.settle();
  Object.assign(funds, known(50));
  // The host sets it only now that it is asked again.
  answers.firstModel = { set: { id: 'terra', name: 'Terra' } };
  answers.firstChat = { yours: { mine: true, id: 'terra', name: 'Terra', reserve: usd(0.19) } };
  it.onWindow('focus');
  await it.view.settle();
  await it.view.settle();
  assert.equal(count('.firstModel'), before[1] + 1);
  assert.ok(count('.firstChat') > before[0]);
  assert.match(it.view.text(), /可用余额增加了/);
  assert.match(it.view.text(), /用 Terra 开始对话/);
  assert.doesNotMatch(it.view.text(), /Cheap/);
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
  // Each model for itself.
  kept.clear();
  for (const id of ['a', 'b']) { const one = await page({ funds: known(0.1), localStorage, id }); one.view.find((n) => n.props['aria-label'] === '知道了，不再提醒')[0].props.onClick(); await one.view.settle(); }
  assert.deepEqual([(await page({ funds: known(0.1), localStorage, id: 'a' })).low(), (await page({ funds: known(0.1), localStorage, id: 'b' })).low(), (await page({ funds: known(0.1), localStorage, id: 'c' })).low()], [0, 0, 1]);
  await page({ funds: known(5), localStorage, id: 'a' });
  assert.deepEqual([(await page({ funds: known(0.1), localStorage, id: 'a' })).low(), (await page({ funds: known(0.1), localStorage, id: 'b' })).low()], [1, 0], 'covered again: that one alone');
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
  const rev = await it.adapter.host.capture('modelgo').rev();
  it.adapter.host.onRefusal({ sessionId: 's1', rev, message: failure.message, refusal: 'reservation_exceeds_funds', request: { model: 'claude-fable-5.2', inputTokens: 21_000, images: false } });
  // A call of DSH's own beside it, refused with the same words.
  it.adapter.host.onRefusal({ sessionId: 's1', rev, message: failure.message, refusal: 'reservation_exceeds_funds' });
  const ask = async (sessionId = 's1') => (await it.call('shortfall', { sessionId, text: failure.message })).value;
  const value = await ask();
  assert.deepEqual([value.model, value.left], ['claude-fable-5.2', { canSpend: 0.1, currency: 'USD', limited: false }]);
  assert.ok(value.need.amount > 0.1);
  assert.ok(IDS.includes(value.other.id) && value.other.id !== 'claude-fable-5.2');
  assert.deepEqual(await ask('s2'), {});
  const { reserves } = (await it.call('pricing')).value;
  assert.ok(reserves[value.other.id].amount > 0);
  assert.deepEqual((await it.call('balance')).value.left, value.left);
  // Taken off the list, or hidden, since: read again when it is about to be used.
  const gone = IDS.splice(IDS.indexOf(value.other.id), 1)[0];
  try { assert.notEqual((await it.call('shortfall', { sessionId: 's1', text: failure.message, fresh: true })).value.other?.id, gone); } finally { IDS.push(gone); }
});

test('a refusal belongs to the key and the site it came from', async (t) => {
  const site = async (left) => { const mock = await startMockGateway({ keyInfo: () => [200, personal({ limit: null, budgets: [], can_spend: left, balance: { available: left, currency: 'USD', balance_status: 'ok' } })] }); t.after(() => mock.close()); return mock; };
  const [a, b] = [await site('0.1'), await site('0.9')];
  const config = ({ origin }) => ({ sites: { modelgo: { baseURL: origin } } });
  const it = startPlugin({ key: MOCK_KEY, config: config(a) });
  t.after(() => it.dispose());
  const answer = answerOf('reservation_exceeds_funds');
  (await it.adapter.bind('modelgo')).inner.stream = async function* stream() { yield { type: 'finish', reason: { kind: 'error', failure: answer } }; };
  let failure;
  for await (const chunk of it.adapter.stream({ provider: 'modelgo', model: 'gpt-5', sessionId: 's1', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) failure = chunk.reason?.failure ?? failure;
  const ask = async () => (await it.call('shortfall', { sessionId: 's1', text: failure.message })).value;
  assert.equal((await ask()).available, 0.1);
  it.configure(config(b));
  assert.deepEqual(await ask(), { changed: true });
  it.configure(config(a));
  assert.equal((await ask()).available, 0.1);
});

test('where the balance covers no model the cheapest is offered with a word about it', async () => {
  const usual = firstModel(given());
  assert.equal(usual.short, undefined);
  assert.equal(firstModel(given({ canSpend: undefined })).short, undefined);
  const none = firstModel(given({ canSpend: 0.000001 }));
  assert.equal(none.short, true);
  for (const id of IDS) assert.ok(cost(id) >= cost(none.id));
  const it = await page({ funds: known(0), start: 'model', short: true });
  assert.match(it.view.text(), /余额可能不够它的一次请求/);
  assert.doesNotMatch((await page({ funds: known(5), start: 'model' })).view.text(), /余额可能不够它/);
});

test('a model to go on with is measured by the output it would really be asked for', () => {
  const one = { ...model('gemini-4-neon'), contextWindow: 200_000 };
  const priced = (maxTokens) => setAside({ price: LIST.prices[one.id], maxTokens, inputTokens: 21_000 });
  const go = (request, change = {}) => modelWithin(given({ models: [{ ...one, ...change }], canSpend: priced(32_768) + 0.001, request: { model: 'x', inputTokens: 21_000, ...request } }))?.id;
  assert.equal(go({}), one.id);
  assert.equal(go({ maxTokens: 98_000 }), undefined, 'asked for more');
  assert.equal(go({ maxTokens: 98_000 }, { ceiling: 32_768 }), one.id, 'held to its ceiling');
  assert.equal(go({ maxTokens: 98_000 }, { ceiling: 32_768, contextWindow: 50_000 }), undefined, 'does not fit');
});

test('the number of a 503 is read as strictly as that of a 402', () => {
  const of = (app_error_id) => downIn({ status: 503, message: JSON.stringify({ metadata: { app_error_id } }) });
  for (const id of [5033, '5033']) assert.equal(of(id), BILLING_DOWN);
  for (const id of [[5033], '5033.0', null, {}, true]) assert.equal(of(id), DOWN);
});

// --------------------------------------------------------------- the layout
test('a long model name stays inside the notice, whole in the tip and for a screen reader', { skip: chromePath() ? false : 'no Chrome on this machine' }, async () => {
  for (const name of ['m'.repeat(80), '中文模型'.repeat(20)]) {
    const it = await refused('reservation_exceeds_funds', { shortfall: { ...SHORT, other: { id: 'm', name } } });
    const swap = it.view.find((n, text) => n.type === 'button' && text.startsWith('换成'))[0];
    assert.deepEqual([swap.props.title, swap.props['aria-label']], [`换成 ${name} 继续`, `换成 ${name} 继续`]);
    const css = it.sheets.map((sheet) => sheet.textContent).join('\n');
    const all = await measurePages(chromePath(), { css, cases: { refused: toHtml(it.view.find((n) => n.props.className === 'mgo-tool')) }, widths: [420, 700, 900, 1280], situation: 'rest' });
    for (const { width, covered } of all) assert.deepEqual(covered, [], String(width));
  }
});

test('the notice and the mark stay inside their box, narrow and wide', { skip: chromePath() ? false : 'no Chrome on this machine' }, async () => {
  const some = await page({ funds: known(0.1) });
  const css = some.sheets.map((sheet) => sheet.textContent).join('\n');
  const html = toHtml(some.view.find((n) => n.props.className === 'mgo-page'));
  for (const { width, bottoms } of await measureFirstView(chromePath(), { css, cases: { page: html }, widths: [690, 480], selectors: { page: ['.mgo-low', '.mgo-funds'] } })) {
    assert.ok(bottoms['.mgo-low'] > bottoms['.mgo-funds'] && bottoms['.mgo-low'] - bottoms['.mgo-funds'] < 150, `${width}: ${JSON.stringify(bottoms)}`);
  }
});
