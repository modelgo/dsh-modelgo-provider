/**
 * One question to several models (lib/answer-compare.js, lib/answer-session.js): the runs by themselves, then through the plugin
 * against the local mock gateway for models and prices. No request leaves this computer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CATALOG, MOCK_KEY, startMockGateway } from '../scripts/mock-gateway.mjs';
import { AnswerRuns, CAPS, DEFAULT_CAP, KEPT, MAX_QUESTION, preselect, PURPOSE, quoteOf, reasonOf, roughTokens, sumQuotes } from '../lib/answer-compare.js';
import { continueWith, seedOf, titleOf } from '../lib/answer-session.js';
import { Fold, brief } from '../lib/insight-fold.js';

// Set before the plugin starts, which keeps the function it finds.
let ahead = 0;
const realNow = Date.now;
Date.now = () => realNow() + ahead;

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
    ask: (request) => { asked.push(request); if (!over.held?.includes(request.model)) request.sending?.(); return answers[request.model]?.(request) ?? (async function* plain() { yield { type: 'text-delta', text: `from ${request.model}` }; yield { type: 'usage', usage: usage() }; yield { type: 'finish', reason: { kind: 'stop' } }; })(); },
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
    [{ code: 'SERVER', message: '502 x' }, 'failed', true], [{ code: 'SERVER', message: '503 x' }, 'service_unavailable', true], [{ code: 'SERVER', message: '503 {"error":{"metadata":{"error_class":"billing_unavailable"}}}' }, 'billing_unavailable', true], [{ code: 'TIMEOUT', message: 'slow' }, 'lost', true], [{ code: 'TRANSPORT', message: 'reset' }, 'lost', true], [undefined, 'lost', true],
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

test('one that never went out is not counted and costs nothing, stopped or failed; its neighbour is counted as before', async () => {
  const it = make({ a: hang(), b: hang(), c: async function* c() { throw Object.assign(new Error('the model list could not be read'), { code: 'TRANSPORT' }); } }, { held: ['a', 'c'] });
  await it.start({ models: ['a', 'b', 'c'] });
  await until(() => it.runs.view().entries[2].state === 'failed', 'the failure');
  it.runs.stop(id(1));
  const [a, b, c] = it.runs.view().entries;
  assert.deepEqual([a.state, a.unsent, a.free, a.about, a.cost, a.output], ['stopped', true, true, false, undefined, 0]);
  assert.deepEqual([c.state, c.unsent, c.free, c.about, c.cost], ['failed', true, true, false, undefined]);
  assert.deepEqual([b.unsent, b.about], [undefined, true]);
  assert.deepEqual(it.recorded.map((row) => row.model), ['b']);
  assert.equal(make({}, { dir: it.dir }).runs.history()[0].entries[0].unsent, true, 'kept so');
});

test('a clock set back while the answers are written: no time is below nothing, and the comparison is still there after a restart', async () => {
  let clock = Date.now();
  const it = make({ a: async function* a() { clock -= 5000; yield { type: 'text-delta', text: 'late' }; yield { type: 'finish', reason: { kind: 'stop' } }; } }, { now: () => clock });
  await it.start();
  const run = await it.ended();
  assert.deepEqual([run.elapsed, run.entries[0].firstMs, run.entries[0].outputMs, run.entries[0].ms], [0, 0, 0, 0]);
  assert.ok(it.recorded.every(({ timing }) => timing.totalMs >= 0));
  assert.equal(make({}, { dir: it.dir, now: () => clock + 10_000 }).runs.history().length, 1);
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
  const newDir = path.join(home, 'kept', 'answers');
  const it = make({}, { now: () => time, dir: newDir });
  for (let n = 1; n <= KEPT + 3; n += 1) { time += 1000; await it.start({ n, question: `question ${n}` }); await it.ended(); }
  assert.equal(it.runs.names().length, KEPT);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(it.dir, it.runs.names()[0])).mode & 0o777, 0o600);
    assert.equal(fs.statSync(newDir).mode & 0o777, 0o700, 'the folder too');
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
  const file = (n, pid, startedAt = Date.now()) => fs.writeFileSync(path.join(it.dir, `${startedAt}-${id(n)}.json`), JSON.stringify({ id: id(n), question: 'q', cap: 4000, startedAt, total: { currency: 'USD', low: 1, high: 2 }, pid, entries: [{ model: 'a', state: 'running', text: '', thinking: 0, quote: { currency: 'USD', low: 1, high: 2 } }] }));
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

test('turned off while the models and prices are read: nothing is sent, in whichever order the switch and the reads end', async () => {
  for (const how of ['the switch reads off', 'told to stop']) {
    let on = true;
    let read;
    const it = make({}, { enabled: () => on, models: () => new Promise((done) => { read = () => done(['a', 'b']); }) });
    const starting = it.start();
    if (how === 'told to stop') it.runs.stopAll(); else on = false;
    read();
    await assert.rejects(starting, { code: 'OFF' }, how);
    assert.equal(it.asked.length, 0, how);
    assert.equal(it.runs.view(), undefined);
  }
});

test('no answer goes on for ever', async () => {
  const it = make({ a: hang([{ type: 'text-delta', text: 'half' }]) }, { longestMs: 30 });
  await it.start();
  const { entries: [a, b] } = await it.ended();
  assert.deepEqual([a.state, a.reason, a.about, b.state], ['failed', 'lost', true, 'done']);
  assert.equal(it.asked[0].signal.aborted, true);
});

test('an answer without a word is said to be empty, not cut off by the network, and what it used is counted', async () => {
  const it = make({ a: async function* a() { yield { type: 'usage', usage: usage() }; yield* failing({ code: 'EMPTY_RESPONSE', message: 'empty response' })(); } });
  await it.start();
  const { entries: [a] } = await it.ended();
  assert.deepEqual([a.state, a.reason, a.about, a.output], ['done', undefined, false, 40]);
});

test('a kept comparison that is not whole is passed over, field by field', async () => {
  const it = make();
  await it.start();
  await it.ended();
  const good = JSON.parse(fs.readFileSync(path.join(it.dir, it.runs.names()[0]), 'utf8'));
  const later = make({}, { dir: it.dir });
  const bad = [
    ({ entries: [one] }) => { delete one.quote; delete one.cost; }, ({ entries: [one] }) => { one.quote = { currency: 'USD', low: 1 }; }, ({ entries: [one] }) => { one.quote.currency = 5; }, ({ entries: [one] }) => { one.cost.currency = 'a lot'; },
    ({ entries: [one] }) => { one.cost = 'much'; }, ({ entries: [one] }) => { one.cost = { cost: null, currency: 'USD' }; }, ({ entries: [one] }) => { one.state = 'dancing'; }, ({ entries: [one] }) => { one.ms = 'long'; }, ({ entries: [one] }) => { one.firstMs = {}; },
    ({ entries: [one] }) => { one.output = '9'; }, ({ entries: [one] }) => { one.thinking = []; }, ({ entries: [one] }) => { one.reason = {}; }, ({ entries: [one] }) => { one.model = ''; }, (run) => { run.entries = []; }, (run) => { run.entries[1] = null; }, (run) => { run.entries[1].model = run.entries[0].model; },
    (run) => { run.startedAt = 1e18; }, (run) => { run.question = undefined; },
  ];
  for (const [n, spoil] of bad.entries()) {
    const run = structuredClone(good);
    run.id = id(100 + n);
    spoil(run);
    fs.writeFileSync(path.join(it.dir, `${good.startedAt}-${id(100 + n)}.json`), JSON.stringify(run));
    assert.deepEqual(later.runs.history().map((one) => one.id), [good.id], String(spoil));
    fs.rmSync(path.join(it.dir, `${good.startedAt}-${id(100 + n)}.json`));
  }
});

test('cleared by another DSH while the answers are written: they are not written back', async () => {
  const it = make({ a: hang([{ type: 'text-delta', text: 'half' }]) });
  await it.start();
  await until(() => it.runs.view().entries[1].state === 'done', 'the other answer');
  make({}, { dir: it.dir }).runs.clear();
  it.runs.stop(id(1));
  assert.deepEqual(fs.readdirSync(it.dir), []);
  assert.ok(!it.runs.view().unsaved, 'and that is no failure to save');
  await it.start({ n: 2, models: ['b', 'c'] });
  await it.ended();
  assert.equal(it.runs.names().length, 1, 'the next one is kept as ever');
});

test('what a DSH killed while writing left half-written goes by itself', async () => {
  const it = make();
  fs.mkdirSync(it.dir, { recursive: true });
  const at = (n, age) => { const file = path.join(it.dir, `1700000000000-${id(n)}.json.4242.tmp`); fs.writeFileSync(file, '{"question":"mine"'); const then = (Date.now() - age) / 1000; fs.utimesSync(file, then, then); return path.basename(file); };
  at(50, 5 * 60_000);
  const young = at(51, 0);
  it.runs.history();
  assert.deepEqual(fs.readdirSync(it.dir), [young], 'one being written right now is left alone');
});

test('kept ones dated in the future, by a clock that was ahead, do not push out the new ones', async () => {
  let time = 1_800_000_000_000;
  const it = make({}, { now: () => time });
  for (let n = 1; n <= KEPT; n += 1) { time += 1000; await it.start({ n }); await it.ended(); }
  time = 1_700_000_000_000;
  for (let n = 1; n <= 3; n += 1) { time += 1000; await it.start({ n: 100 + n, question: `now ${n}` }); await it.ended(); }
  assert.equal(it.runs.names().length, KEPT);
  assert.deepEqual(it.runs.history().slice(0, 2).map((run) => run.question), ['now 2', 'now 1']);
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
  assert.match(first.sessionId, /^session-/);
  assert.equal(made[0].meta.cwd, '/w/two');
  assert.deepEqual(made[0].agentOptions, { provider: 'modelgo', model: 'a' });
  assert.equal(made[0].seed.length, 8);
  assert.deepEqual(attached, [['two', first.sessionId]]);
  made.length = 0;
  // 0.4 keeps the folder in the workspace's environment.
  const registry = { list: () => workspaceRegistry.list().map(({ path: at, ...one }) => ({ ...one, defaultEnvironmentId: `env ${at}` })), environments: { mainDirectory: (id) => id.slice(4) } };
  const now = { workspaceRegistry: registry, sessionData: { create: async (header, options) => { made.push(header, options); return { data: true }; } }, agents: { create: () => assert.fail('the old call'), createFromData: async (data, options) => { made.push(data, options); return handle; } } };
  const second = await continueWith({ service: (name) => now[name] }, TURN);
  assert.equal(made[0].id, second.sessionId);
  assert.equal(made[0].cwd, '/w/one');
  assert.deepEqual(made[3], { mode: 'create' });
  for (const [services, reason] of [[{}, 'unsupported'], [{ workspaceRegistry }, 'unsupported'], [{ workspaceRegistry: { list: () => [] }, agents: old.agents }, 'workspace'], [{ workspaceRegistry, agents: {} }, 'unsupported']]) assert.deepEqual(await continueWith({ service: (name) => services[name] }, TURN), { reason });
});

test('a conversation that could not be finished is deleted again, that one alone; where DSH cannot delete, the finished one is opened', async () => {
  const errors = [];
  const run = async ({ fail, deletes }) => {
    const made = [];
    const deleted = [];
    const stop = (at) => { if (fail === at) throw new Error(`${at} failed`); };
    const registry = {
      list: () => [{ path: '/w', sessionIds: ['old'], attachSession: async () => stop('attach') }],
      ...(deletes ? { deleteSession: async (session) => { if (deletes === 'refuses') throw new Error('locked'); deleted.push(session); return [session]; } } : {}),
    };
    const services = {
      workspaceRegistry: registry, sessionData: { create: async (header) => { stop('create'); made.push(header.id); return {}; } },
      agents: { createFromData: async () => { stop('start'); return { dispose: async () => stop('dispose') }; } },
    };
    const result = await continueWith({ service: (name) => services[name], onError: (error) => errors.push(error.message) }, TURN);
    return { result, made, deleted };
  };
  for (const fail of ['start', 'dispose', 'attach']) {
    const { result, made, deleted } = await run({ fail, deletes: true });
    assert.deepEqual([result, deleted], [{ reason: 'failed' }, made], fail);
  }
  assert.deepEqual((await run({ fail: 'create', deletes: true })).result, { reason: 'failed' });
  for (const deletes of [false, 'refuses']) {
    const { result, made } = await run({ fail: 'attach', deletes });
    assert.deepEqual(result, { sessionId: made[0], loose: true });
    assert.deepEqual((await run({ fail: 'start', deletes })).result, { reason: 'failed' });
  }
  assert.ok(errors.includes('attach failed'));
});

// ------------------------------------------------------------------ through the plugin
const data = path.join(home, 'plugin-data', 'dsh-modelgo-provider');
const usageRows = () => { try { return fs.readFileSync(path.join(data, 'usage-modelgo.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; } };
const ON = { answerCompare: { enabled: true } };
const withPlugin = (config, run, { extra, ...options } = {}) => async () => {
  const mock = await startMockGateway(options);
  fs.rmSync(path.join(home, 'plugin-data'), { recursive: true, force: true });
  const plugin = startPlugin({ key: MOCK_KEY, extra, config: { sites: { modelgo: { baseURL: mock.origin } }, ...config } });
  const asked = [];
  plugin.adapter.stream = async function* stream(request) {
    asked.push(request);
    yield { type: 'text-delta', text: '<img src=x>' };
    yield { type: 'usage', usage: usage() };
    yield { type: 'finish', reason: { kind: 'stop' } };
  };
  plugin.config = { sites: { modelgo: { baseURL: mock.origin } }, ...config };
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

test('without cost estimates there is no price to show, so nothing is sent', withPlugin({ answerCompare: { enabled: true }, pricing: { enabled: false } }, async ({ plugin, asked, mock }) => {
  assert.equal((await plugin.call('answerModels')).value.pricesOff, true);
  assert.match(JSON.stringify((await plugin.call('answerStart', { id: id(1), question: 'q', models: ['gpt-5', 'claude-sonnet-5'], cap: 4000 })).error), /NO_PRICE/);
  assert.equal(asked.length, 0);
  assert.ok(!mock.seen.some(({ route }) => route === '/v1/models'), 'and nothing is read for it');
}));

test('switching it off, on the page or in the configuration file, stops what is being written; quitting DSH counts it', async () => {
  for (const end of ['off', 'file', 'quit']) {
    await withPlugin(ON, async ({ plugin }) => {
      plugin.adapter.stream = hang([{ type: 'text-delta', text: 'half an answer' }]);
      assert.equal((await press(plugin)).ok, true);
      await until(async () => (await plugin.call('answerState')).value.run.entries.every((entry) => entry.text), 'the first words');
      if (end === 'off') await plugin.call('setAnswers', { enabled: false }); else if (end === 'file') plugin.configure({ ...plugin.config, answerCompare: { enabled: false } }); else await plugin.dispose();
      const rows = await until(() => usageRows().length === 2 && usageRows(), 'the usage rows');
      assert.ok(rows.every((row) => row.p === PURPOSE && row.o > 0), end);
      const [file] = fs.readdirSync(path.join(data, 'answers'));
      const { entries } = JSON.parse(fs.readFileSync(path.join(data, 'answers', file), 'utf8'));
      assert.deepEqual(entries.map((entry) => entry.state), Array(2).fill(end === 'quit' ? 'interrupted' : 'stopped'));
    })();
  }
});

/** The clock, moved on: prices are read again after six hours. */
const later = (hours) => { ahead += hours * 3_600_000; return () => { ahead -= hours * 3_600_000; }; };
const dearer = (list, id, times) => { const item = list.find((one) => one.model_id === id); for (const field of ['input_per_1m', 'output_per_1m']) item.pricing[field] = String(Number(item.pricing[field]) * times); item.promotion = undefined; };
const code = (reply) => /modelgo\/([A-Z_]+)|"code":"([A-Z_]+)"/.exec(JSON.stringify(reply.error ?? {}))?.slice(1).find(Boolean);

