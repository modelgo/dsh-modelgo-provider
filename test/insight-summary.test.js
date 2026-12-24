/** The Insight page's figures (lib/insight-summary.js): every total is the sum of what is shown beside it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Fold, brief } from '../lib/insight-fold.js';
import { comparer } from '../lib/insight-price.js';
import { RANK_MAX, sessionInsight, shares, summarizeInsight } from '../lib/insight-summary.js';
import { compareUnits } from '../lib/usage.js';
import { Log, random, randomLog } from './support/session-log.js';

const NOW = new Date(2026, 11, 24, 15, 30).getTime();
const HALF = 'anthropic/claude-opus-5.5';
const model = (currency, input, output) => ({ p: { currency, input, output, cacheRead: input / 10, cacheWrite: input }, o: { currency, input: input * 2.5, output: output * 1.7, cacheRead: input / 4, official: true, from: 'catalog' } });
const readings = [{ from: 0, to: NOW, models: { 'claude-opus-5.5': model('USD', 2.03, 10.7), 'deepseek-v4.1-pro': model('CNY', 1.37, 4.11) } }];
const session = (log, detail) => { const f = new Fold({ compare: comparer(readings), detail }); f.take(log.head); for (const event of log.events) f.take(event); return { id: log.id, sum: JSON.parse(JSON.stringify(brief(f))), lists: detail && f.lists() }; };
const add = (list, by) => list.reduce((n, row) => n + by(row), 0);
const units = (n) => Math.round(n * 1e8);

test('shares add up to 100, to one decimal', () => {
  const rnd = random(3);
  for (let k = 0; k < 1000; k += 1) {
    const amounts = Array.from({ length: 1 + rnd.int(12) }, () => rnd.int(3) * rnd.int(1e6));
    const of = shares(amounts);
    assert.equal(Math.round(add(of, (n) => n * 10)), amounts.some(Boolean) ? 1000 : 0);
    amounts.forEach((n, i) => { if (!n) assert.equal(of[i], 0); });
  }
  assert.deepEqual(shares([1, 1, 1]), [33.4, 33.3, 33.3]);
});

test('random sessions: tokens, calls, time and money add up however they are split', () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const rnd = random(seed * 31);
    const logs = Array.from({ length: 1 + rnd.int(9) }, (_, k) => randomLog(rnd, `s${k}`, { cwd: rnd.pick(['/a', '/b', undefined]), ...(k && rnd.next() < 0.4 ? { origin: 'subagent', parentSession: `s${rnd.int(k + 1)}` } : {}) }));
    const sessions = logs.map(({ log }) => session(log));
    const usage = Array.from({ length: rnd.int(30) }, () => ({ t: NOW - rnd.int(9 * 86_400_000), m: 'gpt-5', i: 1, o: 1, cr: 0, cw: 0, ...(rnd.next() < 0.8 ? { c: rnd.next() / 7, cur: rnd.pick(['USD', 'CNY']) } : {}) }));
    for (const options of [{ range: 'today' }, { range: '7d' }, { range: '30d' }, { range: 'all' }, { range: 'custom', from: '2026-12-21', to: '2026-12-22' }, { range: 'custom', from: '2026-12-21', to: '2026-12-21' }]) {
      const s = summarizeInsight(sessions, { now: NOW, usage, ...options });
      const at = `seed ${seed} ${JSON.stringify(options)}`;
      const { total } = s;
      assert.equal(total.tokens, total.input + total.output + total.cacheRead + total.cacheWrite, at);
      assert.equal(add(s.parts, (p) => p.tokens), total.tokens, at);
      for (const split of [s.providers, s.models, s.projects, s.series.points, s.sessions]) { assert.equal(add(split, (r) => r.tokens), total.tokens, at); assert.equal(add(split, (r) => r.calls), total.calls, at); }
      for (const split of [s.parts, s.providers, s.models, s.projects, s.time.rows]) if (add(split, (r) => r.tokens ?? r.ms)) assert.equal(Math.round(add(split, (r) => r.share * 10)), 1000, at);
      assert.equal(add(s.time.rows, (r) => r.ms), s.time.total);
      assert.equal(total.toolCalls, s.tools.calls);
      assert.equal(s.sessions.length + add(s.sessions, (r) => r.agents), total.sessions + total.agents);
      assert.equal(total.own + s.elsewhere.tokens, total.tokens, at);
      // Money: every call elsewhere is either compared or counted by why not; currencies stay apart.
      const e = s.elsewhere;
      assert.equal(e.compared + add(Object.values(e.none), (n) => n), e.calls, at);
      assert.equal(add(e.money, (m) => m.calls), e.compared);
      assert.equal(new Set(e.money.map((m) => m.currency)).size, e.money.length);
      for (const m of e.money) {
        assert.equal(units(m.saved), units(m.official) - units(m.modelgo));
        for (const rows of [e.models, s.sessions.flatMap((r) => r.money)]) {
          const mine = rows.filter((r) => r.currency === m.currency);
          for (const key of ['calls', 'official', 'modelgo', 'saved']) assert.equal(add(mine, (r) => (key === 'calls' ? r.calls : units(r[key]))), key === 'calls' ? m.calls : units(m[key]), `${at} ${key}`);
        }
      }
      for (const m of s.modelgo.money) assert.ok(Number.isFinite(m.cost));
    }
    // Everything ever, against what went into the logs.
    const all = summarizeInsight(sessions, { now: NOW, range: 'all' });
    assert.equal(all.total.tokens, add(logs, (l) => l.truth.tokens), `seed ${seed}`);
    assert.equal(all.total.calls, add(logs, (l) => l.truth.calls));
    assert.equal(all.time.total, add(logs, (l) => l.truth.wall));
    assert.equal(all.total.toolCalls, add(logs, (l) => l.truth.tools));
  }
});

test('money: what ModelGo\'s own calls cost comes from the usage record, by currency; the others are compared one by one', () => {
  const log = new Log('m', { at: NOW - 3_600_000 });
  log.use('openrouter', HALF).begin().reply({ usage: { inputTokens: 1e6, outputTokens: 0 } }).reply({ usage: { inputTokens: 0, outputTokens: 0 } });
  log.use('ds', 'deepseek-v4.1-pro').reply({ usage: { inputTokens: 1e6, outputTokens: 1e6 } }).use('x', 'homemade-1').reply().use('modelgo', 'gpt-5').reply().end();
  const usage = [{ t: NOW - 60_000, c: 0.1, cur: 'USD' }, { t: NOW - 60_000, c: 0.2, cur: 'USD' }, { t: NOW - 60_000, c: 3, cur: 'CNY' }, { t: NOW - 60_000 }, { t: NOW - 40 * 86_400_000, c: 9, cur: 'USD' }];
  const s = summarizeInsight([session(log)], { now: NOW, range: 'today', usage });
  assert.deepEqual(s.modelgo, { calls: 4, unpriced: 1, money: [{ currency: 'CNY', cost: 3 }, { currency: 'USD', cost: compareUnits(0.3) / 1e8 }] });
  assert.deepEqual(s.elsewhere.none, { model: 1, time: 0, rule: 0, empty: 1 });
  assert.deepEqual(s.elsewhere.models.map((m) => [m.id, m.currency, m.calls]).sort(), [['claude-opus-5.5', 'USD', 1], ['deepseek-v4.1-pro', 'CNY', 1]]);
  const usd = s.elsewhere.money.find((m) => m.currency === 'USD');
  assert.deepEqual([usd.official, usd.modelgo, usd.saved], [5.075, 2.03, 3.045]);
});

test('subagents are listed under the session that started them, however deep; an orphan stands by itself', () => {
  const make = (id, head) => { const log = new Log(id, { at: NOW - 7_200_000, ...head }); log.begin().reply({ usage: { inputTokens: 10, outputTokens: 1 } }).end(); return session(log, id === 'root'); };
  const sub = (parentSession) => ({ origin: 'subagent', parentSession });
  const list = [make('root'), make('a', sub('root')), make('b', sub('a')), make('lost', sub('gone')), make('loop1', sub('loop2')), make('loop2', sub('loop1')), make('side', { origin: 'side', parentSession: 'root' })];
  const s = summarizeInsight(list, { now: NOW });
  assert.equal(add(s.sessions, (r) => r.calls), 7);
  const root = s.sessions.find((r) => r.id === 'root');
  assert.deepEqual([root.agents, root.tokens, root.turns], [2, 33, 1]);
  assert.ok(['lost', 'side'].every((id) => s.sessions.some((r) => r.id === id)));
  const one = sessionInsight('root', list, { sum: list[0].sum, lists: list[0].lists }, { now: NOW });
  assert.deepEqual(one.agents.map((a) => [a.id, a.depth, a.tokens]), [['a', 1, 11], ['b', 2, 11]]);
  assert.equal(one.total.tokens, 11);
  assert.equal(one.steps.length, 1);
  assert.equal(Math.round(add(one.context, (r) => r.share * 10)), 1000);
});

test('a filter narrows the list of sessions and leaves the totals; long rankings say what was left out', () => {
  const a = new Log('a', { at: NOW - 60_000, cwd: '/a' }); a.begin().reply({ tools: [['bash', { command: 'git log' }], ['skill', { name: 'tdd' }]] }).end();
  const b = new Log('b', { at: NOW - 50_000, cwd: '/b' }); b.begin().reply({ tools: Array.from({ length: RANK_MAX + 5 }, (_, k) => [`tool_${k}`, {}, 1]) }).end();
  const list = [session(a), session(b)];
  const all = summarizeInsight(list, { now: NOW });
  for (const [kind, name] of [['tool', 'bash'], ['skill', 'tdd'], ['program', 'git'], ['project', '/a']]) {
    const s = summarizeInsight(list, { now: NOW, filter: { kind, name } });
    assert.deepEqual(s.sessions.map((r) => r.id), ['a'], kind);
    assert.deepEqual(s.total, all.total);
  }
  assert.equal(summarizeInsight(list, { now: NOW, filter: { kind: 'other', name: 'x' } }).sessions.length, 2);
  assert.deepEqual([all.tools.rows.length, all.tools.more, all.tools.calls], [RANK_MAX, 7, RANK_MAX + 7]);
});

test('nothing yet: zeros, whole charts, no money', () => {
  for (const range of ['today', '7d', '30d', 'all', 'custom', 'nonsense']) {
    const s = summarizeInsight([], { now: NOW, range });
    assert.equal(s.total.tokens, 0);
    assert.equal(s.series.points.length, { today: 24, '30d': 30 }[range] ?? 7, range);
    assert.deepEqual([s.elsewhere.money, s.parts, s.sessions], [[], [], []]);
    assert.equal(s.activity.length, 91);
  }
});
