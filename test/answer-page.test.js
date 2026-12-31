/** The answer comparison on the plugin's page: the switch, the tab, the answers side by side (client.js). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { quoteOf, sumQuotes } from '../lib/answer-compare.js';
import { REFUSALS } from '../scripts/mock-gateway.mjs';
import { loadClient } from './support/browser.js';
import { chromePath, measurePages, toHtml } from './support/render.js';

const PAGE = 'plugins.bundle.config#@model-go/dsh-modelgo-provider';
const LANGS = ['zh', 'en', 'ja', 'ko'];
const rates = (input, output) => ({ currency: 'USD', input, output });
const MODELS = [{ id: 'gpt-5', rates: rates(1.25, 10) }, { id: 'claude-sonnet-5', name: 'My Sonnet', rates: rates(3, 15) }, { id: 'glm-5-flash', rates: rates(0.05, 0.2) }, { id: 'deepseek-flash', rates: rates(1, 4) }];
const PICKED = ['gpt-5', 'claude-sonnet-5', 'glm-5-flash'];
const quote = { currency: 'USD', low: 0.003, high: 0.04 };
const ID = 'a'.repeat(16);
const HTML = '<img src="https://evil.example/x.png" onerror="alert(1)"> **bold** ![p](https://evil.example/y.png)';
const RUN = (over = {}) => ({ id: ID, question: 'Why is the sky blue?', cap: 4000, startedAt: Date.UTC(2026, 11, 30, 4), total: quote, elapsed: 4200, running: true, entries: [
  { model: 'gpt-5', state: 'done', quote, text: HTML, from: 0, thinking: 120, firstMs: 640, ms: 3456, output: 360, free: false, about: false, cost: { cost: 0.0042, currency: 'USD' } },
  { model: 'claude-sonnet-5', state: 'running', quote, text: 'Because of', from: 0, thinking: 0, firstMs: 900 },
  { model: 'glm-5-flash', state: 'failed', reason: 'billing_insufficient', quote, text: '', from: 0, thinking: 0, ms: 300, output: 0, free: true, about: false }], ...over });
const textOf = (node) => (Array.isArray(node) ? node.map(textOf).join(' ') : node && typeof node === 'object' ? textOf(node.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '');

/** The page on a Host whose answers the test sets. */
const open = async (lang, over = {}) => {
  const state = { answers: { available: true, enabled: true, writable: true, kept: 0 }, models: { caps: [2000, 4000, 8000], cap: 4000, models: MODELS, picked: PICKED }, runs: [], start: () => ({ ok: true, value: RUN() }), refuse: {}, carry: { sessionId: 'session-new' }, ...over };
  const timers = [];
  const copied = [];
  const nav = [];
  const styles = [];
  const make = () => { const element = { style: {}, classList: { add() {}, remove() {} }, setAttribute() {}, append() {}, appendChild() {}, remove() {}, addEventListener() {} }; styles.push(element); return element; };
  const client = loadClient({
    lang, dom: { body: make(), make }, timers: { setTimeout: (run, ms) => { timers.push({ run, ms }); return timers.length; }, clearTimeout: (n) => { if (timers[n - 1]) timers[n - 1].gone = true; } },
    globals: { navigator: { language: lang, clipboard: { writeText: async (text) => { copied.push(text); } } } },
    workspace: { startSession: (...args) => nav.push(['startSession', ...args]), ...(over.noOpen ? {} : { openSession: (id) => { if (over.shut) throw new Error('no such session'); nav.push(['openSession', id]); } }) },
    ...(over.workspaces ? { workspaces: { list: { getSnapshot: () => ({ phase: 'ready', items: [] }) }, initializeDefault: async () => { nav.push(['initializeDefault']); return over.workspaces(state); } } } : {}),
    session: over.noSelect ? undefined : { selectModel: async (request) => { nav.push(['selectModel', request]); return { ok: true }; } },
    answer: async (name, payload) => {
      if (state.refuse[name] === 'LOST') return { ok: false, error: { message: 'socket hang up' } };
      if (state.refuse[name]) return { ok: false, error: { code: `modelgo/${state.refuse[name]}`, message: 'raw words of the Host' } };
      if (state.hold?.[name]) await state.hold[name];
      const value = {
        answers: () => state.answers, setAnswers: () => { state.answers = { ...state.answers, enabled: payload.enabled }; return {}; }, answerModels: () => state.models,
        answerState: () => ({ run: state.run }), answerStop: () => ({}), answerHistory: () => ({ runs: state.runs }), answerClear: () => { state.runs = []; state.run = undefined; return {}; }, answerContinue: () => (typeof state.carry === 'function' ? state.carry() : state.carry),
        models: () => ({ models: [], showNew: true, untouched: true, pinned: 0, writable: true }), image: () => ({ available: false, enabled: false, model: '', dir: '', models: [], unread: 0 }), account: () => ({ configured: true, source: 'store', masked: 'mgk_…' }),
      };
      if (name === 'answerStart') return state.start(payload);
      return { ok: true, value: value[name]?.() ?? {} };
    },
    credentials: { status: async () => ({ ok: true, value: { configured: true, source: 'store' } }) },
  });
  const page = client.mount(PAGE, { view: 'page' });
  await page.settle();
  const panel = (id) => page.find((n) => n.props.id === `mgo-panel-${id}`)[0];
  const within = (root, check) => { const found = []; const walk = (n) => { if (Array.isArray(n)) n.forEach(walk); else if (n && typeof n === 'object') { if (check(n, textOf(n).trim())) found.push(n); walk(n.children); } }; walk(root); return found; };
  const inTab = (check) => within(panel('answers'), check);
  const press = async (label) => { const [node] = inTab((n, text) => n.type === 'button' && label.test(text)); assert.ok(node, `${lang}: a button ${label}`); assert.ok(!node.props.disabled, `${lang}: ${label} can be pressed`); node.props.onClick(); await page.settle(); };
  const go = async () => { page.find((n) => n.props.id === 'mgo-tab-answers')[0].props.onClick(); await page.settle(); };
  const type = async (value) => { inTab((n) => n.type === 'textarea')[0].props.onChange({ target: { value } }); await page.settle(); };
  const tick = async (ms = 400) => { const due = timers.filter((t) => t.ms === ms && !t.gone && !t.ran).at(-1); assert.ok(due, 'progress is asked for'); due.ran = true; due.run(); await page.settle(); };
  const sent = (name) => client.calls.filter((c) => c.method === `modelgo.${name}`).map((c) => c.payload);
  return { client, page, state, panel, within, inTab, press, go, type, tick, sent, nav, copied, timers, text: () => textOf(panel('answers')).replace(/\s+/g, ' '), css: () => styles.map((element) => element.textContent ?? '').join('\n') };
};
const SEND = { zh: /^发给 3 个模型，约 \$/, en: /^Ask 3 models, about \$/, ja: /^3 個のモデルに送信、約 \$/, ko: /^모델 3개에 보내기, 약 \$/ };
const GO = { zh: /^用这个继续$/, en: /^Continue with this$/, ja: /^これで続ける$/, ko: /^이 모델로 계속$/ };

