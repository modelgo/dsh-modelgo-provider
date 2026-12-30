/**
 * One question to several models (lib/answer-compare.js, lib/answer-session.js): the runs by themselves, then through the plugin
 * against the local mock gateway for models and prices. No request leaves this computer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MOCK_KEY, startMockGateway } from '../scripts/mock-gateway.mjs';
import { AnswerRuns, CAPS, DEFAULT_CAP, KEPT, MAX_QUESTION, preselect, PURPOSE, quoteOf, reasonOf, roughTokens, sumQuotes } from '../lib/answer-compare.js';
import { continueWith, seedOf, titleOf } from '../lib/answer-session.js';
import { Fold, brief } from '../lib/insight-fold.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-answers-'));
process.env.DSH_HOME = home;
delete process.env.MODELGO_API_KEY;
const { startPlugin } = await import('./support/host.js');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const id = (n) => n.toString(16).padStart(16, '0');
const until = async (check, what) => {
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise((done) => setTimeout(done, 5))) { const value = await check(); if (value) return value; }
  throw new Error(`timed out: ${what}`);
};
const usage = (more = {}) => ({ inputTokens: 12, outputTokens: 40, ...more });
const RATES = { a: { currency: 'USD', input: 1, output: 10 }, b: { currency: 'USD', input: 2, output: 20 }, c: { currency: 'USD', input: 0.1, output: 0.4 }, yen: { currency: 'JPY', input: 1, output: 1 } };

/** Runs whose models answer as the test says: `answers[model]` is an async generator function of `{ signal, question, cap }`. */
const make = (answers = {}, over = {}) => {
  const dir = over.dir ?? fs.mkdtempSync(path.join(home, 'runs-'));
  const asked = [];
  const recorded = [];
  const errors = [];
  const runs = new AnswerRuns({
    ask: (request) => { asked.push(request); return answers[request.model]?.(request) ?? (async function* plain() { yield { type: 'text-delta', text: `from ${request.model}` }; yield { type: 'usage', usage: usage() }; yield { type: 'finish', reason: { kind: 'stop' } }; })(); },
    rates: (model) => RATES[model], models: async () => ['a', 'b', 'c', 'yen', 'unpriced'],
    record: (row) => { recorded.push(row); return { cost: (row.usage.inputTokens * RATES[row.model].input + row.usage.outputTokens * RATES[row.model].output) / 1e6, currency: 'USD' }; },
    dir, onError: (error) => errors.push(error), ...over,
  });
  const expect = (models, question, cap) => sumQuotes(models.map((model) => RATES[model] && quoteOf(RATES[model], question, cap)));
  const start = ({ n = 1, question = 'Why is the sky blue?', models = ['a', 'b'], cap = DEFAULT_CAP, ...more } = {}) => runs.start({ id: id(n), question, models, cap, expect: expect(models, question, cap), ...more });
  const ended = () => until(() => !runs.running() && runs.view(), 'the run to end');
  return { runs, asked, recorded, errors, dir, start, ended };
};
/** Waits until it is stopped. */
const hang = (first = []) => async function* wait({ signal }) {
  yield* first;
  await new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'ABORTED' })), { once: true }));
};
const failing = (failure) => async function* fail() { yield { type: 'finish', reason: { kind: 'error', failure } }; };

test('a quote runs from a short answer to the whole cap, and a sum needs one currency', () => {
  assert.equal(roughTokens('abcd efgh'), 3);
  assert.equal(roughTokens('天空为什么是蓝的'), 8);
  assert.deepEqual(quoteOf(RATES.a, 'abcd', 2000), { currency: 'USD', low: (1 + 3000) / 1e6, high: (51.5 + 20000) / 1e6 });
  assert.equal(sumQuotes([]), undefined);
  assert.equal(sumQuotes([quoteOf(RATES.a, 'x', 2000), undefined]), undefined);
  assert.equal(sumQuotes([quoteOf(RATES.a, 'x', 2000), quoteOf(RATES.yen, 'x', 2000)]), undefined);
});

