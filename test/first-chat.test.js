/** The first conversation: which model it starts with, when a default is set and whose is never touched, and what the page shows on the way there. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CATALOG, MOCK_KEY, startMockGateway } from '../scripts/mock-gateway.mjs';
import { firstModel, loadFirstChatRule, setAside } from '../lib/first-chat.js';
import { loadRecommendations } from '../lib/recommend.js';
import { KEY_REFUSED, Refusals, watched } from '../lib/refusal.js';
import { personal } from './support/key-info.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-first-'));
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
/** DSH's settings, credentials and model service as far as the plugin asks them. `user`: the default someone chose. `keys`: credentials there are. `lists`: the models a provider lists, or an error. `added`: providers of other plugins, those in `declared` named to DSH's settings too. `account`: signed in to DeepSeek or not. */
const dsh = ({ user = {}, base = SHIPPED, value, keys = [], lists = {}, key = MOCK_KEY, providers = ['deepseek-official', 'deepseek-account', 'other'], added = [], declared = [], account, fail } = {}) => {
  const state = { user, revision: 3, writes: [], key };
  const change = (next) => { state.user = next; state.revision += 1; };
  const settings = {
    writable: true,
    describe: () => [{ ns: DEFAULT, value: value ?? { ...base, ...state.user }, base, user: { ...state.user }, revision: state.revision },
      ...providers.filter((id) => id !== 'other').map((id) => ({ ns: `llm-${id}`, value: id === 'deepseek-account' ? {} : { apiKeyEnv: `${id.toUpperCase()}_KEY` } })),
      { ns: 'llm-pi-ai', value: { providers: providers.includes('other') ? { other: { apiKeyEnv: 'OTHER_KEY' } } : {} } }, { ns: 'peer', value: {} }],
    mutate: async (ns, ops, revision) => {
      if (ns !== DEFAULT) return;
      if (fail) throw new Error('read-only');
      if (revision !== state.revision) throw new Error('conflict');
      state.writes.push(ops);
      state.user = { ...state.user, ...Object.fromEntries(ops.map((op) => [op.path[0], op.value])) };
      state.revision += 1;
    },
  };
  return {
    state, lists, added, declared, settings, choose: change, clear: () => change({}),
    extra: { settings, credentials: { resolve: async (ref) => (String(ref) === 'MODELGO_API_KEY' && state.key ? { value: state.key } : undefined), describe: async (ref) => ({ configured: keys.includes(String(ref)) }) },
      loader: { await: async () => {}, *entries() { for (const id of providers) if (id !== 'other') yield { options: { id: `llm-${id}`, name: '@deepseek-ai/dsh-llm-deepseek' } }; yield { options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai' } }; yield { options: { id: 'peer', name: 'dsh-some-peer' } }; } },
      ...(account ? { deepseekAccount: { getState: async () => ({ status: account }) } } : {}) },
    llm: {
      listProviders: () => [...providers, ...added, 'modelgo'].map((id) => ({ id })),
      listConfigurableProviders: () => [...providers.map((provider) => (provider === 'other' ? { provider, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider] } : { provider, settingsNs: `llm-${provider}`, settingsPath: [] })),
        { provider: 'unused', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'unused'] }, ...declared.map((provider) => ({ provider, settingsNs: 'peer', settingsPath: [] }))],
      listModels: async (id) => { const found = lists[id] ?? []; if (found instanceof Error) throw found; return found; },
    },
  };
};
const gateway = async (t, options = {}) => { const mock = await startMockGateway({ models: IDS, catalog: null, ...options }); t.after(() => mock.close()); return mock; };
/** The plugin on a DSH home of its own, or on `dir`. `pricing`: estimates on, by the mock's catalog. */
const plugin = (t, mock, host, { dir = fs.mkdtempSync(path.join(home, 'dsh-')), pricing, ...sites } = {}) => {
  process.env.DSH_HOME = dir;
  const config = () => ({ pricing: pricing ? { enabled: true, catalogURL: `${mock.origin}/api/v1/catalog/models` } : { enabled: false }, sites: { modelgo: { baseURL: mock.origin, ...sites } } });
  const it = startPlugin({ config: config(), extra: host.extra, llm: host.llm });
  t.after(() => it.dispose());
  return { ...it, dir, asked: () => mock.seen.filter((call) => call.route === '/v1/models').length, site(change) { Object.assign(sites, change); it.configure(config()); } };
};
const idle = () => new Promise((done) => setTimeout(done, 120));
const PICKED = () => ({ id: firstModel(given()).id, name: firstModel(given()).id });
const ask = async (it, payload) => (await it.call('firstModel', payload)).value;

test('nothing is set, and no model list read, until a page asks: not at start, not for a key that changed elsewhere', async (t) => {
  const host = dsh();
  const it = plugin(t, await gateway(t), host);
  it.fire('credentials/reference-updated', 'MODELGO_API_KEY');
  await idle();
  assert.deepEqual([host.state.writes, it.asked()], [[], 0]);
  // DSH names providers nobody turned on, too: asked for their models, it has no adapter for them.
  host.lists.other = Object.assign(new Error('no adapter registered for provider "other"'), { code: 'NO_ADAPTER' });
  assert.deepEqual(await ask(it), { set: PICKED() });
  assert.deepEqual(host.state.user, { provider: 'modelgo', model: PICKED().id });
  assert.ok(it.emitted.some(([event]) => event === 'llm/models-updated'), 'the picker is told');
  assert.deepEqual((await it.call('firstChat')).value, { yours: { mine: true, ...PICKED() } });
  assert.equal((await ask(it)).set, undefined);
  assert.equal(host.state.writes.length, 1, 'once');
});

test('once per profile: cleared or changed since, by a new start, by two windows or two processes at once, it is not set again', async (t) => {
  const mock = await gateway(t);
  const host = dsh();
  const it = plugin(t, mock, host);
  const twin = plugin(t, mock, host, { dir: it.dir });
  await Promise.allSettled([ask(it), ask(it), ask(twin)]);
  assert.equal(host.state.writes.length, 1);
  host.clear();
  assert.deepEqual(await ask(it), {});
  assert.deepEqual(await ask(plugin(t, mock, host, { dir: it.dir })), {}, 'the next start');
  assert.equal(host.state.writes.length, 1);
  // A model someone chose and cleared later is not made up for either.
  const chose = dsh({ user: { provider: 'modelgo', model: 'claude-fable-5.2' } });
  const second = plugin(t, mock, chose);
  await ask(second);
  chose.clear();
  assert.deepEqual([await ask(second), chose.state.writes], [{}, []]);
});

test('a note that cannot be read counts as one, and where none can be written nothing is set', async (t) => {
  const mock = await gateway(t);
  const probe = plugin(t, mock, dsh());
  await ask(probe);
  const data = path.join(probe.dir, 'plugin-data', 'dsh-modelgo-provider');
  const [name] = fs.readdirSync(data).filter((file) => file.startsWith('first-model-'));
  for (const make of [(file) => fs.writeFileSync(file, '\0broken'), (file) => fs.mkdirSync(file), (file) => fs.symlinkSync('/nowhere/at/all', file)]) {
    const dir = fs.mkdtempSync(path.join(home, 'dsh-'));
    fs.mkdirSync(path.join(dir, 'plugin-data', 'dsh-modelgo-provider'), { recursive: true });
    make(path.join(dir, 'plugin-data', 'dsh-modelgo-provider', name));
    const host = dsh();
    assert.deepEqual([await ask(plugin(t, mock, host, { dir })), host.state.writes], [{}, []]);
  }
  const dir = fs.mkdtempSync(path.join(home, 'dsh-'));
  fs.writeFileSync(path.join(dir, 'plugin-data'), 'a file where the folder should be');
  const host = dsh();
  assert.deepEqual([await ask(plugin(t, mock, host, { dir })), host.state.writes], [{}, []]);
  // DSH refused the write: nothing was set, so the note is taken back.
  const refused = dsh({ fail: true });
  const it = plugin(t, mock, refused);
  await it.call('firstModel');
  assert.deepEqual(fs.readdirSync(path.join(it.dir, 'plugin-data', 'dsh-modelgo-provider')).filter((file) => file.startsWith('first-model-')), []);
});

test('a model someone chose, or a provider that works, is never touched; the button uses a default only where that very model is there', async (t) => {
  const mock = await gateway(t);
  const x = { lists: { other: [{ id: 'x' }] } };
  const cases = {
    'chose another provider\'s model': [{ user: { provider: 'other', model: 'x' }, ...x }, { yours: { mine: false, id: 'x', name: 'x' } }],
    'chose one that provider no longer has': [{ user: { provider: 'other', model: 'gone' }, ...x }, { model: PICKED(), instead: 'gone' }],
    'chose one whose provider refuses its key': [{ user: { provider: 'other', model: 'x' }, keys: ['OTHER_KEY'], lists: { other: Object.assign(new Error('no'), { code: 'AUTH' }) } }, { model: PICKED(), instead: 'x' }],
    'chose the very model DSH ships with': [{ user: SHIPPED, lists: { 'deepseek-official': [{ id: SHIPPED.model }] } }, { yours: { mine: false, id: 'deepseek-flash', name: 'deepseek-flash' } }],
    'chose a dearer ModelGo model': [{ user: { provider: 'modelgo', model: 'claude-fable-5.2' } }, { yours: { mine: true, id: 'claude-fable-5.2', name: 'claude-fable-5.2' } }],
    'uses DeepSeek\'s API without having chosen': [{ keys: ['DEEPSEEK-OFFICIAL_KEY'], lists: { 'deepseek-official': [{ id: SHIPPED.model }] } }, { yours: { mine: false, id: 'deepseek-flash', name: 'deepseek-flash' } }],
    'signed in to DeepSeek': [{ lists: { 'deepseek-account': [{ id: 'd' }] } }, { model: PICKED() }],
    'has a key for another provider': [{ keys: ['OTHER_KEY'] }, { model: PICKED() }],
    'has a composition with another default': [{ base: { provider: 'team', model: 'm' } }, { model: PICKED(), instead: 'm' }],
    'has a composition with another DeepSeek model': [{ base: { ...SHIPPED, model: 'deepseek-pro' } }, { model: PICKED(), instead: 'deepseek-pro' }],
    'has another in force than the settings show': [{ value: { provider: 'other', model: 'y' } }, { model: PICKED(), instead: 'y' }],
  };
  for (const [who, [options, start]] of Object.entries(cases)) {
    const host = dsh(options);
    const before = structuredClone(host.state.user);
    const it = plugin(t, mock, host);
    assert.deepEqual([await ask(it), host.state.writes, host.state.user], [{}, [], before], who);
    assert.deepEqual((await it.call('firstChat')).value, start, who);
  }
});

test('another plugin\'s provider, whatever it lists and whether or not DSH can set it up: nothing is set, and no list is read', async (t) => {
  const mock = await gateway(t);
  const own = { providers: ['deepseek-official', 'deepseek-account'] };
  const lists = { down: new Error('ECONNREFUSED'), 'key refused': Object.assign(new Error('no'), { code: 'AUTH' }), 'lists nothing yet': [], ready: [{ id: 'chat' }] };
  for (const [what, list] of Object.entries(lists)) {
    for (const [added, declared] of [[['peer'], []], [['peer'], ['peer']], [[], ['peer']]]) {
      const host = dsh({ ...own, added, declared, lists: { peer: list } });
      const it = plugin(t, mock, host);
      const before = it.asked();
      assert.deepEqual([await ask(it), host.state.writes, it.asked()], [{}, [], before], `${what}, up: ${added.length}, declared: ${declared.length}`);
      assert.equal((await it.call('firstChat')).value.model.id, PICKED().id, 'the main button is there');
    }
  }
  // Up under a name DSH only offers to set up.
  const posing = dsh({ ...own, added: ['unused'] });
  assert.deepEqual([await ask(plugin(t, mock, posing)), posing.state.writes], [{}, []]);
  // No telling whose a provider is.
  const mute = dsh(own);
  delete mute.extra.loader.entries;
  assert.deepEqual([await ask(plugin(t, mock, mute)), mute.state.writes], [{}, []]);
});

test('DSH\'s own providers: signed in counts though no model is listed; one that cannot be asked is asked once more', async (t) => {
  const mock = await gateway(t);
  const signed = dsh({ account: 'credential-stored' });
  assert.deepEqual([await ask(plugin(t, mock, signed)), signed.state.writes], [{}, []]);
  assert.ok((await ask(plugin(t, mock, dsh({ account: 'signed-out' })))).set);
  const down = dsh({ lists: { other: new Error('ECONNREFUSED') } });
  const it = plugin(t, mock, down);
  assert.deepEqual([await ask(it), down.state.writes], [{ later: true }, []]);
  down.lists.other = [];
  assert.ok((await ask(it)).set);
});

test('a choice seen while it is decided is remembered: cleared later, it is not made up for', async (t) => {
  const pick = { provider: 'other', model: 'x' };
  // While the model list is on its way, though that fails too; and between the last look and the write, which DSH refuses then.
  for (const [what, status, conflict] of [['list read', undefined], ['list failed', 503], ['write refused', undefined, true]]) {
    const at = {};
    const mock = await gateway(t, { onList: () => { if (!at.done && !conflict) at.host.choose(pick); return at.done ? undefined : status; } });
    at.host = dsh();
    if (conflict) { const { mutate } = at.host.settings; at.host.settings.mutate = async (...args) => { if (!at.done) at.host.choose(pick); return mutate(...args); }; }
    const it = plugin(t, mock, at.host);
    await it.call('firstModel');
    assert.deepEqual([at.host.state.writes, at.host.state.user], [[], pick], what);
    at.done = true;
    at.host.clear();
    assert.deepEqual([await ask(plugin(t, mock, at.host, { dir: it.dir })), at.host.state.writes], [{}, []], `${what}, cleared`);
  }
});

test('what changes while the model list is on its way is seen before the write', async (t) => {
  const changes = {
    'another model was chosen': ({ host }) => host.choose({ provider: 'other', model: 'x' }),
    'the key was removed': ({ host }) => { host.state.key = null; },
    'the key was replaced': ({ host }) => { host.state.key = `${MOCK_KEY}_2`; },
    'ModelGo was switched off': ({ it }) => it.site({ enabled: false }),
    'another provider came up': ({ host }) => { host.added.push('peer'); host.lists.peer = [{ id: 'chat' }]; },
    'the settings moved on': ({ host }) => { host.state.revision += 1; },
  };
  for (const [what, change] of Object.entries(changes)) {
    const at = {};
    const mock = await gateway(t, { onList: () => { change(at); } });
    at.host = dsh();
    at.it = plugin(t, mock, at.host);
    const answer = await ask(at.it);
    assert.deepEqual([answer.set, at.host.state.writes, at.it.asked()], [undefined, [], 1], what);
  }
});

test('only the list the site gives this key now counts: one kept from before sets nothing and is not offered', async (t) => {
  const listing = {};
  const mock = await gateway(t, { listing });
  const first = plugin(t, mock, dsh({ user: { provider: 'modelgo', model: PICKED().id } }));
  await first.call('models');
  // The same key, refused since.
  const host = dsh();
  const closed = await gateway(t, { onList: () => 401 });
  const { ok } = await plugin(t, closed, host, { dir: first.dir }).call('firstModel');
  assert.deepEqual([ok, host.state.writes], [false, []]);
  // Named in the configuration, no longer in the list.
  const rest = IDS.filter((id) => id !== PICKED().id);
  const gone = dsh({ user: { provider: 'modelgo', model: PICKED().id } });
  const { value } = await plugin(t, await gateway(t, { models: rest }), gone, { models: IDS.map((id) => ({ id })) }).call('firstChat');
  assert.ok(value.model.id !== PICKED().id && value.instead === PICKED().id);
});

test('ModelGo switched off: no list is read, nothing is set, and the page says it is off', async (t) => {
  const host = dsh();
  const it = plugin(t, await gateway(t), host, { enabled: false });
  assert.deepEqual([await ask(it), (await it.call('firstChat')).value, host.state.writes, it.asked()], [{}, { off: true }, [], 0]);
});

test('a balance that covers no model makes none the default; once there is one that does, it is', async (t) => {
  let left = '0';
  const mock = await gateway(t, { keyInfo: () => [200, personal({ limit: null, budgets: [], can_spend: left, balance: { available: left, currency: 'USD', balance_status: 'ok' } })] });
  const host = dsh();
  const it = plugin(t, mock, host);
  assert.deepEqual(await ask(it), {});
  assert.equal((await it.call('firstChat')).value.model.short, true);
  left = '30';
  const again = plugin(t, mock, host, { dir: it.dir });
  assert.ok((await ask(again)).set, 'asked for again after topping up');
});

test('a key the site refuses sets nothing; a default hidden since gives way on the button only', async (t) => {
  const mock = await gateway(t);
  const refused = dsh({ key: 'mgk_made_up_key_00000001' });
  await plugin(t, mock, refused).call('firstModel');
  assert.deepEqual(refused.state.writes, []);
  const hidden = dsh({ user: { provider: 'modelgo', model: PICKED().id } });
  const { value } = await plugin(t, mock, hidden, { picker: { hidden: [PICKED().id] } }).call('firstChat');
  assert.ok(value.model && value.model.id !== PICKED().id);
  assert.deepEqual(hidden.state.writes, []);
  assert.deepEqual((await plugin(t, await gateway(t, { models: ['gpt-5'] }), dsh()).call('firstChat')).value, {}, 'none of the recommended models');
});

test('a model that writes no text, takes none, is on no chat protocol or cannot hold a first question is passed over', async (t) => {
  for (const [what, entry] of Object.entries({ 'pictures out': { output_modalities: ['image'] }, 'pictures in only': { input_modalities: ['image'] }, 'another protocol': { public_protocols: ['openai_embeddings'] }, 'a small context': { context_length: 32_000 } })) {
    for (const models of [[], IDS.map((id) => ({ id }))]) {
      const mock = await gateway(t, { listing: { [PICKED().id]: entry } });
      const { set } = await ask(plugin(t, mock, dsh(), { models }));
      assert.ok(set && set.id !== PICKED().id, `${what}, ${models.length ? 'configured' : 'listed'}`);
    }
  }
});

test('prices read a day ago are not chosen by: today\'s are waited for, three seconds at most, then those shipped count', async (t) => {
  const rows = (dear) => IDS.map((id) => ({ ...CATALOG[0], id, model_id: id, promotion: undefined, pricing: { ...CATALOG[0].pricing, input_per_1m: String(LIST.prices[id].input * (id === dear ? 20 : 1)), output_per_1m: String(LIST.prices[id].output * (id === dear ? 20 : 1)) } }));
  const catalog = rows();
  const mock = await gateway(t, { catalog });
  const it = plugin(t, mock, dsh({ user: { provider: 'modelgo', model: 'm' } }), { pricing: true });
  await it.call('pricing');
  const file = path.join(it.dir, 'plugin-data', 'dsh-modelgo-provider', 'prices-modelgo.json');
  const kept = { ...JSON.parse(fs.readFileSync(file, 'utf8')), fetchedAt: Date.now() - 86_400_000 };
  // The model of choice costs twenty times as much since.
  catalog.splice(0, catalog.length, ...rows(PICKED().id));
  const used = async (mockNow, payload) => { const dir = fs.mkdtempSync(path.join(home, 'dsh-')); const data = path.join(dir, 'plugin-data', 'dsh-modelgo-provider'); fs.mkdirSync(data, { recursive: true }); fs.writeFileSync(path.join(data, 'prices-modelgo.json'), JSON.stringify({ ...kept, url: `${mockNow.origin}/api/v1/catalog/models` })); return ask(plugin(t, mockNow, dsh(), { dir, pricing: true }), payload); };
  assert.notEqual((await used(mock)).set.id, PICKED().id);
  const slow = await gateway(t, { catalog: rows(PICKED().id), catalogDelayMs: 5000 });
  const from = Date.now();
  assert.equal((await used(slow)).set.id, PICKED().id);
  assert.ok(Date.now() - from < 4500);
  // DSH's page just opened: someone may write at once, so they are not waited for.
  const opened = Date.now();
  assert.equal((await used(slow, { opened: true })).set.id, PICKED().id);
  assert.ok(Date.now() - opened < 1000);
});

test('the last key saved or removed holds, over every page: an earlier one still on its way is told to stop', async (t) => {
  const it = plugin(t, await gateway(t), dsh());
  const turn = async (payload) => (await it.call('keyTurn', payload)).value;
  const [a, b] = [(await turn({ step: 'take' })).turn, (await turn({ step: 'take' })).turn];
  assert.deepEqual(await turn({ step: 'store', turn: a }), { go: false });
  assert.deepEqual(await turn({ step: 'store', turn: b }), { go: true });
  // One that is being stored is waited for, so that the later one is written after it.
  const { turn: c } = await turn({ step: 'take' });
  let went = false;
  const waiting = turn({ step: 'store', turn: c }).then((value) => { went = true; return value; });
  await idle();
  assert.equal(went, false);
  await turn({ step: 'done', turn: b });
  assert.deepEqual(await waiting, { go: true });
});

test('with estimates off a first call is remembered as such, and nothing about it', async (t) => {
  const mock = await gateway(t);
  const it = plugin(t, mock, dsh());
  assert.deepEqual((await it.call('usage')).value, { enabled: false, called: false });
  it.adapter.host.onUsage({ provider: 'modelgo', model: 'gpt-5', sessionId: 's1', usage: {}, time: 1 });
  assert.deepEqual((await it.call('usage')).value, { enabled: false, called: true });
  assert.deepEqual((await plugin(t, mock, dsh(), { dir: it.dir }).call('usage')).value.called, true, 'after a restart too');
  assert.equal(fs.readFileSync(path.join(it.dir, 'plugin-data', 'dsh-modelgo-provider', 'called.json'), 'utf8'), '{"by":"call"}\n');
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
const open = async ({ lang = 'zh', saved = true, firstChat = {}, discover, usage = NEVER_CALLED, slot = PAGE, key = {}, answer, set, ...more } = {}) => {
  const at = { saved, asked: [], stored: [], calls: [] };
  const session = { selectModel: async (request) => { at.asked.push(structuredClone(request)); return { ok: true }; } };
  const own = { startSession: () => at.asked.push('startSession') };
  const answers = { image: { available: false, models: [] }, usage, models: MODELS, firstChat, voiceInfo: { available: true, supported: true, writable: true, enabled: false }, usable: { count: 1 }, keyRef: { ref: 'MODELGO_API_KEY' } };
  const client = loadClient({
    lang, session, workspace: own, ...more, answer: async (name, payload) => { at.calls.push(name); return { ok: true, value: await answer?.(name, payload) ?? answers[name] ?? {} }; },
    discover: async (ns, { apiKey } = {}) => (apiKey ? await discover?.(apiKey) ?? { ok: true, value: ['m1'] } : at.saved ? key.stored ?? { ok: true, value: ['m1'] } : { ok: false, error: { message: 'MISSING_CREDENTIAL: no key set' } }),
    credentials: { set: async (_ref, value) => { const said = await set?.(value); if (said) return said; at.saved = true; at.stored.push(value); return { ok: true }; }, unset: async () => { at.stored.push(null); return { ok: true }; } },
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

test('a key without permission is told apart from a wrong one, and whatever fails says the key was not saved', async () => {
  const list = (status) => () => ({ ok: false, error: { message: `modelgo: cannot read the model list from https://api.modelgo.ai: HTTP ${status} from https://api.modelgo.ai/v1/models` } });
  for (const [value, options, words] of [
    ['mgk_good_key_0001', { discover: list(403) }, /密钥没有保存：ModelGo 认得这个密钥，但它没有读取模型列表的权限.*去控制台核对/],
    ['mgk_wrong_key_0001', { discover: list(401) }, /密钥没有保存：这个密钥无效/],
    ['sk-abcdefgh12345678', {}, /密钥没有保存：密钥以 mgk_ 开头/],
    ['mgk_good_key_0001', { set: () => ({ ok: false, error: { message: 'read-only' } }) }, /密钥没有保存：read-only/],
  ]) {
    const it = await open({ saved: false, ...options });
    await it.save(value);
    assert.match(it.page.text(), words);
    assert.deepEqual(it.at.stored, []);
  }
  const stored = await open({ key: { stored: list(403)() } });
  assert.match(stored.page.text(), /没有读取模型列表的权限/);
});

test('saved twice, from two places: the later key holds, however late the earlier one is accepted', async () => {
  // The Host's order, and where it does not answer: then nothing is written, and it says to try again.
  for (const [fails, stored, said] of [[undefined, ['mgk_later_key_000001'], /密钥没有保存：后来又保存或移除过一次/], ['store 1', ['mgk_later_key_000001'], /密钥没有保存：没能联系上 DSH，请再试一次/], ['take 2', ['mgk_slow_key_0000001'], /密钥没有保存：没能联系上 DSH，请再试一次/]]) {
    let turns = 0;
    let takes = 0;
    const slow = Promise.withResolvers();
    const it = await open({ saved: false,
      discover: async (key) => { if (/slow/.test(key)) await slow.promise; },
      answer: (name, { step, turn } = {}) => {
        if (name !== 'keyTurn') return undefined;
        if (fails === `${step} ${step === 'take' ? takes += 1 : turn}`) throw new Error('connection lost');
        return step === 'take' ? { turn: turns += 1 } : step === 'store' ? { go: turn === turns } : {};
      } });
    const other = it.mount('main#modelgo-usage', {});
    await other.settle();
    const submit = async (page, value) => {
      page.find((n) => n.props.id === 'mgo-key')[0].props.onChange({ target: { value } });
      await page.settle();
      page.find((n) => n.type === 'form')[0].props.onSubmit({ preventDefault() {} });
      await page.settle();
    };
    await submit(it.page, 'mgk_slow_key_0000001');
    await submit(other, 'mgk_later_key_000001');
    slow.resolve();
    await it.page.settle();
    await it.page.settle();
    assert.deepEqual(it.at.stored, stored, `fails: ${fails}`);
    assert.match(`${it.page.text()} ${other.text()}`, said);
  }
});

test('a key saved while the page hears of it from the Host too: it does not stay at "checking"', async () => {
  // DSH tells of the new key before it answers the save, so the page takes it for one set elsewhere and checks it.
  const [store, list] = [Promise.withResolvers(), Promise.withResolvers()];
  const rev = { now: 'none' };
  const it = await open({ saved: false, firstChat: { model: { id: 'm1', name: 'm1' } }, key: { get stored() { return list.promise; } },
    set: async () => { rev.now = 'new'; await store.promise; }, answer: (name) => (name === 'account' ? { rev: rev.now, key: { set: rev.now !== 'none' } } : name === 'balance' ? { state: 'hidden', rev: rev.now } : undefined) });
  const tick = () => new Promise((done) => setImmediate(done));
  await it.save();
  it.emit('credentials/reference-updated', {});
  await tick();
  it.page.render();
  it.page.commit();
  await tick();
  // The new key is drawn, the save is answered, and only then do the effects of that drawing run.
  it.page.render();
  it.at.saved = true;
  store.resolve();
  await tick();
  it.page.commit();
  await it.page.settle();
  list.resolve({ ok: true, value: ['m1'] });
  await it.page.settle();
  assert.doesNotMatch(it.page.text(), /检查中/);
  assert.ok(button(it.page, /^用 m1 开始对话$/));
});

test('the Host is asked for a default when the chat page opens and after a key is saved, once more where it is not certain yet', async () => {
  const timers = [];
  let later = true;
  const it = await open({ saved: false, answer: (name) => (name === 'firstModel' ? (later ? { later } : { set: { id: 'm1', name: 'm1' } }) : undefined), timers: { setTimeout: (run, ms) => { timers.push({ run, ms }); return timers.length; }, clearTimeout: () => {} } });
  const asked = () => it.at.calls.filter((name) => name === 'firstModel').length;
  assert.equal(asked(), 1);
  const [again] = timers.filter(({ ms }) => ms === 4000);
  again.run();
  await it.page.settle();
  assert.equal(asked(), 2);
  assert.equal(timers.filter(({ ms }) => ms === 4000).length, 1, 'then it is left');
  later = false;
  const before = it.at.calls.length;
  await it.save();
  const since = it.at.calls.slice(before);
  assert.equal(since.filter((name) => name === 'firstModel').length, 1);
  assert.ok(since.indexOf('firstModel') < since.indexOf('firstChat'), 'what is said about the default is read after it');
});

test('the button says when it replaces a default; with no model to start with it says what to do', async () => {
  const instead = await open({ firstChat: { model: { id: 'm1', name: 'm1' }, instead: 'gone' } });
  assert.match(usageTab(instead.page), /没能确认现在的默认模型 gone 能用。点一下会打开新会话，并把默认模型换成 m1/);
  const none = await open({ firstChat: {} });
  assert.match(usageTab(none.page), /推荐的模型里没有这个密钥能用的。点“选择模型”/);
  assert.match(button(none.page, /^选择模型/).props.className, /primary/);
  assert.equal(button(none.page, /开始对话/), undefined);
  assert.match(usageTab((await open({ firstChat: { off: true } })).page), /被关掉了（sites\.modelgo\.enabled）/);
});

test('with cost estimates off the first steps are there until there was a call', async () => {
  const off = { enabled: false, called: false };
  const it = await open({ usage: off, firstChat: { model: { id: 'm1', name: 'm1' } } });
  assert.match(usageTab(it.page), /开始第一次对话.*用 m1 开始对话.*费用估算已关闭/);
  assert.doesNotMatch(usageTab(it.page), /调用后，你可以在这里查看/);
  const usual = await open({ usage: { ...off, called: true }, firstChat: { model: { id: 'm1', name: 'm1' } } });
  assert.doesNotMatch(usageTab(usual.page), /开始第一次对话/);
});

test('a conversation that was open before does not take the model meant for the new one', async () => {
  const rows = { old: { blank: false } };
  const listeners = new Set();
  const list = { getSnapshot: () => ({ byId: { ...rows } }), subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } };
  const it = await open({ firstChat: { model: { id: 'm1', name: 'm1' } }, services: ['connection', 'uiConversation', 'sessions'], sessionList: list });
  button(it.page, /^用 m1 开始对话$/).props.onClick();
  await it.mount(DOCK, { sessionId: 'old' }).settle();
  const fresh = it.mount(DOCK, { sessionId: 'new' });
  await fresh.settle();
  assert.deepEqual(it.at.asked, ['startSession'], 'not in the list yet: it waits');
  rows.new = { blank: true };
  for (const listener of [...listeners]) listener();
  await fresh.settle();
  assert.deepEqual(it.at.asked, ['startSession', { sessionId: 'new', provider: 'modelgo', model: 'm1' }]);
});

/** A host that names the conversation it opens, with `workspaces` of the sessions in `rows`. `go(id)` opens it, `fail()` does not, `leave()`: something else was opened first. */
const naming = (rows, workspaces) => {
  const at = { opened: [] };
  const list = { getSnapshot: () => ({ byId: { ...rows } }), subscribe: () => () => {} };
  const workspace = {
    startSession: () => at.opened.push('startSession'),
    openWorkspace: (id, beforeOpen) => { at.opened.push(id); const done = Promise.withResolvers(); Object.assign(at, { go: (session) => { beforeOpen(session); done.resolve(); }, leave: () => done.resolve(), fail: () => done.reject(new Error('refused')) }); return done.promise; },
  };
  return { at, given: { workspace, sessionList: list, services: ['connection', 'uiConversation', 'sessions', 'workspaces'], workspaces: { list: { getSnapshot: () => ({ phase: 'ready', items: Object.entries(workspaces).map(([workspaceId, sessionIds]) => ({ workspaceId, sessionIds })) }) } } } };
};
const START = { firstChat: { model: { id: 'm1', name: 'm1' } } };
const inView = { retainedBy: { mainView: 1 } };
const settled = () => new Promise((done) => setImmediate(done));

test('the host names the conversation it opens: that one gets the model, not another empty one drawn first', async () => {
  const { at, given: host } = naming({ old: { blank: false, ...inView }, empty: { blank: true } }, { a: ['empty'], b: ['old'] });
  const it = await open({ ...START, ...host });
  button(it.page, /^用 m1 开始对话$/).props.onClick();
  assert.deepEqual(at.opened, ['b'], 'the workspace of the conversation in view');
  await it.mount(DOCK, { sessionId: 'empty' }).settle();
  assert.deepEqual(it.at.asked, []);
  at.go('new');
  await it.mount(DOCK, { sessionId: 'new' }).settle();
  assert.deepEqual(it.at.asked, [{ sessionId: 'new', provider: 'modelgo', model: 'm1' }]);
  // One on screen already, opened again.
  button(it.page, /^用 m1 开始对话$/).props.onClick();
  at.go('empty');
  await settled();
  assert.deepEqual(it.at.asked.at(-1), { sessionId: 'empty', provider: 'modelgo', model: 'm1' });
});

test('a conversation that did not open, or gave way to another, leaves no model behind for the next', async () => {
  for (const end of ['fail', 'leave']) {
    const { at, given: host } = naming({ next: { blank: true } }, { a: [] });
    const it = await open({ ...START, ...host });
    button(it.page, /^用 m1 开始对话$/).props.onClick();
    at[end]();
    await settled();
    await it.mount(DOCK, { sessionId: 'next' }).settle();
    assert.deepEqual([at.opened, it.at.asked], [['a'], []], end);
  }
  // The workspace is not known: the host chooses. Another conversation opened instead ends it as well.
  const rows = { old: { blank: false, ...inView }, other: { blank: false }, next: { blank: true } };
  const { at, given: host } = naming(rows, { a: [], b: [] });
  const it = await open({ ...START, ...host });
  button(it.page, /^用 m1 开始对话$/).props.onClick();
  await it.mount(DOCK, { sessionId: 'old' }).settle();
  // An empty one that is not in the main view is not the one opened.
  rows.aside = { blank: true, retainedBy: {} };
  await it.mount(DOCK, { sessionId: 'aside' }).settle();
  assert.deepEqual(it.at.asked, []);
  Object.assign(rows, { old: { blank: false }, other: { blank: false, ...inView } });
  await it.mount(DOCK, { sessionId: 'other' }).settle();
  await it.mount(DOCK, { sessionId: 'next' }).settle();
  assert.deepEqual([at.opened, it.at.asked], [['startSession'], []]);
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
    const client = loadClient({ lang: 'zh', services: ['connection', 'uiConversation', 'layout'], answer: async (name, payload) => ({ ok: true, value: name === 'refusal' ? { by: refusals.of(payload, payload.text), retry: true } : name === 'usage' ? NEVER_CALLED : name === 'models' ? MODELS : name === 'image' ? { available: false, models: [] } : {} }) });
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
  // The page that opens has the field there, whatever else it says about the key.
  const there = it.mount('main#modelgo-usage', {});
  await there.settle();
  assert.equal(there.find((n) => n.props.id === 'mgo-key').length, 1);
  const usual = it.mount('main#modelgo-usage', {});
  await usual.settle();
  assert.equal(usual.find((n) => n.props.id === 'mgo-key').length, 0, 'only that once');
  assert.equal((await turn({ code: 'AUTH', status: 401, message: 'someone else says 401' })).view.text(), '');
});

// ------------------------------------------------------- the first screen
test('the field and its button, and later the main button, are high enough to be in view under the host\'s header', { skip: chromePath() ? false : 'no Chrome on this machine' }, async () => {
  const none = await open({ saved: false });
  const wrong = await open({ saved: false });
  await wrong.save('short');
  const ready = await open({ firstChat: { model: { id: 'gpt-6.2-sol', name: 'gpt-6.2-sol' } } });
  const long = await open({ firstChat: { model: { id: 'm1', name: 'A'.repeat(80) } } });
  const [named] = long.page.find((n) => /mgo-first-chat/.test(n.props.className ?? ''));
  assert.equal(named.props['aria-label'], `用 ${'A'.repeat(80)} 开始对话`);
  assert.equal(named.props.title, named.props['aria-label']);
  const longCss = long.sheets.map((sheet) => sheet.textContent).join('\n');
  for (const { width, covered } of await measurePages(chromePath(), { css: longCss, cases: { long: toHtml(long.page.find((n) => n.props.className === 'mgo-page')) }, widths: [420, 690], situation: 'rest' })) assert.deepEqual(covered, [], `a long name at ${width}`);
  const cases = Object.fromEntries(Object.entries({ none, wrong, ready }).map(([name, { page }]) => [name, toHtml(page.find((n) => n.props.className === 'mgo-page'))]));
  const css = none.sheets.map((sheet) => sheet.textContent).join('\n');
  // What the host's plugin page leaves: its own header takes about 390 px of a window 860 px high.
  for (const { name, width, bottoms } of await measureFirstView(chromePath(), { css, cases, widths: [690, 480], selectors: { none: ['#mgo-key', '.mgo-key-form .primary'], wrong: ['#mgo-key', '#mgo-key-said'], ready: ['.mgo-first-chat'] } })) {
    for (const [selector, bottom] of Object.entries(bottoms)) assert.ok(bottom > 0 && bottom <= 440, `${name} at ${width}: ${selector} ends at ${bottom}`);
  }
});
