/** The first conversation: which model it starts with, whose default is set and whose is never touched, and what the page shows on the way there. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MOCK_KEY, startMockGateway } from '../scripts/mock-gateway.mjs';
import { firstModel, loadFirstChatRule, setAside } from '../lib/first-chat.js';
import { loadRecommendations } from '../lib/recommend.js';
import { KEY_REFUSED, Refusals, watched } from '../lib/refusal.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-first-'));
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
const given = (change = {}) => ({
  rule: RULE, list: LIST, models: IDS.map(model), served: IDS,
  table: { fresh: Object.fromEntries(IDS.map((id) => [id, {}])), hidden: [], prices: Object.fromEntries(IDS.map((id) => [id, { currency: 'USD', cacheRead: 0, cacheWrite: LIST.prices[id].input, ...LIST.prices[id] }])) },
  ...change,
});

// ------------------------------------------------------------- which model
test('the best scored recommended model a first question sets aside no more than the rule for', () => {
  const picked = firstModel(given());
  const cost = (id) => setAside({ price: LIST.prices[id], maxTokens: 32_768, inputTokens: RULE.inputTokens });
  const score = (id) => Math.max(...LIST.scenes.flatMap((scene) => scene.models.filter((row) => row.id === id).map((row) => row.basis.score)));
  assert.ok(cost(picked.id) <= 0.3, picked.id);
  for (const id of IDS) if (score(id) > score(picked.id)) assert.ok(cost(id) > 0.3, `${id} is better and affordable`);
  assert.ok(IDS.some((id) => cost(id) > 0.3), 'the rule leaves something out');
});

test('withdrawn, hidden by the user, or not this key\'s: the next one; none within the rule: the cheapest; none at all: nothing', () => {
  const first = firstModel(given()).id;
  const rest = IDS.filter((id) => id !== first);
  const next = firstModel(given({ models: rest.map(model), served: rest })).id;
  assert.notEqual(next, first);
  assert.equal(firstModel(given({ shown: (id) => id !== first })).id, next, 'hidden in the picker');
  const table = given().table;
  delete table.fresh[first];
  assert.equal(firstModel(given({ table })).id, next, 'gone from the catalog');
  assert.equal(firstModel(given({ served: rest })).id, next, 'named in the configuration only');
  const dear = ['claude-fable-5.2', 'gemini-4-neon'];
  assert.equal(firstModel(given({ models: dear.map(model), served: dear })).id, 'gemini-4-neon', 'both over the rule');
  assert.equal(firstModel(given({ models: [model('other')], served: ['other'] })), undefined);
});

test('what a first question may set aside is reckoned on the high side', () => {
  assert.equal(setAside({ price: { input: 1, output: 4, cacheWrite: 1.25 }, maxTokens: 100_000, inputTokens: 40_000 }), 0.49);
  assert.equal(setAside({ price: { input: 1, output: 4 }, maxTokens: 100_000, inputTokens: 40_000 }), 0.48, 'no price for writing to the cache: the input price');
});

test('without a price catalog the prices of the day of the check decide; a peak price counts as the dearest hour', () => {
  assert.equal(firstModel(given({ table: undefined })).id, firstModel(given()).id);
  const first = firstModel(given()).id;
  const table = given().table;
  table.prices[first].peaks = [{ rate: 3 }];
  assert.notEqual(firstModel(given({ table })).id, first);
});

// ------------------------------------------------------- whose default is set
const DEFAULT = 'agent-default-model';
const SHIPPED = { provider: 'deepseek-official', model: 'deepseek-flash' };
const wait = async (until) => { for (let i = 0; i < 100 && !until(); i += 1) await new Promise((done) => setTimeout(done, 10)); };
/** DSH's settings, credentials and model service as far as the plugin asks them. `user`: the default someone chose. `keys`: credentials there are. `lists`: the models a provider lists, or an error. */
const dsh = ({ user = {}, base = SHIPPED, keys = [], lists = {}, key = MOCK_KEY, providers = ['deepseek-official', 'deepseek-account', 'other'], onWrite } = {}) => {
  const state = { user, revision: 3, writes: [], key };
  const settings = {
    writable: true,
    describe: () => [{ ns: DEFAULT, value: { ...base, ...state.user }, base, user: { ...state.user }, revision: state.revision },
      { ns: 'providers', value: Object.fromEntries(providers.map((id) => [id, id === 'deepseek-account' ? {} : { apiKeyEnv: `${id.toUpperCase()}_KEY` }])) }],
    mutate: async (ns, ops, revision) => {
      if (ns !== DEFAULT) return;
      onWrite?.(state);
      if (revision !== state.revision) throw new Error('conflict');
      state.writes.push(ops);
      state.user = { ...state.user, ...Object.fromEntries(ops.map((op) => [op.path[0], op.value])) };
      state.revision += 1;
    },
  };
  return {
    state,
    extra: { settings, credentials: { resolve: async (ref) => (String(ref) === 'MODELGO_API_KEY' && state.key ? { value: state.key } : undefined), describe: async (ref) => ({ configured: keys.includes(String(ref)) }) } },
    llm: {
      listProviders: () => [...providers, 'modelgo'].map((id) => ({ id })),
      listConfigurableProviders: () => providers.map((provider) => ({ provider, settingsNs: 'providers', settingsPath: [provider] })),
      listModels: async (id) => { const found = lists[id] ?? []; if (found instanceof Error) throw found; return found; },
    },
  };
};
const gateway = async (t, options = {}) => { const mock = await startMockGateway({ models: IDS, catalog: null, ...options }); t.after(() => mock.close()); return mock; };
const plugin = (t, mock, host, sites = {}) => { const it = startPlugin({ config: { pricing: { enabled: false }, sites: { modelgo: { baseURL: mock.origin, ...sites } } }, extra: host.extra, llm: host.llm }); t.after(() => it.dispose()); return it; };
const idle = () => new Promise((done) => setTimeout(done, 150));

