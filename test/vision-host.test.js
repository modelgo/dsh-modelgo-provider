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
const withPlugin = (vision, run, { llm, extra, offline } = {}) => async () => {
  const gateway = await startMockGateway(MODELS);
  fs.rmSync(path.join(home, 'plugin-data'), { recursive: true, force: true });
  const site = { sites: { modelgo: { baseURL: gateway.origin } } };
  // Another plugin about pictures that does not answer while `on`.
  const away = { on: true, calls: 0 };
  const silent = { listProviders: () => ['x-vision'], listModels: async () => { away.calls += 1; if (away.on) throw new Error('offline'); return []; } };
  const plugin = startPlugin({ extra, key: MOCK_KEY, config: { ...site, ...(vision ? { vision } : {}) }, llm: { listProviders: () => [], listModels: async () => [], ...llm, ...(offline ? silent : {}) } });
  const sent = [];
  const it = { plugin, sent, offline: away, site: site.sites.modelgo, say: (model) => `answer of ${model}`, configure: (next) => plugin.configure({ ...site, ...(next ? { vision: next } : {}) }) };
  const wire = async function* wire(options) {
    sent.push(options);
    const said = await it.say(options.model);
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
    const { inner, eyes } = bound;
    it.eyes = eyes;
    inner.stream = wire;
    inner.resolveModel = async (provider, id) => ({ provider, id, name: id, inputModalities: id === BLIND ? ['text'] : ['text', 'image'], reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } });
    inner.prepareCall = async (provider, id) => ({ model: await inner.resolveModel(provider, id), stream: wire });
    Object.assign(eyes, { stream: inner.stream, resolveModel: inner.resolveModel });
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
  // What is still being written must not land in the next test's folder: this answer waits for it.
  try { await run(it); } finally { await plugin.call('visionSaid', { sessionId: 's' }); await plugin.dispose(); gateway.close(); }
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

/** A conversation as DSH runs it: every message is written to the session, said by an event, before the request that has it. */
const conversation = (it) => {
  const list = [];
  let turn = 0;
  let made = 0;
  const from = (kind, words, ...ids) => ({ ...message(words, ...ids), source: { kind } });
  const talk = {
    list, from,
    write(...messages) {
      for (const one of messages) {
        list.push(one);
        it.plugin.fire('session/event', { id: 's' }, { type: one.role === 'user' ? 'user/message' : one.role === 'tool' ? 'tool/result' : 'assistant/message', surfaceOp: 'append', data: one.role === 'user' ? one : { turn, message: one } });
      }
    },
    start(...messages) { turn += 1; it.plugin.fire('session/event', { id: 's' }, { type: 'turn/start', data: { turn } }); talk.write(...messages); },
    /** A step of the model that used a tool, and what the tool gave. */
    tool(...ids) {
      const [call, result] = [`a${made += 1}`, `t${made}`];
      talk.write({ id: call, role: 'assistant', content: [{ type: 'tool-call', id: call, name: 'read_image', input: {} }] }, { id: result, role: 'tool', content: message('', ...ids).content.slice(1) });
    },
    answer() { talk.write({ id: `a${made += 1}`, role: 'assistant', content: [{ type: 'text', text: 'ok' }] }); },
    ask: (options) => it.ask({ messages: [...list], ...options }),
    /** The pictures looked at so far, and the words that went along with each. */
    seen: () => it.sent.filter((o) => o.model === EYE).map((o) => { const { content } = o.messages.at(-1); return [content.find((b) => b.type === 'image').attachment.attachmentId, /<user-message>\n([\s\S]*)\n<\/user-message>/.exec(JSON.stringify(content).replaceAll('\\n', '\n'))?.[1]]; }),
    told: () => JSON.stringify(it.sent.at(-1).messages),
  };
  return talk;
};

test('a message put in before the first picture of a turn gets to the model: the picture is still of this turn', withPlugin({ enabled: true, perTurn: 2 }, async (it) => {
  const talk = conversation(it);
  talk.start(message('what is wrong in a.png?'));
  await talk.ask();
  talk.tool('a');
  talk.write(message('be quick'));
  await talk.ask();
  assert.deepEqual(talk.seen(), [['a', 'what is wrong in a.png?']]);
  talk.tool('b', 'c');
  await talk.ask();
  assert.deepEqual(talk.seen().map(([id]) => id), ['a', 'b'], 'one turn, one limit');
  talk.answer();
  talk.start(message('thanks'));
  await talk.ask();
  assert.equal(talk.seen().length, 2);
}));

test('a picture put in, the turn stopped, and "go on": DSH sends both in one turn, and the picture is looked at', withPlugin({ enabled: true }, async (it) => {
  const talk = conversation(it);
  talk.start(message('wait for it'));
  await talk.ask();
  talk.tool();
  talk.start(message('change it to look like this', 'new'), message('go on'));
  await talk.ask();
  assert.deepEqual(talk.seen(), [['new', 'change it to look like this']]);
}));

test('two messages with a picture each that wait in line are a turn each', withPlugin({ enabled: true, perTurn: 1 }, async (it) => {
  const talk = conversation(it);
  for (const id of ['one', 'two']) { talk.start(message(id, id)); await talk.ask(); talk.answer(); }
  assert.deepEqual(talk.seen(), [['one', 'one'], ['two', 'two']]);
}));

test('stopped while a picture was looked at: a notice that wakes the conversation later does not pay for it again', { timeout: 20_000 }, withPlugin({ enabled: true }, async (it) => {
  const talk = conversation(it);
  talk.start(message('what is this?', 'p'));
  const stop = new AbortController();
  it.say = (model) => (model === EYE ? new Promise((_, reject) => { stop.signal.addEventListener('abort', () => reject(stop.signal.reason)); setTimeout(() => stop.abort(new Error('stopped')), 20); }) : 'x');
  await talk.ask({ signal: stop.signal }).catch(() => {});
  assert.equal(talk.seen().length, 1);
  it.say = () => 'fine';
  talk.start(talk.from('subagent-settled', 'a sub-agent is done'));
  await talk.ask();
  assert.equal(talk.seen().length, 1);
  assert.match(talk.told(), /nobody has looked at it for you[^\]]*tell the user[^\]]*send it again/);
  talk.tool('read');
  talk.write(message('and?'));
  await talk.ask();
  assert.deepEqual(talk.seen().at(-1), ['read', 'what is this?'], 'what a tool reads in such a turn is new, also with a message put in');
}));

