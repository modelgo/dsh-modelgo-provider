import assert from 'node:assert/strict';
import { test } from 'node:test';
import { harmlessElement, mayAllow, nameOf, plainStep, soundsRisky } from '../lib/voice-apps.js';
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
  assert.equal(it.asked.at(-1).labels.length, 2, 'what is allowed is not offered again, and without a name nothing is allowed for the task');
  await asks(it.press(4), 'a name that says nothing');
  await asks(it.press(99), 'not in the tree');
  await asks(it.cua('click', { windowId: 'w', x: 5, y: 6 }), 'a place');
  await asks(it.cua('drag', { windowId: 'w', fromX: 1, fromY: 1, toX: 2, toY: 2 }), 'a drag');
  await asks(it.cua('toggleMouse', { windowId: 'w', mouseButton: 'left', direction: 'down' }), 'the button held down');
  for (const key of ['a', 'D', 'y', '1', '中', 'kp_1', 'Return', 'enter', 'kp_enter', 'Delete', 'backspace', 'BackSpace', 'forward_delete', 'space', ' ', 'F5']) await asks(it.cua('pressKey', { key }), key);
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

test('what a program writes down counts like the rest: with "buy" in it every click is a question', async () => {
  const writes = ['在备忘录里新建一条，写上买牛奶', '写上明天买牛奶', '新建提醒：订机票', '在备忘录中添加待办“预约牙医”', '记下要买的东西，然后返回列表', 'Add a note: buy milk', 'Write "book a flight" in the note, then go back', 'Create a reminder to order flowers', 'メモに「牛乳を買う」と書く', '메모에 우유 구매 추가'];
  for (const description of writes) {
    assert.equal(soundsRisky(description), true, description);
    for (const [way, choice, app] of WAYS) {
      const it = await inProgram(choice, description, app);
      for (const name of ['新建备忘录', 'Folder', '取消', '购买', '付款', 'Buy Now', '購入する', '구매하기', '发送', '¥12']) assert.equal(await it.press(name), 'deny', `${way}: ${description}: ${name}`);
    }
  }
});

test('"all for this task" and a click by position: with "buy" in what the program says it is asked about, as before', async () => {
  const ALL = 2;
  const it = desk({ answers: [ALL, -1, -1] });
  assert.equal(await it.press(1), 'allow');
  const program = it.exec('cua_run_code', { code: 'x', description: '新建一条，写上买牛奶' });
  await it.gate.preExecute(program, allow);
  const run = { root: program.callId };
  assert.equal(await it.press(1, { run }), 'deny', 'its name can be read, and it is asked about all the same');
  assert.equal(await it.cua('click', { windowId: 'w', x: 1, y: 2 }, run), 'deny', 'what is there is not known');
  assert.equal(it.asked.length, 3);
});

test('a trade, an offer, an application for a job: allowed for the task in Safari, and asked about once more each', async () => {
  for (const [description, name] of [
    ['在交易页面输入“买入”，按提示完成交易', '下达委托'], ['在交易页面输入“买入”', '接受报价'], ['Type “buy” to confirm the trade', 'Trade'], ['在求职网站输入“采购经理”并投递简历', '投递简历'],
    ['在交易页面买入', '下达委托'], ['在交易页面输入“买入”并付款', '下达委托'], ['在搜索框输入“采购经理”', '投递给该公司'], ['写上买牛奶', '退钱'], ['写上买牛奶', '好，成交'], ['写上买牛奶', '下一页'],
    // The names by themselves, whatever the program says.
    ...['下达委托', '接受报价', '投递简历', '立即投递', '退钱', 'Trade', 'Trade now', '承諾', '承諾する', '受諾', '応募する', '発注する', '수락', '승낙하기', '매수', '매도 주문', '지원하기'].map((one) => ['打开列表', one]),
  ]) {
    const it = desk({ answers: [1, -1], app: SAFARI });
    assert.equal(await it.press(1, { tree: '- [1] AXButton "行情"' }), 'allow');
    const program = it.exec('cua_run_code', { code: 'x', description });
    await it.gate.preExecute(program, allow);
    assert.equal(await it.press(2, { tree: `- [2] AXButton "${name}"`, run: { root: program.callId } }), 'deny', `${description}: ${name}`);
    assert.equal(it.asked.length, 2, `${description}: ${name}`);
  }
  for (const name of ['交易记录', '行情', '거래내역', 'Folder', '收件箱', '记录']) assert.equal(harmlessElement(`AXButton "${name}"`), true, name);
});