test('prices due to be read again are read before they are compared: a price that went up in the meantime stops the request, and the tab opens with the new one', async () => {
  const catalog = structuredClone(CATALOG);
  await withPlugin(ON, async ({ plugin, asked }) => {
    const names = ['gpt-5', 'claude-sonnet-5'];
    const before = (await plugin.call('answerModels')).value.models;
    const expect = sumQuotes(names.map((name) => quoteOf(before.find((model) => model.id === name).rates, 'Why?', 4000)));
    dearer(catalog, 'gpt-5', 10);
    const back = later(7);
    try {
      const reply = await plugin.call('answerStart', { id: id(1), question: 'Why?', models: names, cap: 4000, expect });
      assert.equal(code(reply), 'PRICE_CHANGED');
      assert.equal(asked.length, 0);
      dearer(catalog, 'gpt-5', 10);
      const again = later(7);
      try {
        const now = (await plugin.call('answerModels')).value.models;
        const rate = (list) => list.find((model) => model.id === 'gpt-5').rates.output;
        assert.ok(rate(now) > rate(before) * 50, 'the first look at the tab has the new price');
        assert.equal((await press(plugin)).ok, true);
      } finally { again(); }
    } finally { back(); }
  }, { catalog })();
});

test('prices that cannot be read again, or not in time, are not used: nothing is sent, and the tab says so', async () => {
  for (const how of ['fails', 'hangs']) {
    const catalog = structuredClone(CATALOG);
    await withPlugin(ON, async ({ plugin, asked }) => {
      const names = ['gpt-5', 'claude-sonnet-5'];
      const { models } = (await plugin.call('answerModels')).value;
      const expect = sumQuotes(names.map((name) => quoteOf(models.find((model) => model.id === name).rates, 'Why?', 4000)));
      const real = globalThis.fetch;
      const back = later(7);
      if (how === 'hangs') globalThis.fetch = (url, options) => (String(url?.url ?? url).includes('/catalog/') ? new Promise((_, reject) => { options?.signal?.addEventListener('abort', () => reject(options.signal.reason)); }) : real(url, options)); else catalog.length = 0;
      try {
        const began = performance.now();
        assert.equal(code(await plugin.call('answerStart', { id: id(1), question: 'Why?', models: names, cap: 4000, expect })), 'NO_PRICE', how);
        assert.ok(performance.now() - began < 10_000, 'not waited for long');
        assert.equal(asked.length, 0);
        if (how === 'fails') {
          assert.equal(code(await plugin.call('answerModels')), 'NO_PRICE');
          // The site answers again: so does a click a minute later, as the page says.
          catalog.push(...structuredClone(CATALOG));
          const minute = later(1.1 / 60);
          try { assert.equal((await press(plugin)).ok, true); } finally { minute(); }
        }
      } finally { back(); globalThis.fetch = real; }
    }, { catalog })();
  }
});

