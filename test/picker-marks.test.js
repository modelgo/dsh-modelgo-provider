/** The switch for what the plugin adds to DSH's model picker and model button: logos, "New" and discounts, all or none. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { MOCK_KEY, CATALOG, startMockGateway } from '../scripts/mock-gateway.mjs';
import { pickerLogoStyle } from '../lib/picker-logos.js';
import { loadClient } from './support/browser.js';
import { startPlugin } from './support/host.js';

const LOGOS = pickerLogoStyle('modelgo');
const OFF = { pickerMarks: { enabled: false } };
const turns = async (n = 12) => { for (let i = 0; i < n; i += 1) await new Promise((done) => setImmediate(done)); };

// ------------------------------------------------------------------ the Host
/** The plugin on a gateway where gpt-5 is new and discounted, and claude-sonnet-5 is new alone. */
const withPlugin = (config, run) => async () => {
  const catalog = CATALOG.map((item) => ({ ...item, is_new: ['gpt-5', 'claude-sonnet-5'].includes(item.model_id) }));
  const mock = await startMockGateway({ models: ['gpt-5', 'claude-sonnet-5'], catalog });
  const at = (more) => ({ sites: { modelgo: { baseURL: mock.origin } }, ...more });
  try {
    const plugin = startPlugin({ key: MOCK_KEY, config: at(config) });
    await plugin.call('pricing');
    const picker = async () => {
      const page = [];
      plugin.fire('webserver/index-inject', page, {});
      return { logos: page.map(({ text }) => text), labels: (await plugin.adapter.listModels('modelgo')).map((m) => m.badge?.text.zh), models: (await plugin.adapter.listModels('modelgo')).map(({ badge, ...m }) => m) };
    };
    await run({ plugin, picker, at });
    await plugin.dispose();
  } finally { mock.close(); }
};
const ALL = { logos: [LOGOS], labels: ['新 · 5 折', '新'] };
const marksOf = ({ logos, labels }) => ({ logos, labels });

test('on unless switched off: nothing set, and a setting that is not true or false, both show the logos, "New" and the discount', async () => {
  for (const config of [{}, { pickerMarks: undefined }, { pickerMarks: null }, { pickerMarks: 'off' }, { pickerMarks: { enabled: null } }, { pickerMarks: { enabled: 'nope' } }, { pickerMarks: { enabled: 0 } }]) {
    await withPlugin(config, async ({ plugin, picker }) => {
      assert.deepEqual(marksOf(await picker()), ALL, JSON.stringify(config));
      assert.equal((await plugin.call('models')).value.pickerMarks, true);
      assert.deepEqual((await plugin.call('pickerMarks')).value, { enabled: true }, 'the stylesheet only when asked for');
      assert.deepEqual((await plugin.call('pickerMarks', { style: true })).value, { enabled: true, style: LOGOS });
    })();
  }
});

test('off: no stylesheet, no "New", no discount; the same models under the same names, and the Models tab as before', withPlugin({}, async ({ plugin, picker, at }) => {
  const before = await picker();
  const tab = async () => { const { pickerMarks, ...rest } = (await plugin.call('models')).value; return [rest, (await plugin.call('newModels')).value, (await plugin.call('pricing')).value.prices]; };
  await tab(); // the first look keeps the list of models seen
  const page = await tab();
  assert.ok(page[1].recent.length, 'the tab has something to tag');
  plugin.configure(at(OFF));
  const after = await picker();
  assert.deepEqual(marksOf(after), { logos: [], labels: [undefined, undefined] });
  assert.deepEqual(after.models, before.models);
  assert.deepEqual(await tab(), page);
  assert.equal((await plugin.call('models')).value.pickerMarks, false);
  assert.deepEqual((await plugin.call('pickerMarks', { style: true })).value, { enabled: false }, 'no stylesheet to put in');
}));

test('switched while DSH runs, either way: the plugin says once that the list changed, and the picker has the other look at once', withPlugin({}, async ({ plugin, picker, at }) => {
  await picker();
  const told = () => plugin.emitted.splice(0).filter(([name]) => name === 'llm/models-updated').length;
  told();
  for (const [config, logos, labels] of [[OFF, 0, [undefined, undefined]], [{ pickerMarks: { enabled: true } }, 1, ALL.labels]]) {
    plugin.configure(at(config));
    assert.equal(told(), 1);
    const now = await picker();
    assert.deepEqual([now.logos.length, now.labels], [logos, labels]);
    plugin.configure(at(config));
    assert.equal(told(), 0, 'nothing changed');
  }
}));

