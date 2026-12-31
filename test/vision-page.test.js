/** Pictures for models that cannot see, in the page: the card on the Models tab and the line under a reply. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePrice } from '../lib/pricing.js';
import { loadClient } from './support/browser.js';
import { chromePath, measurePages, toHtml } from './support/render.js';

const PAGE = 'plugins.bundle.config#@model-go/dsh-modelgo-provider';
const TAIL = 'conversation.chat.turnTail#@model-go/dsh-modelgo-provider';
const EYE = 'deepseek-flash';
const price = (id, input, output, more = {}) => { const read = parsePrice({ id, model_id: id, name: id, display_name: id, pricing: { input_per_1m: String(input), output_per_1m: String(output), cache_read_per_1m: '0', currency: 'USD', mode: 'token', per_call_price: '0' }, ...more }); return read.price ?? read; };
const PRICES = { [EYE]: price(EYE, 0.1, 0.3), 'gpt-5': price('gpt-5', 1.25, 10), 'deepseek-v4-pro': price('deepseek-v4-pro', 0.6, 1.2) };
const INFO = { available: true, writable: true, enabled: false, instead: false, perTurn: 10, preferred: [EYE, 'not-here'], kept: 0, model: EYE, models: ['gpt-5', EYE], blind: ['deepseek-v4-pro', 'glm-5.3'], rival: false };
const row = (id, image) => ({ id, defaultName: id, shown: true, image, contextWindow: 200000 });

/** The page with this feature's state in `info`; what is set there is stored, as the Host does. */
const open = async (info = {}, { lang = 'zh', said, prices = PRICES, refuse } = {}) => {
  const state = { ...INFO, ...info };
  const client = loadClient({ lang, timers: { setTimeout: (run) => { setImmediate(run); return 1; }, clearTimeout: () => {} }, answer: async (name, payload) => {
    if (name === 'setVision') { if (refuse) return { ok: false, error: { message: 'disk is full' } }; Object.assign(state, payload); return { ok: true, value: {} }; }
    if (name === 'visionClear') { state.kept = 0; return { ok: true, value: { cleared: true } }; }
    return { ok: true, value: { vision: state, image: { available: true, enabled: false, model: '', dir: '/images', models: ['gpt-image-2'], unread: 0 }, visionSaid: said, pricing: { enabled: true, prices, unpriced: [], currency: 'USD', fetchedAt: Date.now() }, models: { models: [row(EYE, true), row('deepseek-v4-pro', false)], showNew: true, untouched: true, pinned: 0, writable: true } }[name] ?? {} };
  } });
  const page = client.mount(PAGE, { view: 'page' });
  await page.settle();
  page.find((n) => n.props.role === 'tab' && n.props.id === 'mgo-tab-models')[0].props.onClick();
  await page.settle();
  const within = (node, test) => [node?.children].flat(Infinity).filter((n) => n && typeof n === 'object').flatMap((n) => [...(test(n) ? [n] : []), ...within(n, test)]);
  const say = (node) => (Array.isArray(node) ? node.map(say).join('') : node && typeof node === 'object' ? say(node.children) : node === null || node === undefined || typeof node === 'boolean' ? '' : String(node));
  const card = () => page.find((node) => String(node.props.className).includes('mgo-eyes ') || String(node.props.className).endsWith('mgo-eyes'))[0];
  const press = async (words) => { within(card(), (node) => node.type === 'button' && say(node) === words)[0].props.onClick(); await page.settle(); };
  const toggle = () => page.find((node) => node.props.id === 'mgo-eyes-switch')[0];
  return { client, page, state, card, press, toggle, text: () => say(card()), options: () => within(card(), (node) => node.type === 'option').map(say), writes: () => client.calls.filter(({ method }) => method === 'modelgo.setVision').map(({ payload }) => payload) };
};

test('the card is off, says what one picture costs and why the first model is recommended, and turns on', async () => {
  const it = await open();
  assert.equal(it.toggle().props.checked, false);
  assert.match(it.text(), /每张新图多调用一次看图模型，约 \$0\.0001–0\.001，计入用量统计/);
  assert.match(it.text(), /按实测排序/);
  assert.match(it.text(), /只看你这次发的和这一轮里工具读到的图，更早的图不会自动去看/);
  assert.match(it.text(), /deepseek-v4-pro、glm-5\.3 这类/);
  assert.deepEqual(it.options(), [`${EYE} · 约 $0.0001–0.001 / 张`, 'gpt-5 · 约 $0.002–0.04 / 张'], 'recommended first; one the key cannot use is not offered');
  it.toggle().props.onChange({ target: { checked: true } });
  await it.page.settle();
  assert.deepEqual(it.writes(), [{ enabled: true }], 'a model the user did not choose is not written down as chosen');
  assert.equal(it.toggle().props.checked, true);
});