/** The plugin's own adapter with the last step alone replaced: what DSH's SDK would send. @returns the requests that got that far. */
const wired = async (plugin, chunks) => {
  delete plugin.adapter.stream;
  // The step replaced belongs to the models and prices as they are once read.
  await plugin.call('answerModels');
  const { inner } = await plugin.adapter.bind('modelgo');
  const sent = [];
  inner.stream = async function* stream(request) { sent.push(request); yield* typeof chunks === 'function' ? chunks(request) : chunks ?? [{ type: 'text-delta', text: 'pong' }, { type: 'usage', usage: usage() }, { type: 'finish', reason: { kind: 'stop' } }]; };
  return sent;
};
const over = (plugin) => until(async () => { const { run } = (await plugin.call('answerState')).value; return run && !run.running && run; }, 'the answers');

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
test('through the real adapter each call is counted once, at peak price in peak hours, in the quote as in the record', async () => {
  const catalog = structuredClone(CATALOG);
  const item = catalog.find((one) => one.model_id === 'gpt-5');
  item.pricing_rules = [{ dimension: 'peak_time', start_time: '00:00', end_time: '12:00', timezone: 'UTC', weekdays: DAYS, mode: 'multiplier', rate: '3' }, { dimension: 'peak_time', start_time: '12:00', end_time: '00:00', timezone: 'UTC', weekdays: DAYS, mode: 'multiplier', rate: '3' }];
  const plain = Number(item.pricing.output_per_1m);
  await withPlugin(ON, async ({ plugin }) => {
    const sent = await wired(plugin);
    const { rates } = (await plugin.call('answerModels')).value.models.find((model) => model.id === 'gpt-5');
    assert.ok(Math.abs(rates.output - plain * 3) < 1e-9, `${rates.output} is three times ${plain}`);
    assert.equal((await press(plugin)).ok, true);
    const run = await over(plugin);
    assert.equal(sent.length, 2);
    await until(() => usageRows().length >= 2, 'the usage rows');
    await new Promise((done) => setTimeout(done, 60));
    const rows = usageRows();
    assert.deepEqual(rows.map((row) => row.m).sort(), ['claude-sonnet-5', 'gpt-5'], 'one row each');
    const cost = (12 * rates.input + 40 * rates.output) / 1e6;
    assert.ok(Math.abs(rows.find((row) => row.m === 'gpt-5').c - cost) < 1e-9);
    assert.ok(Math.abs(run.entries.find((entry) => entry.model === 'gpt-5').cost.cost - cost) < 1e-9);
  }, { catalog })();
});