test('off, there is a card on the Models tab that says what it does, that it costs and who gets the text, and no tab', async () => {
  for (const [lang, words] of [['zh', [/只比文字/, /各收一次费/, /经 ModelGo 发给选中的模型/, /存在这台电脑/]], ['en', [/Text only/, /charged once/, /through ModelGo to the models you choose/, /kept on this computer/]]]) {
    const ui = await open(lang, { answers: { available: true, enabled: false, writable: true, kept: 0 } });
    assert.equal(ui.panel('answers'), undefined);
    const about = textOf(ui.within(ui.panel('models'), (n) => n.props.id === 'mgo-ans-about'));
    for (const word of words) assert.match(about, word, lang);
    const [toggle] = ui.within(ui.panel('models'), (n) => n.props.id === 'mgo-ans-switch');
    assert.equal(toggle.props.checked, false);
    toggle.props.onChange({ target: { checked: true } });
    await ui.page.settle();
    assert.deepEqual(ui.sent('setAnswers').map((p) => ({ ...p })), [{ enabled: true }]);
    assert.ok(ui.panel('answers'), 'the tab is there');
    for (const name of ['answerModels', 'answerStart', 'answerHistory']) assert.equal(ui.sent(name).length, 0, `${name}: nothing is asked before the tab is opened`);
  }
  const none = await open('zh', { answers: { available: false } });
  assert.equal(none.within(none.panel('models'), (n) => n.props.id === 'mgo-ans-switch').length, 0);
});

test('switched off, what is still kept is said and can be deleted', async () => {
  const ui = await open('zh', { answers: { available: true, enabled: false, writable: true, kept: 3 } });
  const card = () => textOf(ui.panel('models'));
  assert.match(card(), /还存着 3 次对比/);
  ui.within(ui.panel('models'), (n, text) => n.type === 'button' && text === '删除它们')[0].props.onClick();
  await ui.page.settle();
  assert.equal(ui.sent('answerClear').length, 1);
});

test('before sending: what each model and all of them may cost, the limit, and that only text is compared, in four languages', async () => {
  for (const [lang, only, cap] of [['zh', /不带工具，不读写文件，也不带上任何会话/, /tokens，含思考/], ['en', /no tools, no reading or writing of files, and nothing from any conversation/, /thinking included/], ['ja', /ツールは使わず、ファイルも読み書きせず/, /思考を含む/], ['ko', /도구를 쓰지 않고, 파일을 읽거나 쓰지 않으며/, /추론 포함/]]) {
    const ui = await open(lang);
    await ui.go();
    assert.match(ui.text(), only);
    assert.match(ui.text(), cap);
    const send = () => ui.inTab((n) => n.type === 'button' && n.props.className === 'mgo-btn primary')[0];
    assert.equal(send().props.disabled, true, 'without a question');
    await ui.type('Why is the sky blue?');
    assert.match(textOf(send()), SEND[lang]);
    assert.equal(ui.inTab((n) => n.props.className === 'mgo-ans-price').filter((n) => /\$/.test(textOf(n))).length, 3);
    assert.equal(ui.sent('answerStart').length, 0);
    await ui.press(SEND[lang]);
    const [payload] = ui.sent('answerStart');
    // The page's sum is the Host's own, else nothing would ever be sent.
    assert.deepEqual({ ...payload.expect }, sumQuotes(PICKED.map((id) => quoteOf(MODELS.find((m) => m.id === id).rates, 'Why is the sky blue?', 4000))));
    assert.deepEqual([payload.question, [...payload.models], payload.cap], ['Why is the sky blue?', PICKED, 4000]);
    assert.match(payload.id, /^[a-f0-9]{16}$/);
  }
});