test('"continue" without words, and a notice that a schedule has changed, are not what the user said', withPlugin({ enabled: true }, async (it) => {
  const talk = conversation(it);
  talk.start(message('add up every chart'));
  await talk.ask();
  talk.start({ ...message(''), content: [] });
  talk.tool('chart');
  await talk.ask();
  talk.write(talk.from('schedule', '[SCHEDULE CHANGE]\nA scheduled task involving this session was changed outside this session. This notice is not a delivery of the task and needs no action.'));
  talk.tool('next');
  await talk.ask();
  talk.answer();
  talk.start(talk.from('schedule', '[SCHEDULE REMINDER]\nlook at the dashboard'));
  talk.tool('board');
  await talk.ask();
  assert.deepEqual(talk.seen(), [['chart', 'add up every chart'], ['next', 'add up every chart'], ['board', '[SCHEDULE REMINDER]\nlook at the dashboard']]);
}));

test('a summary in the middle of a turn, or a shortened old result, brings no old picture back and loses no new one', withPlugin({ enabled: true }, async (it) => {
  const talk = conversation(it);
  talk.start(message('before', 'old'));
  talk.answer();
  talk.start(message('look at them'));
  await talk.ask();
  // Put in the place of something old: written now, but not of this turn.
  it.plugin.fire('session/event', { id: 's' }, { type: 'tool/result', surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 }, data: { message: talk.list[0] } });
  talk.tool('first');
  const summary = talk.from('compact-checkpoint', 'summary');
  it.plugin.fire('session/event', { id: 's' }, { type: 'user/message', surfaceOp: { op: 'replace', startSeq: 1, endSeq: 3 }, data: summary });
  const kept = talk.list.slice(-2);
  talk.write(message('quick'));
  await talk.ask({ messages: [summary, talk.list[0], ...kept, talk.list.at(-1)] });
  assert.deepEqual(talk.seen().map(([id]) => id), ['first']);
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

test('the seeing model goes away: what it wrote is still used, a new picture is turned away, off takes the notes out', withPlugin({ enabled: true, model: EYE }, async (it) => {
  const old = message('q', 'p');
  await it.ask({ messages: [old] });
  it.configure({ enabled: true, model: 'no-longer-here' });
  for (const prepared of [true, false]) {
    it.sent.length = 0;
    await it.ask({ messages: [old, message(`go on ${prepared}`)] }, prepared);
    assert.deepEqual(it.sent.map((o) => [o.model, pictures(o)]), [[BLIND, 0]]);
    assert.match(JSON.stringify(it.sent[0].messages), new RegExp(`answer of ${EYE}`));
  }
  // DSH asks these two before it lets a picture in, and `prepareCall` whether to leave those there in the request.
  assert.equal((await it.sees())[BLIND], false);
  assert.equal((await it.plugin.adapter.resolveModel('modelgo', BLIND)).inputModalities.includes('image'), false);
  assert.equal((await it.plugin.adapter.prepareCall('modelgo', BLIND)).model.inputModalities.includes('image'), true);
  it.configure({ enabled: false, model: 'no-longer-here' });
  assert.equal((await it.plugin.adapter.prepareCall('modelgo', BLIND)).model.inputModalities.includes('image'), false);
}));

test('on, off, on: it works again, also after the page was opened in between', withPlugin({ enabled: true }, async (it) => {
  for (let round = 0; round < 2; round += 1) {
    await it.plugin.call('vision');
    await it.plugin.call('vision');
    it.configure({ enabled: false });
    await until(async () => !(await it.sees())[BLIND], 'off');
    it.configure({ enabled: true });
    await until(async () => (await it.sees())[BLIND], `on again, round ${round}`);
  }
  await it.ask({ messages: [message('q', 'p')] });
  assert.deepEqual(it.sent.map((o) => [o.model, pictures(o)]), [[EYE, 1], [BLIND, 0]]);
}));

test('a model the user hid does not look for them unless they chose it', withPlugin({ enabled: true }, async (it) => {
  const hide = (vision) => it.plugin.configure({ sites: { modelgo: { ...it.site, picker: { hidden: [EYE] } } }, vision });
  hide({ enabled: true });
  assert.equal((await it.plugin.call('vision')).value.model, undefined);
  assert.equal((await it.sees())[BLIND], false);
  hide({ enabled: true, model: EYE });
  assert.equal((await it.sees())[BLIND], true);
}));

test('where a picture is kept: the model of the conversation is told, the one that looks is not', withPlugin({ enabled: true }, async (it) => {
  const file = { type: 'text', text: '[File "客户名单.txt" (6 bytes, sha256:2bb80d53): verbatim read-only copy saved at "/Users/someone/客户名单.txt". Read that path with your file tools when its contents are needed.]' };
  const asked = message('compare', 'p');
  asked.content.unshift(file);
  await it.ask({ messages: [asked] });
  const [seeing, answering] = it.sent.map((o) => JSON.stringify(o.messages));
  assert.doesNotMatch(seeing, /客户名单|someone|a\.png|\/files\//);
  assert.match(answering, /客户名单[\s\S]*A read-only copy of it is at \\"\/files\/p\.png\\"/);
  // DSH's own adapter writes the path beside a picture when it is given this.
  assert.equal(it.eyes.config.resolveImageAccess, undefined);
}, { extra: { attachments: { imageHostPath: ({ attachmentId }) => `/files/${attachmentId}.png` }, fs: { processPathFromHostPath: (file) => file } } }));

test('another plugin that cannot say what it has is asked again, and the page says that nothing works yet', withPlugin({ enabled: true }, async (it) => {
  assert.equal((await it.sees())[BLIND], false);
  assert.deepEqual([(await it.plugin.call('vision')).value.unsure, it.offline.calls > 1], [true, true]);
  assert.equal(fs.existsSync(data) && fs.readdirSync(data).some((name) => /^vision-.*\.json$/.test(name)), false);
  it.offline.on = false;
  assert.equal((await it.plugin.call('vision')).value.unsure, undefined);
  assert.equal((await it.sees())[BLIND], true);
}, { offline: true }));

const ten = () => message('private', ...Array.from({ length: 10 }, (_, i) => `p${i}`));
const got = (it, model) => it.sent.filter((o) => o.model === model);
const failedIn = async (it) => (await it.plugin.call('visionSaid', { sessionId: 's' })).value.rows.filter((row) => row.by !== undefined).map(({ read, kept, failed }) => ({ read, kept, failed }));

test('turned off between preparing a call and sending it: neither the picture nor the words reach the seeing model, and the other one answers without the picture', withPlugin({ enabled: true }, async (it) => {
  it.plugin.fire('session/event', { id: 's' }, { type: 'turn/start', data: { turn: 1 } });
  const { stream } = await it.plugin.adapter.prepareCall('modelgo', BLIND);
  it.configure({ enabled: false });
  const chunks = [];
  for await (const chunk of await stream({ provider: 'modelgo', model: BLIND, sessionId: 's', messages: [message('NEW PRIVATE', 'p')] })) chunks.push(chunk);
  assert.equal(chunks[0].text, `answer of ${BLIND}`);
  assert.deepEqual(it.sent.map((o) => [o.model, pictures(o)]), [[BLIND, 0]]);
  assert.match(JSON.stringify(it.sent[0].messages), /turned picture reading off before it was sent/);
  assert.deepEqual(await failedIn(it), [{ read: 0, kept: 0, failed: { off: 1 } }]);
  // The older way into the adapter: DSH had let the picture in while reading was on.
  it.sent.length = 0;
  await it.ask({ messages: [message('again', 'q')] }, false);
  assert.deepEqual(it.sent.map((o) => [o.model, pictures(o)]), [[BLIND, 0]]);
  assert.match(JSON.stringify(it.sent[0].messages), /turned picture reading off before it was sent/);
}));

test('another seeing model chosen between preparing a call and sending it: the one before gets nothing, the one chosen now reads', withPlugin({ enabled: true, model: EYE }, async (it) => {
  const { stream } = await it.plugin.adapter.prepareCall('modelgo', BLIND);
  it.configure({ enabled: true, model: SEES });
  for await (const chunk of await stream({ provider: 'modelgo', model: BLIND, sessionId: 's', messages: [message('q', 'p')] })) assert.ok(chunk);
  assert.deepEqual(it.sent.map((o) => [o.model, pictures(o)]), [[SEES, 1], [BLIND, 0]]);
}));

for (const [what, next, why] of [['turned off', { enabled: false }, 'off'], ['another seeing model chosen', { enabled: true, model: SEES }, 'moved']]) {
  test(`${what} with four of ten pictures on their way: no other one is sent, those four are used and counted, and none is given up for good`, withPlugin({ enabled: true, model: EYE }, async (it) => {
    it.plugin.fire('session/event', { id: 's' }, { type: 'turn/start', data: { turn: 1 } });
    let go;
    const hold = new Promise((done) => { go = done; });
    it.say = async (model) => { if (model === EYE) await hold; return `answer of ${model}`; };
    const asked = ten();
    const run = it.ask({ messages: [asked] });
    await until(() => got(it, EYE).length === 4, 'four on their way');
    it.configure(next);
    go();
    const chunks = await run;
    assert.equal(chunks[0].text, `answer of ${BLIND}`, 'the answer comes all the same');
    assert.deepEqual([got(it, EYE).length, got(it, SEES).length, pictures(it.sent.at(-1))], [4, 0, 0]);
    assert.equal(JSON.stringify(it.sent.at(-1).messages).split('looked at it for you').length - 1, 4);
    assert.deepEqual(await failedIn(it), [{ read: 4, kept: 0, failed: { [why]: 6 } }]);
    await until(() => usage().filter((row) => row.m === EYE && row.i === 100).length === 4, 'the four records');
    // Still the same turn and on again with the first model: only the six are read, and nothing says that they failed.
    it.configure({ enabled: true, model: EYE });
    await it.ask({ messages: [asked] });
    assert.equal(got(it, EYE).length, 10);
    assert.doesNotMatch(JSON.stringify(it.sent.at(-1).messages), /not read/);
  }));
}

test('turned off while the seeing model is looked up, or while its request is being written: it does not leave, and is no call', withPlugin({ enabled: true, model: EYE }, async (it) => {
  const { adapter } = it.plugin;
  const before = adapter.bind;
  let step;
  const left = [];
  const begun = [];
  // The wire as the SDK uses it: the request is written, shown to the plugin, and goes out.
  const wire = { async *stream(model, _context, options) {
    let end = { kind: 'stop' };
    try { if (step === 'written') it.configure({ enabled: false }); await options.onPayload({ model: model.id }, model); left.push(model.id); yield { type: 'text-delta', text: 'notes' }; } catch (error) { end = { kind: 'error', failure: { code: 'PI_AI_ERROR', message: error.message } }; }
    yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } };
    yield { type: 'finish', reason: end };
  } };
  wire.streamSimple = wire.stream;
  globalThis.mockWireApis = { completions: wire, responses: wire, messages: wire };
  try {
    adapter.bound.clear();
    adapter.bind = async (...args) => {
      const bound = await before(...args);
      const { eyes } = bound;
      const look = eyes.resolveModel;
      const { piProvider } = eyes.config.profiles().get('modelgo');
      Object.assign(eyes, {
        resolveModel: async (...asked) => { const info = await look(...asked); if (step === 'looked up') it.configure({ enabled: false }); return info; },
        stream: async function* stream(options) { begun.push(step); const model = piProvider.models.find((one) => one.id === options.model); yield* piProvider.api[model.api].stream(model, options, {}); },
      });
      return bound;
    };
    for (step of ['looked up', 'written', 'left alone']) {
      it.configure({ enabled: true, model: EYE });
      const had = usage().length;
      await it.ask({ messages: [message(step, step)] });
      assert.equal(pictures(it.sent.at(-1)), 0, step);
      if (step === 'left alone') break;
      assert.deepEqual(left, [], step);
      assert.match(JSON.stringify(it.sent.at(-1).messages), /turned picture reading off before it was sent/, step);
      await until(() => usage().length === had + 1, 'the answer to be recorded');
      assert.equal(usage().some((row) => row.m === EYE), false, `${step}: what never left is no call`);
    }
    assert.deepEqual(left, [EYE], 'left on, it goes');
    assert.deepEqual(begun, ['written', 'left alone'], 'turned off before the call, it is not even begun');
  } finally { delete globalThis.mockWireApis; }
}));

const other = { listProviders: () => [{ id: 'modelgo' }, { id: 'x', name: 'ModelGo (with vision)' }], listModels: async (id) => (id === 'x' ? [{ id: BLIND, inputModalities: ['text', 'image'] }] : []) };
test('another plugin that already does this is left alone until the user chooses', withPlugin({ enabled: true }, async (it) => {
  assert.equal((await it.sees())[BLIND], false);
  assert.equal((await it.plugin.call('vision')).value.rival, true);
  it.configure({ enabled: true, instead: true });
  assert.equal((await it.sees())[BLIND], true);
}, { llm: other }));
