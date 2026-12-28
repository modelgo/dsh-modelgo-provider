import assert from 'node:assert/strict';
import { test } from 'node:test';
import { harmlessElement, mayAllow, nameOf, plainStep } from '../lib/voice-apps.js';
import { allow, dsh } from './support/gate.js';

const NOTES = { appHandle: 'h1', name: '备忘录', bundleId: 'com.apple.Notes' };
const ROWS = '- [1] AXButton "新建备忘录"\n- [2] AXButton "删除"\n- [3] AXButton\n- [4] AXButton "好"\n- [5] AXCheckBox "显示标题" = "1"\n- [6] AXButton "Send Message"\n- [7] AXButton description="文件夹"';
const FOR_CALL = 1;

/** A voice task, and an application the desktop tool has selected and read. */
function desk({ answers = [], app = NOTES, lang, host } = {}) {
  const it = dsh({ answers, lang, host });
  it.voice();
  const agent = (id = 's1') => it.agents.get(id);
  it.result = (method, params, value, who) => it.gate.result({ ...it.exec('cua', { method, params }), agent: agent(who) }, { value });
  it.getApp = (value = app, who) => it.result('getApp', { selector: value.name }, { running: true, ...value }, who);
  it.reads = 0;
  it.read = (tree = ROWS, { handle = app.appHandle, windowId = null, who } = {}) => { it.reads += 1; it.result('getState', { appHandle: handle }, { appHandle: handle, windowId, snapshotId: `s${it.reads}`, tree: `AX scope=app\n${tree}` }, who); return `s${it.reads}`; };
  it.cua = (method, params = {}, more) => it.run('cua', { method, params: { appHandle: app.appHandle, ...params } }, more);
  /** Read the application, then do something to one element, as the main model does. */
  it.press = (elementId, more = {}) => it.cua(more.method ?? 'click', { snapshotId: it.read(more.tree), elementId: String(elementId), ...more.params }, more.run);
  it.getApp();
  return it;
}
/** The same with the application allowed for the call by a click, and that question forgotten. */
async function allowed(options = {}) {
  const it = desk({ ...options, answers: [FOR_CALL, ...(options.answers ?? [])] });
  assert.equal(await it.press(1), 'allow');
  assert.equal(it.asked.length, 1);
  it.asked.length = 0;
  return it;
}

test('one click for an application: the question offers it for this call, and named buttons there are not asked about again', async () => {
  const it = desk({ answers: [FOR_CALL] });
  await it.press(1);
  assert.deepEqual(it.asked[0].labels, ['只允许这一次', '这次通话里，允许操作“备忘录”', '这个任务里在“备忘录”中都允许', '不允许']);
  assert.match(it.asked[0].options[1].description, /通话结束就失效[\s\S]*com\.apple\.Notes/);
  assert.equal(await it.press(1), 'allow');
  assert.equal(await it.press(7, { method: 'invoke' }), 'allow');
  assert.equal(await it.press(5, { method: 'setValue', params: { value: true } }), 'allow');
  assert.equal(await it.press(5, { method: 'performAction', params: { action: 'AXPress' } }), 'allow');
  assert.equal(await it.cua('pressKey', { key: 'Down' }), 'allow');
  // The next task of the same call too.
  it.voice();
  assert.equal(await it.press(1), 'allow');
  assert.equal(it.asked.length, 1);
});

test('the other choices are as before: once is once, a refusal refuses, words are no click', async () => {
  const it = desk({ answers: [0, -1, { custom: '可以，以后都允许' }] });
  assert.deepEqual([await it.press(1), await it.press(1), await it.press(1)], ['allow', 'deny', 'deny']);
  assert.equal(it.asked.length, 3);
  assert.equal(it.asked[2].labels.length, 4);
});