test('the page counts tokens as the Host does, in any script', async () => {
  const ui = await open('zh');
  await ui.go();
  for (const question of ['天空为什么是蓝的？ why', '😀 emoji', 'a'.repeat(4000), '한국어 질문']) {
    await ui.type(` ${question}\n`);
    await ui.press(SEND.zh);
    assert.deepEqual({ ...ui.sent('answerStart').at(-1).expect }, sumQuotes(PICKED.map((id) => quoteOf(MODELS.find((m) => m.id === id).rates, question, 4000))));
    ui.state.run = RUN({ running: false });
    await ui.tick();
  }
});

test('two or three models, not one and not four; a higher limit costs more; a small balance is pointed out', async () => {
  const ui = await open('zh', { models: { caps: [2000, 4000, 8000], cap: 4000, models: MODELS, picked: PICKED, balance: { amount: 0.05, currency: 'USD' } } });
  await ui.go();
  await ui.type('为什么');
  assert.match(ui.text(), /余额剩 \$0\.05/);
  const label = () => textOf(ui.inTab((n) => n.type === 'button' && n.props.className === 'mgo-btn primary'));
  const was = label();
  await ui.press(/^8,000$/);
  assert.notEqual(label(), was);
  await ui.press(/^更换模型$/);
  const box = (id) => ui.inTab((n) => n.type === 'input' && n.props['aria-label'] === id)[0];
  assert.equal(box('deepseek-flash').props.disabled, true, 'a fourth');
  for (const id of ['gpt-5', 'claude-sonnet-5']) { box(id).props.onChange(); await ui.page.settle(); }
  assert.equal(ui.inTab((n) => n.type === 'button' && n.props.className === 'mgo-btn primary')[0].props.disabled, true, 'one is nothing to compare');
  assert.match(ui.text(), /至少选 2 个模型/);
  box('deepseek-flash').props.onChange();
  await ui.page.settle();
  assert.match(label(), /^发给 2 个模型/);
  assert.ok(!/余额剩/.test(ui.text()), 'cheap enough now');
  await ui.type('x'.repeat(4001));
  assert.equal(ui.inTab((n) => n.type === 'button' && n.props.className === 'mgo-btn primary')[0].props.disabled, true, 'too long');
});

test('answers side by side as plain text, with first text, time, length and cost; a failed one says why and offers a top-up', async () => {
  const ui = await open('zh');
  await ui.go();
  await ui.type('Why is the sky blue?');
  await ui.press(SEND.zh);
  const [first, second, third] = ui.inTab((n) => n.type === 'article');
  assert.ok(textOf(first).includes(HTML), 'as it was written');
  assert.equal(ui.inTab((n) => n.type === 'img' && !String(n.props.src).startsWith('data:')).length, 0);
  assert.equal(ui.inTab((n) => n.props.dangerouslySetInnerHTML).length, 0);
  for (const word of [/640 ms/, /3\.46 s/, /360 tokens/, /思考 120/, /约 \$0\.0042/]) assert.match(textOf(first), word);
  assert.match(textOf(second), /Because of/);
  assert.match(textOf(second), /4\.20 s/);
  assert.match(textOf(third), /余额或额度不够写这个回答/);
  assert.match(textOf(third), /没有计费/);
  // The rest of the text is added to what is here.
  ui.state.run = RUN({ elapsed: 5000, entries: RUN().entries.map((entry, i) => ({ ...entry, from: i === 1 ? 10 : entry.text.length, text: i === 1 ? ' scattering.' : '' })) });
  await ui.tick();
  assert.deepEqual([...ui.sent('answerState').at(-1).seen], [HTML.length, 10, 0]);
  assert.match(textOf(ui.inTab((n) => n.type === 'article')[1]), /Because of scattering\./);
  assert.ok(textOf(ui.inTab((n) => n.type === 'article')[0]).includes(HTML));
});

test('when the answers are written the usage figures are read again, also while another tab is looked at', async () => {
  const ui = await open('zh');
  await ui.go();
  await ui.type('q');
  await ui.press(SEND.zh);
  const before = ui.sent('usage').length;
  ui.page.find((n) => n.props.id === 'mgo-tab-usage')[0].props.onClick();
  await ui.page.settle();
  assert.equal(ui.sent('usage').length, before);
  ui.state.run = RUN({ running: false });
  await ui.tick(2000);
  assert.equal(ui.sent('usage').length, before + 1);
});