test('stopped after the requests went out but before a word came back: they may be charged, so each is estimated and counted', async () => {
  for (const [how, stop] of [
    ['the stop button', (plugin) => plugin.call('answerStop', { id: id(1) })],
    ['the switch on the page', (plugin) => plugin.call('setAnswers', { enabled: false })],
    ['the configuration file', (plugin) => plugin.configure({ ...plugin.config, answerCompare: { enabled: false } })],
  ]) {
    await withPlugin(ON, async ({ plugin }) => {
      // All of the plugin's own wiring up to DSH's library that sends: that takes the request, and nothing ever comes back.
      const sent = await wired(plugin, hang());
      assert.equal((await press(plugin)).ok, true, how);
      await until(() => sent.length === 2, 'both requests to go out');
      await stop(plugin);
      const run = await over(plugin);
      assert.deepEqual(sent.map((request) => request.model).sort(), ['claude-sonnet-5', 'gpt-5'], how);
      for (const entry of run.entries) {
        assert.deepEqual([entry.state, entry.text, entry.unsent, entry.about, entry.free], ['stopped', '', undefined, true, false], `${how}: ${entry.model}`);
        assert.ok(entry.cost?.cost > 0, `${how}: ${entry.model} has an estimated cost`);
      }
      const rows = await until(() => usageRows().length >= 2 && usageRows(), 'the usage rows');
      // Nor are they counted again when the aborted requests end.
      await new Promise((done) => setTimeout(done, 50));
      assert.deepEqual(usageRows().map((row) => row.m).sort(), ['claude-sonnet-5', 'gpt-5'], how);
      assert.ok(rows.every((row) => row.p === PURPOSE && row.c > 0), how);
    })();
  }
});