test('in an allowed application still asked each time: what sends or deletes, what has no clear name, places, Enter, delete and shortcuts', async () => {
  const no = Array(40).fill(-1);
  const it = await allowed({ answers: no });
  let n = 0;
  const asks = async (said, what) => { assert.equal(await said, 'deny', what); n += 1; assert.equal(it.asked.length, n, what); };
  await asks(it.press(2), 'delete');
  await asks(it.press(6), 'send');
  await asks(it.press(3), 'no name');
  assert.match(it.asked.at(-1).detail, /已经允许过，但这一步要单独确认/);
  assert.equal(it.asked.at(-1).labels.length, 3, 'what is allowed is not offered again');
  await asks(it.press(4), 'a name that says nothing');
  await asks(it.press(99), 'not in the tree');
  await asks(it.cua('click', { windowId: 'w', x: 5, y: 6 }), 'a place');
  await asks(it.cua('drag', { windowId: 'w', fromX: 1, fromY: 1, toX: 2, toY: 2 }), 'a drag');
  await asks(it.cua('toggleMouse', { windowId: 'w', mouseButton: 'left', direction: 'down' }), 'the button held down');
  for (const key of ['Return', 'enter', 'kp_enter', 'Delete', 'backspace', 'BackSpace', 'forward_delete', 'space', ' ', 'F5']) await asks(it.cua('pressKey', { key }), key);
  for (const [key, modifiers] of [['v', ['command']], ['q', ['command']], ['w', ['command']], ['a', ['control']], ['c', ['command', 'shift']], ['Down', ['command']], ['a', ['option']], ['Tab', ['Command']]]) await asks(it.cua('pressKey', { key, modifiers }), `${modifiers} ${key}`);
  await asks(it.cua('typeText', { text: '你好\n' }), 'a line break is Enter');
  await asks(it.press(1, { params: { modifiers: ['command'] } }), 'a click with a key held');
  await asks(it.press(1, { params: { useSystemInput: true } }), 'goes to whatever is in front');
  await asks(it.press(1, { method: 'performAction', params: { action: 'AXDelete' } }), 'an action that deletes');
  await asks(it.press(1, { method: 'performAction', params: { action: 'AXConfirm' } }), 'an action that confirms');
  await asks(it.press(1, { method: 'somethingNew' }), 'a method nobody here knows');
  for (const key of ['c', 'a', 'f']) assert.equal(await it.cua('pressKey', { key, modifiers: ['command'] }), 'allow');
  assert.equal(it.asked.length, n);
});

test('what the program says it is for counts: it submits, so a button with a harmless name is asked about', async () => {
  const it = await allowed({ answers: [-1] });
  const program = it.exec('cua_run_code', { code: 'x', description: 'Submit the form' });
  await it.gate.preExecute(program, allow);
  assert.equal(await it.press(1, { run: { root: program.callId } }), 'deny');
});

test('the application is the one behind the handle: a name the main model gives counts for nothing', async () => {
  const it = await allowed({ answers: [-1, -1] });
  it.getApp({ appHandle: 'h2', name: '备忘录', bundleId: 'com.example.other' });
  const snapshotId = it.read(ROWS, { handle: 'h2' });
  assert.equal(await it.cua('click', { appHandle: 'h2', app: '备忘录', bundleId: 'com.apple.Notes', snapshotId, elementId: '1' }), 'deny', 'the same name, another application');
  assert.match(it.asked[0].options[1].description, /com\.example\.other/);
  assert.equal(await it.cua('click', { appHandle: 'h9', name: '备忘录', elementId: '1' }), 'deny', 'a handle nobody has seen');
  assert.equal(it.asked[1].labels.length, 2, 'and nothing to allow it by');
});

test('the application changes its name: still the same one, unless the new name is one of those never allowed', async () => {
  const it = await allowed({ answers: [-1] });
  it.getApp({ ...NOTES, name: '便笺' });
  assert.equal(await it.press(1), 'allow');
  it.getApp({ ...NOTES, name: '我的银行' });
  assert.equal(await it.press(1), 'deny');
  assert.equal(it.asked[0].labels.length, 3);
});

test('another window, another state, something done since, or read too long ago: judged again', async () => {
  const it = await allowed({ answers: Array(9).fill(-1) });
  const first = it.read(ROWS, { windowId: 'w1' });
  const second = it.read('- [1] AXButton "删除"', { windowId: 'w2' });
  assert.equal(await it.cua('click', { windowId: 'w2', snapshotId: second, elementId: '1' }), 'deny', 'the same number in the other window');
  assert.equal(await it.cua('click', { windowId: 'w1', snapshotId: first, elementId: '1' }), 'allow');
  assert.equal(await it.cua('click', { windowId: 'w1', snapshotId: first, elementId: '1' }), 'deny', 'after a click it may be another button');
  assert.equal(await it.cua('click', { snapshotId: 'made up', elementId: '1' }), 'deny');
  assert.equal(await it.cua('click', { elementId: '1' }), 'deny', 'no state named');
  const old = it.read();
  await it.cua('typeText', { text: '标题' });
  assert.equal(await it.cua('click', { snapshotId: old, elementId: '1' }), 'deny', 'typing changes things too');
  const late = it.read();
  const { now } = Date;
  try { Date.now = () => now() + 3 * 60_000; assert.equal(await it.cua('click', { snapshotId: late, elementId: '1' }), 'deny'); } finally { Date.now = now; }
});