test('while off nothing brings the labels back, or has the picker read again for them: new prices, models seen, a later listing', withPlugin(OFF, async ({ plugin, picker }) => {
  await picker();
  plugin.emitted.length = 0;
  await plugin.call('pricing', { refresh: true });
  await plugin.call('dismissNew', { ids: ['claude-sonnet-5'] });
  await turns();
  assert.deepEqual(plugin.emitted.filter(([name]) => name === 'llm/models-updated'), []);
  assert.deepEqual(marksOf(await picker()), { logos: [], labels: [undefined, undefined] });
}));

test('the switch stores pickerMarks.enabled, true or false only, and not where the settings are read-only', withPlugin({}, async ({ plugin }) => {
  for (const enabled of [false, true]) {
    assert.equal((await plugin.call('savePickerMarks', { enabled })).ok, true);
    assert.deepEqual(plugin.writes.at(-1), { ns: 'modelgo', ops: [{ op: 'set', path: ['pickerMarks', 'enabled'], value: enabled }] });
  }
  assert.equal((await plugin.call('savePickerMarks', { enabled: 'false' })).error.code, 'modelgo/BAD_REQUEST');
  const readOnly = startPlugin({ extra: { settings: { writable: false, mutate: async () => assert.fail('written') } } });
  assert.equal((await readOnly.call('savePickerMarks', { enabled: false })).error.code, 'modelgo/READ_ONLY');
}));

// ------------------------------------------------------------------ the page
const PAGE = 'main#modelgo-usage';
// As the rest of the tab, which has Chinese and English.
const ENGLISH = 'Logos and discounts in the model picker';
const NAMES = { zh: '模型选择框显示图标和折扣', en: ENGLISH, ja: ENGLISH, ko: ENGLISH };
const RETRIES = [1000, 4000, 15_000];
/** A page beside a Host that keeps the setting. `state.enabled` is what is stored; `state.hold`, a promise answers wait for;
 * `state.lost`, a choice is stored and its answer lost; `state.deaf`, what holds cannot be read; `state.storing` and `state.listing`, promises storing and the model list wait for. */
const openPage = async ({ enabled = true, styles = enabled ? [LOGOS] : [], lang = 'zh', writable = true, refuse, older = false } = {}) => {
  const state = { enabled, saved: [] };
  const timers = [];
  const row = { id: 'gpt-5', defaultName: 'gpt-5', name: '', shown: true, text: true, image: false, contextWindow: 1000 };
  const client = loadClient({
    lang, styles: ['body{color:red}', ...styles],
    timers: { setTimeout: (run, ms) => { timers.push({ run, ms, waits: true }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) Object.assign(timers[id - 1], { run: () => {}, waits: false }); } },
    answer: async (name, payload) => {
      if (older && /pickerMarks/i.test(name)) return { ok: false, error: { code: 'modelgo/FAILED', message: 'no such call' } };
      if (name === 'models') { const value = { models: [row], showNew: true, untouched: true, pinned: 0, writable, ...(older ? {} : { pickerMarks: state.enabled }) }; await state.listing; return { ok: true, value }; }
      if (name === 'pickerMarks' && state.deaf) throw new Error('timed out');
      if (name === 'pickerMarks') { const value = { enabled: state.enabled, ...(state.enabled && payload.style ? { style: LOGOS } : {}) }; await state.hold; return { ok: true, value }; }
      if (name === 'savePickerMarks') { state.saved.push(payload.enabled); if (refuse) return { ok: false, error: { code: 'modelgo/FAILED', message: refuse } }; state.enabled = payload.enabled; await state.storing; if (state.lost) throw new Error('timed out'); return { ok: true, value: {} }; }
      return { ok: false, error: { code: 'modelgo/MISSING_CREDENTIAL', message: '' } };
    },
  });
  const page = client.mount(PAGE);
  await page.settle();
  return {
    client, page, state,
    logos: () => client.sheets.filter(({ textContent }) => textContent === LOGOS).length,
    others: () => client.sheets.filter(({ textContent }) => textContent !== LOGOS).length,
    toggle: () => page.find((n) => n.props.role === 'switch' && n.props['aria-label'] === NAMES[lang])[0],
    asked: () => client.calls.filter(({ method }) => method === 'modelgo.pickerMarks').length,
    later: async () => { for (const timer of timers.splice(0)) if (timer.ms === 800) timer.run(); await turns(); },
    /** Lets the next wait after a failed question pass. @returns how long it was, or undefined without one. */
    retry: async () => { const timer = timers.find((one) => one.waits && RETRIES.includes(one.ms)); if (!timer) return undefined; timer.waits = false; timer.run(); await turns(); return timer.ms; },
  };
};