test('a price that is not known is not invented', async () => {
  const it = await open({}, { prices: {}, lang: 'en' });
  assert.match(it.text(), /charged by use, no price known right now/);
  assert.doesNotMatch(it.text(), /\$/);
});

test('nothing to turn on where every model sees; the switch can always be turned off', async () => {
  const none = await open({ blind: [] });
  assert.equal(none.toggle().props.disabled, true);
  assert.match(none.text(), /都能自己看图/);
  const gone = await open({ enabled: true, model: 'gone', gone: true });
  assert.equal(gone.toggle().props.disabled, false);
  assert.match(gone.text(), /现在用不了/);
  const offline = await open({ enabled: true, models: [], blind: [], problem: 'TRANSPORT' });
  assert.equal(offline.toggle().props.disabled, false);
  assert.equal((await open({ gone: true, model: 'gone' })).toggle().props.disabled, true, 'but not turned on without a model');
  assert.equal((await open({ writable: false })).toggle().props.disabled, true);
});

test('another plugin in the way: the user chooses one of the two', async () => {
  const it = await open({ enabled: true, rival: true });
  assert.match(it.text(), /另一个插件已经给这些模型加了看图/);
  await it.press('改用这里的');
  assert.deepEqual(it.writes().at(-1), { instead: true });
  const keep = await open({ enabled: true, rival: true });
  await keep.press('继续用那个插件');
  assert.deepEqual(keep.writes().at(-1), { enabled: false });
});

test('another plugin that could not say what it does: the page says why nothing works yet, and the user can go ahead', async () => {
  const it = await open({ enabled: true, unsure: true });
  assert.match(it.text(), /暂时没有给出模型列表/);
  await it.press('改用这里的');
  assert.deepEqual(it.writes(), [{ instead: true }]);
  assert.doesNotMatch((await open({ enabled: false, unsure: true })).text(), /暂时没有给出模型列表/);
});

test('what is kept can be cleared, after one more question; a write that fails is said', async () => {
  const it = await open({ enabled: true, kept: 3 }, { lang: 'en' });
  assert.match(it.text(), /3 descriptions are kept on this computer/);
  await it.press('Clear descriptions');
  assert.equal(it.client.calls.some(({ method }) => method === 'modelgo.visionClear'), false);
  await it.press('Clear');
  assert.match(it.text(), /Cleared\./);
  assert.doesNotMatch(it.text(), /3 descriptions/);
  const full = await open({}, { refuse: true, lang: 'en' });
  full.toggle().props.onChange({ target: { checked: true } });
  await full.page.settle();
  assert.match(full.text(), /disk is full/);
  assert.equal(full.toggle().props.checked, false);
});