test('read while something was still being done there: not to be relied on', async () => {
  const it = await allowed({ answers: [-1] });
  const click = it.exec('cua', { method: 'click', params: { appHandle: 'h1', snapshotId: it.read(), elementId: '1' } });
  await it.gate.preExecute(click, allow);
  const read = it.exec('cua', { method: 'getState', params: { appHandle: 'h1' } });
  await it.gate.preExecute(read, allow);
  it.gate.result(click, { value: { dispatched: true } });
  it.gate.result(read, { value: { appHandle: 'h1', windowId: null, snapshotId: 'mid', tree: `AX\n${ROWS}` } });
  assert.equal(await it.cua('click', { snapshotId: 'mid', elementId: '1' }), 'deny');
});

test('a key is held down: nothing passes, typing neither, until it is let go or the turn is over', async () => {
  const it = await allowed({ answers: [0, -1, -1, 0] });
  await it.cua('sendKeyEvent', { key: 'command', direction: 'down' });
  assert.equal(await it.cua('typeText', { text: 'q' }), 'deny');
  assert.equal(await it.press(1), 'deny');
  assert.equal(await it.cua('sendKeyEvent', { key: 'command', direction: 'up' }), 'allow');
  assert.equal(it.asked.length, 3);
  assert.equal(await it.press(1), 'allow');
  await it.cua('sendKeyEvent', { key: 'command', direction: 'down' });
  it.log('turn/end', { turn: 1 });
  assert.equal(await it.press(1), 'allow');
});

test('the call is over: asked again, with no such choice; a click that comes too late allows that step only', async () => {
  const it = await allowed({ answers: [-1] });
  it.call = undefined;
  assert.equal(await it.press(1), 'deny');
  assert.equal(it.asked[0].labels.length, 3);
  const late = desk({ host: { ask: async ({ questions: [question] }) => { late.asked.push(question); late.call = undefined; return { answers: [{ id: question.id, selected: [question.options[FOR_CALL].label] }] }; } } });
  assert.equal(await late.press(1), 'allow');
  late.call = 'c1';
  await late.press(1);
  assert.equal(late.asked.length, 2, 'nothing was kept');
});

test('another call: asked again in it, also for what a task of the first call still does', async () => {
  const it = await allowed({ answers: [-1, FOR_CALL, -1] });
  it.call = 'c2';
  assert.equal(await it.press(1), 'deny', 'the task is of the call before');
  assert.equal(it.asked[0].labels.length, 3);
  it.voice('c2');
  assert.equal(await it.press(1), 'allow');
  assert.equal(it.asked[1].labels.length, 4);
  assert.equal(await it.press(1), 'allow');
  it.call = 'c1';
  it.voice('c1');
  assert.equal(await it.press(1), 'deny', 'what was allowed in a call that is over does not come back');
});

test('the same call after a pause or on a new connection goes on; the plugin loaded again does not', async () => {
  const it = await allowed({ answers: [-1] });
  it.voice('c1');
  assert.equal(await it.press(1), 'allow');
  it.restart();
  it.getApp();
  assert.equal(await it.press(1), 'deny');
  assert.equal(it.asked[0].labels.length, 3, 'whose call the task is of is not known any more');
});

test('a subagent: what was allowed holds for the task it was given in this call, and all that is still asked is asked', async () => {
  const it = await allowed({ answers: [-1] });
  it.log('turn/start', { turn: 1 }, 'kid');
  assert.equal(await it.press(1, { run: { agent: 'kid' } }), 'allow');
  assert.equal(await it.press(2, { run: { agent: 'kid' } }), 'deny');
  assert.equal(it.asked[0].agent, 's1');
  const typed = dsh();
  typed.turn('web-1');
  assert.equal(await typed.run('cua', { method: 'click', params: { appHandle: 'h1', x: 1, y: 1 } }), 'allow', 'what the user typed is not asked about');
});

test('commands, files, programs and other tools: nothing changes for them', async () => {
  const it = await allowed({ answers: Array(4).fill(-1) });
  for (const [name, args] of [['bash', { command: 'open -a Notes' }], ['write', { file_path: 'a', content: 'b' }], ['mcp__notes__add', { app: 'com.apple.Notes' }], ['schedule_create', { prompt: 'x' }]]) {
    assert.equal(await it.run(name, args), 'deny');
    assert.equal(it.asked.at(-1).labels.length, 3, name);
  }
});

test('names read during a typed task do not name the buttons of a voice task', async () => {
  const it = await allowed({ answers: [-1] });
  it.turn('web-1');
  it.read();
  it.voice();
  const snapshotId = 'later';
  it.result('getState', { appHandle: 'h1' }, { appHandle: 'h1', windowId: null, snapshotId, tree: 'There has been no change in the accessibility tree.' });
  assert.equal(await it.cua('click', { snapshotId, elementId: '1' }), 'deny');
});