test('every model gets the question once, and each answer has its times, length and cost', async () => {
  const it = make({ a: async function* a() { yield { type: 'reasoning-delta', text: 'let me think' }; yield { type: 'text-delta', text: 'Because ' }; yield { type: 'text-delta', text: 'of scattering.' }; yield { type: 'usage', usage: usage({ reasoningTokens: 7 }) }; yield { type: 'finish', reason: { kind: 'max-tokens' } }; } });
  const first = await it.start({ question: '  Why?  ' , expect: sumQuotes([quoteOf(RATES.a, 'Why?', 4000), quoteOf(RATES.b, 'Why?', 4000)]) });
  assert.equal(first.running, true);
  const { entries, question } = await it.ended();
  assert.equal(question, 'Why?');
  assert.deepEqual(it.asked.map(({ model, question: text, cap }) => [model, text, cap]), [['a', 'Why?', 4000], ['b', 'Why?', 4000]]);
  assert.equal(entries[0].text, 'Because of scattering.');
  assert.equal(entries[0].cut, true);
  assert.equal(entries[0].thinking, 7);
  assert.equal(entries[0].output, 40);
  assert.ok(!('about' in entries[0] && entries[0].about) && entries[0].free === false);
  assert.ok(Number.isFinite(entries[0].firstMs) && Number.isFinite(entries[0].ms));
  assert.equal(entries[1].cost.cost, (12 * 2 + 40 * 20) / 1e6);
  assert.equal(it.recorded.length, 2);
  assert.ok(!JSON.stringify(fs.readFileSync(path.join(it.dir, it.runs.names()[0]), 'utf8')).includes('let me think'), 'thinking is not kept');
});

test('what the page may not ask for is refused before anything is sent', async () => {
  const it = make();
  for (const [bad, code] of [
    [{ id: 'x' }, 'BAD_REQUEST'], [{ question: '   ' }, 'BAD_REQUEST'], [{ question: 'x'.repeat(MAX_QUESTION + 1) }, 'BAD_REQUEST'], [{ question: 5 }, 'BAD_REQUEST'],
    [{ cap: 100000 }, 'BAD_REQUEST'], [{ cap: '4000' }, 'BAD_REQUEST'], [{ models: ['a'] }, 'BAD_REQUEST'], [{ models: ['a', 'a'] }, 'BAD_REQUEST'], [{ models: ['a', 'b', 'c', 'yen'] }, 'BAD_REQUEST'], [{ models: 'ab' }, 'BAD_REQUEST'],
    [{ models: ['a', 'gone'] }, 'MODEL_GONE'], [{ models: ['a', 'unpriced'] }, 'NO_PRICE'], [{ models: ['a', 'yen'] }, 'NO_PRICE'],
    [{ expect: { currency: 'USD', low: 0, high: 0.001 } }, 'PRICE_CHANGED'], [{ expect: undefined }, 'PRICE_CHANGED'],
  ]) {
    const request = { id: id(1), question: 'Why?', models: ['a', 'b'], cap: 4000, expect: sumQuotes([quoteOf(RATES.a, 'Why?', 4000), quoteOf(RATES.b, 'Why?', 4000)]), ...bad };
    await assert.rejects(it.runs.start(request), { code }, JSON.stringify(bad).slice(0, 80));
  }
  assert.equal(it.asked.length, 0);
  assert.equal(it.recorded.length, 0);
  assert.deepEqual(CAPS, [2000, 4000, 8000]);
});

test('the same click twice is one run, and a second comparison waits for the first', async () => {
  const it = make({ a: hang(), b: hang() });
  const [one, two] = await Promise.all([it.start(), it.start()]);
  assert.equal(one.id, two.id);
  await it.start();
  assert.equal(it.asked.length, 2);
  await assert.rejects(it.start({ n: 2 }), { code: 'BUSY' });
  assert.throws(() => it.runs.clear(), { code: 'BUSY' });
  it.runs.stop(id(1));
});

test('one that fails leaves the others alone, is not sent again, and shows no words of the error', async () => {
  const it = make({ a: failing({ message: 'upstream secret-host exploded', code: 'SERVER', status: 500 }), c: () => { throw Object.assign(new Error('401 no'), { code: 'AUTH' }); } });
  await it.start({ models: ['a', 'b', 'c'] });
  const run = await it.ended();
  assert.deepEqual(run.entries.map((entry) => [entry.state, entry.reason]), [['failed', 'failed'], ['done', undefined], ['failed', 'key']]);
  assert.equal(it.asked.length, 3);
  assert.ok(!JSON.stringify(run).includes('secret-host'));
  // A server error may have been charged; a refused key was not.
  assert.equal(run.entries[0].about, true);
  assert.ok(run.entries[0].cost.cost > 0);
  assert.equal(run.entries[2].free, true);
  assert.deepEqual(it.recorded.map((row) => row.timing.outcome).sort(), ['error', 'error', undefined].sort());
});