test('stop one, stop all; a stopped one may still be charged and its cost is an estimate, not nothing', async () => {
  const ui = await open('zh');
  await ui.go();
  await ui.type('q');
  await ui.press(SEND.zh);
  ui.state.run = RUN({ running: false, entries: RUN().entries.map((entry) => (entry.state === 'running' ? { ...entry, state: 'stopped', ms: 4300, output: 3, about: true, free: false, cost: { cost: 0.00005, currency: 'USD' } } : entry)) });
  await ui.press(/^停止$/);
  assert.deepEqual({ ...ui.sent('answerStop')[0] }, { id: ID, model: 'claude-sonnet-5' });
  const second = textOf(ui.inTab((n) => n.type === 'article')[1]);
  for (const word of [/仍可能计费/, /约 <\$0\.0001/, /按已收到的文字估算/, /≈3 tokens/]) assert.match(second, word);
  const all = await open('zh', { answers: { available: true, enabled: true, writable: true, run: RUN() }, run: RUN() });
  await all.go();
  await all.press(/^全部停止$/);
  assert.deepEqual({ ...all.sent('answerStop')[0] }, { id: ID });
});

test('every refusal has a sentence in every language, and the Host\'s own words are never shown', async () => {
  for (const lang of LANGS) {
    const said = new Set();
    for (const code of ['PRICE_CHANGED', 'MODEL_GONE', 'BUSY', 'NO_PRICE', 'OFF', 'MISSING_CREDENTIAL', 'BAD_REQUEST', 'LOST']) {
      const ui = await open(lang, { start: () => ({ ok: false, error: { ...(code === 'LOST' ? {} : { code: `modelgo/${code}` }), message: 'raw words of the Host' } }) });
      await ui.go();
      await ui.type('q');
      await ui.press(SEND[lang]);
      const [notice] = ui.inTab((n) => n.props.role === 'alert');
      assert.ok(textOf(notice).length > 8, `${lang} ${code}`);
      assert.ok(!/raw words/.test(ui.text()));
      said.add(textOf(notice));
      assert.equal(ui.sent('answerStart').length, 1, 'never sent again by itself');
      if (code === 'PRICE_CHANGED') assert.ok(ui.sent('answerModels').length >= 2, 'the prices are read again');
    }
    assert.equal(said.size, 8);
    const reasons = ['off', 'key', 'gone', 'params', 'forbidden', 'funds', 'busy', 'lost', 'failed', ...Object.keys(REFUSALS)];
    const texts = new Set();
    for (const reason of reasons) {
      const ui = await open(lang, { answers: { available: true, enabled: true, writable: true }, run: RUN({ running: false, entries: [{ ...RUN().entries[2], reason }, RUN().entries[0]] }) });
      await ui.go();
      texts.add(textOf(ui.inTab((n) => n.type === 'article')[0].children).replace(/Top up.*|去充值.*/, ''));
    }
    // A balance that is used up and one that is too small for this read the same, as everywhere on the page.
    assert.equal(texts.size, reasons.length - 1, lang);
  }
});

/** What is due within `ms` happens. */
const elapse = async (ui, ms) => { for (const timer of ui.timers.filter((t) => t.ms <= ms && !t.gone && !t.ran)) { timer.ran = true; timer.run(); } await ui.page.settle(); };

test('the price has just changed: a double click does not send at the new one, which has to be seen first', async () => {
  const held = { zh: /请先看一眼新价格/, en: /Check the new price first/, ja: /新しい価格をご確認ください/, ko: /새 가격을 먼저 확인하세요/ };
  for (const lang of LANGS) {
    for (const gap of [90, 350]) {
      const ui = await open(lang, { start: () => { ui.state.models = { ...ui.state.models, models: MODELS.map((m) => ({ ...m, rates: rates(m.rates.input * 10, m.rates.output * 10) })) }; ui.state.start = () => ({ ok: true, value: RUN() }); return { ok: false, error: { code: 'modelgo/PRICE_CHANGED', message: 'x' } }; } });
      const button = () => ui.inTab((n, text) => n.type === 'button' && SEND[lang].test(text))[0];
      await ui.go();
      await ui.type('q');
      const before = textOf(button());
      await ui.press(SEND[lang]);
      await elapse(ui, gap);
      assert.notEqual(textOf(button()), before, 'the new price');
      assert.equal(button().props.disabled, true, `${gap} ms later`);
      assert.match(ui.text(), held[lang]);
      assert.ok(ui.inTab((n) => n.props.role === 'alert').length, 'and why nothing was sent');
      await elapse(ui, 1500);
      assert.equal(button().props.disabled, false);
      assert.doesNotMatch(ui.text(), held[lang]);
      await ui.press(SEND[lang]);
      assert.equal(ui.sent('answerStart').length, 2);
    }
  }
});

test('the pause counts from when the new price is on the button, however long that read takes', async () => {
  let give;
  const ui = await open('zh', { start: () => { ui.state.hold = { answerModels: new Promise((done) => { give = done; }) }; return { ok: false, error: { code: 'modelgo/PRICE_CHANGED', message: 'x' } }; } });
  const button = () => ui.inTab((n, text) => n.type === 'button' && SEND.zh.test(text))[0];
  await ui.go();
  await ui.type('q');
  await ui.press(SEND.zh);
  await elapse(ui, 1500);
  assert.equal(button().props.disabled, true, 'still the old price');
  give();
  await ui.page.settle();
  assert.equal(button().props.disabled, true);
  await elapse(ui, 1500);
  assert.equal(button().props.disabled, false);
});