test('a key saved before this version, no model ever chosen and none that works: new conversations get one at start', async (t) => {
  // DSH names providers nobody turned on, too: asked for their models, it has no adapter for them.
  const host = dsh({ lists: { other: Object.assign(new Error('no adapter registered for provider "other"'), { code: 'NO_ADAPTER' }) } });
  const it = plugin(t, await gateway(t), host);
  await wait(() => host.state.writes.length);
  assert.deepEqual(host.state.user, { provider: 'modelgo', model: firstModel(given()).id });
  assert.ok(it.emitted.some(([event]) => event === 'llm/models-updated'), 'the picker is told');
  assert.deepEqual((await it.call('firstChat')).value, { yours: { mine: true, id: host.state.user.model, name: host.state.user.model } });
  await idle();
  assert.equal(host.state.writes.length, 1, 'once');
});

test('a key saved now does the same; until there is one nothing is set', async (t) => {
  const host = dsh({ key: null });
  const it = plugin(t, await gateway(t), host);
  await idle();
  assert.deepEqual(host.state.writes, []);
  host.state.key = MOCK_KEY;
  it.fire('credentials/reference-updated', 'MODELGO_API_KEY');
  await wait(() => host.state.writes.length);
  assert.equal(host.state.user.provider, 'modelgo');
});

test('a model someone chose, or a provider that works, is never touched', async (t) => {
  const mock = await gateway(t);
  const cases = {
    'chose another provider\'s model': [{ user: { provider: 'other', model: 'x' }, keys: ['OTHER_KEY'] }, { yours: { mine: false, id: 'x', name: 'x' } }],
    'chose the very model DSH ships with': [{ user: SHIPPED, keys: ['DEEPSEEK-OFFICIAL_KEY'] }, { yours: { mine: false, id: 'deepseek-flash', name: 'deepseek-flash' } }],
    'chose a dearer ModelGo model': [{ user: { provider: 'modelgo', model: 'claude-fable-5.2' } }, { yours: { mine: true, id: 'claude-fable-5.2', name: 'claude-fable-5.2' } }],
    'uses DeepSeek\'s API without having chosen': [{ keys: ['DEEPSEEK-OFFICIAL_KEY'] }, { yours: { mine: false, id: 'deepseek-flash', name: 'deepseek-flash' } }],
    'signed in to DeepSeek': [{ lists: { 'deepseek-account': [{ id: 'd' }] } }, undefined],
    'has a key for another provider': [{ keys: ['OTHER_KEY'] }, undefined],
    'runs models of their own without a key': [{ lists: { other: [{ id: 'local' }] } }, undefined],
    'runs models of their own, down just now': [{ lists: { other: new Error('ECONNREFUSED') } }, undefined],
    'has a composition with another default': [{ base: { provider: 'team', model: 'm' } }, undefined],
    'chose a provider that no longer works': [{ user: SHIPPED }, undefined],
  };
  for (const [who, [options, start]] of Object.entries(cases)) {
    const host = dsh(options);
    const before = structuredClone(host.state.user);
    const it = plugin(t, mock, host);
    await idle();
    const { value } = await it.call('firstChat');
    assert.deepEqual([host.state.writes, host.state.user], [[], before], who);
    // Without a default that works the button offers a model, for them to choose by clicking.
    assert.deepEqual(value, start ?? { model: { id: firstModel(given()).id, name: firstModel(given()).id } }, who);
  }
});