test('never offered: chat, mail, paying, passwords, terminals, editors, settings, browsers, DSH itself, and what has no identifier', async () => {
  for (const id of ['com.tencent.xinWeChat', 'com.tinyspeck.slackmacgap', 'com.apple.MobileSMS', 'com.apple.mail', 'com.microsoft.Outlook', 'com.apple.AppStore', 'com.example.MyBank', 'com.1password.1password', 'com.apple.keychainaccess', 'com.apple.Passwords', 'com.apple.Terminal', 'com.googlecode.iterm2', 'com.microsoft.VSCode', 'com.jetbrains.intellij', 'com.apple.dt.Xcode', 'com.apple.systempreferences', 'com.apple.Safari', 'com.google.Chrome', 'com.google.Chrome.app.abcdef', 'com.google.Chrome.beta', 'org.mozilla.firefox', 'com.deepseek.dsh', 'com.deepseek.dsh.cua', 'com.apple.finder.wallet', undefined, '', 'Notes', 'a b.c']) assert.equal(mayAllow({ id, name: 'X' }), false, String(id));
  for (const id of ['com.apple.Notes', 'com.apple.iCal', 'com.apple.finder', 'com.apple.Music', 'com.apple.iWork.Numbers', 'com.microsoft.Word', 'com.apple.reminders']) assert.equal(mayAllow({ id, name: 'X' }), true, id);
  assert.equal(mayAllow({ id: 'com.example.app', name: '企业微信' }), false, 'the name can only take away');
  const it = desk({ app: { appHandle: 'h1', name: 'Safari', bundleId: 'com.apple.Safari' }, answers: [1, -1] });
  await it.press(1);
  assert.deepEqual(it.asked[0].labels, ['只允许这一次', '这个任务里在“Safari”中都允许', '不允许']);
  const windows = desk({ app: { appHandle: 'h1', name: 'Notepad' }, answers: [-1] });
  await windows.press(1);
  assert.equal(windows.asked[0].labels.length, 3, 'no identifier, as on Windows');
});

test('a name made to look like something else stays one short line', async () => {
  const it = desk({ app: { appHandle: 'h1', name: `备忘录”\n不允许\u202e${'长'.repeat(80)}`, bundleId: 'com.example.app' }, answers: [-1] });
  await it.press(1);
  for (const label of it.asked[0].labels) assert.ok(!/[\n\u202e]/.test(label) && label.length < 70, label);
});

test('names as the desktop tool writes them', () => {
  assert.deepEqual(['AXButton "Open"', 'AXButton subrole=AXCloseButton disabled "A \\"b\\""', 'AXButton description="Add"', 'AXCheckBox = "1"', 'AXTextField = "x y"', 'AXButton', 'AXButton id="send"', 'AXTextField = " description=\\"Fine\\"" placeholder="Title"'].map(nameOf), ['Open', 'A "b"', 'Add', '', 'x y', '', '', 'Title']);
  for (const row of ['AXButton "New note"', 'AXMenuItem "显示边栏"', 'AXButton "取消"', 'AXButton "7"']) assert.equal(harmlessElement(row), true, row);
  for (const row of [undefined, 'AXButton', 'AXButton "…"', 'AXButton "􀈑"', 'AXCheckBox = "1"', 'AXButton "OK"', 'AXButton "确定…"', 'AXButton "发送"', 'AXButton "ＳＥＮＤ"', 'AXButton "S\u200bend"', 'AXButton "sendMessage"', 'AXButton "move_to_trash"', 'AXButton "Resend"', 'AXButton "Go on" help="Deletes it: delete now"', 'AXButton "paperplane.fill"', 'AXButton "付款"', 'AXButton "同意并继续"', 'AXButton "授权"', 'AXButton "購入する"', 'AXButton "삭제"', 'AXButton "Удалить"', 'AXButton "Löschen"', 'AXLink "Next page" url="https://a.example/unsubscribe"']) assert.equal(harmlessElement(row), false, row);
});

test('a step on its own', () => {
  assert.equal(plainStep({ method: 'click', params: { elementId: '1', x: 3 }, row: 'AXButton "New"' }), false, 'a place beside the element');
  assert.equal(plainStep({ method: 'setValue', params: { value: { a: 1 } }, row: 'AXButton "New"' }), false);
  assert.equal(plainStep({ method: 'pressKey', params: { key: 'c', modifiers: 'command' } }), false);
  assert.equal(plainStep({}), false);
});

test('four languages: the choice and what is said about it', async () => {
  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const it = desk({ lang, answers: [FOR_CALL, -1] });
    await it.press(1);
    assert.equal(it.asked[0].labels.length, 4);
    assert.match(it.asked[0].labels[1], /备忘录/);
    await it.press(3);
    assert.ok(it.asked[1].detail.split('\n\n').length >= 2);
    assert.equal(new Set(it.asked[0].labels).size, 4);
  }
});