test('a model is gone and another one is chosen: its price has to be seen first too, and typing goes on without a pause', async () => {
  const ui = await open('zh', { start: () => ({ ok: false, error: { code: 'modelgo/MODEL_GONE', message: 'x' } }) });
  const button = () => ui.inTab((n, text) => n.type === 'button' && /^发给 \d 个模型/.test(text))[0];
  await ui.go();
  await ui.type('q');
  await ui.press(SEND.zh);
  await elapse(ui, 1500);
  assert.equal(button().props.disabled, false);
  ui.inTab((n) => n.type === 'input' && n.props['aria-label'] === 'gpt-5')[0].props.onChange();
  await ui.page.settle();
  assert.equal(button().props.disabled, true);
  assert.match(ui.text(), /请先看一眼新价格/);
  await elapse(ui, 1500);
  assert.equal(button().props.disabled, false);
  await ui.type('another question');
  assert.equal(button().props.disabled, false);
});

test('a request that never went out: the card says so, and nothing of a charge', async () => {
  for (const [lang, words, maybe] of [['zh', /这个请求没有发出/, /仍可能计费/], ['en', /This request was not sent/, /may still be charged/], ['ja', /このリクエストは送信していません/, /課金されることがあります/], ['ko', /이 요청은 보내지 않았습니다/, /부과될 수 있습니다/]]) {
    for (const state of ['stopped', 'interrupted', 'failed']) {
      const entry = { model: 'gpt-5', state, ...(state === 'failed' ? { reason: 'lost' } : {}), quote, text: '', thinking: 0, ms: 3, output: 0, free: true, about: false, unsent: true };
      const ui = await open(lang, { answers: { available: true, enabled: true, writable: true }, run: RUN({ running: false, entries: [entry, RUN().entries[0]] }) });
      await ui.go();
      const card = textOf(ui.inTab((n) => n.type === 'article')[0]);
      assert.match(card, words, `${lang} ${state}`);
      assert.doesNotMatch(card, maybe);
    }
  }
});

test('a reply that never came: when the run did start it is shown, not sent again', async () => {
  let started;
  const ui = await open('zh', { start: (payload) => { started = payload.id; ui.state.run = RUN({ id: started }); return { ok: false, error: { message: 'socket hang up' } }; } });
  await ui.go();
  await ui.type('q');
  await ui.press(SEND.zh);
  assert.equal(ui.inTab((n) => n.type === 'article').length, 3);
  assert.ok(!/没有收到 DSH 的回应/.test(ui.text()));
});

test('continue: the new conversation is opened with the answer in it and the model selected there, and only there', async () => {
  const ui = await open('zh', { run: RUN({ running: false }) });
  await ui.go();
  await ui.press(GO.zh);
  assert.equal(ui.sent('answerContinue')[0].model, 'gpt-5');
  assert.match(ui.inTab((n, text) => n.type === 'button' && GO.zh.test(text))[0].props.title, /新会话的默认模型/);
  assert.deepEqual(ui.nav, [['openSession', 'session-new']]);
  const dock = [...ui.client.slots.keys()].filter((key) => /input|dock|composer/i.test(key));
  const pages = (sessionId) => dock.map((key) => ui.client.mount(key, { sessionId }));
  for (const one of pages('session-other')) await one.settle();
  assert.ok(!ui.nav.some(([name]) => name === 'selectModel'), 'another conversation is left as it is');
  for (const one of pages('session-new')) await one.settle();
  assert.deepEqual(ui.nav.filter(([name]) => name === 'selectModel').map(([, request]) => ({ ...request })), [{ sessionId: 'session-new', provider: 'modelgo', model: 'gpt-5' }]);
});

test('a new conversation that cannot be opened from the page is said to be in the sidebar', async () => {
  const ui = await open('zh', { run: RUN({ running: false }), shut: true });
  await ui.go();
  await ui.press(GO.zh);
  assert.match(ui.text(), /新会话已经建好，但没能自动打开/);
  assert.deepEqual(ui.nav, [], 'and no second, empty one is opened');
});

test('a DSH that cannot take the answer along gets the question in the message box, copied as well', async () => {
  for (const over of [{ carry: { reason: 'failed' } }, { carry: { reason: 'unsupported' } }, { noOpen: true }, { carry: { reason: 'failed' }, noSelect: true }]) {
    const ui = await open('zh', { run: RUN({ running: false }), ...over });
    await ui.go();
    await ui.press(GO.zh);
    assert.deepEqual(JSON.parse(JSON.stringify(ui.nav)), [['startSession', null, { prompt: 'Why is the sky blue?', whenDraftExists: 'append' }]]);
    assert.deepEqual(ui.copied, ['Why is the sky blue?']);
    assert.match(ui.text(), /没能把回答带过去/);
    const [dock] = [...ui.client.slots.keys()].filter((key) => /start-model/.test(key));
    const inside = ui.client.mount(dock, { sessionId: 'session-empty' });
    await inside.settle();
    assert.match(textOf(inside.find((n) => n.props.className === 'mgo-peak')), /没能把回答带过来/, 'said in the new conversation, which is what is on screen now');
  }
});