test('why an answer failed, and whether it may have been charged', () => {
  for (const [failure, reason, charged] of [
    [{ code: 'AUTH', message: '401 bad key' }, 'key', false], [{ code: 'AUTH', status: 403, message: 'no' }, 'forbidden', false], [{ code: 'MISSING_CREDENTIAL' }, 'key', false],
    [{ code: 'UNKNOWN_MODEL' }, 'gone', false], [{ code: 'QUOTA', message: '402' }, 'funds', false], [{ code: 'RATE_LIMIT', message: '429' }, 'busy', false], [{ code: 'INVALID_REQUEST', message: '400 x' }, 'params', false],
    [{ code: 'SERVER', message: '502 x' }, 'failed', true], [{ code: 'TIMEOUT', message: 'slow' }, 'lost', true], [{ code: 'TRANSPORT', message: 'reset' }, 'lost', true], [undefined, 'lost', true],
  ]) assert.deepEqual(reasonOf(failure), { reason, charged }, JSON.stringify(failure));
});

test('zeros reported with a failure are not a price: refused is free, cut off is an estimate', async () => {
  const zeros = { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } };
  const it = make({
    a: async function* a() { yield zeros; yield* failing({ code: 'QUOTA', status: 402, message: 'no' })(); },
    b: async function* b() { yield { type: 'text-delta', text: 'half of a long answer' }; yield { type: 'usage', usage: { inputTokens: 900, outputTokens: 1 } }; yield* failing({ code: 'TRANSPORT', message: 'reset' })(); },
    c: async function* c() { yield zeros; yield* failing({ code: 'SERVER', status: 500, message: 'x' })(); },
  });
  await it.start({ models: ['a', 'b', 'c'] });
  const { entries: [a, b, c] } = await it.ended();
  assert.deepEqual([a.free, a.about, a.reason], [true, false, 'funds']);
  assert.deepEqual([b.free, b.about, b.output], [false, true, roughTokens('half of a long answer')]);
  assert.equal(it.recorded.find((row) => row.model === 'b').usage.inputTokens, 900, 'what was counted of the input stands');
  assert.deepEqual([c.free, c.about], [false, true]);
  assert.ok(c.cost.cost > 0);
});

test('one can be stopped and the rest go on; what it wrote is counted as an estimate, never as nothing', async () => {
  const it = make({ a: hang([{ type: 'text-delta', text: 'half an answer' }]), b: hang() });
  await it.start();
  await until(() => it.runs.view().entries[0].text, 'the first words');
  it.runs.stop(id(2), 'a');
  assert.equal(it.runs.view().entries[0].state, 'running', 'another run is not meant');
  it.runs.stop(id(1), 'a');
  let [a, b] = it.runs.view().entries;
  assert.equal(a.state, 'stopped');
  assert.equal(a.about, true);
  assert.ok(a.cost.cost > 0);
  assert.equal(a.output, roughTokens('half an answer'));
  assert.equal(it.asked[0].signal.aborted, true);
  assert.equal(it.asked[1].signal.aborted, false);
  assert.equal(b.state, 'running');
  it.runs.stop(id(1));
  [a, b] = it.runs.view().entries;
  assert.equal(b.state, 'stopped');
  assert.ok(b.cost.cost > 0, 'even with nothing received the question was sent');
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(it.recorded.length, 2, 'the end of the aborted request is not counted again');
});

test('when the plugin is unloaded what is under way ends, counted and written down, and nothing new starts', async () => {
  const it = make({ a: hang([{ type: 'text-delta', text: 'half' }]), b: hang() });
  await it.start();
  await until(() => it.runs.view().entries[0].text, 'the first words');
  it.runs.close();
  assert.equal(it.recorded.length, 2);
  const later = make({}, { dir: it.dir });
  const [run] = later.runs.history();
  assert.deepEqual(run.entries.map((entry) => entry.state), ['interrupted', 'interrupted']);
  assert.equal(run.entries[0].text, 'half');
  await assert.rejects(it.start({ n: 2 }), { code: 'BUSY' });
});

test('the page gets only the text it does not have yet', async () => {
  const it = make({ a: hang([{ type: 'text-delta', text: 'abcdef' }]), b: hang() });
  await it.start();
  await until(() => it.runs.view().entries[0].text, 'the first words');
  const view = it.runs.view({ id: id(1), seen: [4, 0] });
  assert.deepEqual([view.entries[0].from, view.entries[0].text], [4, 'ef']);
  for (const seen of [[99, 0], [-1, 0], ['4', 0], undefined]) assert.equal(it.runs.view({ id: id(1), seen }).entries[0].text, 'abcdef');
  assert.equal(it.runs.view({ id: id(9), seen: [4, 0] }).entries[0].text, 'abcdef', 'of another run');
  it.runs.stop(id(1));
});

