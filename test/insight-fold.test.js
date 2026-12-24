/** What a session's log is counted as (lib/insight-fold.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Fold, TIME_PARTS, brief, programOf, spread } from '../lib/insight-fold.js';
import { dayOf } from '../lib/usage.js';
import { Log, random, randomLog } from './support/session-log.js';

const T0 = new Date(2026, 11, 20, 10, 15).getTime();
const fold = (log, options) => { const f = new Fold(options); f.take(log.head); for (const event of log.events) f.take(event); return f; };
const dayIn = (f) => f.s.days[dayOf(T0)];
const total = (parts) => Object.values(parts).reduce((a, b) => a + b, 0);
const hours = (f) => Object.values(f.s.hours);

test('spread: whole numbers that add up to the total, whatever the weights', () => {
  const rnd = random(1);
  for (let k = 0; k < 2000; k += 1) {
    const weights = Object.fromEntries(Array.from({ length: rnd.int(9) }, (_, i) => [`k${i}`, rnd.pick([0, 0.1, rnd.next(), rnd.int(1e6), 1e9])]));
    const sum = rnd.pick([0, 1, 2, rnd.int(100), rnd.int(1e7)]);
    const out = spread(sum, weights, 'x');
    assert.equal(total(out), sum);
    for (const [key, n] of Object.entries(out)) assert.ok(Number.isInteger(n) && n > 0 && (key === 'x' || weights[key] > 0));
  }
  assert.deepEqual(spread(3, { a: 1, b: 1 }, 'x'), { a: 2, b: 1 });
});

test('programs: the name alone, past assignments, wrappers and cd; nothing of a value or a path', () => {
  const cases = {
    'git status': 'git', 'cd /a/b && npm test': 'npm', 'FOO=1 BAR=two node x.js': 'node', '/usr/local/bin/python3 -c "x"': 'python3', 'sudo -E apt-get install x': 'apt-get',
    'timeout 30 curl https://x': 'curl', 'export A=1; make': 'make', '# note\nls -la': 'ls', '(cd x && cargo build)': 'cargo', "'rg' foo | head": 'rg',
    'TOKEN="s3cret value" curl x': 'other', 'KEY=$(cat ~/key) run': 'other', '$CMD x': 'other', '': 'other', 'cd /x': 'other', '"my secret tool" x': 'other', './脚本.sh': 'other', 'cd "/my; secret place" && ls': 'other', '# it; secret\nls': 'ls',
  };
  for (const [command, name] of Object.entries(cases)) assert.equal(programOf(command), name, command);
  for (const value of [undefined, null, 5, {}]) assert.equal(programOf(value), 'other');
});

test('a turn: tokens by class, tools, skills, programs, failures and time', () => {
  const log = new Log('s1', { at: T0 });
  log.use('deepseek', 'deepseek-v4.1-pro', [{ name: 'bash', description: 'run a command', parameters: { type: 'object' } }]);
  log.begin('please fix the build');
  log.reply({ wait: 400, write: 600, thinking: 'let me think about it', usage: { inputTokens: 900, cacheReadTokens: 100, outputTokens: 70, reasoningTokens: 40 }, tools: [
    ['bash', { command: 'cd x && npm test' }, 1000, 'boom\n[exit code: 1]'], ['read', { file_path: '/a/b.js' }, 300], ['skill', { name: 'tdd' }, 100, 'the skill body']] });
  log.reply({ wait: 100, write: 100, usage: { inputTokens: 50, cacheReadTokens: 1000, outputTokens: 10 } });
  log.end();
  const f = fold(log);
  const day = dayIn(f);
  assert.equal(day.turns, 1); assert.equal(day.steps, 2); assert.equal(day.asks, 1);
  assert.deepEqual({ ...day.time }, { wait: 500, write: 700, tools: 1000, user: 0, rest: 0 });
  assert.deepEqual(day.tools.bash, { n: 1, bad: 1, ms: 1000, last: T0 + 1000 });
  assert.equal(day.tools.read.bad, 0);
  assert.deepEqual(Object.keys(day.programs), ['npm']);
  assert.equal(day.programs.npm.bad, 1);
  assert.equal(day.skills.tdd.n, 1);
  const [bucket] = hours(f);
  assert.equal(bucket.n, 2);
  assert.equal(total(bucket.parts), 900 + 100 + 70 + 50 + 1000 + 10);
  assert.ok(bucket.parts.ot >= 40 && bucket.parts.sk > 0 && bucket.parts.tr > 0 && bucket.parts.td > 0 && bucket.parts.um > 0);
  assert.deepEqual(JSON.parse(Object.keys(f.s.hours)[0]).slice(1), ['deepseek', 'deepseek-v4.1-pro']);
});

test('time: tools side by side count once; an approval and a question are the user\'s; a crash closes the turn where it stopped', () => {
  const log = new Log('t', { at: T0 });
  log.begin('go');
  log.reply({ wait: 100, write: 0, tools: [['read', {}, 400], ['grep', {}, 600], ['ask_user_question', {}, 2000]] });
  log.end();
  const f = fold(log);
  // 600 ms of the two tools fall inside the 2 s the question was open: they are the user's time, and counted once.
  assert.deepEqual({ ...dayIn(f).time }, { wait: 100, write: 0, tools: 0, user: 2000, rest: 0 });

  const asked = new Log('a', { at: T0 });
  asked.begin('go');
  asked.add('step/start', { turn: 1, step: 1 });
  asked.add('assistant/message', { turn: 1, step: 1, message: { role: 'assistant', source: { kind: 'model', provider: 'x', model: 'y' }, content: [{ type: 'tool-call', id: 'c', name: 'bash', arguments: '{"command":"ls"}' }] }, stream: [] }, { after: 500, surfaceOp: 'append' });
  asked.add('tool/call', { turn: 1, step: 1, callId: 'c', name: 'bash', arguments: '{"command":"ls"}' });
  asked.add('approval/asked', { id: 'q', toolName: 'bash', callId: 'c' }, { after: 10 });
  asked.add('approval/decided', { id: 'q', outcome: 'allow' }, { after: 5000 });
  asked.add('tool/result', { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c', content: [{ type: 'text', text: 'ok' }] } }, { after: 90, surfaceOp: 'append' });
  asked.add('step/end', { turn: 1, step: 1 });
  asked.add('turn/end', { turn: 1, reason: { kind: 'interrupted' } }, { after: 86_400_000 });
  const g = fold(asked);
  assert.deepEqual({ ...dayIn(g).time }, { wait: 500, write: 0, tools: 100, user: 5000, rest: 0 });
});

test('a fork counts only what is its own; the parent\'s part fills the context', () => {
  const log = new Log('child', { at: T0, isSeeded: true, parentSession: 'p', origin: 'side' });
  log.begin('parent words '.repeat(50)).reply({ tools: [['bash', { command: 'ls' }]] }).end();
  log.add('session/end-seed', { inherited: true });
  const inherited = fold(log);
  assert.equal(Object.keys(inherited.s.days).length + Object.keys(inherited.s.hours).length, 0);
  assert.ok(inherited.context().um > 100);
  log.begin('mine').reply({ usage: { inputTokens: 1000, outputTokens: 5 } }).end();
  const f = fold(log);
  assert.equal(dayIn(f).turns, 1);
  assert.equal(dayIn(f).tools.bash, undefined);
  assert.equal(hours(f)[0].n, 1);
  assert.equal(f.s.head.parent, 'p');
});

test('compaction and pruning take the replaced messages out of the context; writing the summary is a call', () => {
  const log = new Log('c', { at: T0 });
  log.begin('long text '.repeat(400)).reply().end();
  const before = fold(log).context().um;
  log.add('compaction/start', { compactionId: 'k', turn: null });
  log.add('compaction/summary', { compactionId: 'k', summary: [], shadowedTokenCount: 1000, provider: 'deepseek', model: 'm', usage: { inputTokens: 700, outputTokens: 30 } });
  const [first, last] = [log.events.find((e) => e.surfaceOp), log.events.findLast((e) => e.surfaceOp)];
  log.say('short', { kind: 'compact-checkpoint' }, { op: 'replace', startSeq: first.seq, endSeq: last.seq });
  log.add('compaction/end', { compactionId: 'k', turn: null });
  const f = fold(log, { detail: true });
  assert.ok(before > 900);
  assert.deepEqual(Object.keys(f.context()), ['ij']);
  assert.equal(dayIn(f).compactions, 1);
  assert.equal(hours(f).reduce((n, b) => n + b.n, 0), 2);
  assert.equal(f.lists().events.find((e) => e.kind === 'compaction').tokens, 1000);
});

test('nothing of the conversation is in what is kept: only names, counts, times and ids', () => {
  const secret = 'S3CRET-数据';
  const log = new Log('p', { at: T0 });
  log.begin(`${secret} question`);
  log.reply({ text: `${secret} answer`, thinking: secret, tools: [
    ['bash', { command: `PASS=${secret} deploy ${secret}`, description: secret }, 50, `${secret}\n[exit code: 2]`], ['write', { file_path: `/x/${secret}.txt`, content: secret }, 50, secret, { meta: { diffs: [{ path: `/x/${secret}.txt`, oldText: null, newText: secret }] } }],
    ['web_search', { query: secret }, 20, secret, { isError: true, error: { name: 'E', code: 'X', reason: secret } }]] });
  log.add('session/title', { title: secret, messageSeqs: [], source: { kind: 'fallback' } });
  log.add('todo/write', { todos: [{ content: secret, status: 'completed' }] });
  log.add('team/task', { task: { id: 't1', subject: secret, description: secret, status: 'pending' } });
  log.add('subagent/catalog', { version: 3, childId: 'c', childCreatedAt: 1, name: 'worker', mode: 'continuable', label: secret });
  log.say(secret, { kind: 'agent-instructions', changes: [{ path: secret }] });
  log.end();
  const f = fold(log, { detail: true });
  assert.doesNotMatch(JSON.stringify([f.state(), brief(f)]), /S3CRET/);
  // The page's lists name files (their paths only); no list holds a command line, a result or a message.
  const { files, ...lists } = f.lists();
  assert.doesNotMatch(JSON.stringify(lists), /S3CRET/);
  assert.deepEqual(files.map(({ path: file, w, added, removed }) => [file, w, added, removed]), [[`/x/${secret}.txt`, 1, 1, 0]]);
});

test('events that are unknown, misshapen or named like object internals do no harm', () => {
  const log = new Log('odd', { at: T0 });
  log.begin('x').reply({ tools: [['__proto__', {}], ['constructor', {}]] }).end();
  for (const [type, data] of [['future/event', { a: 1 }], ['assistant/message', null], ['assistant/message', { message: 5, usage: { inputTokens: 'many' } }], ['tool/result', {}], ['user/message', undefined], ['request/header', { header: { tools: [null, 7] } }],
    ['step/end', {}], ['turn/end', {}], ['approval/decided', {}], ['tool/call', {}], ['compaction/summary', { usage: { inputTokens: -5 } }], ['team/task', {}]]) log.add(type, data, { surfaceOp: 'append' });
  const f = fold(JSON.parse(JSON.stringify(log)));
  const again = new Fold({ state: JSON.parse(JSON.stringify(f.state())) });
  assert.equal(again.s.days[dayOf(T0)].tools.__proto__.n, 1);
  assert.equal(again.s.days[dayOf(T0)].tools.constructor.n, 1);
});

test('random logs: the classes add up to the tokens, the phases to the turns, and reading in pieces gives the same', () => {
  for (let seed = 1; seed <= 150; seed += 1) {
    const rnd = random(seed);
    const { log, truth } = randomLog(rnd, `r${seed}`);
    const f = fold(log);
    const buckets = hours(f);
    assert.equal(buckets.reduce((n, b) => n + b.n, 0), truth.calls, `seed ${seed}`);
    for (const b of buckets) assert.equal(total(b.parts), b.i + b.o + b.cr + b.cw, `seed ${seed}`);
    assert.equal(buckets.reduce((n, b) => n + total(b.parts), 0), truth.tokens);
    const days = Object.values(f.s.days);
    assert.equal(days.reduce((n, d) => n + Object.values(d.tools).reduce((m, t) => m + t.n, 0), 0), truth.tools);
    assert.equal(days.reduce((n, d) => n + d.turns, 0), truth.turns);
    for (const d of days) for (const key of TIME_PARTS) assert.ok(d.time[key] >= 0);
    assert.equal(days.reduce((n, d) => n + TIME_PARTS.reduce((m, key) => m + d.time[key], 0), 0), truth.wall, `seed ${seed}`);
    // Stopped after any event, stored as JSON, and gone on.
    let g = new Fold();
    g.take(log.head);
    for (const event of log.events) { if (rnd.next() < 0.2) g = new Fold({ state: JSON.parse(JSON.stringify(g.state())) }); g.take(event); }
    assert.deepEqual(JSON.parse(JSON.stringify([g.state(), brief(g)])), JSON.parse(JSON.stringify([f.state(), brief(f)])), `seed ${seed}`);
  }
});

test('a log cut back and written on differently is noticed', () => {
  const log = new Log('w', { at: T0 });
  log.begin('x').reply().end();
  const f = fold(log);
  assert.throws(() => f.take(log.events[3]), { code: 'REWOUND' });
});

test('the lists of one session: steps, files, commands, context, each capped with what was dropped', () => {
  const log = new Log('d', { at: T0 });
  log.use('a', 'm1', [{ name: 'bash', description: 'x'.repeat(400) }, { name: 'read' }]);
  log.begin('go');
  const diff = { path: '/a.js', oldText: 'one\ntwo\nthree', newText: 'one\n2\n2b\nthree' };
  log.reply({ tools: [['edit', { file_path: '/a.js', old_string: 'two', new_string: '2' }, 5, 'ok', { meta: { diffs: [diff] } }], ['read', { file_path: '/a.js' }], ['grep', { pattern: 'x', path: '/src' }], ['apply_patch', { input: '*** Begin Patch\n*** Add File: /n.js\n+a\n*** End Patch' }]] });
  log.use('a', 'm2');
  for (let k = 0; k < 520; k += 1) log.reply({ tools: [['bash', { command: 'ls' }, 1]] });
  log.end();
  const lists = fold(log, { detail: true }).lists();
  assert.equal(lists.steps.length, 521);
  assert.deepEqual([lists.commands.length, lists.dropped.commands], [500, 20]);
  const file = lists.files.find((f) => f.path === '/a.js');
  assert.deepEqual([file.r, file.w, file.added, file.removed], [1, 1, 2, 1]);
  assert.deepEqual(lists.files.map((f) => f.path).sort(), ['/a.js', '/n.js', '/src']);
  assert.equal(lists.items.length, 300);
  assert.ok(lists.itemCount > 300);
  assert.ok(lists.events.some((e) => e.kind === 'model' && e.from === 'm1' && e.name === 'm2'));
  for (const step of lists.steps) assert.equal(total(step.parts), step.input + step.output + step.cacheRead + step.cacheWrite);
});