test('turned off while the key is read, before the start or on the way out, also before DSH says so: nothing reaches the site', async () => {
  for (const [slow, calls, told] of [['the key for the model list', 1, true], ['the key for the requests', 2, true], ['the key for the requests, the plugin not told yet', 2, false]]) {
    const gates = [];
    let n = 0;
    let armed = false;
    const credentials = { resolve: async () => { if (armed && (n += 1) >= calls) await new Promise((done) => { gates.push(done); }); return { value: MOCK_KEY }; } };
    const compare = { enabled: true };
    await withPlugin({ answerCompare: compare }, async ({ plugin }) => {
      const sent = await wired(plugin);
      const names = ['gpt-5', 'claude-sonnet-5'];
      const { models } = (await plugin.call('answerModels')).value;
      const expect = sumQuotes(names.map((name) => quoteOf(models.find((model) => model.id === name).rates, 'Why?', 4000)));
      armed = true;
      const starting = plugin.call('answerStart', { id: id(1), question: 'Why?', models: names, cap: 4000, expect });
      await until(() => gates.length === calls, slow);
      if (told) plugin.configure({ ...plugin.config, answerCompare: { enabled: false } }); else compare.enabled = false;
      armed = false;
      for (const open of gates) open();
      const reply = await starting;
      if (calls === 1) assert.equal(code(reply), 'OFF');
      const { run } = await until(async () => { const { value } = await plugin.call('answerState'); return !value.run?.running && value; }, 'the end');
      await new Promise((done) => setTimeout(done, 30));
      assert.equal(sent.length, 0, slow);
      if (calls === 2) assert.deepEqual(run.entries.map(({ state, reason, free }) => [state, reason, free]), Array(2).fill(told ? ['stopped', undefined, true] : ['failed', 'off', true]));
      if (calls === 2) assert.deepEqual([run.entries.map(({ unsent, cost, about }) => [unsent, cost, about]), usageRows().length], [Array(2).fill([true, undefined, false]), 0], 'nothing was sent, so nothing is counted');
    }, { extra: { credentials } })();
  }
});

