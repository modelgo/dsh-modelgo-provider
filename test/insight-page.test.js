/** The Insight tab as the page draws it, on made-up sessions read by the real fold. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadClient } from './support/browser.js';
import { insightData } from './support/insight-data.js';

const CONFIG = 'plugins.bundle.config#@model-go/dsh-modelgo-provider';
const data = insightData();
const LINKS = { zh: { insight: 'https://console.modelgo.ai/api-keys?utm_content=plugin_insight' }, en: { insight: 'https://console.modelgo.ai/api-keys?utm_content=plugin_insight' } };
const BASE = { links: LINKS, models: { models: [], showNew: true, untouched: true, pinned: 0, writable: true }, image: { available: true, enabled: false, model: '', dir: '/images', models: [], unread: 0 } };
async function open(lang = 'en', { answer, ...options } = {}) {
  const client = loadClient({ lang, titles: data.titles, services: ['connection', 'uiConversation', 'sessions'], ...options, answer: async (name, payload) => ({ ok: true, value: answer?.(name, payload) ?? (/^insight/.test(name) ? data.answer(name, payload) : BASE[name] ?? {}) }) });
  const page = client.mount(CONFIG, { view: 'page' });
  await page.settle();
  const asked = () => client.calls.filter((c) => /insight(?!Text)/i.test(c.method));
  const before = asked().length;
  const tab = page.find((n) => n.props.id === 'mgo-tab-insight')[0];
  tab.props.onClick();
  await page.settle();
  // The other tabs stay mounted: only what is in this one counts.
  const inside = (test_) => { const panel = page.find((n) => n.props.id === 'mgo-panel-insight')[0]; const own = new Set(); const walk = (node) => { if (Array.isArray(node)) node.forEach(walk); else if (node && typeof node === 'object') { own.add(node); walk(node.children); } }; walk(panel); return page.find(test_).filter((n) => own.has(n)); };
  const press = async (test_) => { const found = inside((n, text) => n.type === 'button' && test_(n, text)); assert.ok(found.length, String(test_)); found[0].props.onClick(); await page.settle(); };
  const box = (key) => page.find((n) => n.props['data-insight'] === key)[0];
  const words = (node) => (Array.isArray(node) ? node.map(words).join(' ') : node && typeof node === 'object' ? words(node.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '').replace(/\s+/g, ' ').trim();
  return { client, page, asked, before, press, box, words, inside, panel: () => words(page.find((n) => n.props.id === 'mgo-panel-insight')[0]) };
}

test('nothing is asked before the tab is opened; then the range\'s figures', async () => {
  const { page, asked, before, press, panel } = await open();
  assert.equal(before, 0);
  assert.equal(asked()[0].payload.range, '30d');
  for (const title of ['All sessions', 'Tokens used', 'Usage over time', 'Activity', 'Token breakdown', 'Time breakdown', 'Projects', 'Skills loaded', 'Tool calls', 'Commands', 'Sessions']) assert.ok(page.text().includes(title), title);
  await press((n, text) => text === 'All');
  assert.equal(asked().at(-1).payload.range, 'all');
  assert.doesNotMatch(panel(), /undefined|NaN|\[object/);
});

test('the saving: about signs, currencies apart, what has no figure is counted, and a way to ModelGo', async () => {
  for (const lang of ['en', 'zh']) {
    const { page, press, box, words } = await open(lang);
    await press((n, text) => text === (lang === 'zh' ? '全部' : 'All'));
    const text = words(box('saving'));
    const { elsewhere } = data.answer('insight', { range: 'all' });
    assert.equal(elsewhere.money.length, 2);
    const sums = page.find((n) => /^mgo-in-sum( |$)/.test(n.props.className ?? '')).map(words);
    assert.equal(sums.length, 2);
    assert.ok(sums.some((s) => /^≈ \$\d/.test(s)) && sums.some((s) => /^≈ [\d.]+ CNY$/.test(s)), String(sums));
    for (const amount of text.match(/(\S+ )(?:\$[\d.]+|[\d.]+ CNY)/g)) assert.match(amount, /^≈ /, `${lang}: ${amount}`);
    assert.match(text, lang === 'zh' ? /次在本地或内网运行/ : /run on this computer or a private network/);
    assert.match(text, lang === 'zh' ? /没有调用当时的价格/ : /without a price of their time/);
    assert.ok(!text.includes('home-made'));
    const link = page.find((n) => n.type === 'a' && /plugin_insight/.test(n.props.href ?? ''));
    assert.equal(link.length, 1);
  }
});

test('nothing to compare is said in words, never as an amount', async () => {
  const bare = (over, more) => (name, payload) => (name === 'insight' ? { ...data.answer(name, payload), elsewhere: { calls: 4, tokens: 9, compared: 0, money: [], models: [], none: { model: 4, time: 0, rule: 0, empty: 0 }, ...over }, modelgo: { calls: 0, unpriced: 0, money: [] }, ...more } : undefined);
  const saving = async (over, more) => { const { box, words } = await open('en', { answer: bare(over, more) }); return words(box('saving')); };
  assert.match(await saving({}), /so no amount is given.*4 on models without a checked official price/);
  assert.match(await saving({}, { pricing: false }), /Cost estimates are off/);
  assert.match(await saving({ calls: 0, none: {} }), /went through ModelGo/);
  assert.doesNotMatch(await saving({}), /\$|≈/);
  const dearer = await saving({ compared: 4, money: [{ currency: 'USD', calls: 4, official: 1, modelgo: 1.5, saved: -0.5 }], models: [{ id: 'gpt-5', currency: 'USD', calls: 4, official: 1, modelgo: 1.5, saved: -0.5 }], none: {} });
  assert.match(dearer, /would cost about/);
  assert.doesNotMatch(dearer, /save about/);
});

test('a session card says what ModelGo would save, and as plainly what it would cost more', async () => {
  for (const [lang, more, less] of [['en', /≈ \$1\.50 more/, /Saving ≈ \$2\.25/], ['zh', /多花 ≈ \$1\.50/, /省 ≈ \$2\.25/]]) {
    const money = (saved) => [{ currency: 'USD', calls: 1, official: 5, modelgo: 5 - saved, saved }];
    const { inside, words } = await open(lang, { answer: (name, payload) => {
      if (name !== 'insight') return undefined;
      const value = data.answer(name, payload);
      return { ...value, sessions: value.sessions.slice(0, 3).map((row, k) => ({ ...row, money: [money(-1.5), money(2.25), money(0)][k] })) };
    } });
    const cards = inside((n) => n.props.className === 'mgo-in-card').map(words);
    assert.equal(cards.length, 3);
    assert.equal(cards.filter((text) => more.test(text)).length, 1, String(cards));
    assert.equal(cards.filter((text) => less.test(text)).length, 1, String(cards));
    const loss = inside((n, text) => n.type === 'span' && more.test(text ?? '') && /mgo-in-(more|less)/.test(n.props.className ?? ''));
    assert.deepEqual(loss.map((n) => n.props.className), ['mgo-in-more']);
  }
});

test('usage that was not reported is said by how many calls; none, nothing is said', async () => {
  const saying = async (lang, unmetered, retries) => { const { box, words } = await open(lang, { answer: (name, payload) => { if (name !== 'insight') return undefined; const value = data.answer(name, payload); return { ...value, total: { ...value.total, unmetered, retries } }; } }); return box('unmetered') && words(box('unmetered')); };
  assert.equal(await saying('en', 2, 1), 'Usage not counted: 2 calls that reported no usage, 1 failed or interrupted attempt.');
  assert.equal(await saying('zh', 1, 3), '没有计入用量：1 次调用没有报告用量、3 次失败或中断的尝试。');
  assert.equal(await saying('zh', 0, 3), '没有计入用量：3 次失败或中断的尝试。');
  assert.equal(await saying('en', 0, 0), undefined);
});

test('no log could be read: that is said, and not that there are no sessions', async () => {
  const empty = (progress) => open('en', { answer: (name, payload) => (name === 'insight' ? { ...data.answer(name, payload), since: undefined, total: { ...data.answer(name, payload).total, sessions: 0 }, progress: { running: false, total: 4, done: 4, sessions: 4, read: 0, failed: 0, large: 0, bad: 0, ...progress } } : undefined) });
  for (const left of [{ failed: 4 }, { large: 4 }]) {
    const { panel } = await empty(left);
    assert.match(panel(), /4 session logs/);
    assert.doesNotMatch(panel(), /No sessions yet/);
  }
  assert.match((await empty({ sessions: 0 })).panel(), /No sessions yet/);
});

test('cleared by another window while this one reads: said, and not read again by itself', async () => {
  const due = [];
  let cleared = false;
  const reading = insightData({ reading: true, count: 8 });
  const { asked, page, panel } = await open('en', { timers: { setTimeout: (run, ms) => { due.push([run, ms]); return due.length; }, clearTimeout() {} }, answer: (name, payload) => (name === 'insight' ? { ...reading.answer(name, payload), ...(cleared ? { cleared: true, progress: { running: false } } : {}) } : undefined) });
  assert.equal(asked().at(-1).payload.poll, undefined);
  cleared = true;
  due.filter(([, ms]) => ms === 1500).at(-1)[0]();
  await page.settle();
  assert.equal(asked().at(-1).payload.poll, true);
  assert.match(panel(), /Cleared\. The session logs were not touched/);
  const n = asked().length;
  const polls = due.filter(([, ms]) => ms === 1500).length;
  await page.settle();
  assert.deepEqual([asked().length, due.filter(([, ms]) => ms === 1500).length], [n, polls]);
});

test('a name in a ranking, a model, a project or a day narrows what is shown, and can be undone', async () => {
  const { page, asked, press, box, words, inside } = await open();
  await press((n, text) => text === 'All');
  await press((n) => n.props['aria-pressed'] !== undefined && /^bash ×/.test(words(n)));
  assert.deepEqual(asked().at(-1).payload.filter, { kind: 'tool', name: 'bash' });
  assert.match(words(box('sessions')), /Only sessions that used "bash"/);
  await press((n, text) => text === 'Show all sessions');
  assert.equal(asked().at(-1).payload.filter, undefined);
  await press((n) => n.props['aria-pressed'] !== undefined && /^storefront ×/.test(words(n)));
  assert.deepEqual(asked().at(-1).payload.filter, { kind: 'project', name: '/Users/me/dev/storefront' });
  assert.match(words(box('sessions')), /Only project "storefront"/);
  const day = inside((n) => n.type === 'button' && /mgo-heat-day/.test(n.props.className ?? '')).at(-1);
  day.props.onClick();
  await page.settle();
  const last = asked().at(-1).payload;
  assert.deepEqual([last.range, last.from === last.to], ['custom', true]);
  await press((n) => n.props['aria-label'] === `Stop showing only ${last.from}`);
  assert.equal(asked().at(-1).payload.range, '30d');
});

test('sessions: a page of cards at a time, searched, sorted, narrowed to a project; each says what was last asked in it', async () => {
  const { client, press, words, page, inside } = await open('en');
  await press((n, text) => text === 'All');
  const cards = () => inside((n) => n.props.className === 'mgo-in-card');
  const find = async (value) => { inside((n) => n.props.type === 'search').at(-1).props.onChange({ target: { value } }); await page.settle(); };
  assert.equal(cards().length, 12);
  assert.ok(cards().every((c) => /Last message please look at this/.test(words(c))));
  assert.ok(client.calls.filter((c) => c.method === 'modelgo.insightText').every((c) => c.payload.last === true && c.payload.sessionIds.length <= 12));
  const first = words(cards()[0]);
  await press((n) => n.props['aria-label'] === 'Next page');
  assert.notEqual(words(cards()[0]), first);
  await find('flaky');
  assert.ok(cards().length && cards().every((c) => words(c).includes('Fix flaky')));
  await find('no such words');
  assert.equal(cards().length, 0);
  assert.match(page.text(), /No session matches/);
  await find('');
  await press((n, text) => text === 'Total tokens');
  const tokens = data.answer('insight', { range: 'all' }).sessions.map((row) => row.tokens).sort((a, b) => b - a);
  assert.ok(tokens[0] > tokens[1]);
  await press((n) => n.props.className === 'mgo-in-chip' && n.props.title === '/Users/me/dev/docs');
  assert.ok(cards().length && cards().every((c) => / docs /.test(words(c))));
});

test('one session: its sections, one call picked, text shown only once it is opened', async () => {
  const { client, press, box, words, page, inside, panel } = await open('en', { services: ['connection', 'uiConversation', 'sessions', 'uiWorkspace'], workspace: { startSession() {}, openSession(id) { this.opened = id; } } });
  await press((n, text) => text === 'All');
  await press((n) => n.props.className === 'mgo-in-card');
  for (const key of ['stats', 'parts', 'time', 'now', 'steps', 'browser', 'events', 'files', 'commands', 'saving']) assert.ok(box(key), key);
  const texts = () => client.calls.filter((c) => c.method === 'modelgo.insightText' && !c.payload.last);
  // The picked call's own lines, and nothing else.
  assert.equal(texts().length, 1);
  assert.ok(texts()[0].payload.seqs.length <= 2);
  const bars = inside((n) => n.props.className === 'hit' && n.type === 'rect');
  bars[1].props.onClick();
  await page.settle();
  const step = inside((n) => n.props['data-step'])[0];
  assert.match(words(step), /Turn 1, step 2 of \d+/);
  assert.match(words(step), /System prompt/);
  for (const view of ['Change', 'Turns', 'DNA mode', 'Overview', 'Full', 'Steps']) await press((n, text) => text === view);
  for (const curve of ['speed', 'hit', '', 'ms']) { inside((n) => n.type === 'select' && n.props['aria-label'] === 'Curve')[0].props.onChange({ target: { value: curve } }); await page.settle(); }
  // The system prompt: what goes before and after DSH's own text, and the share each takes.
  const open_ = async (test_) => { const found = inside((n) => n.type === 'button' && n.props['aria-expanded'] !== undefined && test_(words(n))); assert.ok(found.length, String(test_)); found[0].props.onClick(); await page.settle(); };
  await open_((text) => /^System prompt/.test(text));
  await open_((text) => /^System prompt/.test(text) && !/item/.test(text));
  assert.match(words(box('browser')), /Put together from 3 sections.*Prefix ≈ \S+ [\d.]+%.*harness:rules ≈ \S+ [\d.]+%.*Suffix ≈ \S+ [\d.]+%/);
  const n = texts().length;
  await open_((text) => /^Prefix/.test(text));
  assert.equal(texts().length, n + 1);
  assert.match(words(box('browser')), /before before/);
  assert.doesNotMatch(words(box('browser')), /rule rule/);
  assert.doesNotMatch(panel(), /undefined|NaN|\[object/);
  await press((_, text) => text === 'Open session');
  await press((_, text) => text === 'Back to Insight');
  assert.ok(box('sessions'));
});

test('a team: who started whom, how each grew, what they told each other, their tasks and files', async () => {
  for (const [lang, all, team, words_] of [['en', 'All', 'Fleet', [/Lead/, /reviewer/, /Hand-over/, /Report/, /Looked at 3 files, nothing left to fix\./, /Check the coupon change/]], ['zh', '全部', '智能体协作', [/reviewer/, /Looked at 3 files/]]]) {
    const { press, box, words, inside, panel, page } = await open(lang);
    await press((n, text) => text === all);
    await press((n) => n.props.className === 'mgo-in-card');
    await press((n) => n.props['data-pick'] === 'team');
    for (const key of ['team', 'growth', 'spent', 'graph', 'lanes', 'tasks', 'talks', 'team-files']) assert.ok(box(key), `${lang} ${key}`);
    for (const word of words_) assert.match(panel(), word);
    assert.doesNotMatch(panel(), /undefined|NaN|\[object/);
    // An agent in the drawing opens its own context.
    inside((n) => /^mgo-in-agent/.test(n.props.className ?? '') && /reviewer/.test(words(n)))[0].props.onClick();
    await page.settle();
    assert.ok(box('steps'));
  }
});

test('the cost of the chart: a bar only where a call has a price, each currency on its own', async () => {
  const at = (series) => (name, payload) => { if (name !== 'insight') return undefined; const value = data.answer(name, payload); return { ...value, total: { ...value.total, cost: { calls: 9, priced: series.length, money: ['USD', 'CNY'].map((currency) => ({ currency, cost: series.flat().filter((m) => m.currency === currency).reduce((n, m) => n + m.cost, 0) })).filter((m) => m.cost) } }, series: { unit: 'day', points: value.series.points.map((p, k) => ({ ...p, cost: { calls: p.calls, priced: 0, money: series[k] ?? [] } })) } }; };
  const bars = async (series) => { const { inside, box, words } = await open('en', { answer: at(series) }); return [inside((n) => n.props['data-cost']).map((n) => n.props['data-cost']), words(box('usage'))]; };
  const [none, said] = await bars([]);
  assert.deepEqual(none, []);
  assert.match(said, /Cost: no call with a price/);
  assert.doesNotMatch(said, /\$|≈/);
  const [two, both] = await bars([[{ currency: 'USD', cost: 1 }], [{ currency: 'CNY', cost: 30 }, { currency: 'USD', cost: 2 }]]);
  assert.deepEqual([...two].sort(), ['CNY', 'USD', 'USD']);
  assert.match(both, /Cost in USD.*Cost in CNY|Cost in CNY.*Cost in USD/);
});

test('while logs are read the page asks again and says how far it is; what was left out is counted', async () => {
  const due = [];
  const reading = insightData({ reading: true, count: 8 });
  const { asked, page } = await open('en', { timers: { setTimeout: (run, ms) => { due.push([run, ms]); return due.length; }, clearTimeout() {} }, answer: (name, payload) => (name === 'insight' ? reading.answer(name, payload) : undefined) });
  assert.match(page.text(), /Reading session logs in the background: 3 of 8/);
  assert.match(page.text(), /2 session logs are too large and not counted; 1 session log could not be read and is not counted; 3 damaged records were skipped/);
  const n = asked().length;
  due.filter(([, ms]) => ms === 1500).at(-1)[0]();
  await page.settle();
  assert.equal(asked().length, n + 1);
});

test('clearing asks first; off reads nothing and can be turned on again; a DSH without logs says so', async () => {
  let enabled = true;
  const answer = (name, payload) => { if (name === 'setInsight') { enabled = payload.enabled; return { cleared: !enabled }; } if (name === 'insightClear') return { cleared: true }; return name === 'insight' && !enabled ? { available: true, enabled: false, writable: true } : undefined; };
  const { page, asked, press } = await open('en', { answer });
  await press((n, text) => text === 'Clear Insight figures');
  assert.ok(!asked().some((c) => c.method === 'modelgo.insightClear'));
  await press((n, text) => text === 'Clear them');
  assert.ok(asked().some((c) => c.method === 'modelgo.insightClear'));
  assert.match(page.text(), /Cleared\. The session logs were not touched/);
  await press((n, text) => text === 'Turn Insight off');
  assert.match(page.text(), /Insight is off.*Turned off\. The figures and prices kept have been deleted/);
  await press((n, text) => text === 'Turn Insight on');
  assert.match(page.text(), /Token breakdown/);
  const none = await open('zh', { answer: (name) => (name === 'insight' ? { ...data.answer(name, {}), total: { sessions: 0 }, since: undefined, progress: { running: false, problem: 'UNSUPPORTED' } } : undefined) });
  assert.match(none.page.text(), /没有提供会话日志/);
});

test('the session\'s ModelGo tab has the same view, read only once it is unfolded', async () => {
  const total = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0, tokens: 0 };
  let off = false;
  const client = loadClient({ titles: data.titles, services: ['connection', 'uiConversation', 'sessions'], answer: async (name, payload) => ({ ok: true, value: name === 'insightSession' ? (off ? { found: false, enabled: false } : data.answer(name, payload)) : name === 'pricing' ? { enabled: true, currency: 'USD', prices: {} } : name === 'sessionUsage' ? { enabled: true, currency: 'USD', total, byModel: [], calls: [], timing: {} } : BASE[name] ?? {} }) });
  await new Promise((done) => setTimeout(done, 20));
  const slot = [...client.slots.keys()].find((key) => key.startsWith('conversation.view#'));
  const asked = () => client.calls.filter((c) => c.method === 'modelgo.insightSession');
  for (const [turnedOff, words] of [[false, /Current context .* Context timeline/], [true, /Insight is off\. Turn it on/]]) {
    off = turnedOff;
    const view = client.mount(slot, { sessionId: 'sess-0' });
    await view.settle();
    const before = asked().length;
    assert.match(view.text(), /Context insight/);
    assert.doesNotMatch(view.text(), /Current context/);
    view.find((n) => n.type === 'details').at(-1).props.onToggle({ currentTarget: { open: true } });
    await view.settle();
    assert.equal(asked().length, before + 1);
    assert.deepEqual(asked().at(-1).payload, { sessionId: 'sess-0' });
    assert.match(view.text(), words);
  }
});
