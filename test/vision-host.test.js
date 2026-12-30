/** Pictures for models that cannot see, through the plugin itself: what it announces, sends and records (index.js, lib/adapter.js, lib/panel.js). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CATALOG, MOCK_KEY, startMockGateway } from '../scripts/mock-gateway.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-vision-host-'));
process.env.DSH_HOME = home;
delete process.env.MODELGO_API_KEY;
const { startPlugin } = await import('./support/host.js');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const data = path.join(home, 'plugin-data', 'dsh-modelgo-provider');
const usage = () => { try { return fs.readFileSync(path.join(data, 'usage-modelgo.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)); } catch { return []; } };
const until = async (check, what) => { for (const end = Date.now() + 5000; ;) { const value = await check(); if (value) return value; if (Date.now() > end) throw new Error(`waited in vain for ${what}`); await new Promise((done) => { setTimeout(done, 5); }); } };

const [BLIND, EYE, SEES] = ['deepseek-v4-pro', 'glm-5.3-flash', 'gpt-5'];
const text = { input_modalities: ['text'] };
const MODELS = { models: [BLIND, EYE, SEES], listing: { [BLIND]: text }, catalog: [{ ...CATALOG[0], id: 'blind', model_id: BLIND, ...text }, ...CATALOG] };

/** The plugin on a mock gateway, with a wire that answers from `say(model)`: text, or `{ code }` for a failure. */
const withPlugin = (vision, run, { llm } = {}) => async () => {
  const gateway = await startMockGateway(MODELS);
  fs.rmSync(path.join(home, 'plugin-data'), { recursive: true, force: true });
  const site = { sites: { modelgo: { baseURL: gateway.origin } } };
  const plugin = startPlugin({ key: MOCK_KEY, config: { ...site, ...(vision ? { vision } : {}) }, llm: { listProviders: () => [], listModels: async () => [], ...llm } });
  const sent = [];
  const it = { plugin, sent, say: (model) => `answer of ${model}`, configure: (next) => plugin.configure({ ...site, ...(next ? { vision: next } : {}) }) };
  const wire = async function* wire(options) {
    sent.push(options);
    const said = it.say(options.model);
    if (said.code) { yield { type: 'finish', reason: { kind: 'error', failure: { code: said.code, status: said.status, message: 'no' } } }; return; }
    yield { type: 'text-delta', text: said };
    yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  };
  // The inner adapter is built anew whenever something it stands on changes, such as prices that come in late: each one gets the wire.
  const { adapter } = plugin;
  const bind = adapter.bind.bind(adapter);
  adapter.bind = async (...args) => {
    const bound = await bind(...args);
    const { inner } = bound;
    inner.stream = wire;
    inner.resolveModel = async (provider, id) => ({ provider, id, name: id, inputModalities: id === BLIND ? ['text'] : ['text', 'image'], reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } });
    inner.prepareCall = async (provider, id) => ({ model: await inner.resolveModel(provider, id), stream: wire });
    return bound;
  };
  it.ask = async (options, prepared = true) => {
    const all = { provider: 'modelgo', model: BLIND, sessionId: 's', ...options };
    const chunks = [];
    const stream = prepared ? (await plugin.adapter.prepareCall('modelgo', all.model)).stream(all) : plugin.adapter.stream(all);
    for await (const chunk of await stream) chunks.push(chunk);
    return chunks;
  };
  it.sees = async () => Object.fromEntries((await plugin.adapter.listModels('modelgo')).map((m) => [m.id, m.inputModalities.includes('image')]));
  // The page has been opened: every plugin has loaded.
  if (vision?.enabled) await plugin.call('vision');
  try { await run(it); } finally { await plugin.dispose(); gateway.close(); }
};
let n = 0;
const message = (words, ...ids) => ({ id: `m${n += 1}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: words }, ...ids.map((attachmentId) => ({ type: 'image', attachment: { attachmentId, name: 'a.png', width: 10, height: 10 } }))] });
const pictures = (options) => JSON.stringify(options.messages).split('"type":"image"').length - 1;

test('off, which is how it comes: nothing is announced, sent or written differently', withPlugin(undefined, async (it) => {
  assert.deepEqual(await it.sees(), { [BLIND]: false, [EYE]: true, [SEES]: true });
  const { value } = await it.plugin.call('vision');
  assert.equal(value.enabled, false);
  const options = { messages: [message('q', 'p')] };
  await it.ask(options);
  assert.equal(it.sent.length, 1);
  assert.equal(it.sent[0].messages, options.messages, 'the very same messages');
  assert.deepEqual(fs.readdirSync(data).filter((name) => name.startsWith('vision')), []);
}));

test('on: only the model that cannot see is announced with pictures, off takes it back at once', withPlugin({ enabled: true }, async (it) => {
  assert.deepEqual(await it.sees(), { [BLIND]: true, [EYE]: true, [SEES]: true });
  assert.ok((await it.plugin.adapter.resolveModel('modelgo', BLIND)).inputModalities.includes('image'), 'read_image asks this one');
  it.plugin.emitted.length = 0;
  it.configure({ enabled: false });
  assert.deepEqual(await it.sees(), { [BLIND]: false, [EYE]: true, [SEES]: true });
  assert.ok(await until(() => it.plugin.emitted.some(([event]) => event === 'llm/models-updated'), 'DSH to be told'));
}));

test('both ways into the adapter: the picture goes to the seeing model, its words to the other, each call recorded under its own name', withPlugin({ enabled: true }, async (it) => {
  for (const prepared of [true, false]) {
    it.sent.length = 0;
    const chunks = await it.ask({ messages: [message(`question ${prepared}`, 'p')], reasoningEffort: 'high' }, prepared);
    assert.equal(chunks[0].text, `answer of ${BLIND}`, 'only the answer reaches the conversation');
    assert.deepEqual(it.sent.map((options) => [options.model, pictures(options)]), [[EYE, 1], [BLIND, 0]]);
    assert.equal(it.sent[0].reasoningEffort, 'off', 'the seeing model thinks as little as it can');
    assert.equal(it.sent[0].maxTokens, 6000);
    assert.match(JSON.stringify(it.sent[1].messages), new RegExp(`answer of ${EYE}`));
    assert.equal(it.sent[1].reasoningEffort, 'high');
  }
  const rows = await until(() => { const all = usage(); return all.length >= 4 && all; }, 'four calls');
  assert.deepEqual(rows.map((row) => [row.m, row.p]).sort(), [[BLIND, undefined], [BLIND, undefined], [EYE, 'modelgo-vision'], [EYE, 'modelgo-vision']]);
}));

test('a model that sees gets its pictures itself, untouched', withPlugin({ enabled: true }, async (it) => {
  const options = { model: SEES, messages: [message('q', 'p')] };
  await it.ask(options);
  assert.deepEqual(it.sent.map((o) => o.model), [SEES]);
  assert.equal(it.sent[0].messages, options.messages);
}));

test('a title or a summary DSH asks for does not pay for a picture', withPlugin({ enabled: true }, async (it) => {
  await it.ask({ messages: [message('q', 'p')], purpose: 'session-title' });
  assert.deepEqual(it.sent.map((o) => [o.model, pictures(o)]), [[BLIND, 0]]);
}));

test('when the seeing model fails the turn still ends with an answer, the reason is kept for the page, and nothing is asked twice', withPlugin({ enabled: true }, async (it) => {
  it.plugin.fire('session/event', { id: 's' }, { type: 'turn/start', data: { turn: 4 } });
  it.say = (model) => (model === EYE ? { code: 'QUOTA', status: 402 } : 'sorry');
  const chunks = await it.ask({ messages: [message('q', 'p')] });
  assert.deepEqual([chunks[0].text, chunks.at(-1).reason.kind], ['sorry', 'stop']);
  assert.equal(it.sent.filter((o) => o.model === EYE).length, 1);
  assert.match(JSON.stringify(it.sent.at(-1).messages), /top up or raise the limit/);
  const { value } = await it.plugin.call('visionSaid', { sessionId: 's' });
  assert.deepEqual(value.rows.filter((row) => row.by).map(({ u, by, failed, read }) => ({ u, by, failed, read })), [{ u: 4, by: EYE, failed: { funds: 1 }, read: 0 }]);
}));

test('the page: the models on both sides, what is kept, a choice that holds, and what it refuses', withPlugin({ enabled: true }, async (it) => {
  await it.ask({ messages: [message('q', 'p')] });
  const { value } = await it.plugin.call('vision');
  assert.deepEqual({ model: value.model, models: value.models, blind: value.blind, kept: value.kept, rival: value.rival, perTurn: value.perTurn }, { model: EYE, models: [EYE, SEES], blind: [BLIND], kept: 1, rival: false, perTurn: 10 });
  assert.equal((await it.plugin.call('setVision', { enabled: true, model: SEES })).ok, true);
  assert.deepEqual(it.plugin.writes.at(-1).ops.map(({ path: at, value: v }) => [at.at(-1), v]), [['enabled', true], ['model', SEES]]);
  await it.plugin.call('setVision', { enabled: false });
  assert.deepEqual(it.plugin.writes.at(-1).ops.map(({ path: at, value: v }) => [at.at(-1), v]), [['enabled', false], ['instead', false]]);
  const writes = it.plugin.writes.length;
  for (const payload of [{}, { enabled: 'yes' }, { model: BLIND }, { model: 'gone' }, { instead: 1 }]) assert.equal((await it.plugin.call('setVision', payload)).ok, false, JSON.stringify(payload));
  assert.equal(it.plugin.writes.length, writes);
  assert.equal((await it.plugin.call('visionSaid', {})).ok, false);
  assert.deepEqual((await it.plugin.call('visionClear')).value, { cleared: true });
  assert.equal((await it.plugin.call('vision')).value.kept, 0);
}));

test('a chosen model that is gone: pictures are turned away again, and the page says so', withPlugin({ enabled: true, model: 'no-longer-here' }, async (it) => {
  assert.equal((await it.sees())[BLIND], false);
  const { value } = await it.plugin.call('vision');
  assert.deepEqual([value.gone, value.model], [true, 'no-longer-here']);
}));

const other = { listProviders: () => [{ id: 'modelgo' }, { id: 'x', name: 'ModelGo (with vision)' }], listModels: async (id) => (id === 'x' ? [{ id: BLIND, inputModalities: ['text', 'image'] }] : []) };
test('another plugin that already does this is left alone until the user chooses', withPlugin({ enabled: true }, async (it) => {
  assert.equal((await it.sees())[BLIND], false);
  assert.equal((await it.plugin.call('vision')).value.rival, true);
  it.configure({ enabled: true, instead: true });
  assert.equal((await it.sees())[BLIND], true);
}, { llm: other }));