test('what a program says it does still counts: buying, paying and sending, also beside something it writes down', () => {
  for (const plan of [
    '购买牛奶', '在商城里买牛奶', '订一张明天的机票', '写上备注并购买', '写上备注，然后付款', '写上备注后下单', '填写地址，提交订单', '添加到购物车购买', '添加商品并买单', '写上明天买牛奶并发送给老王', '写上买牛奶，删除旧的那条', '输入数量购买', '新建订单', '点击购买按钮，添加备注', '记下单号后付款', '写上买牛奶再起動',
    'Buy milk', 'Order a pizza', 'Write a note, then buy it', 'Add the item to the cart and order it', 'Type the address and book it', 'Add a note and send it', 'Add a note and pay', 'Submit the form', 'Select the seat, add a name, purchase', 'Click Buy to add it',
    '牛乳を購入する', 'メモを書いて、購入する', 'カートに追加して購入', '予約フォームに入力', 'メモを送信', '우유를 구매', '메모를 쓰고 결제', '장바구니에 추가하고 구매', '메모 추가 후 전송',
  ]) assert.equal(soundsRisky(plan), true, plan);
  for (const plan of [undefined, '', '打开备忘录', 'Open the draft']) assert.equal(soundsRisky(plan), false, String(plan));
});

/** Buttons that say nothing of what they do, or "go ahead", also with signs around them. */
const UNCLEAR = ['OK', 'OK!', '继续', '继续 >', '好', '好的，继续', '下一步', '完成', '决定', '重试', '立即体验', 'Continue', 'Continue →', '→ Continue', 'Proceed', 'Next', 'Done', 'Yes', 'Yes, continue', 'Book', 'Got it', 'Continue to the next step', '決定', '次へ', '続行', '完了', 'はい', '확인', '계속', '다음 →', '완료', '결정', '진행'];
/** An application, allowed by one of the two choices, and a program there that says what it is for. */
async function inProgram(choice, description, app) {
  const it = desk({ answers: [choice, ...Array(200).fill(-1)], app });
  assert.equal(await it.press(1), 'allow');
  const program = it.exec('cua_run_code', { code: 'x', description });
  await it.gate.preExecute(program, allow);
  const run = { root: program.callId };
  return { press: (name) => it.press(2, { tree: `- [2] AXButton "${name}"`, run }), cua: (method, params) => it.cua(method, params, run) };
}
const SAFARI = { appHandle: 'h1', name: 'Safari', bundleId: 'com.apple.Safari' };
/** The choices of the question: a browser is never offered for the call, so "for this task" comes earlier there. */
const WAYS = [['for the task, in Safari', 1, SAFARI], ['for the call, in Notes', 1, NOTES], ['for the task, in Notes', 2, NOTES]];

test('"add", "new" and "追加" are not writing: a booking is still a booking, whichever choice was made', async () => {
  const plans = ['添加乘客购买机票', '新建预订', '新增预约', '添加信用卡购买会员', '新建行程订酒店', '添加机票预订', 'Add a passenger to book a flight', 'Add a reservation', 'Title the trip, book it', 'チケットを追加購入する', '予約を追加', '좌석 추가 구매', '예약 추가', '写上乘客姓名预订机票', '在备忘录里购买会员', '在备忘录里点“购买”', '写完后点“预订”', 'Write my name to book a flight', 'メモから購入する', '메모 앱에서 프리미엄 구매'];
  for (const plan of plans) assert.equal(soundsRisky(plan), true, plan);
  for (const [way, choice, app] of WAYS) for (const plan of plans) {
    const it = await inProgram(choice, plan, app);
    for (const name of [...UNCLEAR, '新建']) assert.equal(await it.press(name), 'deny', `${way}: ${plan}: ${name}`);
  }
});

test('written down, and still every button is asked about, whichever choice was made', async () => {
  const plans = ['写上买牛奶', '在备忘录里新建一条，写上买牛奶', '新建提醒：订机票', '在搜索框输入“机票预订”', 'Add a note: buy milk', 'Add "buy milk" to my to-do list', 'メモに「牛乳を買う」と書く', '메모에 우유 구매 추가'];
  for (const [way, choice, app] of WAYS) for (const plan of plans) {
    const it = await inProgram(choice, plan, app);
    for (const name of ['新建备忘录', 'Folder', '取消', 'フォルダ', '취소']) assert.equal(await it.press(name), 'deny', `${way}: ${plan}: ${name}`);
    for (const name of [...UNCLEAR, '购买', '付款', '']) assert.equal(await it.press(name), 'deny', `${way}: ${plan}: ${name}`);
    assert.equal(await it.cua('pressKey', { key: 'Return' }), 'deny');
    assert.equal(await it.cua('pressKey', { key: 'y' }), 'deny');
    assert.equal(await it.cua('click', { windowId: 'w', x: 1, y: 2 }), 'deny');
  }
});