test('the last twenty are kept, for this user alone, and can be deleted; what else is in the folder stays', async () => {
  let time = 1_700_000_000_000;
  const it = make({}, { now: () => time });
  for (let n = 1; n <= KEPT + 3; n += 1) { time += 1000; await it.start({ n, question: `question ${n}` }); await it.ended(); }
  assert.equal(it.runs.names().length, KEPT);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(it.dir, it.runs.names()[0])).mode & 0o777, 0o600);
  }
  fs.writeFileSync(path.join(it.dir, 'mine.txt'), 'keep');
  fs.writeFileSync(path.join(it.dir, `1700000000000-${id(99)}.json`), '{ broken');
  const history = it.runs.history();
  assert.equal(history.length, KEPT - 1, 'the one on screen is not listed twice, a broken file is passed over');
  assert.equal(history[0].question, `question ${KEPT + 2}`);
  assert.equal(it.runs.find(history[0].id).question, history[0].question);
  assert.equal(it.runs.find('../../etc/passwd'), undefined);
  it.runs.clear();
  assert.deepEqual(fs.readdirSync(it.dir), ['mine.txt']);
  assert.equal(it.runs.view(), undefined);
});

test('one left running by a DSH that was killed shows as cut short, one of a DSH still alive as going on there', () => {
  const it = make();
  const file = (n, pid, startedAt = Date.now()) => fs.writeFileSync(path.join(it.dir, `${startedAt}-${id(n)}.json`), JSON.stringify({ id: id(n), question: 'q', cap: 4000, startedAt, total: {}, pid, entries: [{ model: 'a', state: 'running', text: '', thinking: 0, quote: { currency: 'USD', low: 1, high: 2 } }] }));
  file(1, 2 ** 30);
  assert.deepEqual([it.runs.history()[0].entries[0].state, it.runs.history()[0].entries[0].about], ['interrupted', true]);
  it.runs.clear();
  file(2, process.ppid);
  assert.equal(it.runs.history()[0].entries[0].elsewhere, true);
});

test('an answer goes on when it cannot be written to disk, and the page is told', async () => {
  const blocked = path.join(home, 'a-file');
  fs.writeFileSync(blocked, '');
  const it = make({}, { dir: path.join(blocked, 'answers') });
  await it.start();
  const run = await it.ended();
  assert.equal(run.unsaved, true);
  assert.equal(run.entries[0].text, 'from a');
  assert.ok(it.errors.length);
});

test('the first choice always has a model a small balance pays for', () => {
  const models = [{ id: 'dear', high: 0.4 }, { id: 'mid', high: 0.1 }, { id: 'fair', high: 0.05 }, { id: 'cheap', high: 0.002 }, { id: 'tiny', high: 0.0005 }];
  assert.deepEqual(preselect({ models, everyday: ['dear', 'mid', 'fair', 'cheap'] }), ['dear', 'mid', 'cheap']);
  assert.deepEqual(preselect({ models, everyday: ['dear', 'mid', 'fair'], balance: 0.001 }), ['dear', 'mid', 'tiny']);
  assert.deepEqual(preselect({ models, everyday: ['dear'] }), ['dear', 'tiny', 'cheap']);
  assert.deepEqual(preselect({ models, everyday: ['gone', 'gone'] }).length, 3);
  assert.deepEqual(preselect({ models: [], everyday: [] , balance: 1 }), []);
  assert.deepEqual(preselect({ models: models.slice(0, 1), everyday: ['dear'], balance: 0.1 }), ['dear']);
});

// ------------------------------------------------------------------ a new conversation with one answer
const TURN = { question: 'Why?', answer: 'Because.', provider: 'modelgo', model: 'a', askedAt: 1000, answeredAt: 2000 };

