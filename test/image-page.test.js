/** The Images tab: the comparison, the history with its prompts, and the sample prompts (client.js). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { loadClient } from './support/browser.js';
import { samplePng } from '../scripts/mock-gateway.mjs';
import { chromePath, measurePages, toHtml } from './support/render.js';

const PAGE = 'plugins.bundle.config#@model-go/dsh-modelgo-provider';
const TOOL = 'tool.call.toolview#modelgo_generate_image';
const LANGS = ['zh', 'en', 'ja', 'ko'];
const FILES = ['modelgo-20261217-120000-a1b2c3-1.png', 'modelgo-20260101-000000-a1b2c3-1.png'];
const usd = (low, high = low, more = {}) => ({ currency: 'USD', low, high, ...more });
const all = (quote) => ({ square: quote, landscape: quote, portrait: quote });
const MODELS = [
  { id: 'gpt-image-dear', quotes: all(usd(0.2)) },
  { id: 'doubao-seedream-5.0-flash', quotes: all(usd(0.0113)) },
  { id: 'gemini-3.1-flash-lite-image', quotes: all(usd(0.02, 0.05, { perChar: 0.000001 })) },
  { id: 'flux-3-1-image', quotes: { ...all(usd(0.015)), landscape: usd(0.024) } },
  { id: 'unpriced-image', quotes: {} },
];
const RUN = (over = {}) => ({ id: 'a'.repeat(16), source: 'compare', prompt: 'a cat', total: usd(0.05), elapsed: 4200, running: true, entries: [
  { model: 'doubao-seedream-5.0-flash', state: 'done', file: FILES[0], ms: 3456, width: 1024, height: 1024, cost: usd(0.0113) },
  { model: 'gemini-3.1-flash-lite-image', state: 'running', quote: usd(0.02, 0.05) },
  { model: 'flux-3-1-image', state: 'failed', reason: 'billing_insufficient', charged: false, ms: 900 }], ...over });
const RECORD = { model: 'flux-3-1-image', prompt: 'an old harbour <b>at dusk</b>', params: { size: '1024x1024' }, time: Date.UTC(2026, 11, 17, 4), ms: 5200, width: 1024, height: 1024, source: 'chat' };

const HOST = async (name) => ({ ok: true, value: name === 'models' ? { models: [], showNew: true, untouched: true, pinned: 0, writable: true } : name === 'image' ? { available: true, enabled: false, model: '', dir: '/images', models: [], unread: 0 } : {} });
/** The page on a Host whose answers the test sets; `state.compare` is what `imageCompare` says. */
const open = async (lang, over = {}) => {
  const state = { compare: { available: true, enabled: true, writable: true, models: MODELS }, history: { files: FILES, total: 2, records: { [FILES[0]]: { ...RECORD, quote: usd(0.015) } }, again: true }, start: () => ({ ok: true, value: RUN() }), refuse: {}, ...over };
  const timers = [];
  const copied = [];
  const dialog = { shown: 0, showModal() { this.shown += 1; }, close() { this.closed = true; } };
  const styles = [];
  const make = () => { const element = { style: {}, classList: { add() {}, remove() {} }, setAttribute() {}, append() {}, appendChild() {}, remove() {}, addEventListener() {} }; styles.push(element); return element; };
  const client = loadClient({
    lang, dom: { body: make(), make }, timers: { setTimeout: (run, ms) => { timers.push({ run, ms }); return timers.length; }, clearTimeout: (n) => { if (timers[n - 1]) timers[n - 1].gone = true; } },
    globals: { navigator: { language: lang, clipboard: { writeText: async (text) => { copied.push(text); } } } },
    elementFor: (node) => (node.type === 'dialog' ? dialog : undefined),
    answer: async (name, payload) => {
      if (state.refuse[name]) return { ok: false, error: { code: `modelgo/${state.refuse[name]}`, message: 'raw words of the Host' } };
      if (name === 'image') return { ok: true, value: { available: true, enabled: false, model: 'flux-3-1-image', dir: '/images', models: MODELS.map((m) => m.id), unread: 0 } };
      if (name === 'imageCompare') return { ok: true, value: state.compare };
      if (name === 'setImageCompare') { state.compare = { ...state.compare, enabled: payload.enabled }; return { ok: true, value: {} }; }
      if (name === 'imageRunStart') return state.start(payload);
      if (name === 'imageRunState') return { ok: true, value: { run: state.run } };
      if (name === 'imageRunCancel') return { ok: true, value: { run: RUN({ running: false, entries: RUN().entries.map((e) => (e.state === 'running' ? { ...e, state: 'cancelled', charged: true } : e)) }) } };
      if (name === 'imageHistory') return { ok: true, value: state.history };
      if (name === 'imageRecord' && state.record) return state.record();
      if (name === 'imageRecord') return { ok: true, value: { again: state.history.again, ...(state.history.records[payload.name] ? { record: state.history.records[payload.name] } : {}) } };
      return HOST(name);
    },
  });
  const page = client.mount(PAGE, { view: 'page' });
  await page.settle();
  const tab = () => page.find((n) => n.props.id === 'mgo-panel-image')[0];
  const inTab = (check) => { const found = []; const walk = (n) => { if (Array.isArray(n)) n.forEach(walk); else if (n && typeof n === 'object') { if (check(n, textOf(n))) found.push(n); walk(n.children); } }; walk(tab()); return found; };
  const button = (label) => inTab((n, text) => n.type === 'button' && label.test(text.trim()))[0];
  const press = async (label) => { const node = button(label); assert.ok(node, `${lang}: a button ${label}`); assert.ok(!node.props.disabled, `${lang}: ${label} can be pressed`); node.props.onClick(); await page.settle(); };
  const sent = (name) => client.calls.filter((c) => c.method === `modelgo.${name}`).map((c) => c.payload);
  /** The timer of a second goes off. */
  const tick = async () => { const due = timers.filter((t) => t.ms === 1000 && !t.gone && !t.ran).at(-1); assert.ok(due, 'progress is asked for'); due.ran = true; due.run(); await page.settle(); };
  page.find((n) => n.props.role === 'tab' && n.props.id === 'mgo-tab-image')[0].props.onClick();
  await page.settle();
  const type = async (value) => { inTab((n) => n.props.id === 'mgo-cmp-prompt')[0].props.onChange({ target: { value } }); await page.settle(); };
  return { client, page, tab, inTab, button, press, sent, tick, type, state, copied, dialog, timers, text: () => textOf(tab()).replace(/\s+/g, ' '), css: () => styles.map((element) => element.textContent ?? '').join('\n') };
};
const textOf = (node) => (Array.isArray(node) ? node.map(textOf).join(' ') : node && typeof node === 'object' ? textOf(node.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '');
const GO = { zh: /^生成 3 张，预计约 \$/, en: /^Generate 3, about \$/, ja: /^3 枚を生成、約 \$/, ko: /^3장 생성, 약 \$/ };
const boxes = (ui) => ui.inTab((n) => n.type === 'input' && n.props.type === 'checkbox' && n.props.role !== 'switch');

test('off, the card says what it does, that it costs, who gets the prompt and what is kept; nothing else is there', async () => {
  for (const [lang, words] of [['zh', [/按自己的价格收费/, /发给所选的模型/, /存在这台电脑/]], ['en', [/charges its own price/, /sent to the models you choose/, /kept on this computer/]], ['ja', [/料金/, /選んだモデルに送られます/, /このコンピューターに保存/]], ['ko', [/요금|비용/, /모델에 (보내|전송)|모델로 (보내|전송)/, /이 컴퓨터에 (보관|저장)/]]]) {
    const ui = await open(lang, { compare: { available: true, enabled: false, writable: true, models: MODELS } });
    const about = textOf(ui.inTab((n) => n.props.id === 'mgo-cmp-about'));
    for (const word of words) assert.match(about, word, lang);
    assert.equal(ui.inTab((n) => n.type === 'textarea').length, 0);
    assert.equal(boxes(ui).length, 0);
    const [toggle] = ui.inTab((n) => n.props.id === 'mgo-cmp-switch');
    assert.equal(toggle.props.checked, false);
    toggle.props.onChange({ target: { checked: true } });
    await ui.page.settle();
    assert.deepEqual(ui.sent('setImageCompare').map((p) => ({ ...p })), [{ enabled: true }]);
    assert.ok(ui.inTab((n) => n.type === 'textarea').length);
    assert.equal(ui.sent('imageRunStart').length, 0, 'turning it on costs nothing');
  }
});

test('without the latest prices the card says so and reads again on a click; no old price and no button to spend by', async () => {
  for (const [lang, words, again] of [['zh', /读不到最新价格.*过一分钟再试/, /^重试$/], ['en', /latest prices cannot be read.*in a minute/, /^Try again$/], ['ja', /最新の価格を読み取れない.*1 分ほど/, /^再試行$/], ['ko', /최신 가격을 읽을 수 없어.*1분쯤/, /^다시 시도$/]]) {
    const compare = { available: true, enabled: true, writable: true, models: MODELS };
    const ui = await open(lang, { compare: { ...compare, pricesUnread: true, models: MODELS.map(({ id }) => ({ id, quotes: {} })) } });
    assert.match(ui.text(), words, lang);
    assert.equal(boxes(ui).length, 0);
    assert.ok(!ui.button(GO[lang]));
    ui.state.compare = compare;
    await ui.press(again);
    assert.doesNotMatch(ui.text(), words, lang);
    assert.ok(boxes(ui).length);
    assert.equal(ui.sent('imageRunStart').length, 0);
  }
});

test('a request held back because the comparison was switched off says that nothing was sent', async () => {
  for (const [lang, words] of [['zh', /请求没有发出/], ['en', /nothing was sent/], ['ja', /送信されていません/], ['ko', /보내지 않았습니다/]]) {
    const ui = await open(lang, { compare: { available: true, enabled: true, writable: true, models: MODELS, run: RUN({ running: false, entries: [{ model: 'gpt-image-2', state: 'failed', reason: 'off', charged: false, ms: 3 }] }) } });
    assert.match(ui.text(), words, lang);
  }
});

test('a picture opens at once with its prompt while the price of drawing it again is still being read; the older price is not offered', async () => {
  let give;
  const later = new Promise((done) => { give = done; });
  const ui = await open('zh', { record: () => later });
  await ui.press(/^生成历史$/);
  ui.inTab((n) => n.type === 'button' && n.props.title === RECORD.prompt)[0].props.onClick();
  await ui.page.settle();
  assert.match(ui.text(), /an old harbour/);
  assert.match(ui.text(), /正在读取/);
  assert.ok(!ui.button(/^再画一次/), 'no price of before');
  give({ ok: true, value: { again: true, record: { ...RECORD, quote: usd(0.03) } } });
  await ui.page.settle();
  assert.match(textOf(ui.button(/^再画一次/)), /0\.03/);
});

test('nothing is asked of a Host whose tab is not open, and a Host without the comparison shows none', async () => {
  const ui = await open('zh', { compare: { available: false } });
  assert.equal(ui.inTab((n) => n.props.id === 'mgo-cmp-title').length, 0);
  const client = loadClient({ lang: 'zh', answer: HOST });
  await client.mount(PAGE, { view: 'page' }).settle();
  assert.ok(!client.calls.some((c) => c.method === 'modelgo.imageCompare'));
});

test('the button says how many and about how much; the price follows the models, the size and the prompt; a click sends just that', async () => {
  for (const lang of LANGS) {
    const ui = await open(lang);
    assert.equal(boxes(ui).filter((n) => n.props.checked).length, 3, 'the three cheapest to begin with');
    assert.equal(boxes(ui).at(-1).props.disabled, true, 'a model without a price cannot be chosen');
    assert.equal(ui.button(GO[lang]).props.disabled, true, `${lang}: not without a prompt`);
    await ui.type('  a cat ');
    assert.match(textOf(ui.button(GO[lang])), /\$0\.047–0\.077/, lang);
    await ui.inTab((n) => n.type === 'button' && n.props['aria-pressed'] !== undefined && ui.inTab(() => false) && /横|Landscape|가로/.test(textOf(n)))[0].props.onClick();
    await ui.page.settle();
    assert.match(textOf(ui.button(GO[lang])), /\$0\.056–0\.086/, `${lang}: the size changes the price`);
    await ui.press(GO[lang]);
    const [{ id, expect, ...payload }] = ui.sent('imageRunStart');
    assert.match(id, /^[a-f0-9]{16}$/);
    assert.deepEqual({ ...payload, models: [...payload.models] }, { prompt: 'a cat', models: ['doubao-seedream-5.0-flash', 'flux-3-1-image', 'gemini-3.1-flash-lite-image'].sort((a, b) => MODELS.find((m) => m.id === a).quotes.landscape.high - MODELS.find((m) => m.id === b).quotes.landscape.high), shape: 'landscape' });
    assert.ok(Math.abs(expect.high - (0.0113 + 0.024 + 0.05 + 5e-6)) < 1e-12 && Math.abs(expect.low - (0.0113 + 0.024 + 0.02)) < 1e-12);
    assert.equal(ui.button(GO[lang]).props.disabled, true, 'not twice');
  }
});

test('a sum is never shown lower than it is, and an exact one stays as it is', async () => {
  for (const [parts, words] of [[[0.0051, 0.0098], '$0.015'], [[0.0113, 0.0136], '$0.025'], [[0.1, 0.0213], '$0.13'], [[0.1, 0.2], '$0.30'], [[0.06, 0.12], '$0.18'], [[0.0999, 0.00005], '$0.10'], [[0.02, 0.02], '$0.04'], [[1.2, 0.034], '$1.24']]) {
    const ui = await open('zh', { compare: { available: true, enabled: true, writable: true, models: parts.map((n, i) => ({ id: `gpt-image-${i}`, quotes: all(usd(n)) })) } });
    await ui.type('猫');
    assert.equal(textOf(ui.button(/^生成 2 张/)).trim(), `生成 2 张，预计约 ${words}`);
  }
});

test('two or three models: a fourth cannot be chosen, one alone is not enough', async () => {
  const ui = await open('zh');
  await ui.type('猫');
  assert.equal(boxes(ui)[0].props.disabled, true);
  for (const n of [1, 2]) { boxes(ui)[n].props.onChange({ target: { checked: false } }); await ui.page.settle(); }
  assert.ok(ui.inTab((n, text) => n.type === 'button' && /primary/.test(n.props.className) && n.props.disabled && text.trim() === '生成对比').length, 'no price for what cannot be started');
  assert.match(ui.text(), /请选 2–3 个模型|选 2–3 个模型/);
  boxes(ui)[0].props.onChange({ target: { checked: true } });
  await ui.page.settle();
  assert.ok(ui.button(/^生成 2 张，预计约 \$0\.2/));
});

test('while they are made: progress by the second, each one\'s own state, and a cancel that says it may be charged', async () => {
  for (const [lang, progress, cancel, topup, maybe, free] of [
    ['zh', /已完成 2 \/ 3|2 ?\/ ?3/, /^取消未完成的$/, /余额或额度不够画这张图/, /可能已经计费/, /这张没有计费/], ['en', /2 of 3 done, 4 s so far/, /^Cancel the rest$/, /balance or a limit does not cover this image/, /may have been charged/, /was not charged/],
    ['ja', /3 枚中 2 枚完了、4 秒/, /^残りをキャンセル$/, /残高/, /課金された可能性|課金されている可能性/, /課金されていません/], ['ko', /3장 중 2장/, /^나머지 취소$|취소/, /잔액/, /청구되었을 수|과금되었을 수|요금이 .*수 있/, /요금이 (청구|부과)되지|과금되지/]]) {
    const ui = await open(lang);
    await ui.type('a cat');
    ui.state.run = RUN();
    await ui.press(GO[lang]);
    assert.match(ui.text(), progress, lang);
    assert.match(ui.text(), /3\.5/, 'how long the finished one took');
    assert.match(ui.text(), /1024×1024/);
    assert.match(ui.text(), /\$0\.011/);
    assert.match(ui.text(), topup, lang);
    assert.match(ui.text(), free, lang);
    await ui.tick();
    assert.equal(ui.sent('imageRunState').length, 1);
    ui.state.refuse.imageRunState = 'HOST';
    await ui.tick();
    assert.ok(ui.inTab((n) => /mgo-notice bad/.test(n.props.className ?? '')).length, `${lang}: DSH gone is said`);
    delete ui.state.refuse.imageRunState;
    await ui.tick();
    assert.equal(ui.inTab((n) => /mgo-notice bad/.test(n.props.className ?? '')).length, 0);
    const read = ui.sent('usage').length;
    await ui.press(cancel);
    assert.equal(ui.sent('usage').length, read + 1, 'the usage tab reads again once the calls are over');
    assert.match(ui.text(), maybe, lang);
    assert.equal(ui.timers.filter((t) => t.ms === 1000 && !t.gone && !t.ran).length, 0, 'nothing more to ask');
    assert.equal(ui.sent('imageRunStart').length, 1, 'nothing is tried again');
  }
});

test('a start that was refused says why in words, never the Host\'s, and shows the prices as they are now', async () => {
  for (const [code, words] of [['PRICE_CHANGED', /价格刚刚变了，没有开始生成/], ['BUSY', /已经有图片在生成/], ['MODEL_GONE', /没有开始生成/], ['SOMETHING', /./]]) {
    const ui = await open('zh', { start: () => ({ ok: false, error: { code: `modelgo/${code}`, message: 'raw words' } }) });
    await ui.type('猫');
    const before = ui.sent('imageCompare').length;
    await ui.press(GO.zh);
    const [notice] = ui.inTab((n) => n.props.role === 'alert' && /mgo-notice bad/.test(n.props.className));
    assert.match(textOf(notice), words);
    if (code !== 'SOMETHING') assert.doesNotMatch(textOf(notice), /raw words/);
    assert.equal(ui.sent('imageCompare').length, before + 1);
  }
  const lost = await open('zh', { start: () => { throw new Error('socket'); } });
  await lost.type('猫');
  await lost.press(GO.zh);
  assert.match(lost.text(), /不确定有没有开始/);
});

/** What is due within `ms` happens. */
const elapse = async (ui, ms) => { for (const timer of ui.timers.filter((t) => t.ms <= ms && !t.gone && !t.ran)) { timer.ran = true; timer.run(); } await ui.page.settle(); };
const dearer = (ui) => () => { ui().state.compare = { ...ui().state.compare, models: MODELS.map((m) => ({ ...m, quotes: Object.fromEntries(Object.entries(m.quotes).map(([shape, q]) => [shape, { ...q, low: q.low * 3, high: q.high * 3 }])) })) }; return { ok: false, error: { code: 'modelgo/PRICE_CHANGED', message: 'x' } }; };

test('the price has just changed: a double click does not start at the new one, which has to be seen first', async () => {
  const held = { zh: /请先看一眼新价格/, en: /Check the new price first/, ja: /新しい価格をご確認ください/, ko: /새 가격을 먼저 확인하세요/ };
  for (const lang of LANGS) {
    for (const gap of [90, 350]) {
      const ui = await open(lang, { start: dearer(() => ui) });
      await ui.type('猫');
      const before = textOf(ui.button(GO[lang]));
      await ui.press(GO[lang]);
      await elapse(ui, gap);
      assert.notEqual(textOf(ui.button(GO[lang])), before);
      assert.equal(ui.button(GO[lang]).props.disabled, true, `${gap} ms later`);
      assert.match(ui.text(), held[lang]);
      // A click that got through all the same.
      ui.button(GO[lang]).props.onClick();
      await ui.page.settle();
      assert.equal(ui.sent('imageRunStart').length, 1);
      await elapse(ui, 1500);
      assert.equal(ui.button(GO[lang]).props.disabled, false);
      assert.doesNotMatch(ui.text(), held[lang]);
    }
  }
});

test('drawing again: after a price that changed, the new one has to be seen first when the picture is opened again', async () => {
  const ui = await open('zh', { start: dearer(() => ui) });
  await ui.press(/^生成历史$/);
  const look = async () => { ui.inTab((n) => n.type === 'button' && n.props.title === RECORD.prompt)[0].props.onClick(); await ui.page.settle(); };
  await look();
  assert.equal(ui.button(/^再画一次/).props.disabled, false, 'at first nothing is held back');
  await ui.press(/^再画一次/);
  ui.inTab((n) => n.type === 'dialog')[0]?.props.onClose();
  await ui.page.settle();
  await elapse(ui, 1500);
  ui.state.history.records[FILES[0]] = { ...RECORD, quote: usd(0.045) };
  await look();
  for (const gap of [90, 350]) { await elapse(ui, gap); assert.equal(ui.button(/^再画一次，约 \$0\.045/).props.disabled, true, `${gap} ms later`); }
  assert.match(textOf(ui.inTab((n) => n.type === 'dialog')), /请先看一眼新价格/);
  await elapse(ui, 1500);
  assert.equal(ui.button(/^再画一次/).props.disabled, false);
  assert.equal(ui.sent('imageRunStart').length, 1);
});

test('cut short by DSH stopping: said, with the charge left open, until it is closed; also while the switch is off', async () => {
  const run = { id: 'b'.repeat(16), running: false, left: true, entries: [{ model: 'flux-3-1-image', state: 'interrupted', charged: true }, { model: 'gpt-image-dear', state: 'done' }] };
  const ui = await open('zh', { compare: { available: true, enabled: false, writable: true, run } });
  assert.match(ui.text(), /上次生图中途断开了/);
  assert.match(ui.text(), /可能已经计费/);
  await ui.press(/^收起$/);
  assert.doesNotMatch(ui.text(), /上次生图/);
  assert.equal(ui.sent('imageRunDismiss')[0].id, run.id);
});

test('no prices, no comparison: each case says what to do', async () => {
  for (const [compare, words] of [[{ pricesOff: true, models: [] }, /pricing\.enabled/], [{ models: MODELS.slice(4) }, /没有两个能看到价格|两个/]]) {
    const ui = await open('zh', { compare: { available: true, enabled: true, writable: true, ...compare } });
    assert.match(textOf(ui.inTab((n) => n.props.className === 'mgo-notice')), words);
    assert.equal(ui.inTab((n) => n.type === 'textarea').length, 0);
  }
});

test('the history: a kept prompt can be read, copied and drawn again at a price; an old picture shows without one', async () => {
  for (const [lang, history, copy, again, none] of [['zh', /^生成历史$/, /^复制提示词$/, /^再画一次，约 \$0\.015$/, /没有提示词记录/], ['en', /^History$|History/, /^Copy prompt$/, /^Draw again, about \$0\.015$/, /No prompt is kept/], ['ja', /^生成履歴$/, /^プロンプトをコピー$/, /約 \$0\.015$/, /プロンプト/], ['ko', /기록/, /복사/, /약 \$0\.015$/, /프롬프트/]]) {
    const ui = await open(lang);
    await ui.press(history);
    const thumbs = () => ui.inTab((n) => n.type === 'button' && /modelgo-2026|harbour/.test(n.props.title ?? ''));
    assert.equal(thumbs().length, 2);
    thumbs()[0].props.onClick();
    await ui.page.settle();
    assert.equal(ui.dialog.shown, 1);
    assert.match(ui.text(), /an old harbour <b>at dusk<\/b>/, 'as it was written');
    await ui.press(copy);
    assert.deepEqual(ui.copied, [RECORD.prompt]);
    await ui.press(again);
    const [{ id, expect, ...payload }] = ui.sent('imageRunStart');
    assert.deepEqual([{ ...payload }, expect.high], [{ again: FILES[0] }, 0.015]);
    ui.inTab((n) => n.type === 'dialog')[0]?.props.onClose();
    await ui.page.settle();
    thumbs()[1].props.onClick();
    await ui.page.settle();
    assert.match(textOf(ui.inTab((n) => n.type === 'dialog')), none, lang);
    assert.equal(ui.button(again), undefined, 'nothing to draw again without a prompt');
  }
});

test('off, a kept prompt can still be read, copied and deleted, but not drawn again', async () => {
  const ui = await open('zh', { compare: { available: true, enabled: false, writable: true }, history: { files: FILES, total: 2, records: { [FILES[0]]: RECORD }, again: false } });
  await ui.press(/^生成历史$/);
  ui.inTab((n) => n.type === 'button' && n.props.title === RECORD.prompt)[0].props.onClick();
  await ui.page.settle();
  assert.ok(ui.button(/^复制提示词$/) && ui.button(/^删除$/));
  assert.equal(ui.button(/^再画一次/), undefined);
  assert.match(ui.text(), /打开“生图对比”后可以再画一次/);
});

test('deleting asks first, says what goes, and reads the history again; a failure is said', async () => {
  const ui = await open('zh');
  await ui.press(/^生成历史$/);
  ui.inTab((n) => n.type === 'button' && n.props.title === FILES[1])[0].props.onClick();
  await ui.page.settle();
  await ui.press(/^删除$/);
  assert.equal(ui.sent('deleteImage').length, 0);
  assert.match(ui.text(), /不能恢复/);
  await ui.press(/^取消$/);
  await ui.press(/^删除$/);
  ui.state.refuse.deleteImage = 'DELETE_FAILED';
  await ui.press(/^确认删除$/);
  assert.match(ui.text(), /没有删除成功/);
  delete ui.state.refuse.deleteImage;
  const reads = ui.sent('imageHistory').length;
  await ui.press(/^确认删除$/);
  assert.equal(ui.sent('deleteImage').at(-1).name, FILES[1]);
  assert.equal(ui.dialog.closed, true);
  assert.equal(ui.sent('imageHistory').length, reads + 1);
});

test('a picture deleted from the result is gone there too: said so, and no longer opened', async () => {
  for (const [lang, remove, sure, gone] of [['zh', /^删除$/, /^确认删除$/, /图片已删除/], ['en', /^Delete$/, /^Confirm delete$/, /was deleted/], ['ja', /^削除$/, /^削除を確定$/, /削除されました/], ['ko', /^삭제$/, /^삭제 확인$/, /삭제되었습니다/]]) {
    const ui = await open(lang, { compare: { available: true, enabled: true, writable: true, models: MODELS, run: RUN({ running: false }) } });
    const shown = () => ui.inTab((n) => n.type === 'button' && n.props.className === 'mgo-run-pic');
    assert.equal(shown().length, 1);
    shown()[0].props.onClick();
    await ui.page.settle();
    await ui.press(remove);
    await ui.press(sure);
    ui.inTab((n) => n.type === 'dialog')[0]?.props.onClose();
    await ui.page.settle();
    assert.equal(ui.sent('deleteImage')[0].name, FILES[0]);
    assert.equal(shown().length, 0, `${lang}: nothing left to open`);
    assert.match(ui.text(), gone, lang);
    assert.equal(ui.inTab((n) => n.type === 'img' && String(n.props.src).includes(FILES[0])).length, 0);
  }
});

test('a picture deleted from the history is gone from the conversation on the same page as well', async () => {
  const ui = await open('zh');
  const block = (file) => ({ content: [{ type: 'text', text: `Generated 1 image.\n- /images/${file} (1024x1024, 2 KB)` }], isError: false });
  const [deleted, kept] = [FILES[1], FILES[0]].map((file) => ui.client.mount(TOOL, { block: block(file) }));
  await deleted.settle(); await kept.settle();
  const images = (view) => view.find((n) => n.type === 'img' && /modelgo\.file/.test(n.props.src ?? '')).length;
  assert.deepEqual([images(deleted), images(kept)], [1, 1]);
  await ui.press(/^生成历史$/);
  ui.inTab((n) => n.type === 'button' && n.props.title === FILES[1])[0].props.onClick();
  await ui.page.settle();
  await ui.press(/^删除$/);
  await ui.press(/^确认删除$/);
  await deleted.settle(); await kept.settle();
  assert.deepEqual([images(deleted), images(kept)], [0, 1]);
});

test('a picture that is gone by the time it is opened says so; one without a prompt is not told why', async () => {
  const ui = await open('zh', { compare: { available: true, enabled: true, writable: true, models: MODELS, run: RUN({ running: false }) }, history: { files: [], total: 0, records: {}, again: true } });
  ui.inTab((n) => n.type === 'button' && n.props.className === 'mgo-run-pic')[0].props.onClick();
  await ui.page.settle();
  const dialog = () => ui.inTab((n) => n.type === 'dialog')[0];
  assert.match(textOf(dialog()), /没有提示词记录/);
  assert.doesNotMatch(textOf(dialog()), /生成时还没有打开/);
  const within = []; const walk = (n) => { if (Array.isArray(n)) n.forEach(walk); else if (n && typeof n === 'object') { if (n.type === 'img') within.push(n); walk(n.children); } }; walk(dialog());
  within[0].props.onError();
  await ui.page.settle();
  assert.match(textOf(dialog()), /图片已删除/);
  assert.doesNotMatch(textOf(dialog()), /没有提示词记录/);
});

test('each kind of refusal has its own words: the content, the model, or neither when nobody said', async () => {
  for (const [lang, content, gone, refused, notSize] of [['zh', /内容.*换个说法/, /不能用这个模型/, /没有接受这次请求/, /不接受这个尺寸/], ['en', /content rules.*[Rr]eword/, /cannot make images with this model/, /did not accept this request/, /does not take this size/], ['ja', /規定.*表現/, /このモデルで画像を生成できません/, /受け付けませんでした/, /対応していません/], ['ko', /규정.*표현/, /이 모델에서 이미지를 만들 수 없습니다/, /받아들이지 않았습니다/, /지원하지 않습니다/]]) {
    const entries = [['content', true], ['gone', false], ['refused', false]].map(([reason, charged], i) => ({ model: MODELS[i].id, state: 'failed', reason, charged }));
    const ui = await open(lang, { compare: { available: true, enabled: true, writable: true, models: MODELS, run: RUN({ running: false, entries }) } });
    const said = ui.inTab((n) => n.props.role === 'alert').map((n) => textOf(n));
    assert.equal(said.length, 3, lang);
    for (const [i, words] of [content, gone, refused].entries()) assert.match(said[i], words, lang);
    for (const text of said) assert.doesNotMatch(text, notSize, lang);
  }
});

test('twenty sample prompts in each language: five per scene, walked through with one button, and one press takes it to the comparison', async () => {
  for (const [lang, own] of [['zh', /[\u4e00-\u9fff]/], ['en', /^[\x20-\x7e“”é]+$/], ['ja', /[\u3040-\u30ff]/], ['ko', /[\uac00-\ud7af]/]]) {
    const ui = await open(lang);
    const seen = new Set();
    for (let scene = 0; scene < 4; scene += 1) {
      ui.inTab((n) => n.props['data-scene'] === scene && n.type === 'button')[0].props.onClick();
      await ui.page.settle();
      for (let i = 1; i <= 5; i += 1) {
        const text = textOf(ui.inTab((n) => n.type === 'p' && n.props['aria-live'] === 'polite'));
        assert.match(text, own, `${lang}: ${text}`);
        seen.add(text);
        await ui.press(new RegExp(`${i} / 5$`));
      }
    }
    assert.equal(seen.size, 20, lang);
    const shown = textOf(ui.inTab((n) => n.type === 'p' && n.props['aria-live'] === 'polite'));
    await ui.press({ zh: /^用来对比$|对比$/, en: /^Use to compare$/, ja: /^比較に使う$/, ko: /비교/ }[lang]);
    assert.equal(ui.inTab((n) => n.props.id === 'mgo-cmp-prompt')[0].props.value, shown);
    assert.equal(ui.sent('imageRunStart').length, 0);
  }
});

test('the tab speaks one language in Japanese and Korean: every word it uses is translated, and every word of it exists in all four', () => {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  const keys = (name) => new Set([...source.match(new RegExp(`const ${name} = \\{\\n([\\s\\S]*?)\\n    \\};`))[1].matchAll(/^ {6}(\w+):/gm)].map((m) => m[1]));
  const [en, ja, ko] = ['EN', 'IMAGE_JA', 'IMAGE_KO'].map(keys);
  assert.deepEqual([...ja], [...ko]);
  for (const key of ja) assert.ok(en.has(key) || new RegExp(`\\b${key}: `).test(source.slice(source.indexOf('const EN = {'), source.indexOf('const IMAGE_JA'))), key);
  const tab = source.slice(source.indexOf('// ------------------------------------------------------------------ comparing image models'), source.indexOf('// ------------------------------------------------------------------ self-check'));
  const used = [...new Set([...tab.matchAll(/\bt\.(\w+)/g)].map((m) => m[1]))];
  assert.ok(used.length > 80);
  // Prices as the catalog's own table writes them: figures only.
  assert.deepEqual(used.filter((key) => !ja.has(key) && key !== 'priceCell'), []);
  for (const inner of ['cmpWhy', 'cmpFail', 'hisFrom', 'cmpShapes']) {
    const of = [...source.matchAll(new RegExp(`^ {6}${inner}: \\{([\\s\\S]*?)\\n? *\\},$`, 'gm'))].map((m) => [...m[1].matchAll(/(?:^|[{,] ?|\n *)(\w+): '/g)].map((k) => k[1]).sort());
    assert.equal(of.length, 4, inner);
    for (const other of of) assert.deepEqual(other, of[0], inner);
  }
});

test('the usage page says which pictures it counts, only when there are any', async () => {
  const { summarize, callOf } = await import('../lib/usage.js');
  const now = Date.now();
  const rows = [{ t: now - 1000, m: 'flux-3-1-image', i: 0, o: 0, cr: 0, cw: 0, p: 'image-compare', g: 1, c: 0.015, cur: 'USD', d: 9000 }, { t: now - 900, m: 'gpt-5', i: 10, o: 5, cr: 0, cw: 0, c: 0.001, cur: 'USD', d: 700, ft: 300 }];
  for (const [lang, words, purpose] of [['zh', /含 1 次在插件页发起的生图.*没有计入/, /生图对比/], ['en', /Includes 1 image request .*not counted/, /image comparison/]]) {
    for (const kept of [rows, rows.slice(1)]) {
      const usage = { ...summarize(kept.map((row) => ({ ...row })), { now, range: '7d' }), enabled: true, kept: kept.length };
      const client = loadClient({ lang, answer: async (name) => (name === 'usage' ? { ok: true, value: usage } : HOST(name)) });
      const page = client.mount(PAGE, { view: 'page' });
      await page.settle();
      if (kept === rows) { assert.match(page.text(), words); assert.match(page.text(), purpose); } else assert.doesNotMatch(page.text(), words);
    }
  }
  assert.ok(callOf);
});

const chrome = chromePath();
const skip = !chrome && !process.env.CI ? 'no Chrome on this machine (set CHROME_PATH to use another one)' : false;
test('the comparison in a real Chrome, light and dark, in four languages: nothing covers anything or sticks out', { skip }, async () => {
  const cases = {};
  let css;
  // The pictures themselves: DSH's address is not one Chrome can reach here.
  const picture = `data:image/png;base64,${samplePng(96, 96).toString('base64')}`;
  const html = (ui) => toHtml(ui.tab()).replace(/src="[^"]*modelgo\.file[^"]*"/g, `src="${picture}"`);
  for (const lang of LANGS) {
    const ui = await open(lang);
    await ui.type('a cat');
    cases[`${lang} form`] = html(ui);
    await ui.press(GO[lang]);
    cases[`${lang} running`] = html(ui);
    css = ui.css();
  }
  // Dark: with label and card colours like those DSH gives in its dark theme.
  const night = 'body{--dsw-alias-label-primary:#f2f3f5;--dsw-alias-label-secondary:#b4b9c2;--dsw-alias-label-tertiary:#8b919c;--dsw-alias-bg-layer-1:#1b1c20;--dsw-alias-border-l2:rgba(255,255,255,.14);color:#f2f3f5}';
  for (const dark of [false, true]) {
    for (const area of await measurePages(chrome, { css: dark ? `${css}${night}` : css, cases, widths: [420, 560, 700, 900, 1280], situation: 'rest', dark })) {
      const at = `${area.case} ${area.width}px${dark ? ' dark' : ''}`;
      assert.deepEqual(area.covered, [], at);
      assert.deepEqual(area.faint ?? [], [], at);
      assert.ok(area.texts.length > 30, at);
    }
  }
});