test('the switch is on the Models tab, in the tab\'s own language, on by default, and locked where nothing can be stored', async () => {
  for (const lang of Object.keys(NAMES)) {
    const { toggle } = await openPage({ lang });
    assert.equal(toggle()?.props.checked, true, lang);
    assert.equal(toggle().props.disabled, false, lang);
    assert.equal(toggle().props.className, 'mgo-switch');
  }
  assert.equal((await openPage({ enabled: false })).toggle().props.checked, false);
  assert.equal((await openPage({ writable: false })).toggle().props.disabled, true);
  assert.equal((await openPage({ older: true })).toggle(), undefined, 'a Host without the setting has no switch');
});

test('switched off and on again on an open page: the logos\' stylesheet goes and comes at once, and only that one', async () => {
  const { toggle, page, logos, others, state } = await openPage();
  const rest = others();
  assert.equal(logos(), 1);
  await toggle().props.onChange({ target: { checked: false } });
  await page.settle();
  assert.deepEqual([logos(), others(), toggle().props.checked, toggle().props.disabled], [0, rest, false, false]);
  await toggle().props.onChange({ target: { checked: true } });
  await page.settle();
  assert.deepEqual([logos(), others(), toggle().props.checked], [1, rest, true]);
  assert.deepEqual(state.saved, [false, true]);
});

test('off stays off: drawing again, reconnecting and DSH\'s word about other settings put nothing back', async () => {
  const { client, toggle, page, logos, later } = await openPage();
  await toggle().props.onChange({ target: { checked: false } });
  for (const happens of [() => page.settle(), () => client.emit('settings/document-updated', 'other'), () => client.emitOwn('connection/reset'), () => client.visible()]) {
    await happens();
    await turns();
    await later();
    assert.equal(logos(), 0);
  }
});

test('changed in another window or in the configuration file: this page follows, its switch too', async () => {
  const { client, state, toggle, page, logos, later } = await openPage();
  state.enabled = false;
  client.emit('settings/document-updated', 'modelgo');
  await turns();
  await page.settle();
  assert.deepEqual([logos(), toggle().props.checked], [0, false]);
  // The plugin takes the change in only after DSH's word: the second look finds it.
  client.emit('settings/document-updated', 'modelgo');
  await turns();
  assert.equal(logos(), 0);
  state.enabled = true;
  await later();
  assert.equal(logos(), 1);
  // DSH was started again with the setting changed, the page left open.
  state.enabled = false;
  client.emitOwn('connection/reset');
  await turns();
  assert.equal(logos(), 0);
});

test('an answer from before the click does not undo it', async () => {
  const { client, state, toggle, logos } = await openPage();
  let answer;
  state.hold = new Promise((done) => { answer = done; });
  client.emit('settings/document-updated', 'modelgo');
  const saved = toggle().props.onChange({ target: { checked: false } });
  await turns();
  assert.equal(logos(), 0);
  answer();
  await saved;
  await turns();
  assert.equal(logos(), 0);
});

test('a choice that could not be stored leaves everything as it was and says so', async () => {
  const { toggle, page, logos } = await openPage({ refuse: 'disk is full' });
  await toggle().props.onChange({ target: { checked: false } });
  await page.settle();
  assert.deepEqual([logos(), toggle().props.checked], [1, true]);
  assert.match(page.text(), /disk is full/);
});

test('nothing is asked about the picker until DSH says something changed or it is connected anew, on or off, and the page watches nothing for it', async () => {
  for (const enabled of [true, false]) {
    const { asked, client } = await openPage({ enabled });
    assert.equal(asked(), 0);
    assert.equal(client.sheets.filter(({ textContent }) => textContent === LOGOS).length, enabled ? 1 : 0);
  }
});

test('stored, but the answer was lost: the page looks what holds, follows it, and does not say it was not saved', async () => {
  for (const enabled of [true, false]) {
    const { state, toggle, page, logos } = await openPage({ enabled });
    state.lost = true;
    await toggle().props.onChange({ target: { checked: !enabled } });
    await page.settle();
    assert.deepEqual([logos(), toggle().props.checked, toggle().props.disabled], [enabled ? 0 : 1, !enabled, false]);
    assert.doesNotMatch(page.text(), /没有保存/);
  }
});