test('earlier comparisons can be read again, and deleted after a second click', async () => {
  const ui = await open('zh', { runs: [RUN({ id: 'b'.repeat(16), question: '早先的问题', running: undefined, elapsed: undefined, entries: [{ ...RUN().entries[1], state: 'interrupted', about: true }, RUN().entries[0]] })] });
  await ui.go();
  assert.match(ui.text(), /早先的问题/);
  assert.match(ui.text(), /退出或插件重新加载时中断/);
  assert.match(ui.text(), /不会上传/);
  await ui.press(/^清空$/);
  assert.equal(ui.sent('answerClear').length, 0);
  await ui.press(/^确认全部删除$/);
  assert.equal(ui.sent('answerClear').length, 1);
  assert.match(ui.text(), /还没有更早的对比/);
});

test('without prices, or with too few models, the tab says why and has nothing to send', async () => {
  for (const [models, words] of [[{ caps: [2000], cap: 2000, pricesOff: true, models: [], picked: [] }, /pricing\.enabled/], [{ caps: [2000], cap: 2000, models: MODELS.slice(0, 1), picked: ['gpt-5'] }, /不到 2 个/]]) {
    const ui = await open('zh', { models });
    await ui.go();
    assert.match(ui.text(), words);
    assert.equal(ui.inTab((n) => n.type === 'textarea').length, 0);
  }
});

test('in every language the button says that the model becomes the default for new conversations', async () => {
  for (const [lang, words] of [['zh', /新会话的默认模型/], ['en', /default for new conversations/], ['ja', /新しい会話の既定/], ['ko', /새 대화의 기본/]]) {
    const ui = await open(lang, { run: RUN({ running: false }) });
    await ui.go();
    assert.match(ui.inTab((n, text) => n.type === 'button' && GO[lang].test(text))[0].props.title, words);
  }
});

test('without a workspace DSH is asked for its first one; when there is none nothing is said to have been opened', async () => {
  let made = false;
  const ui = await open('zh', { run: RUN({ running: false }), carry: () => (made ? { sessionId: 'session-new' } : { reason: 'workspace' }), workspaces: () => { made = true; return { id: 'w1' }; } });
  await ui.go();
  await ui.press(GO.zh);
  assert.deepEqual(ui.nav, [['initializeDefault'], ['openSession', 'session-new']]);
  assert.equal(ui.sent('answerContinue').length, 2);
  for (const workspaces of [undefined, () => undefined, () => { throw new Error('refused'); }]) {
    const none = await open('zh', { run: RUN({ running: false }), carry: { reason: 'workspace' }, workspaces });
    await none.go();
    await none.press(GO.zh);
    assert.ok(!none.nav.some(([name]) => /Session/.test(name)), 'no conversation is tried');
    assert.match(none.text(), /还没有工作区/);
    assert.ok(!/已改为开|已经建好/.test(none.text()));
    assert.ok(!none.inTab((n, text) => n.type === 'button' && GO.zh.test(text))[0].props.disabled);
  }
});

test('one that may be missing from the sidebar says so where it opens', async () => {
  const ui = await open('zh', { run: RUN({ running: false }), carry: { sessionId: 'session-new', loose: true } });
  await ui.go();
  await ui.press(GO.zh);
  const inside = ui.client.mount([...ui.client.slots.keys()].find((key) => /start-model/.test(key)), { sessionId: 'session-new' });
  await inside.settle();
  assert.match(textOf(inside.find((n) => n.props.className === 'mgo-peak')), /可能不在侧边栏/);
});

test('while a conversation is being opened no second one is, by any of the buttons', async () => {
  let let_go;
  const ui = await open('zh', { run: RUN({ running: false }), hold: { answerContinue: new Promise((done) => { let_go = done; }) } });
  await ui.go();
  const buttons = () => ui.inTab((n, text) => n.type === 'button' && /用这个继续|正在打开/.test(text));
  const [one, two] = buttons();
  // Both clicks before the page is drawn again.
  one.props.onClick(); (two ?? one).props.onClick();
  await ui.page.settle();
  assert.equal(ui.sent('answerContinue').length, 1);
  assert.ok(buttons().every((button) => button.props.disabled));
  let_go();
  await ui.page.settle();
  assert.equal(ui.nav.filter(([name]) => name === 'openSession').length, 1);
  assert.ok(buttons().every((button) => !button.props.disabled));
});