test('under a reply: who looked, for how much, what cost nothing and what was not read and why; only in its own turn', async () => {
  const time = Date.UTC(2026, 11, 26, 5);
  const said = { on: true, rows: [
    { u: 2, at: time, ms: 900, m: EYE, usage: { inputTokens: 1000, outputTokens: 1000 } },
    { u: 2, by: EYE, read: 1, kept: 2, failed: { limit: 3, busy: 1 }, most: 10 },
  ] };
  for (const [lang, words] of [['zh', [/看图： deepseek-flash 看了 1 张 · 约 \$0\.0004，已算在本轮费用里 · 2 张用了之前的识别结果，没有再花钱/, /3 张图没看成：这一轮已经看满 10 张/, /1 张图没看成：看图模型正忙/]], ['en', [/Pictures: +deepseek-flash looked at 1 · about \$0\.0004, included in this turn's cost · 2 already described earlier, at no cost/, /3 pictures were not read: this turn already had 10/, /1 picture was not read: the model that looks is busy/]]]) {
    const { client } = await open({ enabled: true }, { lang, said });
    const definition = client.definitions.find((d) => d.kind === 'modelgo-cost');
    const tailOf = async (turn) => {
      const start = definition.start({}, { event: { type: 'turn/start', data: { turn } } }, { previous: () => undefined });
      const state = definition.update({ state: start }, { event: { type: 'assistant/message', time, data: { turn, step: 1, message: { source: { provider: 'modelgo', model: 'deepseek-v4-pro' } }, usage: { inputTokens: 10_000, outputTokens: 0 } } } });
      const tail = client.mount(TAIL, { sessionId: 's1', turn: { turn, data: new Map([['modelgo-cost', state]]) } });
      await tail.settle();
      return tail.text();
    };
    const mine = await tailOf(2);
    for (const one of words) assert.match(mine, one);
    assert.match(mine, /\$0\.0064/, 'the turn\'s cost is the answer ($0.0060) and the picture ($0.0004)');
    const next = await tailOf(3);
    assert.doesNotMatch(next, /deepseek-flash|没看成|not read/);
    assert.match(next, /\$0\.0060/);
  }
});

test('under a reply: a call that failed but was charged says what it cost; only what was found already read cost nothing', async () => {
  const time = Date.UTC(2026, 11, 26, 5);
  const call = (outputTokens) => ({ u: 2, at: time, m: EYE, usage: { inputTokens: outputTokens ? 1000 : 0, outputTokens } });
  const sum = (more) => ({ u: 2, by: EYE, read: 0, kept: 0, failed: {}, most: 10, ...more });
  const cases = [
    [[call(1000), sum({ failed: { empty: 1 } })], /看图： 没看成，但看图模型已经收费：约 \$0\.0004[\s\S]*1 张图没看成：看图模型没有给出内容/, /Pictures: +not read, but the model that looks was paid: about \$0\.0004/],
    [[call(1000), call(1000), sum({ read: 1, failed: { empty: 1 } })], /看了 1 张 · 约 \$0\.0008（含没看成但已收费的）/, /looked at 1 · about \$0\.0008 \(with what failed but was charged\)/],
    // Without a word on what it used, whether anyone paid is not known.
    [[sum({ read: 1 })], /^(?!.*没有再花钱).*看了 1 张 · 费用未知/, /^(?!.*(no further|no cost)).*looked at 1 · Cost unknown/],
    [[{ ...call(0), unknown: true }, sum({ read: 1 })], /看了 1 张 · 费用未知/, /looked at 1 · Cost unknown/],
    [[call(1000), { ...call(0), unknown: true }, sum({ read: 2 })], /看了 2 张 · 约 \$0\.0004 · 另有 1 次调用费用未知，可能已收费/, /looked at 2 · about \$0\.0004 · 1 more call at an unknown cost, possibly charged/],
    [[{ ...call(0), unknown: true }, sum({ failed: { timeout: 1 } })], /没看成，费用未知，可能已收费[\s\S]*看图用时太久/, /not read; cost unknown, possibly charged[\s\S]*took too long/],
    [[sum({ kept: 1 })], /1 张用了之前的识别结果，没有再花钱/, /1 already described earlier, at no cost/],
    [[sum({ by: '', failed: { off: 2, moved: 1 } })], /2 张图没看成：看图已关闭，图片没有发出去[\s\S]*1 张图没看成：看图模型已更换，图片没有发给原来的模型/, /2 pictures were not read: picture reading was turned off before sending[\s\S]*1 picture was not read: another model was chosen/],
    [[call(0), sum({ failed: { funds: 1 } })], /^(?!.*(收费|没有价格数据)).*1 张图没看成：余额或额度不够看这张图。补足后重新发送.*被其他进行中的请求占用，等它们结束再发/s, /^(?!.*(was paid|no price)).*1 picture was not read: your balance.*wait until they have finished/s],
  ];
  for (const [rows, zh, en] of cases) for (const [lang, words] of [['zh', zh], ['en', en]]) {
    const { client } = await open({ enabled: true }, { lang, said: { on: true, rows } });
    const tail = client.mount(TAIL, { sessionId: 's1', turn: { turn: 2, data: new Map() } });
    await tail.settle();
    assert.match(tail.text(), words);
  }
});

const chrome = chromePath();
test('the card in a real Chrome, at every width of the settings page, light and dark: nothing covers anything and nothing sticks out', { skip: !chrome && !process.env.CI && 'no Chrome on this machine' }, async () => {
  const states = { off: {}, choose: { enabled: true, rival: true, kept: 12 }, unsure: { enabled: true, unsure: true }, gone: { enabled: true, gone: true, model: 'a-model-with-a-very-long-name-instruct-2026-12-24-preview' } };
  const cases = {};
  let css;
  for (const lang of ['zh', 'en']) for (const [name, info] of Object.entries(states)) { const it = await open(info, { lang }); css = it.client.sheets.map((sheet) => sheet.textContent).join('\n'); cases[`${lang} ${name}`] = toHtml(it.card()); }
  const widths = [420, 560, 700, 900, 1280];
  // With label and card colours like those DSH gives in its dark theme.
  const night = 'body{--dsw-alias-label-primary:#f2f3f5;--dsw-alias-label-secondary:#b4b9c2;--dsw-alias-label-tertiary:#8b919c;--dsw-alias-bg-layer-1:#1b1c20;--dsw-alias-border-l2:rgba(255,255,255,.14);color:#f2f3f5}';
  for (const dark of [false, true]) {
    const areas = await measurePages(chrome, { css: dark ? `${css}${night}` : css, cases, widths, situation: 'rest', dark });
    assert.equal(areas.length, Object.keys(cases).length * widths.length);
    for (const { case: name, width, covered, texts, faint = [] } of areas) { const at = `${name} ${width}px${dark ? ' dark' : ''}`; assert.deepEqual([covered, faint], [[], []], at); assert.ok(texts.length > 4, at); }
  }
});