test('the price of a model the public list leaves out is read again too, however long that read takes, and not used when it fails', async () => {
  for (const [how, expected] of [['slow', 'PRICE_CHANGED'], ['fails', 'NO_PRICE']]) await hiddenPrice(how, expected);
});
const hiddenPrice = async (how, expected) => {
  const hidden = [{ ...structuredClone(CATALOG[0]), id: 'cat-secret', model_id: 'secret-demo', promotion: undefined }];
  const options = { models: ['gpt-5', 'secret-demo'], hidden, hiddenDelayMs: 0 };
  await withPlugin(ON, async ({ plugin, asked }) => {
    const names = ['gpt-5', 'secret-demo'];
    // Both cost the same at first. The page offers such a model only once the user has switched it on.
    const { rates } = (await plugin.call('answerModels')).value.models.find((model) => model.id === 'gpt-5');
    const expect = sumQuotes(names.map(() => quoteOf(rates, 'Why?', 4000)));
    assert.equal((await plugin.call('answerStart', { id: id(2), question: 'Why?', models: names, cap: 4000, expect })).ok, true);
    await over(plugin);
    asked.length = 0;
    dearer(hidden, 'secret-demo', 10);
    // Slower than the public list is ever held up for.
    const real = globalThis.fetch;
    globalThis.fetch = async (url, init) => { if (String(url?.url ?? url).includes('include_hidden=true')) { if (how === 'fails') return new Response('{}', { status: 404 }); await new Promise((done) => setTimeout(done, 2300)); } return real(url, init); };
    const back = later(7);
    try {
      assert.equal(code(await plugin.call('answerStart', { id: id(1), question: 'Why?', models: names, cap: 4000, expect })), expected);
      assert.equal(asked.length, 0);
    } finally { back(); globalThis.fetch = real; }
  }, options)();
};