test('the new conversation holds one finished turn, with a title so that DSH asks no model for one', () => {
  const events = seedOf(TURN);
  assert.deepEqual(events.map((event) => event.type), ['turn/start', 'step/start', 'system/message', 'user/message', 'assistant/message', 'step/end', 'turn/end', 'session/title']);
  assert.deepEqual(events.map((event) => event.seq), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(events[3].data.content[0].text, 'Why?');
  assert.deepEqual(events[4].data.message.source, { kind: 'model', provider: 'modelgo', model: 'a' });
  assert.equal(titleOf(' a \n b '), 'a b');
  assert.ok(Buffer.byteLength(titleOf('天'.repeat(200))) <= 80);
});

test('Insight reads such a conversation: one turn, and no call or tokens made up for the answer written elsewhere', () => {
  const at = Date.UTC(2026, 11, 30, 4);
  const fold = new Fold({ now: at + 60_000 });
  fold.take({ type: 'session', version: 4, id: 'session-x', createdAt: at, cwd: '/tmp/x', isSeeded: false });
  for (const event of seedOf({ ...TURN, askedAt: at, answeredAt: at + 2000 })) fold.take(event);
  const { busy, calls, days } = brief(fold);
  assert.deepEqual([busy, calls, Object.values(days).map((day) => day.turns)], [false, [], [1]]);
});

test('each generation of DSH gets it through its own calls, in the workspace last looked at, and one without them is not guessed at', async () => {
  const attached = [];
  const workspace = (name, sessionIds) => ({ path: `/w/${name}`, sessionIds, attachSession: async (session) => attached.push([name, session]) });
  const workspaceRegistry = { list: () => [workspace('one', []), workspace('two', ['near'])] };
  const made = [];
  const handle = { dispose: async () => made.push('dispose') };
  const old = { workspaceRegistry, agents: { create: async (options) => { made.push(options); return handle; } } };
  const first = await continueWith({ service: (name) => old[name] }, { ...TURN, near: 'near' });
  assert.match(first, /^session-/);
  assert.equal(made[0].meta.cwd, '/w/two');
  assert.deepEqual(made[0].agentOptions, { provider: 'modelgo', model: 'a' });
  assert.equal(made[0].seed.length, 8);
  assert.deepEqual(attached, [['two', first]]);
  made.length = 0;
  // 0.4 keeps the folder in the workspace's environment.
  const registry = { list: () => workspaceRegistry.list().map(({ path: at, ...one }) => ({ ...one, defaultEnvironmentId: `env ${at}` })), environments: { mainDirectory: (id) => id.slice(4) } };
  const now = { workspaceRegistry: registry, sessionData: { create: async (header, options) => { made.push(header, options); return { data: true }; } }, agents: { create: () => assert.fail('the old call'), createFromData: async (data, options) => { made.push(data, options); return handle; } } };
  const second = await continueWith({ service: (name) => now[name] }, TURN);
  assert.equal(made[0].id, second);
  assert.equal(made[0].cwd, '/w/one');
  assert.deepEqual(made[3], { mode: 'create' });
  for (const services of [{}, { workspaceRegistry }, { workspaceRegistry: { list: () => [] }, agents: old.agents }, { workspaceRegistry, agents: {} }]) assert.equal(await continueWith({ service: (name) => services[name] }, TURN), undefined);
});

// ------------------------------------------------------------------ through the plugin
const data = path.join(home, 'plugin-data', 'dsh-modelgo-provider');
const usageRows = () => { try { return fs.readFileSync(path.join(data, 'usage-modelgo.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; } };
const withPlugin = (config, run, options = {}) => async () => {
  const mock = await startMockGateway(options);
  fs.rmSync(path.join(home, 'plugin-data'), { recursive: true, force: true });
  const plugin = startPlugin({ key: MOCK_KEY, config: { sites: { modelgo: { baseURL: mock.origin } }, ...config } });
  const asked = [];
  plugin.adapter.stream = async function* stream(request) {
    asked.push(request);
    yield { type: 'text-delta', text: '<img src=x>' };
    yield { type: 'usage', usage: usage() };
    yield { type: 'finish', reason: { kind: 'stop' } };
  };
  try { await run({ mock, plugin, asked }); } finally { await plugin.dispose(); mock.close(); mock.drop?.(); }
};
/** What the page sends for its button. */
const press = async (plugin, { n = 1, question = 'Why?', models = ['gpt-5', 'claude-sonnet-5'], cap = 4000 } = {}) => {
  const { value } = await plugin.call('answerModels');
  const expect = sumQuotes(models.map((name) => quoteOf(value.models.find((model) => model.id === name).rates, question, cap)));
  return plugin.call('answerStart', { id: id(n), question, models, cap, expect });
};

test('off by default: no tab, nothing started, and no tool for a conversation in either state', withPlugin({}, async ({ plugin, asked }) => {
  const { value } = await plugin.call('answers');
  assert.deepEqual([value.available, value.enabled, value.run], [true, false, undefined]);
  for (const name of ['answerModels', 'answerStart']) assert.match(JSON.stringify((await plugin.call(name, {})).error), /OFF/);
  assert.equal(asked.length, 0);
  await plugin.call('setAnswers', { enabled: true });
  assert.deepEqual(plugin.writes.at(-1).ops, [{ op: 'set', path: ['answerCompare', 'enabled'], value: true }]);
  assert.match(JSON.stringify((await plugin.call('setAnswers', { enabled: 'yes' })).error), /BAD_REQUEST/);
  plugin.configure({ answerCompare: { enabled: true } });
  assert.ok(![...plugin.tools.keys()].some((name) => /answer|compare/i.test(name)));
}));

test('on: the request holds the question alone, with the cap, and each call is one row in the usage records', withPlugin({ answerCompare: { enabled: true } }, async ({ plugin, asked }) => {
  const { value } = await plugin.call('answerModels');
  assert.deepEqual(value.caps, [2000, 4000, 8000]);
  assert.ok(value.picked.length >= 2 && value.picked.length <= 3);
  const cheapest = [...value.models].sort((a, b) => a.rates.output - b.rates.output)[0].id;
  assert.ok(value.picked.includes(cheapest), 'one a small balance pays for');
  assert.equal((await press(plugin)).ok, true);
  const run = await until(async () => { const { run: now } = (await plugin.call('answerState')).value; return !now.running && now; }, 'the answers');
  assert.equal(asked.length, 2);
  for (const request of asked) {
    assert.deepEqual(Object.keys(request).sort(), ['maxTokens', 'messages', 'model', 'provider', 'purpose', 'signal']);
    assert.equal(request.messages.length, 1);
    assert.deepEqual(request.messages[0].content, [{ type: 'text', text: 'Why?' }]);
    assert.equal(request.maxTokens, 4000);
    assert.equal(request.purpose, PURPOSE);
  }
  const rows = await until(() => usageRows().length === 2 && usageRows(), 'the usage rows');
  assert.deepEqual(rows.map((row) => [row.m, row.p]).sort(), [['claude-sonnet-5', PURPOSE], ['gpt-5', PURPOSE]]);
  for (const entry of run.entries) {
    assert.equal(entry.text, '<img src=x>');
    assert.ok(entry.cost.cost > 0);
  }
  const { value: { runs } } = await plugin.call('answerHistory');
  assert.equal(runs.length, 0, 'it is the one on screen');
  assert.equal((await plugin.call('answerContinue', { id: id(1), model: 'gpt-5' })).value.sessionId, undefined, 'this DSH has no such call');
  assert.match(JSON.stringify((await plugin.call('answerContinue', { id: id(1), model: 'other' })).error), /NO_ANSWER/);
  await plugin.call('answerClear');
  assert.equal((await plugin.call('answers')).value.kept, 0);
}));

test('without cost estimates there is no price to show, so nothing is sent', withPlugin({ answerCompare: { enabled: true }, pricing: { enabled: false } }, async ({ plugin, asked }) => {
  assert.equal((await plugin.call('answerModels')).value.pricesOff, true);
  assert.match(JSON.stringify((await plugin.call('answerStart', { id: id(1), question: 'q', models: ['gpt-5', 'claude-sonnet-5'], cap: 4000 })).error), /NO_PRICE/);
  assert.equal(asked.length, 0);
}));

test('switching it off stops what is being written; quitting DSH counts it', async () => {
  for (const end of ['off', 'quit']) {
    await withPlugin({ answerCompare: { enabled: true } }, async ({ plugin }) => {
      plugin.adapter.stream = hang([{ type: 'text-delta', text: 'half an answer' }]);
      assert.equal((await press(plugin)).ok, true);
      await until(async () => (await plugin.call('answerState')).value.run.entries.every((entry) => entry.text), 'the first words');
      if (end === 'off') await plugin.call('setAnswers', { enabled: false }); else await plugin.dispose();
      const rows = await until(() => usageRows().length === 2 && usageRows(), 'the usage rows');
      assert.ok(rows.every((row) => row.p === PURPOSE && row.o > 0), end);
      const [file] = fs.readdirSync(path.join(data, 'answers'));
      const { entries } = JSON.parse(fs.readFileSync(path.join(data, 'answers', file), 'utf8'));
      assert.deepEqual(entries.map((entry) => entry.state), Array(2).fill(end === 'off' ? 'stopped' : 'interrupted'));
    })();
  }
});