test('when another window is writing, its answers and the way to stop them are shown', async () => {
  const theirs = RUN({ id: 'c'.repeat(16), question: '另一个窗口问的' });
  const ui = await open('zh', { start: () => { ui.state.run = theirs; return { ok: false, error: { code: 'modelgo/BUSY', message: 'raw' } }; } });
  await ui.go();
  await ui.type('q');
  await ui.press(SEND.zh);
  assert.match(ui.text(), /已经有回答在写/);
  assert.match(ui.text(), /另一个窗口问的/);
  await ui.press(/^全部停止$/);
  assert.deepEqual({ ...ui.sent('answerStop')[0] }, { id: theirs.id });
  // Still being prepared there: looked for until it shows.
  const early = await open('zh', { start: () => ({ ok: false, error: { code: 'modelgo/BUSY', message: 'raw' } }) });
  await early.go();
  await early.type('q');
  await early.press(SEND.zh);
  early.state.run = theirs;
  await early.tick();
  assert.match(early.text(), /另一个窗口问的/);
  // And when the user comes back to this window.
  const back = await open('zh');
  await back.go();
  back.state.run = theirs;
  back.client.onWindow('focus');
  await back.page.settle();
  assert.match(back.text(), /另一个窗口问的/);
});

test('one written by another DSH is read again until it is done', async () => {
  const theirs = (over) => RUN({ id: 'd'.repeat(16), running: undefined, question: '别的 DSH', entries: RUN().entries.map((entry) => ({ ...entry, ...(entry.state === 'running' ? over : {}) })) });
  const ui = await open('zh', { runs: [theirs({ elsewhere: true })] });
  await ui.go();
  assert.match(ui.text(), /另一个 DSH 还在写/);
  ui.state.runs = [theirs({ state: 'done', ms: 5000, output: 9, cost: { cost: 0.001, currency: 'USD' } })];
  await ui.tick(5000);
  assert.ok(!/另一个 DSH 还在写/.test(ui.text()));
});

test('one quiet line tells a screen reader that it started, each answer that ends, and the end; not every word', async () => {
  for (const [lang, words] of [['zh', [/开始/, /claude-sonnet-5.*写完/, /全部/]], ['en', [/started/i, /claude-sonnet-5.*finished/, /All answers/]], ['ja', [/開始/, /claude-sonnet-5.*完了/, /すべて/]], ['ko', [/시작/, /claude-sonnet-5.*완료/, /모든/]]]) {
    const running = RUN({ entries: RUN().entries.map((entry) => ({ ...entry, state: 'running', text: '', thinking: 0 })) });
    const ui = await open(lang, { start: () => ({ ok: true, value: running }) });
    await ui.go();
    const lines = () => ui.inTab((n) => n.props.role === 'status');
    assert.equal(lines().length, 1, 'there before anything happens');
    const said = () => textOf(lines()[0]);
    assert.equal(said(), '');
    await ui.type('q');
    await ui.press(SEND[lang]);
    assert.match(said(), words[0]);
    const first = said();
    ui.state.run = { ...running, entries: running.entries.map((entry, i) => (i === 1 ? { ...entry, text: 'more words' } : entry)) };
    await ui.tick();
    assert.equal(said(), first, 'words that arrive are not read out');
    ui.state.run = { ...running, entries: running.entries.map((entry, i) => (i === 1 ? { ...RUN().entries[0], model: entry.model } : entry)) };
    await ui.tick();
    assert.match(said(), words[1]);
    assert.ok(!words[2].test(said()));
    ui.state.run = RUN({ running: false, entries: [RUN().entries[0], { ...RUN().entries[0], model: 'claude-sonnet-5' }, RUN().entries[2]] });
    await ui.tick();
    assert.match(said(), /glm-5-flash/);
    assert.match(said(), words[2]);
    assert.equal(lines().length, 1);
    assert.equal(ui.inTab((n) => n.type === 'article').flatMap((one) => ui.within(one, (n) => n.props.role === 'alert' || n.props.role === 'status')).length, 0, 'said once');
  }
});

test('an old answer to "how far is it" does not put back what was cleared or replaced meanwhile', async () => {
  let let_go;
  const ui = await open('zh', { run: RUN({ running: false }) });
  await ui.go();
  ui.state.hold = { answerState: new Promise((done) => { let_go = done; }) };
  ui.client.onWindow('focus');
  await ui.press(/^清空$/);
  const late = RUN({ running: false });
  await ui.press(/^确认全部删除$/);
  ui.state.run = late;
  let_go();
  await ui.page.settle();
  assert.equal(ui.inTab((n) => n.type === 'article').length, 0);
});

test('DSH gone: the page says that the connection was lost and goes on by itself when it is back', async () => {
  const ui = await open('zh');
  await ui.go();
  await ui.type('q');
  await ui.press(SEND.zh);
  ui.state.refuse.answerState = 'LOST';
  await ui.tick();
  assert.ok(!/连接断了/.test(ui.text()), 'one missed answer is nothing');
  await ui.tick();
  assert.match(ui.text(), /与 DSH 的连接断了/);
  assert.match(ui.text(), /Because of/, 'what came stays');
  assert.equal(ui.inTab((n, text) => n.type === 'button' && /^(全部)?停止$/.test(text)).length, 0);
  delete ui.state.refuse.answerState;
  ui.state.run = RUN({ running: false });
  await ui.tick(2000);
  assert.ok(!/连接断了/.test(ui.text()));
});