test('a choice made while the plugin was reading stands', async (t) => {
  const host = dsh({ onWrite: (state) => { state.user = { provider: 'other', model: 'x' }; state.revision += 1; } });
  plugin(t, await gateway(t), host);
  await idle();
  assert.deepEqual(host.state.user, { provider: 'other', model: 'x' });
});

test('a key the site refuses sets nothing; a default hidden since, or gone, gives way on the button only', async (t) => {
  const mock = await gateway(t);
  const refused = dsh({ key: 'mgk_made_up_key_00000001' });
  plugin(t, mock, refused);
  await idle();
  assert.deepEqual(refused.state.writes, []);
  const chosen = firstModel(given()).id;
  const hidden = dsh({ user: { provider: 'modelgo', model: chosen } });
  const { value } = await plugin(t, mock, hidden, { picker: { hidden: [chosen] } }).call('firstChat');
  assert.ok(value.model && value.model.id !== chosen);
  assert.deepEqual(hidden.state.writes, []);
});

// ------------------------------------------------------------------ the page
const PAGE = 'plugins.bundle.config#@model-go/dsh-modelgo-provider';
const DOCK = 'conversation.input.dock#@model-go/dsh-modelgo-provider/start-model';
const TAIL = 'conversation.chat.turnTail#@model-go/dsh-modelgo-provider';
const textOf = (node) => (Array.isArray(node) ? node.map(textOf).join(' ') : node && typeof node === 'object' ? textOf(node.children) : String(node ?? ''));
const button = (page, words) => page.find((n, text) => n.type === 'button' && words.test(text))[0];
const NEVER_CALLED = { enabled: true, currency: 'USD', kept: 0, retentionDays: 90 };
const MODELS = { writable: true, models: [{ id: 'm1', name: '', defaultName: 'm1', shown: true, text: true, image: false }] };
/** The page of someone whose key is `saved`, or who has none. `discover`: what a key's check answers. */
const open = async ({ lang = 'zh', saved = true, firstChat = {}, discover, usage = NEVER_CALLED, slot = PAGE, key = {} } = {}) => {
  const at = { saved, asked: [] };
  const session = { selectModel: async (request) => { at.asked.push(structuredClone(request)); return { ok: true }; } };
  const workspace = { startSession: () => at.asked.push('startSession') };
  const answers = { image: { available: false, models: [] }, usage, models: MODELS, firstChat, voiceInfo: { available: true, supported: true, writable: true, enabled: false }, usable: { count: 1 }, keyRef: { ref: 'MODELGO_API_KEY' } };
  const client = loadClient({
    lang, session, workspace, answer: async (name) => ({ ok: true, value: answers[name] ?? {} }),
    discover: async (ns, { apiKey } = {}) => (apiKey ? discover?.() ?? { ok: true, value: ['m1'] } : at.saved ? key.stored ?? { ok: true, value: ['m1'] } : { ok: false, error: { message: 'MISSING_CREDENTIAL: no key set' } }),
    credentials: { set: async () => { at.saved = true; return { ok: true }; } },
  });
  const page = client.mount(slot, { view: 'page' });
  await page.settle();
  const save = async (value = 'mgk_made_up_key_00000001') => {
    page.find((n) => n.props.id === 'mgo-key')[0].props.onChange({ target: { value } });
    await page.settle();
    page.find((n) => n.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    await page.settle();
  };
  return { ...client, page, save, at };
};
/** The texts of the usage tab, in the order they are on the page. */
const usageTab = (page) => textOf(page.find((n) => n.props.id === 'mgo-panel-usage')[0]).replace(/\s+/g, ' ');

test('one click opens a session with the model named on the button, and the session gets it', async () => {
  for (const [lang, words] of [['zh', /^用 GPT 6\.2 Sol 开始对话$/], ['en', /^Chat with GPT 6\.2 Sol$/]]) {
    const it = await open({ lang, firstChat: { model: { id: 'gpt-6.2-sol', name: 'GPT 6.2 Sol' } } });
    const start = button(it.page, words);
    assert.match(start.props.className, /primary/);
    start.props.onClick();
    await it.mount(DOCK, { sessionId: 's9' }).settle();
    assert.deepEqual(it.at.asked, ['startSession', { sessionId: 's9', provider: 'modelgo', model: 'gpt-6.2-sol' }]);
    button(it.page, lang === 'zh' ? /^换一个模型$/ : /^Choose another model$/).props.onClick();
    await it.page.settle();
    assert.equal(it.page.find((n) => n.props.id === 'mgo-panel-models')[0].props.hidden, false);
  }
});

test('with a default of their own the button opens a session as it is: no model is set', async () => {
  const it = await open({ firstChat: { yours: { mine: false, id: 'deepseek-flash', name: 'deepseek-flash' } } });
  button(it.page, /^用 deepseek-flash 开始对话$/).props.onClick();
  assert.match(usageTab(it.page), /这是你现在的默认模型，不会改动/);
  await it.mount(DOCK, { sessionId: 's9' }).settle();
  assert.deepEqual(it.at.asked, ['startSession']);
});

test('the first key: what is said takes the field\'s place, above the main button, and stays', async () => {
  const it = await open({ saved: false, firstChat: { yours: { mine: true, id: 'm1', name: 'm1' } } });
  await it.save();
  const said = it.page.find((n) => /mgo-said/.test(n.props.className ?? ''))[0];
  assert.equal(said.props.role, 'status');
  assert.equal(textOf(said), '已保存，可用 1 个模型。新会话默认用 m1。');
  assert.match(usageTab(it.page), /^\s*已保存.*已连接，开始第一次对话吧.*用 m1 开始对话.*换一个模型/);
  assert.equal(it.page.text().match(/已保存，可用/g).length, 1, 'said once');
});

test('every wrong key: why and what next, right under the field, tied to it for a screen reader, with no English error in the open', async () => {
  const bad = (message) => () => ({ ok: false, error: { message } });
  const LIST_ERROR = 'modelgo: cannot read the model list from https://api.modelgo.ai: ';
  const cases = {
    'no prefix': ['sk-abcdefgh12345678', undefined, /以 mgk_ 开头/],
    'a space in it': ['mgk_abc defgh123', undefined, /不含空格/],
    'not accepted': ['mgk_wrong_key_0001', bad(`${LIST_ERROR}HTTP 401 from https://api.modelgo.ai/v1/models`), /可能没有复制完整，或者已经被删除.*去控制台核对/],
    'the site is failing': ['mgk_good_key_0001', bad(`${LIST_ERROR}HTTP 500 from https://api.modelgo.ai/v1/models`), /密钥没有保存：ModelGo 暂时出错/],
    'no connection': ['mgk_good_key_0001', bad(`${LIST_ERROR}UNREACHABLE`), /密钥没有保存：无法连接 ModelGo/],
    'no answer': ['mgk_good_key_0001', bad(`${LIST_ERROR}timed out`), /密钥没有保存：无法连接 ModelGo/],
    'something else': ['mgk_good_key_0001', bad('Unexpected token < in JSON'), /密钥没有保存：没能读取 ModelGo 的模型列表/],
  };
  for (const [what, [value, discover, words]] of Object.entries(cases)) {
    const it = await open({ saved: false, discover });
    await it.save(value);
    const form = it.page.find((n) => n.props.className === 'mgo-key-form')[0];
    const [field] = it.page.find((n) => n.props.id === 'mgo-key');
    const said = it.page.find((n) => n.props.id === field.props['aria-describedby'])[0];
    assert.equal(form.children.at(-1).children?.id ?? said.props.id, 'mgo-key-said', what);
    assert.match(textOf(form).replace(/\s+/g, ' '), words, what);
    assert.equal(field.props['aria-invalid'], true, what);
    assert.equal(it.page.find((n) => n.props.role === 'alert' && textOf(n).trim()).length, 1, `${what}: said once`);
    assert.equal(field.props.value, value, `${what}: what was typed stays`);
    const folded = it.page.find((n) => n.type === 'details' && /HTTP|token/.test(textOf(n)));
    const all = textOf(form);
    if (/HTTP 5|Unexpected/.test(discover?.().error.message ?? '')) assert.equal(folded.length, 1, `${what}: the details can be opened`);
    assert.doesNotMatch(folded.reduce((left, node) => left.replace(textOf(node), ''), all), /cannot read|HTTP|token/, what);
  }
});

test('a stored key whose list cannot be read: the page\'s own words, the technical ones folded', async () => {
  const it = await open({ key: { stored: { ok: false, error: { message: 'modelgo: cannot read the model list from https://api.modelgo.ai: HTTP 502 from https://api.modelgo.ai/v1/models' } } } });
  assert.match(it.page.text(), /已保存的密钥无法读取模型列表：ModelGo 暂时出错了，请稍后重试。 详细信息 modelgo: cannot read/);
});

test('voice calls come after the first conversation, and first again once there is usage', async () => {
  const fresh = await open({ firstChat: { model: { id: 'm1', name: 'm1' } } });
  assert.match(usageTab(fresh.page), /开始第一次对话.*语音通话/);
  const usual = await open({ usage: { ...NEVER_CALLED, enabled: false } });
  assert.match(usageTab(usual.page), /语音通话.*费用估算已关闭/);
});

// --------------------------------------------------- the key stops working
test('a conversation whose key is refused leads to replacing it; another provider\'s 401 does not', async () => {
  const refusals = new Refusals();
  const pass = async (failure) => { for await (const out of watched([{ type: 'finish', reason: { kind: 'error', failure } }], (message, why) => refusals.note({ sessionId: 's1' }, message, why))) void out; };
  const ours = { code: 'AUTH', message: '401: {"message":"unauthorized"}' };
  await pass(ours);
  await pass({ code: 'AUTH', status: 403, message: 'not allowed' });
  assert.equal(refusals.of({ sessionId: 's1' }, ours.message), KEY_REFUSED);
  assert.equal(refusals.of({ sessionId: 's1' }, 'not allowed'), undefined);
  const turn = async (error) => {
    const client = loadClient({ lang: 'zh', services: ['connection', 'uiConversation', 'layout'], answer: async (name, payload) => ({ ok: true, value: name === 'refusal' ? { by: refusals.of(payload, payload.text), retry: true } : {} }) });
    const data = new Map();
    for (const definition of client.definitions.filter((one) => !one.target)) {
      const event = { seq: 1, type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error } } };
      if (definition.match(event)?.role !== 'start') continue;
      const put = definition.buildLocationData({ state: definition.start({}, { event }, { previous: () => undefined }) }, 'turn', null);
      if (put) data.set(put.key, put.value);
    }
    const view = client.mount(TAIL, { sessionId: 's1', turn: { turn: 1, data } });
    await view.settle();
    return { ...client, view };
  };
  const it = await turn({ ...ours, status: 401 });
  assert.match(it.view.text(), /没有接受这个密钥.*更换密钥/);
  button(it.view, /^更换密钥$/).props.onClick();
  assert.deepEqual(it.nav, [['selectPanel', 'modelgo-usage']]);
  assert.equal((await turn({ code: 'AUTH', status: 401, message: 'someone else says 401' })).view.text(), '');
});

// ------------------------------------------------------- the first screen
test('the field and its button, and later the main button, are high enough to be in view under the host\'s header', { skip: chromePath() ? false : 'no Chrome on this machine' }, async () => {
  const none = await open({ saved: false });
  const wrong = await open({ saved: false });
  await wrong.save('short');
  const ready = await open({ firstChat: { model: { id: 'gpt-6.2-sol', name: 'gpt-6.2-sol' } } });
  const cases = Object.fromEntries(Object.entries({ none, wrong, ready }).map(([name, { page }]) => [name, toHtml(page.find((n) => n.props.className === 'mgo-page'))]));
  const css = none.sheets.map((sheet) => sheet.textContent).join('\n');
  // What the host's plugin page leaves: its own header takes about 390 px of a window 860 px high.
  for (const { name, width, bottoms } of await measureFirstView(chromePath(), { css, cases, widths: [690, 480], selectors: { none: ['#mgo-key', '.mgo-key-form .primary'], wrong: ['#mgo-key', '#mgo-key-said'], ready: ['.mgo-first-chat'] } })) {
    for (const [selector, bottom] of Object.entries(bottoms)) assert.ok(bottom > 0 && bottom <= 440, `${name} at ${width}: ${selector} ends at ${bottom}`);
  }
});