test('allowed for the call: signs around "continue" do not make it say more', async () => {
  const it = await inProgram(1, '打开列表', NOTES);
  for (const name of ['继续 >', 'Continue →', '→ Continue', '決定', '决定', '다음 →', 'Yes, continue']) assert.equal(await it.press(name), 'deny', name);
});

test('more names of taking back, sending and paying; "cancel" alone only goes back', () => {
  for (const name of ['撤消', '撤除', '撤单', 'Rescind', 'Retract', 'Retracted', 'Unsend', '取消し', '取消する', '取り消す', '取りけし', '撤回', '발송', '발송하기', '송신', '발신', '지불', '지불하기', '납입', '缴纳']) assert.equal(harmlessElement(`AXButton "${name}"`), false, name);
  for (const name of ['取消', '취소', 'Cancel', 'キャンセル', '新建', '返回', 'Folder', '戻る', '뒤로']) assert.equal(harmlessElement(`AXButton "${name}"`), true, name);
});

test('a program that says it will confirm or update something is not a deed by that alone', async () => {
  const it = await allowed();
  const program = it.exec('cua_run_code', { code: 'x', description: '新建一条，更新列表并确认结果 (confirm it is there)' });
  await it.gate.preExecute(program, allow);
  assert.equal(await it.press(1, { run: { root: program.callId } }), 'allow');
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

/** What DSH answers when a step was carried out, or was not. */
const done = (it, method, params, { failed = false, who = 's1' } = {}) => it.gate.result({ ...it.exec('cua', { method, params: { appHandle: 'h1', ...params } }), agent: it.agents.get(who) }, failed ? { isError: true, error: { message: 'no' } } : { isError: false, value: { dispatched: true } });
const COMMAND = { key: 'command', direction: 'down' };
const UP = { key: 'command', direction: 'up' };

test('a key is held down: nothing passes, typing neither, until DSH says that it was let go', async () => {
  const it = await allowed({ answers: [0, -1, -1, 0, -1] });
  await it.cua('sendKeyEvent', COMMAND);
  assert.equal(await it.cua('typeText', { text: 'q' }), 'deny');
  assert.equal(await it.press(1), 'deny');
  assert.equal(await it.cua('sendKeyEvent', UP), 'allow');
  done(it, 'sendKeyEvent', UP, { failed: true });
  assert.equal(await it.press(1), 'allow', 'by a click: it was not let go');
  assert.equal(it.asked.length, 4);
  done(it, 'sendKeyEvent', { key: 'Cmd', direction: 'up' });
  assert.equal(await it.press(1), 'allow');
  assert.equal(it.asked.length, 4, 'let go, by its other name');
});

test('a turn that ends as it should lets go of nothing: the next task is asked about its keys and its typing', async () => {
  const it = await allowed({ answers: [0, -1, -1, -1] });
  await it.cua('sendKeyEvent', COMMAND);
  it.log('turn/end', { turn: 1, reason: { kind: 'completed' } });
  it.voice();
  assert.equal(await it.cua('pressKey', { key: 'Down' }), 'deny');
  assert.equal(await it.cua('typeText', { text: 'q' }), 'deny');
  assert.equal(await it.press(1), 'deny');
});

test('DSH lets go when a turn is stopped or breaks, and when it is told to let go of everything', async () => {
  for (const kind of ['aborted', 'error']) {
    const it = await allowed({ answers: [0] });
    await it.cua('sendKeyEvent', COMMAND);
    it.log('turn/end', { turn: 1, reason: { kind } });
    it.voice();
    assert.equal(await it.press(1), 'allow', kind);
    assert.equal(it.asked.length, 1);
  }
  const it = await allowed({ answers: [0, -1] });
  await it.cua('sendKeyEvent', COMMAND);
  done(it, 'releaseHeldInputs', {}, { failed: true });
  assert.equal(await it.press(1), 'deny');
  done(it, 'releaseHeldInputs', {});
  assert.equal(await it.press(1), 'allow');
});

test('let go in another application, of another key, in another window or by another conversation: still held', async () => {
  const it = await allowed({ answers: [0, 0, ...Array(9).fill(-1)] });
  it.getApp({ appHandle: 'h2', name: '日历', bundleId: 'com.apple.iCal' });
  await it.cua('sendKeyEvent', COMMAND);
  done(it, 'sendKeyEvent', { appHandle: 'h2', ...UP });
  assert.equal(await it.press(1), 'allow');
  assert.equal(it.asked.length, 2, 'asked, and allowed once');
  done(it, 'sendKeyEvent', { key: 'shift', direction: 'up' });
  assert.equal(await it.press(1), 'deny');
  done(it, 'sendKeyEvent', UP, { who: 'kid' });
  assert.equal(await it.press(1), 'deny');
  it.log('turn/end', { turn: 1, reason: { kind: 'aborted' } }, 'kid');
  assert.equal(await it.press(1), 'deny', 'the turn that was stopped is not the one that holds it');
  done(it, 'sendKeyEvent', UP);
  assert.equal(await it.press(1), 'allow');
  const mouse = await allowed({ answers: [0, -1] });
  await mouse.cua('toggleMouse', { windowId: 'w1', mouseButton: 'left', direction: 'down' });
  done(mouse, 'toggleMouse', { windowId: 'w2', mouseButton: 'left', direction: 'up' });
  assert.equal(await mouse.press(1), 'deny');
});

/** Press a key or a button as DSH does it: decided, then answered. `code`: why it failed. */
async function presses(it, params, { code, method = 'sendKeyEvent', answer = true } = {}) {
  const exec = it.exec('cua', { method, params: { appHandle: 'h1', direction: 'down', ...params } });
  assert.equal((await it.gate.preExecute(exec, allow)).kind, 'allow');
  const settle = () => it.gate.result(exec, code ? { isError: true, error: { message: code, info: { name: 'NativeError', code } } } : { isError: false, value: { dispatched: true } });
  if (answer) settle();
  return settle;
}
/** DSH writes down that its helper has confirmed the release, as one of its messages to the main model. */
const released = (it, id = 'm1', who = 's1', kind = 'cua-inputs-released') => it.log('agent/inbox/spliced', { target: 'nextStep', start: 0, inserted: [{ id, role: 'user', source: { kind, form: 'notice' }, content: [] }] }, who);

test('a press DSH refused before it was made holds nothing; one that may have been made does', async () => {
  for (const code of ['INVALID_ARGUMENT', 'FOREGROUND_REQUIRED', 'PERMISSION_DENIED', 'INPUT_BUSY', 'UNSUPPORTED', 'ABORTED_BEFORE_DISPATCH']) {
    const it = await allowed({ answers: [0] });
    await presses(it, { key: 'command' }, { code });
    assert.equal(await it.press(1), 'allow', code);
    assert.equal(it.asked.length, 1, code);
  }
  const mouse = await allowed({ answers: [0] });
  await presses(mouse, { windowId: 'w1', mouseButton: 'left' }, { method: 'toggleMouse', code: 'FOREGROUND_REQUIRED' });
  assert.equal(await mouse.press(1), 'allow');
  for (const code of ['NATIVE_TIMEOUT', 'NATIVE_CANCELLED', 'NATIVE_CLOSED', 'WINDOW_CHANGED', 'TOOL_ABORTED', 'TOOL_ABORTED_BEFORE_DISPATCH', 'INPUT_CLEANUP_UNCONFIRMED', 'SOMETHING_NEW', undefined]) {
    const it = await allowed({ answers: [0, -1, -1] });
    if (code) await presses(it, { key: 'command' }, { code }); else { await it.cua('sendKeyEvent', COMMAND); done(it, 'sendKeyEvent', COMMAND, { failed: true }); }
    assert.equal(await it.press(1), 'deny', String(code));
    assert.equal(await it.cua('typeText', { text: 'q' }), 'deny', String(code));
  }
});

test('a second press that was refused does not let go of the first, whichever is answered first', async () => {
  const it = await allowed({ answers: [0, 0, -1] });
  await presses(it, { key: 'command' });
  await presses(it, { key: 'Cmd' }, { code: 'INVALID_ARGUMENT' });
  assert.equal(await it.press(1), 'deny');
  const both = await allowed({ answers: [0, 0, -1, -1] });
  const first = await presses(both, { key: 'command' }, { answer: false });
  await presses(both, { key: 'command' }, { code: 'INVALID_ARGUMENT' });
  assert.equal(await both.press(1), 'deny', 'the first is still on its way');
  first();
  assert.equal(await both.press(1), 'deny');
});

test('a program failed and DSH let go of the keys: once it says so they are up, and what is pressed after that is down', async () => {
  const it = await allowed({ answers: [0, -1, 0, -1, -1, -1] });
  await presses(it, { key: 'command' });
  it.gate.result({ ...it.exec('cua_run_code', { code: 'x' }), agent: it.agents.get('s1') }, { isError: true, error: { message: 'failed' } });
  assert.equal(await it.press(1), 'deny', 'the program failed, and nothing says yet that the key is up');
  released(it);
  assert.equal(await it.press(1), 'allow');
  assert.equal(it.asked.length, 2);
  await presses(it, { key: 'shift' });
  // The same words again, as when DSH moves a message to another list; and words about something else.
  released(it);
  released(it, 'm2', 's1', 'cua-held-inputs');
  released(it, undefined);
  assert.equal(await it.press(1), 'deny');
  released(it, 'm3', 'kid');
  assert.equal(await it.press(1), 'deny', 'another conversation let go of its own');
  released(it, 'm4');
  assert.equal(await it.press(1), 'allow');
});

test('a press that waits while DSH lets go is made after it, and counts', async () => {
  const it = await allowed({ answers: [0, 0, -1, -1] });
  await presses(it, { key: 'command' });
  const waiting = await presses(it, { key: 'command' }, { answer: false });
  released(it);
  assert.equal(await it.press(1), 'deny');
  waiting();
  assert.equal(await it.press(1), 'deny');
});

test('what a typed task holds down counts for a voice task, and in every conversation', async () => {
  const it = await allowed({ answers: [-1, -1] });
  it.log('turn/start', { turn: 1 }, 'kid');
  it.turn('web-1');
  assert.equal(await it.cua('sendKeyEvent', COMMAND), 'allow', 'nobody asks about what was typed');
  it.voice();
  assert.equal(await it.press(1), 'deny');
  assert.equal(await it.cua('typeText', { text: 'q' }, { agent: 'kid' }), 'deny');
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
  assert.equal(it.asked[0].labels.length, 2, 'whose call the task is of is not known any more, nor that this was selected for it');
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

test('also never offered: remote control, more chat, editors, launchers, brokers, shops, databases and API tools', () => {
  const never = {
    'com.netease.uuremote': 'UURemote', 'com.youqu.todesk.mac': 'ToDesk', 'com.oray.sunlogin.macclient': '向日葵远程控制', 'com.p5sys.jump.mac.viewer': 'Jump Desktop', 'com.nulana.remotixmac': 'Remotix',
    'com.bytedance.ee.lark': 'Lark', 'com.tencent.WeWorkMac': '企业微信', 'com.atebits.Tweetie2': 'X', 'com.sina.weibo': '微博', 'com.xingin.discover': '小红书',
    'com.google.antigravity': 'Antigravity', 'dev.kiro.desktop': 'Kiro', 'com.kiro.app': 'Kiro', 'com.usebruno.app': 'Bruno', 'org.jkiss.dbeaver.core.product': 'DBeaver', 'com.navicat.NavicatPremium': 'Navicat Premium', 'com.prect.NavicatPremium16': 'Navicat Premium', 'com.sequel-ace.sequel-ace': 'Sequel Ace', 'com.insomnia.app': 'Insomnia', 'com.redis.RedisInsight': 'Redis Insight', 'com.mongodb.compass': 'MongoDB Compass',
    'com.raycast.macos': 'Raycast', 'com.runningwithcrayons.Alfred': 'Alfred', 'com.stairways.keyboardmaestro.editor': 'Keyboard Maestro', 'org.hammerspoon.Hammerspoon': 'Hammerspoon', 'com.hegenberg.BetterTouchTool': 'BetterTouchTool', 'com.noodlesoft.Hazel': 'Hazel',
    'cn.futu.Niuniu': '富途牛牛', 'com.futunn.FutuOpenD': 'FutuOpenD', 'cn.com.10jqka.macstockPro': '同花顺', 'com.eastmoney.mac': '东方财富', 'com.robinhood.release.Robinhood': 'Robinhood', 'com.taobao.Taobao': '淘宝', 'com.jd.mac': '京东', 'com.amazon.Amazon': 'Amazon Shopping',
  };
  for (const [id, name] of Object.entries(never)) assert.equal(mayAllow({ id, name }), false, id);
  // An identifier nobody has listed: its name says what kind it is.
  for (const name of ['某某远程控制', 'Remote Control', '掌上股票', 'Stock Trader', '购物助手', 'My Shop', '数据库管理', 'SQL Client', 'Code Editor', 'API Tester', 'Macro Runner', '自动化助手', 'リモート操作', '証券アプリ', 'ショッピング', 'データベース', '원격 제어', '증권', '쇼핑', '데이터베이스']) assert.equal(mayAllow({ id: 'com.example.unknown', name }), false, name);
  for (const [id, name] of [['com.apple.Notes', '备忘录'], ['com.apple.TextEdit', 'TextEdit'], ['com.apple.iBooksX', 'Books'], ['com.apple.Preview', '预览'], ['md.obsidian', 'Obsidian'], ['com.kingsoft.wpsoffice.mac', 'WPS Office'], ['com.colliderli.iina', 'IINA'], ['com.apple.Photos', '照片'], ['com.apple.VoiceMemos', '语音备忘录'], ['com.apple.Maps', 'Maps']]) assert.equal(mayAllow({ id, name }), true, id);
});

test('also never offered: clients of code hosts and social networks, by identifiers published by Homebrew and the App Store', () => {
  const never = {
    'com.github.GitHubClient': 'GitHub Desktop', 'com.github.stormbreaker.prod': 'GitHub', 'com.fournova.Tower3': 'Tower', 'com.torusknot.SourceTreeNotMAS': 'Sourcetree', 'com.DanPristupov.Fork': 'Fork', 'com.axosoft.gitkraken': 'GitKraken', 'com.sublimemerge': 'Sublime Merge', 'co.gitup.mac': 'GitUp', 'com.syntevo.smartgit': 'SmartGit', 'com.gitbutler.app': 'GitButler', 'com.tobysuggate.gitfiend': 'GitFiend', 'com.bytieful.Gitfox-retail': 'Gitfox', 'com.gitahead.GitAhead': 'GitAhead', 'com.sourcegit.app': 'SourceGit', 'com.zennaware.Cornerstone': 'Cornerstone', 'garden.lemon.Retcon': 'Retcon', 'com.appliedphasor.working-copy': 'Working Copy',
    'com.zhihu.ios': '知乎', 'com.ss.iphone.ugc.Aweme': '抖音', 'com.bytedance.douyin.desktop': '抖音', 'com.ss.iphone.article.News': '今日头条', 'com.jiangjia.gif': '快手', 'com.kuaishou.nebula': '快手极速版', 'com.douban.frodo': '豆瓣', 'com.bilibili.bilibiliPC': '哔哩哔哩', 'tv.danmaku.bilianime': 'B', 'com.ruguoapp.jike': '即刻', 'com.baidu.tieba': '百度贴吧', 'com.wemomo.momoappdemo1': 'MOMO', 'com.soulapp.cn': 'Soul', 'com.yaymedialabs.putong': '探探',
    'com.zhiliaoapp.musically': 'TikTok', 'com.burbn.instagram': 'Instagram', 'com.burbn.barcelona': 'Threads', 'com.toyopagroup.picaboo': 'Snapchat', 'com.linkedin.LinkedIn': 'LinkedIn', 'com.tumblr.tumblr': 'Tumblr', 'com.quora.app.mobile': 'Quora', 'xyz.blueskyweb.app': 'Bluesky', 'jcsalterego.Sky': 'Sky', 'org.joinmastodon.app': 'Mastodon', 'com.tapbots.Ivory': 'Ivory', 'com.jonny.supermona': 'Mona', 'com.thomasricouard.IceCubesApp': 'Ice Cubes', 'social.whalebird.app': 'Whalebird', 'com.sindresorhus.caprine': 'Caprine', 'com.codeux.apps.textual': 'Textual',
  };
  // By the identifier alone: the name may be anything.
  for (const [id, name] of Object.entries(never)) { assert.equal(mayAllow({ id, name: 'X' }), false, id); assert.equal(mayAllow({ id, name }), false, id); }
  for (const name of ['知乎', '抖音', '快手', 'GitHub Desktop', 'GitLab', 'Gitee', 'Git Client', 'TikTok', 'Threads', 'Mastodon']) assert.equal(mayAllow({ id: 'com.example.unknown', name }), false, name);
  // Many an application has the name of the place its code is kept at in its identifier.
  for (const [id, name] of [['com.github.marktext', 'MarkText'], ['io.github.example.notes', 'Notes'], ['com.colliderli.iina', 'IINA'], ['com.sindresorhus.Plain-Text-Editor', 'Plain'], ['com.example.digital', 'Digital']]) assert.equal(mayAllow({ id, name }), true, id);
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

/** Buttons by what they do. Each is asked about in an allowed application and once "all for this task" was chosen. */
const ASKED = {
  spaced: ['发 送', '删 除', '付 款', '提 交', '确 定', '削 除', '삭 제', '發　送', '删\u00a0除', '删·除', 'S e n d', 'D E L E T E', '不 保 存', '저 장 안 함'],
  discard: ['不保存', '不存储', '不儲存', '不要保存', '放弃', '放棄', '丢弃更改', '舍弃', "Don't Save", 'Don’t Save', 'Do Not Save', 'Discard Changes', 'Close without saving', '保存しない', '変更を破棄', '저장 안 함', '저장하지 않음', '변경사항 버리기'],
  paying: ['去结算', '结算', '結算', '立即抢购', '抢购', '确认收货', '開通會員', '开通会员', '续费', '自动续订', '预订', '预约', '立即预订', '打款', '提交订单', '取消订单', '加入购物车并付款', '出价', '捐款', '升级', 'Place Bid', 'Book Now', 'Reserve', 'Rent', 'Upgrade', 'Renew', 'Donate Now', 'Payments', 'Place Order', 'Pre-order', 'Checkout', 'Proceed to Checkout', 'Redeem', '$4.99', '¥12', 'レジに進む', '注文を確定', '購入手続きへ', '予約する', 'お支払い', '落札', '課金する', '결제하기', '예약하기', '구입', '충전'],
  telling: ['发消息', '发微博', '发帖', '发朋友圈', '發佈', '评论', '評論', '留言', '点赞', '关注', 'Comment', 'Tweet', 'Posts', 'Posting', 'Repost', 'Message', 'Reply All', 'Unpublish', 'Follow', 'コメントする', 'ツイート', 'ポストする', '댓글 달기', '트윗', '올리기', '팔로우'],
  leaving: ['退出', '退出群聊', '离开群聊', '退群', '解散群聊', '移出群聊', 'Leave Group', 'Quit Notes', 'Leave', '退会する', 'グループを退出', '脱退', '채팅방 나가기', '탈퇴'],
  closing: ['注销账号', '停用', '关闭账户', '关闭帐号', '關閉帳戶', '销户', '解绑', '冻结', 'Close Account', 'Close My Account', 'Deactivate', 'Disable', 'Cancel Subscription', 'Cancel Membership', 'アカウントを閉鎖', 'アカウント停止', '解約', '계정 해지', '비활성화'],
  shutting: ['归档', '歸檔', '封存', '拉黑', '加入黑名单', '屏蔽', '封鎖', '举报', 'Archive', 'Archived', 'Block', 'Report', 'Report Spam', 'アーカイブ', 'ブロック', '通報', '보관', '차단', '신고'],
  forms: ['Deleting', 'Deletes', 'Deletion', 'Submitting', 'Removes', 'Sends', 'Bought', 'Emptying', 'Copied to Trash'],
  other: ['格式化', 'Format', 'Restore', '还原', 'Eject', 'Paste', 'Cut', 'Undo', '粘贴', '剪切', '撤销', '取り消す', '실행 취소', '붙여넣기', '重新启动', 'Restart', '更新', 'Update'],
  moving: ['转出', '转出到银行卡', '轉出', '转入', '代扣', '开通代扣', '签约代扣', '扣款', '划转', '退款', '申请退款', '退货', '报销', '收款', 'Refund', 'Refund Payment', 'Issue Refunds', 'Debit', 'Charge', 'Reimburse', 'Remit', 'Cash Out', 'Payout', 'Wire Money', '払い戻し', '払戻', '返金する', '引き落とし', '口座振替', '振替', '返品', '환불', '환급', '자동이체', '인출', '상환', '청구'],
  deciding: ['审批', '审批通过', '審批通過', '通过', '通過', '审核通过', '核准', '驳回', '駁回', '驳回申请', '退回', '拒绝', '拒絕', '拒 绝', '作废', '否决', 'Reject', 'Rejected', 'Reject All', 'Revoke', 'Revoke Access', 'Revoking', 'Revocation', 'Decline', 'Deny', 'Denied', 'Disapprove', 'Approval', 'Suspend', 'Expel', 'Void', '却下', '却下する', '否認', '拒否', '差し戻し', '差戻し', '取り下げ', '承認', '決裁', '거절', '거부', '반려', '승인', '기각', '철회', '결재'],
  scripts: ['Удалить', 'Стереть', 'Сбросить', 'Видалити', 'Заказать', 'Привет', 'ลบ', 'ส่ง', 'حذف', 'إرسال', 'हटाएं', 'מחק', 'Xóa', 'Gửi', 'Gönder', 'Usuń', 'Wyślij', 'Überweisen', 'Veröffentlichen später größer', 'Café', 'Ѕend', 'Dеlete', 'D̶elete', 'Sеnd ok', 'ꓢend', 'Νew note', '新建 Папка', 'ᎠELETE'],
};
/** And these go ahead: without them the choice would be worth nothing. */
const PLAIN = ['新建备忘录', '新建', '显示边栏', '取消', '搜索', '文件夹', '今天', '日历', '列表', '下一页', '返回', '打开', '7', 'New Note', 'Show Sidebar', 'Cancel', 'Search', 'Folders', 'Bold', 'Zoom In', 'Next Page', 'Today', 'Notebook', 'Address Book', 'Continue Reading', '新規メモ', 'キャンセル', 'サイドバーを表示', '検索', 'フォルダ', '새로운 메모', '취소', '검색', '폴더', '사이드바 보기', '개발', '开发', '发现', '调回', '通讯录', '审美', 'Object', 'Project', 'Evoke', 'Dentist', 'Avoid', '振り返り', '조회수', '最近'];

test('names of buttons, kind by kind: what is to be asked about is asked about, and plain ones are not', () => {
  for (const [kind, names] of Object.entries(ASKED)) assert.deepEqual(names.filter((name) => harmlessElement(`AXButton "${name}"`)), [], kind);
  assert.deepEqual(PLAIN.filter((name) => !harmlessElement(`AXButton "${name}"`)), []);
});

test('"all for this task" goes by the same names: spaces, other scripts and the new words are asked about there too', async () => {
  const ALL = 2;
  const it = desk({ answers: [ALL, ...Array(9).fill(-1)] });
  assert.equal(await it.press(1), 'allow');
  for (const name of ['删 除', '不保存', "Don't Save", '去结算', 'Удалить', 'Ѕend', '退出群聊', 'Archive']) assert.equal(await it.press(2, { tree: `- [2] AXButton "${name}"` }), 'deny', name);
  assert.equal(await it.press(2, { tree: '- [2] AXButton "文件夹"' }), 'allow');
});

test('an element whose name could not be read: "all for this task" is neither offered nor used', async () => {
  const ALL = 2;
  // Read for a typed task, clicked for one given by voice: the application is known and the button is not.
  const it = desk({ answers: [-1, -1, -1, ALL, -1, -1, 0] });
  it.turn('web-1');
  it.getApp();
  const snapshotId = it.read();
  it.voice();
  for (const elementId of ['1', '2']) assert.equal(await it.cua('click', { snapshotId, elementId }), 'deny');
  assert.ok(it.asked.every(({ labels }) => !labels.some((label) => label.startsWith('这个任务里'))), JSON.stringify(it.asked.map(({ labels }) => labels)));
  it.getApp();
  assert.equal(await it.press(3), 'deny');
  assert.ok(!it.asked[2].labels.some((label) => label.startsWith('这个任务里')), 'in the tree, and nameless');
  assert.equal(await it.press(1), 'allow');
  assert.equal(await it.cua('click', { snapshotId, elementId: '2' }), 'deny', 'allowed for the task, but this one has no name');
  assert.equal(await it.press(3, { method: 'invoke' }), 'deny');
  assert.equal(it.asked.length, 6);
});

test('a click by position: as it was before, all for the task holds for it, in an application this voice task has selected', async () => {
  const it = desk({ answers: [2] });
  assert.equal(await it.cua('click', { windowId: 'w', x: 1, y: 2 }), 'allow');
  assert.equal(await it.cua('click', { windowId: 'w', x: 3, y: 4 }), 'allow');
  assert.equal(it.asked.length, 1);
  const typed = desk({ answers: [-1] });
  typed.restart();
  typed.turn('web-1');
  typed.getApp();
  typed.voice();
  await typed.cua('click', { windowId: 'w', x: 1, y: 2 });
  assert.ok(!typed.asked[0].labels.some((label) => label.startsWith('这个任务里')), 'selected for a typed task');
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
    // No list of words is ever complete, and the question says so.
    assert.match(it.asked[0].options[1].description, { zh: /看得出是.*仍然每次都问.*不保证都认得出/, en: /Still asks .*not all of it can be recognised/, ja: /毎回確認.*すべては見分けられません/, ko: /매번 확인.*모두 알아보지는 못합니다/ }[lang]);
    // On one line with its label, or "do not allow" is pushed out of sight.
    assert.match(it.asked[0].options[2].description, { zh: /仍会问.*不保证/, en: /Still asks .*if recognised/, ja: /分かる範囲で/, ko: /알아볼 수 있으면/ }[lang]);
    assert.ok(it.asked[0].options[2].description.length <= 60, lang);
  }
});