test('prices that cannot be read: the reason and a way to try again, also in place of the old price', async () => {
  const none = await open('zh', { refuse: { answerModels: 'NO_PRICE' } });
  await none.go();
  assert.match(none.text(), /读不到最新价格/);
  assert.equal(none.inTab((n) => n.type === 'textarea').length, 0);
  delete none.state.refuse.answerModels;
  await none.press(/^重试$/);
  assert.equal(none.inTab((n) => n.type === 'textarea').length, 1);
  await none.type('为什么');
  none.state.refuse.answerModels = 'NO_PRICE';
  none.page.find((n) => n.props.id === 'mgo-tab-usage')[0].props.onClick();
  await none.page.settle();
  await none.go();
  assert.match(none.text(), /读不到最新价格/);
  assert.equal(none.inTab((n) => n.props.className === 'mgo-btn primary').length, 0, 'the old price is not offered');
  assert.equal(none.inTab((n) => n.type === 'textarea')[0].props.value, '为什么', 'the question is kept');
});

test('models that may cost more than the estimate are named beside it', async () => {
  for (const lang of LANGS) {
    const ui = await open(lang, { models: { caps: [2000, 4000, 8000], cap: 4000, models: MODELS.map((model) => (model.id === 'claude-sonnet-5' ? { ...model, more: true } : model)), picked: PICKED } });
    await ui.go();
    const [note] = ui.inTab((n) => n.props.className === 'mgo-note' && /My Sonnet/.test(textOf(n)));
    assert.ok(note, lang);
    assert.ok(!/gpt-5/.test(textOf(note)));
    const plain = await open(lang);
    await plain.go();
    assert.equal(plain.inTab((n) => n.props.className === 'mgo-note' && /My Sonnet/.test(textOf(n))).length, 0);
  }
});

test('the tab comes once DSH has switched it on, not at the click, and the switch waits meanwhile', async () => {
  let let_go;
  const ui = await open('zh', { answers: { available: true, enabled: false, writable: true, kept: 0 }, hold: { setAnswers: new Promise((done) => { let_go = done; }) } });
  const toggle = () => ui.within(ui.panel('models'), (n) => n.props.id === 'mgo-ans-switch')[0];
  toggle().props.onChange({ target: { checked: true } });
  await ui.page.settle();
  assert.deepEqual([toggle().props.checked, toggle().props.disabled], [true, true]);
  assert.equal(ui.panel('answers'), undefined);
  let_go();
  await ui.page.settle();
  assert.deepEqual([toggle().props.checked, toggle().props.disabled], [true, false]);
  assert.ok(ui.panel('answers'));
});

const chrome = chromePath();
const skip = !chrome && !process.env.CI ? 'no Chrome on this machine (set CHROME_PATH to use another one)' : false;
test('in a real Chrome, light and dark, in four languages: nothing covers anything or sticks out', { skip }, async () => {
  const cases = {};
  let css;
  for (const lang of LANGS) {
    const ui = await open(lang, { models: { caps: [2000, 4000, 8000], cap: 4000, models: MODELS, picked: PICKED, balance: { amount: 0.05, currency: 'USD' } }, runs: [RUN({ id: 'b'.repeat(16), running: false, question: 'x'.repeat(300) })] });
    await ui.go();
    await ui.type('Why is the sky blue?');
    await ui.press({ zh: /^更换模型$/, en: /^Change models$/, ja: /^モデルを変更$/, ko: /^모델 변경$/ }[lang]);
    cases[`${lang} form`] = toHtml(ui.panel('answers'));
    await ui.press(SEND[lang]);
    cases[`${lang} running`] = toHtml(ui.panel('answers'));
    css = ui.css();
  }
  const card = await open('en');
  card.page.find((n) => n.props.id === 'mgo-tab-models')[0].props.onClick();
  await card.page.settle();
  cases.card = toHtml(card.within(card.panel('models'), (n) => n.props['aria-labelledby'] === 'mgo-ans-title'));
  // Three abreast only where each has some 300 px; two from 620, the third below them.
  assert.match(css, /@container mgo \(min-width:960px\)\{\.mgo-ans-grid\.three\{grid-template-columns:repeat\(3,/);
  assert.match(css, /@container mgo \(min-width:620px\)\{\.mgo-ans-grid\{grid-template-columns:repeat\(2,[^}]*\}\.mgo-ans-grid\.three>:last-child\{grid-column:1 \/ -1\}/);
  // Dark: with label and card colours like those DSH gives in its dark theme.
  const night = 'body{--dsw-alias-label-primary:#f2f3f5;--dsw-alias-label-secondary:#b4b9c2;--dsw-alias-label-tertiary:#8b919c;--dsw-alias-bg-layer-1:#1b1c20;--dsw-alias-border-l2:rgba(255,255,255,.14);color:#f2f3f5}';
  const areas = await Promise.all([false, true].map((dark) => measurePages(chrome, { css: dark ? `${css}${night}` : css, cases, widths: [420, 700, 900, 1280], situation: 'rest', dark })));
  for (const [dark, list] of areas.entries()) for (const area of list) {
    const at = `${area.case} ${area.width}px${dark ? ' dark' : ''}`;
    assert.deepEqual(area.covered, [], at);
    assert.deepEqual(area.faint ?? [], [], at);
    if (area.case !== 'card') assert.ok(area.texts.length > 30, at);
  }
});