test('what holds could not be read after the choice: it is asked again, further and further apart, and the page is right after', async () => {
  // Stored and confirmed: only the logos' stylesheet is missing until then.
  const on = await openPage({ enabled: false });
  on.state.deaf = true;
  await on.toggle().props.onChange({ target: { checked: true } });
  await on.page.settle();
  assert.deepEqual([on.logos(), on.toggle().props.checked], [0, true]);
  on.state.deaf = false;
  assert.equal(await on.retry(), 1000);
  assert.equal(on.logos(), 1);
  assert.equal(await on.retry(), undefined, 'answered, so not asked again');
  // The answer lost as well: "not saved" stands until it is known to be stored.
  const off = await openPage();
  Object.assign(off.state, { lost: true, deaf: true });
  await off.toggle().props.onChange({ target: { checked: false } });
  await off.page.settle();
  assert.match(off.page.text(), /没有保存/);
  assert.equal(await off.retry(), 1000);
  off.state.deaf = false;
  assert.equal(await off.retry(), 4000);
  await off.page.settle();
  assert.deepEqual([off.logos(), off.toggle().props.checked], [0, false]);
  assert.doesNotMatch(off.page.text(), /没有保存/);
  // Another window turns it on again: what failed before is not said anew.
  off.state.enabled = true;
  off.client.emit('settings/document-updated', 'modelgo');
  await turns();
  await off.page.settle();
  assert.equal(off.toggle().props.checked, true);
  assert.doesNotMatch(off.page.text(), /没有保存/);
});

test('questions that keep failing end after three more, or when the plugin leaves the page', async () => {
  const { client, state, asked, retry } = await openPage();
  state.deaf = true;
  client.emitOwn('connection/reset');
  await turns();
  for (const ms of RETRIES) assert.equal(await retry(), ms);
  assert.equal(await retry(), undefined);
  assert.equal(asked(), 4);
  client.emitOwn('connection/reset');
  await turns();
  client.dispose();
  assert.equal(await retry(), undefined);
  assert.equal(asked(), 5);
});

test('connected anew while a choice is being stored: what holds is asked once that has ended, lost answer or not', async () => {
  for (const lost of [false, true]) {
    const { client, state, toggle, page, logos, asked } = await openPage();
    let stored;
    Object.assign(state, { lost, storing: new Promise((done) => { stored = done; }) });
    const saved = toggle().props.onChange({ target: { checked: false } });
    client.emitOwn('connection/reset');
    await turns();
    assert.equal(asked(), 0, 'not while it is under way');
    stored();
    await saved;
    await page.settle();
    assert.deepEqual([asked(), logos(), toggle().props.checked], [1, 0, false]);
  }
});

test('the page opened again takes over what the model list says, logos included; a list asked for before the choice does not undo it', async () => {
  for (const enabled of [true, false]) {
    const { client, state, page, logos, toggle } = await openPage({ enabled });
    await toggle().props.onChange({ target: { checked: enabled } }); // the page now remembers a value of its own
    page.unmount();
    state.enabled = !enabled;
    const again = client.mount(PAGE);
    await again.settle();
    assert.equal(again.find((n) => n.props.role === 'switch' && n.props['aria-label'] === NAMES.zh)[0].props.checked, !enabled);
    assert.equal(logos(), enabled ? 0 : 1);
  }
  const { client, state, toggle, page, logos } = await openPage();
  let answer;
  state.listing = new Promise((done) => { answer = done; });
  const again = client.mount(PAGE);
  await again.settle();
  await toggle().props.onChange({ target: { checked: false } });
  answer();
  await again.settle();
  await page.settle();
  assert.deepEqual([logos(), toggle().props.checked], [0, false]);
});

test('back on the Models tab after every question failed: one more look puts the page right', async () => {
  const { client, state, page, logos, retry, toggle } = await openPage();
  Object.assign(state, { enabled: false, deaf: true });
  client.emitOwn('connection/reset');
  await turns();
  while (await retry()) { /* all of them fail */ }
  state.deaf = false;
  assert.equal(logos(), 1);
  const tab = (id) => page.find((n) => n.props.id === `mgo-tab-${id}`)[0];
  tab('usage').props.onClick();
  await page.settle();
  tab('models').props.onClick();
  await page.settle();
  assert.deepEqual([logos(), toggle().props.checked], [0, false]);
});

test('a choice stored after the plugin left the page changes nothing there', async () => {
  const { client, state, toggle, logos, asked } = await openPage();
  let stored;
  state.storing = new Promise((done) => { stored = done; });
  const saved = toggle().props.onChange({ target: { checked: false } });
  client.dispose();
  stored();
  await saved;
  await turns();
  assert.deepEqual([logos(), asked()], [1, 0]);
});
