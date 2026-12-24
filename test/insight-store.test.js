/** Reading every session's log behind the page (lib/insight-store.js, lib/insight-job.js), and the page's own calls for it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CATALOG, startMockGateway } from '../scripts/mock-gateway.mjs';
import { Log, random, randomLog, storage } from './support/session-log.js';
import { InsightStore, Reader } from '../lib/insight-store.js';
import { summarizeInsight } from '../lib/insight-summary.js';
import { UsageLog } from '../lib/usage.js';

const top = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-insight-store-'));
process.env.DSH_HOME = path.join(top, 'home');
delete process.env.MODELGO_API_KEY;
const { startPlugin } = await import('./support/host.js');
test.after(() => fs.rmSync(top, { recursive: true, force: true }));

const NOW = Date.now();
let n = 0;
const inline = () => Object.assign(new Reader(), { here: true });
function setUp({ version, reader = inline(), ...options } = {}) {
  const root = path.join(top, `t${(n += 1)}`);
  const host = storage(path.join(root, 'sessions'), { version });
  const errors = [];
  const store = new InsightStore({ dir: path.join(root, 'insight'), persistence: () => host, listMs: 0, onError: (e) => errors.push(e), reader, ...options });
  return { root, host, store, errors, dir: path.join(root, 'insight') };
}
const read = async (store) => { await store.refresh({ force: true }); await store.settled(); return summarizeInsight(store.sessions(), { range: 'all', now: NOW }); };
const logs = (count, seed = 7) => { const rnd = random(seed); return Array.from({ length: count }, (_, k) => randomLog(rnd, `s-${k}`)); };
const spyRuns = (store) => { const ran = []; const run = store.reader.run.bind(store.reader); store.reader.run = (job, how) => { ran.push(job.id); return run(job, how); }; return ran; };

test('the same figures from the worker thread, from this thread, and through the host\'s own storage (DSH 0.2.1)', async () => {
  const made = logs(12);
  const seen = [];
  for (const options of [{ reader: new Reader() }, {}, { version: '0.2.1' }]) {
    const { host, store, errors } = setUp(options);
    made.forEach(({ log }, k) => host.put(log, { raw: k % 3 === 0 }));
    seen.push(await read(store));
    assert.deepEqual(errors, []);
    assert.equal(host.asked.open, options.version ? 12 : 0);
    assert.deepEqual(store.progress(), { running: false, total: 12, done: 12, sessions: 12, read: 12, failed: 0, large: 0, bad: 0 });
    store.close();
  }
  assert.equal(seen[0].total.tokens, made.reduce((sum, { truth }) => sum + truth.tokens, 0));
  assert.deepEqual(seen[1], seen[0]);
  assert.deepEqual(seen[2], seen[0]);
});

test('refresh answers before the reading is done, and what is read shows as it comes', async () => {
  const { host, store } = setUp();
  for (const { log } of logs(5)) host.put(log);
  await store.refresh();
  assert.equal(store.progress().running, true);
  assert.ok(store.sessions().length < 5);
  await store.settled();
  assert.equal(store.sessions().length, 5);
});

test('only changed logs are read again, from where reading stopped; a restart reads none', async () => {
  const { host, store, dir } = setUp();
  const made = logs(6);
  for (const { log } of made) host.put(log);
  await read(store);
  const ran = spyRuns(store);
  await read(store);
  assert.deepEqual(ran, []);
  const { log } = made[2];
  const before = store.kept.get(log.id).key.offset;
  log.begin().reply({ usage: { inputTokens: 7, outputTokens: 5 } }).end();
  // DSH appends: the file stays the same one.
  const file = store.listed.get(log.id).file;
  const kept = fs.readFileSync(file);
  const tail = log.bytes({ head: false, events: log.events.slice(log.events.findLastIndex((e) => e.type === 'turn/start')) });
  fs.writeFileSync(file, Buffer.concat([kept, tail]));
  const s = await read(store);
  assert.deepEqual(ran, [log.id]);
  assert.ok(store.kept.get(log.id).key.offset > before);
  assert.equal(s.total.tokens, made.reduce((sum, { truth }) => sum + truth.tokens, 12));
  const again = new InsightStore({ dir, persistence: () => host, reader: inline() });
  const ran2 = spyRuns(again);
  assert.equal((await read(again)).total.tokens, s.total.tokens);
  assert.deepEqual(ran2, []);
});

test('the kept files hold no message text, no command, no key, and only this user can read them', async () => {
  const { host, store, dir } = setUp();
  const log = new Log('secret', { cwd: '/work/shop' });
  log.begin('please use sk-SECRETKEY for /private/note.txt').reply({ text: 'ANSWER text', thinking: 'THOUGHT text', tools: [['bash', { command: 'curl -H "Authorization: SECRETKEY" http://x' }, 5, 'OUTPUT text'], ['read', { file_path: '/private/note.txt' }]] }).end();
  host.put(log);
  await read(store);
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 1);
  const text = fs.readFileSync(path.join(dir, files[0]), 'utf8');
  for (const word of ['SECRETKEY', 'ANSWER', 'THOUGHT', 'OUTPUT', 'please', 'note.txt', 'Authorization']) assert.ok(!text.includes(word), word);
  assert.ok(text.includes('"curl"'));
  assert.equal(fs.statSync(path.join(dir, files[0])).mode & 0o777, 0o600);
  // The session's own lists are read for the page and stay in memory.
  const one = await store.session('secret');
  assert.ok(one.lists.files.some((f) => JSON.stringify(f).includes('/private/note.txt')));
  assert.ok(!JSON.stringify(one).includes('SECRETKEY'));
  assert.equal(fs.readFileSync(path.join(dir, files[0]), 'utf8'), text);
  assert.equal(await store.session('nobody'), undefined);
});

test('what cannot be read is counted and left alone until it changes', async () => {
  const { host, store, errors } = setUp({ version: '0.2.1', hostMax: 5000 });
  const [small, big, broken] = [new Log('small'), new Log('big'), new Log('broken')];
  small.begin().reply().end();
  for (let k = 0; k < 400; k += 1) big.begin(`${k} ${Math.random()}`).reply().end();
  broken.begin().reply().end();
  for (const log of [small, big, broken]) host.put(log);
  const open = host.open.bind(host);
  host.open = (id, how) => { if (id === 'broken') throw Object.assign(new Error('/secret/path is damaged'), { code: 'DAMAGED' }); return open(id, how); };
  await read(store);
  const p = store.progress();
  assert.deepEqual([p.read, p.large, p.failed], [1, 1, 1]);
  assert.equal(errors.length, 1);
  assert.ok(!errors[0].message.includes('/secret'));
  const asked = host.asked.open;
  await read(store);
  assert.equal(host.asked.open, asked);
  // Replaced by one that can be read.
  host.open = open;
  broken.begin().reply().end(); host.put(broken);
  await read(store);
  assert.deepEqual([store.progress().read, store.progress().failed], [2, 0]);
});

test('a deleted session goes from the figures and from the disk; one in another profile\'s folder only from the figures', async () => {
  const { host, store, dir } = setUp();
  const made = logs(3);
  const files = made.map(({ log }) => host.put(log));
  await read(store);
  fs.rmSync(files[0]);
  const list = host.list.bind(host);
  host.list = async () => (await list()).filter((s) => s.header.id !== 's-1');
  await read(store);
  assert.deepEqual(store.sessions().map((s) => s.id), ['s-2']);
  assert.equal(fs.readdirSync(dir).length, 2);
});

test('clear deletes every kept file, also while logs are being read; the next look reads again', async () => {
  const { host, store, dir } = setUp({ reader: new Reader() });
  for (const { log } of logs(30)) host.put(log);
  await store.refresh();
  await store.clear();
  assert.equal(fs.existsSync(dir), false);
  await new Promise((done) => setTimeout(done, 80));
  assert.equal(fs.existsSync(dir), false);
  assert.deepEqual(store.sessions(), []);
  await read(store);
  assert.equal(store.sessions().length, 30);
  store.close();
});

test('a worker that hangs is stopped and the log left out; no worker at all reads here', async () => {
  let stopped = 0;
  class Hung { on() {} unref() {} postMessage() {} terminate() { stopped += 1; } }
  const { host, store, errors } = setUp({ reader: new Reader({ Worker: Hung, stuckMs: 20 }) });
  host.put(logs(1)[0].log);
  await read(store);
  assert.deepEqual([stopped, store.progress().failed, errors[0].code], [1, 1, 'SLOW']);
  class None { constructor() { throw new Error('no threads'); } }
  const other = setUp({ reader: new Reader({ Worker: None }) });
  other.host.put(logs(1)[0].log);
  await read(other.store);
  assert.equal(other.store.sessions().length, 1);
});

test('a log longer than its turn goes on after the others, and ends complete', async () => {
  const { host, store } = setUp({ turnMs: 1 });
  const rnd = random(5);
  const made = Array.from({ length: 3 }, (_, k) => randomLog(rnd, `long-${k}`));
  for (const { log } of made) { while (log.events.length < 12_000) log.begin('x'.repeat(200)).reply({ usage: null }).end(); host.put(log, { raw: true }); }
  const ran = spyRuns(store);
  const s = await read(store);
  assert.ok(ran.length > 3, `${ran.length} turns`);
  assert.equal(s.total.tokens, made.reduce((sum, { truth }) => sum + truth.tokens, 0));
  assert.deepEqual([store.progress().done, store.progress().total], [3, 3]);
});

test('a host without session storage, or one that fails to list, says so', async () => {
  const { store } = setUp();
  store.persistence = () => undefined;
  await store.refresh();
  assert.equal(store.progress().problem, 'UNSUPPORTED');
  store.persistence = () => ({ list: async () => { throw new Error('locked'); }, open() {} });
  await store.refresh({ force: true });
  assert.equal(store.progress().problem, 'LIST');
});

test('the page: nothing is read before the tab asks; then sessions, one session, clearing, and the switch', async () => {
  const host = storage(path.join(top, 'page'));
  const made = logs(4, 11);
  for (const { log } of made) host.put(log);
  const plugin = startPlugin({ config: { pricing: { enabled: false } }, extra: { sessionPersistence: host } });
  const dir = path.join(process.env.DSH_HOME, 'plugin-data', 'dsh-modelgo-provider', 'insight');
  try {
    await plugin.call('usage').catch(() => {});
    assert.equal(host.asked.list, 0);
    let answer;
    for (let k = 0; k < 400; k += 1) { answer = (await plugin.call('insight', { range: 'all' })).data ?? (await plugin.call('insight', { range: 'all' })).value; if (answer?.progress && !answer.progress.running) break; await new Promise((done) => setTimeout(done, 10)); }
    assert.equal(answer.total.tokens, made.reduce((sum, { truth }) => sum + truth.tokens, 0));
    assert.equal(answer.sessions.length, 4);
    const pick = (r) => r.data ?? r.value;
    const one = pick(await plugin.call('insightSession', { sessionId: 's-1' }));
    assert.equal(one.found, true);
    assert.equal(one.total.tokens, made[1].truth.tokens);
    assert.equal(pick(await plugin.call('insightSession', { sessionId: 'x' })).found, false);
    assert.equal(fs.readdirSync(dir).length, 4);
    assert.deepEqual(pick(await plugin.call('insightClear')), { cleared: true });
    assert.equal(fs.existsSync(dir), false);
    assert.deepEqual(pick(await plugin.call('setInsight', { enabled: false })), { cleared: true });
    assert.deepEqual(plugin.writes.at(-1).ops, [{ op: 'set', path: ['insight', 'enabled'], value: false }]);
    plugin.configure({ insight: { enabled: false }, pricing: { enabled: false } });
    const lists = host.asked.list;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'left.json'), 'x');
    assert.deepEqual(pick(await plugin.call('insight')), { available: true, enabled: false, writable: true });
    assert.equal(pick(await plugin.call('insightSession', { sessionId: 's-1' })).found, false);
    assert.equal(host.asked.list, lists);
    assert.equal(fs.existsSync(dir), false);
  } finally { await plugin.dispose(); }
});

test('an answer that says the reading is done has every session, also when the last one is read while the answer is put together', async (t) => {
  const host = storage(path.join(top, 'meanwhile'));
  const made = logs(4, 12);
  for (const { log } of made) host.put(log);
  const plugin = startPlugin({ config: { pricing: { enabled: false } }, extra: { sessionPersistence: host } });
  let store;
  const { refresh } = InsightStore.prototype;
  t.mock.method(InsightStore.prototype, 'refresh', function look(...args) { store = this; return refresh.apply(this, args); });
  const { rows } = UsageLog.prototype;
  // The usage record takes as long as all the logs do.
  t.mock.method(UsageLog.prototype, 'rows', async function slow() { const list = await rows.call(this); await store?.settled(); return list; });
  try {
    const answer = (await plugin.call('insight', { range: 'all' })).value;
    assert.equal(answer.progress.running, false);
    assert.equal(answer.progress.read, 4);
    assert.equal(answer.sessions.length, 4);
    assert.equal(answer.total.tokens, made.reduce((sum, { truth }) => sum + truth.tokens, 0));
  } finally { await plugin.dispose(); }
});

test('from the price catalog to the page: what a call elsewhere would have cost here, with nothing but the catalog asked', async () => {
  const item = { ...structuredClone(CATALOG[0]), id: 'cat-opus', model_id: 'claude-opus-5.5', name: 'claude-opus-5.5', pricing: { ...CATALOG[0].pricing, input_per_1m: '2', output_per_1m: '10', cache_read_per_1m: '0.2' }, promotion: { original_input_per_1m: '4', original_output_per_1m: '20', original_cache_read_per_1m: '0.4' } };
  const mock = await startMockGateway({ catalog: [...CATALOG, item] });
  const host = storage(path.join(top, 'priced'));
  const data = path.join(process.env.DSH_HOME, 'plugin-data', 'dsh-modelgo-provider');
  fs.rmSync(data, { recursive: true, force: true });
  const plugin = startPlugin({ config: { sites: { modelgo: { baseURL: mock.origin } } }, extra: { sessionPersistence: host } });
  const ask = async () => (await plugin.call('insight', { range: 'today', force: true })).value;
  const until = async (done) => { for (let k = 0; k < 500; k += 1) { const value = await done(); if (value) return value; await new Promise((r) => setTimeout(r, 10)); } throw new Error('waited too long'); };
  try {
    await until(async () => { await plugin.call('pricing'); return fs.existsSync(path.join(data, 'insight-prices.json')); });
    const log = new Log('else', { at: Date.now() + 5 });
    log.use('anthropic', 'claude-opus-5-5').begin().reply({ usage: { inputTokens: 1e6, outputTokens: 1e5 } }).end().use('someone', 'unknown-model').begin().reply().end();
    host.put(log);
    const answer = await until(async () => { const value = await ask(); return !value.progress.running && value.sessions.length ? value : undefined; });
    assert.deepEqual(answer.elsewhere.money, [{ currency: 'USD', calls: 1, official: 6, modelgo: 3, saved: 3 }]);
    assert.deepEqual(answer.elsewhere.none, { model: 1, time: 0, rule: 0, empty: 0 });
    assert.ok(answer.pricesSince <= Date.now());
    // No key is set here, and nothing of the sessions goes out: the only requests are the public catalog's.
    assert.ok(mock.seen.every((s) => s.catalog && !s.authorization), JSON.stringify(mock.seen.map((s) => s.route)));
    assert.doesNotMatch(JSON.stringify(mock.seen), /unknown-model|anthropic/);
  } finally { await plugin.dispose(); mock.close(); }
});

test('an answer someone waits for comes even when nothing else keeps the process up; reading ahead does not keep it up', () => {
  const root = path.join(top, 'alone');
  const host = storage(root);
  const file = host.put(logs(1)[0].log);
  // In a process of its own: here the test runner's handles would hide it.
  const script = path.join(top, 'alone.mjs');
  fs.writeFileSync(script, `
import { Reader } from ${JSON.stringify(new URL('../lib/insight-store.js', import.meta.url).href)};
const reader = new Reader();
const job = { id: 's-0', file: ${JSON.stringify(file)}, kept: ${JSON.stringify(path.join(top, 'alone-kept.json'))}, readings: [], own: [], lists: process.argv[2] === 'hold' };
let said = 'ended first';
process.on('exit', () => { process.exitCode = 0; console.log(said); });
await reader.run(job, { hold: job.lists });
said = 'answered';
`);
  const run = (how) => execFileSync(process.execPath, [script, how], { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  assert.equal(run('hold'), 'answered');
  assert.equal(run('ahead'), 'ended first');
});