test('an answer still being written cannot be taken into a conversation', withPlugin(ON, async ({ plugin }) => {
  plugin.adapter.stream = hang([{ type: 'text-delta', text: 'half an answer' }]);
  await press(plugin);
  await until(async () => (await plugin.call('answerState')).value.run.entries.every((entry) => entry.text), 'the first words');
  assert.equal(code(await plugin.call('answerContinue', { id: id(1), model: 'gpt-5' })), 'NO_ANSWER');
}));

test('cost estimates turned off while the answers are written: no usage is recorded, as for any call', withPlugin(ON, async ({ plugin }) => {
  plugin.adapter.stream = hang([{ type: 'text-delta', text: 'half an answer' }]);
  await press(plugin);
  await until(async () => (await plugin.call('answerState')).value.run.entries.every((entry) => entry.text), 'the first words');
  plugin.configure({ ...plugin.config, pricing: { enabled: false } });
  await plugin.call('answerStop', { id: id(1) });
  await new Promise((done) => setTimeout(done, 60));
  assert.deepEqual(usageRows(), []);
}));

test('models whose price goes by a service tier, or by the length of a question like these, are marked: they may cost more', async () => {
  const catalog = structuredClone(CATALOG);
  const of = (name) => catalog.find((one) => one.model_id === name);
  of('gpt-5').price_tiers = [{ bucket: 'input', price: of('gpt-5').pricing.input_per_1m }, { bucket: 'input', price: '9' }];
  of('claude-sonnet-5').pricing_rules = [{ dimension: 'context_length', min: 0, max: 2000, input_per_1m: '2', output_per_1m: '8' }, { dimension: 'context_length', min: 2001, input_per_1m: '4', output_per_1m: '16' }];
  await withPlugin(ON, async ({ plugin }) => {
    const marks = Object.fromEntries((await plugin.call('answerModels')).value.models.map((model) => [model.id, model.more === true]));
    assert.deepEqual([marks['gpt-5'], marks['claude-sonnet-5'], marks['long-context-demo']], [true, true, false]);
  }, { catalog, models: ['gpt-5', 'claude-sonnet-5', 'long-context-demo'] })();
});
