import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BAR, BUTTON, base, page, task, turns } from './support/voice-page.js';

test('switched off, a conversation has no button and nothing is asked of the microphone', async () => {
  const it = await page({ enabled: false });
  assert.equal(it.button.find((node) => node.type === 'button').length, 0);
  assert.equal(it.tracks.length, 0);
  assert.equal(it.bar.text(), '');
});

test('a click asks for the microphone with echo cancellation, then opens the call for that conversation', async () => {
  const it = await page();
  assert.equal(it.wanted, undefined);
  await it.start();
  assert.deepEqual(it.wanted, { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  assert.equal(it.fetches[0].url, 'http://dsh.local/api/modelgo.voice');
  assert.deepEqual(it.fetches[0].body.payload, { sessionId: 's1', lang: 'zh', mic: true });
  assert.match(it.bar.text(), /正在连接/);
  await it.say({ t: 'hello', callId: 'c1' }, { t: 'view', view: base() });
  assert.match(it.bar.text(), /正在听/);
  assert.equal(it.bar.find((node) => node.props['aria-label'] === '麦克风已打开').length, 1);
});

test('no microphone: nothing is connected, and the reason is said', async () => {
  for (const [deny, words] of [['NotAllowedError', /没有麦克风权限/], ['NotFoundError', /没有找到可用的麦克风/]]) {
    const it = await page({ deny });
    await it.start();
    assert.equal(it.fetches.length, 0);
    assert.match(it.bar.text(), words);
    await it.click('关闭');
    assert.equal(it.bar.text(), '');
  }
});

test('sound goes up in order, one request at a time, and what piled up goes together', async () => {
  let release;
  const it = await page();
  await it.open();
  await it.speak(0.001, 100);
  assert.equal(it.sounds().length, 1);
  assert.equal(Buffer.from(it.sounds()[0].data, 'base64').length, 3200, '100 ms at 16 kHz');
  assert.equal(release, undefined);
  await it.speak(0.001, 300);
  const bytes = it.sounds().reduce((sum, { data }) => sum + Buffer.from(data, 'base64').length, 0);
  assert.ok(bytes >= 12800 - 3200 && bytes <= 12800, String(bytes));
});

test('talking over an answer silences it here at once, before the Host has answered', async () => {
  let answer;
  const it = await page({ acts: { interrupt: () => new Promise((resolve) => { answer = resolve; }) } });
  await it.open();
  await it.say(it.sound, it.sound);
  assert.equal(it.played.length, 2);
  await it.speak(0.3, 60);
  assert.equal(it.played[0].stopped, undefined, 'a click or a cough is too short');
  await it.speak(0.001, 20);
  await it.speak(0.3, 80);
  assert.ok(it.played.every((source) => source.stopped));
  assert.equal(it.acts().at(-1).action, 'interrupt');
  assert.ok(answer, 'and that without the Host having answered yet');
  // What was on its way is dropped, until the Host says where the old answers end.
  await it.say(it.sound, { ...it.sound, n: 2 });
  assert.equal(it.played.length, 2);
  await it.say({ t: 'cut', upTo: 1, id: it.acts().at(-1).id }, it.sound, { ...it.sound, n: 2 });
  assert.equal(it.played.length, 3);
});

test('a quiet room does not interrupt, nor does speech while nothing plays', async () => {
  const it = await page();
  await it.open();
  await it.say(it.sound);
  await it.speak(0.01, 400);
  assert.equal(it.acts().length, 0);
  it.now = 60;
  await it.speak(0.3, 400);
  assert.equal(it.acts().length, 0);
});

test('an interruption that does not reach the Host does not leave the call silent for ever', async () => {
  const it = await page({ acts: { interrupt: async () => { throw new Error('network'); } } });
  await it.open();
  await it.say(it.sound);
  await it.speak(0.3, 100);
  await it.say(it.sound, { ...it.sound, n: 2 });
  assert.equal(it.played.length, 2, 'the old answer stays silent, the next one is heard');
});

test('a task is handed to DSH as the user\'s message, and the Host is told that it went out or did not', async () => {
  const it = await page();
  await it.open();
  await it.say({ t: 'do', requestId: 'modelgo-voice/c1/1', mode: 'steer', text: '查高铁' });
  assert.deepEqual(it.prompts, [{ requestId: 'modelgo-voice/c1/1', sessionId: 's1', mode: 'steer', content: [{ type: 'text', text: '查高铁' }] }]);
  assert.deepEqual(it.acts().at(-1), { callId: 'c1', action: 'handed', requestId: 'modelgo-voice/c1/1', ok: true });
  const no = await page({ session: { prompt: async () => ({ ok: false }) } });
  await no.open();
  await no.say({ t: 'do', requestId: 'x', mode: 'queue', text: 'y' });
  assert.equal(no.acts().at(-1).ok, false);
});

test('Esc: silence at once and the Host told, from anywhere in the window; with nothing to stop it is left alone', async () => {
  const it = await page();
  await it.open();
  it.key('Escape');
  assert.equal(it.acts().length, 0);
  await it.say(it.sound, { t: 'view', view: base({ task: task() }) });
  it.key('Escape', { isComposing: true });
  assert.equal(it.acts().length, 0, 'an input method is being closed');
  it.key('Escape');
  assert.ok(it.played[0].stopped);
  assert.equal(it.acts()[0].action, 'stop');
  await turns();
  assert.equal(it.cancels.length, 0);
});

test('the stop reaches DSH itself when the Host cannot stop the agent, or cannot be reached', async () => {
  // Where it cannot stop the agent it says so in the call's own lines; not reached, the page knows of the task by itself.
  const down = async () => { throw new Error('network'); };
  for (const [acts, line, state, cancels] of [
    [{ stop: async () => ({ ok: true, value: { reached: false } }), cancelling: async () => ({ ok: true, value: { still: true } }) }, true, 'running', 1],
    [{ stop: async () => ({ ok: true, value: { reached: false } }), cancelling: async () => ({ ok: true, value: { still: false } }) }, true, 'running', 0],
    [{ stop: async () => ({ ok: true, value: { reached: false } }) }, false, 'running', 0],
    [{ stop: down, cancelling: async () => ({ ok: true, value: { still: true } }) }, false, 'running', 1],
    [{ stop: down, cancelling: async () => ({ ok: true, value: { still: false } }) }, false, 'running', 0],
    [{ stop: down, cancelling: down }, false, 'running', 1],
    [{ stop: down, cancelling: down }, false, 'queued', 0],
  ]) {
    const it = await page({ acts });
    await it.open({ task: task({ state }) });
    await it.click('停止 Esc');
    if (line) await it.say({ t: 'cancel', id: 'r1' });
    assert.deepEqual(it.cancels, Array(cancels).fill({ sessionId: 's1' }));
  }
});

test('the four states, each with its own mark, and the task as the log has it', async () => {
  const it = await page();
  await it.open();
  const mark = () => it.bar.find((node) => /mgo-voice-dot/.test(node.props.className))[0].props.className;
  await it.say({ t: 'view', view: base({ phase: 'hearing', heard: { text: '打开浏览器', final: false } }) });
  assert.match(it.bar.text(), /正在听你说.*你 打开浏览器/); assert.match(mark(), /hear/);
  await it.say({ t: 'view', view: base({ phase: 'speaking', said: { text: '好的', doubt: false } }) });
  assert.match(it.bar.text(), /正在回答.*语音 好的/); assert.match(mark(), /say/);
  await it.say({ t: 'view', view: base({ task: task() }) });
  assert.match(it.bar.text(), /正在操作电脑.*主模型正在做 第 3 步.*computer_screenshot.*computer_click.*停止 Esc/); assert.match(mark(), /work/);
  await it.say({ t: 'view', view: base({ phase: 'speaking', task: task({ state: 'waiting' }) }) });
  assert.match(it.bar.text(), /等你确认.*口头同意不算/); assert.match(mark(), /ask/);
  await it.click('去会话里确认');
  assert.equal(it.opened, 's1');
  await it.say({ t: 'view', view: base({ task: task({ state: 'finished', open: false, said: '没能写进备忘录' }) }) });
  assert.match(it.bar.text(), /它说： 没能写进备忘录/);
  assert.doesNotMatch(it.bar.text(), /停止 Esc/);
  await it.say({ t: 'view', view: base({ said: { text: '已经做好了', doubt: true }, task: task({ stopping: 'stuck' }) }) });
  assert.match(it.bar.text(), /以这里的任务状态为准/);
  assert.match(it.bar.text(), /还没有停下来/);
});

test('nothing in the bar confirms anything: waiting for a click, it only leads to the conversation', async () => {
  const it = await page();
  await it.open({ task: task({ state: 'waiting' }) });
  assert.deepEqual(it.bar.find((node) => node.type === 'button').map((node) => node.props['aria-label'] ?? node.children.join('')), ['麦克风已打开', '结束通话', '去会话里确认', '停止 Esc']);
});

test('paused: the microphone is let go, and only the user\'s click opens it again', async () => {
  const acts = {};
  const it = await page({ acts });
  await it.open();
  await it.say({ t: 'view', view: base({ phase: 'paused', mic: false, task: task() }) });
  assert.equal(it.tracks[0].stopped, true);
  assert.equal(it.bar.find((node) => node.props['aria-label'] === '麦克风已关闭').length, 1);
  // Even if the Host said so.
  await it.say({ t: 'view', view: base({ mic: true, turn: 1, task: task() }) }, { t: 'view', view: base({ phase: 'paused', mic: false, turn: 2, task: task() }) });
  assert.equal(it.tracks.length, 1);
  acts.resume = async () => ({ ok: true, value: { mic: true, muted: false, turn: 3 } });
  await it.click('继续通话');
  assert.equal(it.tracks.length, 2);
  assert.equal(it.acts().at(-1).action, 'resume');
  // The Host's first word after that still is about the pause it is leaving.
  await it.say({ t: 'view', view: base({ phase: 'paused', mic: false, turn: 2, task: task() }) }, { t: 'view', view: base({ phase: 'connecting', turn: 3, task: task() }) });
  assert.deepEqual([it.tracks[1].stopped, it.tracks[1].enabled], [undefined, true]);
});

test('gone on talking, and refused at once: the microphone is closed, in whatever order the news comes, and can be opened again', async () => {
  const on = { t: 'view', view: base({ phase: 'connecting', turn: 2, task: task() }) };
  const off = { t: 'view', view: base({ phase: 'paused', mic: false, turn: 3, problem: 'MISSING_CREDENTIAL', task: task() }) };
  const ways = {
    'the lines before the answer': (it) => async () => { await it.say(on, off); return { ok: true, value: { mic: false, muted: false, turn: 3 } }; },
    'the lines before the answer, which is older': (it) => async () => { await it.say(on, off); return { ok: true, value: { mic: true, muted: false, turn: 2 } }; },
    'the answer before the lines': (it) => async () => { setTimeout(() => { it.lines.enqueue(new TextEncoder().encode(`${JSON.stringify(on)}\n${JSON.stringify(off)}\n`)); }, 5); return { ok: true, value: { mic: true, muted: false, turn: 2 } }; },
    'only the answer': () => async () => ({ ok: true, value: { mic: false, muted: false, turn: 3 } }),
    'the call to the Host fails': () => async () => { throw new Error('network'); },
    'the Host refuses': () => async () => ({ ok: false, error: { code: 'modelgo/NOT_YOURS', message: 'no' } }),
  };
  for (const [way, make] of Object.entries(ways)) {
    // Where the call to the Host fails, nobody knows whether it arrived: the page asks how the switch stands, and here it had not.
    const acts = { mute: async () => ({ ok: true, value: { mic: false, muted: true, turn: 3 } }) };
    const it = await page({ acts });
    acts.resume = make(it);
    await it.open({ task: task() });
    await it.say({ t: 'view', view: base({ phase: 'paused', mic: false, turn: 1, task: task() }) });
    await it.click('继续通话');
    await new Promise((resolve) => { setTimeout(resolve, 15); }); await turns(); await it.bar.settle();
    assert.equal(it.tracks.length, 2, way);
    assert.equal(it.tracks[1].stopped, true, way);
    assert.equal(it.bar.find((node) => node.props['aria-label'] === '麦克风已关闭').length, 1, way);
    acts.resume = async () => { await it.say({ t: 'view', view: base({ phase: 'connecting', turn: 4, task: task() }) }); return { ok: true, value: { mic: true, muted: false, turn: 4 } }; };
    await it.click('继续通话');
    assert.equal(it.tracks.length, 3, way);
    assert.equal(it.tracks[2].stopped, undefined, way);
  }
});

test('a line from before the click on "go on" does not close the microphone it opened', async () => {
  const it = await page({ acts: { resume: async () => ({ ok: true, value: { mic: true, muted: false, turn: 2 } }) } });
  await it.open({ task: task() });
  const paused = (turn) => ({ t: 'view', view: base({ phase: 'paused', mic: false, turn, task: task() }) });
  await it.say(paused(1));
  await it.click('继续通话');
  await it.say(paused(1), { t: 'view', view: base({ phase: 'connecting', turn: 2, task: task() }) }, { t: 'view', view: base({ turn: 2, task: task() }) });
  assert.equal(it.tracks[1].stopped, undefined);
  await it.say(paused(3));
  assert.equal(it.tracks[1].stopped, true);
});

test('ended while the microphone is being opened, at the start or to go on: closed as soon as it is there', async () => {
  const it = await page();
  await it.open({ task: task() });
  await it.say({ t: 'view', view: base({ phase: 'paused', mic: false, task: task() }) });
  let release;
  it.gate = new Promise((resolve) => { release = resolve; });
  await it.click('继续通话');
  await it.click('结束通话');
  release(); await turns();
  assert.equal(it.tracks.length, 2);
  assert.ok(it.tracks.every((track) => track.stopped));
  it.gate = new Promise((resolve) => { release = resolve; });
  await it.start();
  await it.click('结束通话');
  release(); await turns();
  assert.equal(it.tracks.length, 3);
  assert.equal(it.tracks[2].stopped, true);
});

test('the call is near its longest time: how long it still has; and at the end why, without a state that is soon old', async () => {
  const it = await page();
  await it.open({ task: task(), minutesLeft: 4 });
  assert.match(it.bar.text(), /通话最长 60 分钟，大约 4 分钟后自动结束。任务会照常继续/);
  await it.say({ t: 'end', reason: 'limit', view: base({ task: task() }) });
  assert.match(it.bar.text(), /已满 60 分钟.*任务会照常继续/);
  assert.doesNotMatch(it.bar.text(), /主模型正在做/);
  assert.equal(it.tracks[0].stopped, true);
});

test('something still runs in the background: the bar does not say that all is done', async () => {
  const it = await page();
  await it.open({ task: task({ state: 'finished', open: false, more: true, said: '测试在跑' }) });
  assert.match(it.bar.text(), /这一步做完了，还有后台任务在跑.*测试在跑/);
  assert.doesNotMatch(it.bar.text(), /主模型已结束/);
});

test('ended by the user: microphone, sound and connection go at once', async () => {
  const it = await page();
  await it.open();
  await it.say(it.sound);
  await it.click('结束通话');
  assert.equal(it.tracks[0].stopped, true);
  assert.ok(it.contexts.every((context) => context.state === 'closed'));
  assert.equal(it.aborted, true);
  assert.equal(it.acts().at(-1).action, 'end');
  assert.equal(it.bar.text(), '');
});

test('ended by itself: why, and how the task really stands', async () => {
  const it = await page();
  await it.open();
  await it.say({ t: 'end', reason: 'refused', code: 'NO_FUNDS', view: base({ task: task({ state: 'failed', open: false, reason: 'boom' }) }) });
  assert.match(it.bar.text(), /余额不足.*任务失败，没有做完/);
  assert.equal(it.tracks[0].stopped, true);
});

test('refused before it began, a Host that vanishes, a microphone that is pulled out', async () => {
  const busy = await page(); busy.refuse = 'BUSY';
  await busy.start();
  assert.match(busy.bar.text(), /已经有一个通话/);
  const gone = await page();
  await gone.open();
  gone.lines.close(); await turns(); await gone.bar.settle();
  assert.match(gone.bar.text(), /意外中断/);
  assert.equal(gone.tracks[0].stopped, true);
  const pulled = await page();
  await pulled.open();
  pulled.tracks[0].onended(); await turns(); await pulled.bar.settle();
  assert.match(pulled.bar.text(), /麦克风断开/);
});

test('the window losing focus or being hidden changes nothing', async () => {
  const it = await page();
  await it.open();
  it.client.onWindow('blur', {}); it.client.hidden();
  await it.bar.settle();
  assert.equal(it.tracks[0].stopped, undefined);
  assert.equal(it.client.pageListeners().blur, undefined);
  await it.speak(0.001, 100);
  assert.equal(it.sounds().length, 1);
});

/** The section on the plugin page, below the usage. */
const section = async (it) => { const main = it.client.mount('main#modelgo-usage'); await main.settle(); await main.settle(); return { main, card: main.find((node) => node.props.className === 'mgo-voice-card')[0] }; };
const wordsOf = (node) => (Array.isArray(node) ? node.map(wordsOf).join(' ') : node && typeof node === 'object' ? wordsOf(node.children) : String(node ?? ''));

for (const [what, options, words] of [['the overlay', { undeclared: ['shell.overlay'] }], ['the session calls', { session: null }], ['microphone access', { browser: false }], ['a Host with WebSocket', { info: { supported: false } }], ['a secure address', { insecure: true }, /https/]]) {
  test(`without ${what}: no button in the conversation, and the page says what is needed with the switch out of reach`, async () => {
    const it = await page(options);
    assert.equal(it.button.find((node) => node.type === 'button').length, 0);
    const { main, card } = await section(it);
    assert.match(wordsOf(card), words ?? /需要更新的 DSH/);
    assert.equal(main.find((node) => node.props['aria-describedby'] === 'mgo-voice-about')[0].props.disabled, true);
  });
}

test('the switch says what it means; on, there is a start button and the day\'s cost', async () => {
  const off = await section(await page({ enabled: false }));
  assert.match(wordsOf(off.card), /声音会发给 ModelGo 的实时语音模型，按用量计费.*主模型/);
  assert.doesNotMatch(wordsOf(off.card), /开始通话/);
  const it = await page({ info: { today: { usd: 0.0123, uncounted: 2, calls: 3 } } });
  const on = await section(it);
  assert.match(wordsOf(on.card), /建议戴耳机.*开始通话.*约 \$0\.012（3 次通话）.*2 次回答被打断/s);
  const [start] = on.main.find((node, text) => node.type === 'button' && text === '开始通话');
  for (const event of [undefined, { isTrusted: false }]) { start.props.onClick(event); await turns(); }
  assert.deepEqual([it.tracks.length, it.fetches.length], [0, 0], 'a click made by a script starts nothing');
  start.props.onClick({ isTrusted: true });
  await turns();
  assert.equal(it.fetches[0].body.payload.sessionId, 's1');
  on.main.find((node) => node.props['aria-describedby'] === 'mgo-voice-about')[0].props.onChange({ target: { checked: false } });
  await turns();
  assert.deepEqual(it.client.calls.filter((call) => call.method === 'modelgo.setVoice').map((call) => call.payload), [{ enabled: false }]);
  assert.equal(it.tracks[0].stopped, true, 'switched off, the call is over here too');
});

const DOCK = 'conversation.input.dock#@model-go/dsh-modelgo-provider/start-model';
const callButton = (main) => main.find((node, text) => node.type === 'button' && text === '开始通话')[0];
const KEYED = { models: { available: true, stamp: 's', models: [{ id: 'm1', name: 'm1', shown: true }] }, usable: { count: 1 } };

test('a new conversation, with nothing said in it, is one a call can take place in', async () => {
  const it = await page({ header: false });
  const { main } = await section(it);
  assert.equal(callButton(main).props.disabled, true);
  await it.client.mount(DOCK, { sessionId: 's7' }).settle();
  await main.settle();
  assert.equal(callButton(main).props.disabled, false);
  callButton(main).props.onClick({ isTrusted: true });
  await turns();
  assert.equal(it.fetches[0].body.payload.sessionId, 's7');
});

const READY = { ...KEYED, firstChat: { yours: { mine: true, id: 'm1', name: 'm1' } } };
/** A page with no conversation and a default model that works, on its own clock. */
const without = async (more = {}) => {
  const at = { now: 1_800_000_000_000 };
  const timers = [];
  const it = await page({
    header: false, answers: READY, sessionList: { getSnapshot: () => ({ byId: { old: { blank: false }, other: { blank: true }, new: { blank: true } } }), subscribe: () => () => {} }, clock: () => at.now,
    timers: { setTimeout: (run, ms) => { timers.push({ run, at: at.now + ms }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].run = undefined; } }, ...more,
  });
  const drawn = await section(it);
  return Object.assign(it, drawn, {
    press: async (...event) => { callButton(drawn.main).props.onClick(...(event.length ? event : [{ isTrusted: true }])); await turns(); await drawn.main.settle(); },
    draw: async (sessionId) => { const row = it.client.mount(DOCK, { sessionId }); await row.settle(); await turns(); await drawn.main.settle(); return row; },
    later: async (ms) => { at.now += ms; for (const timer of timers.filter((one) => one.run && one.at <= at.now)) { const { run } = timer; timer.run = undefined; run(); } await drawn.main.settle(); },
    asked: () => [it.tracks.length, it.fetches.map(({ body }) => body.payload.sessionId)],
  });
};

test('no conversation yet, but a default model that works: the call opens one the host names, and starts in that one alone, once', async () => {
  const it = await without({ naming: true });
  assert.match(wordsOf(it.card), /会打开一个新会话，在里面通话/);
  assert.equal(callButton(it.main).props.disabled, false);
  await it.press();
  assert.equal(it.started, 1);
  assert.equal(callButton(it.main), undefined, 'the button says it is opening one');
  const waits = it.main.find((node, text) => node.type === 'button' && /正在打开新会话/.test(text))[0];
  assert.equal(waits.props.disabled, true);
  waits.props.onClick({ isTrusted: true });
  assert.equal(it.started, 1, 'a second click opens no second one');
  it.name('new');
  await it.draw('new');
  assert.deepEqual(it.asked(), [1, ['new']]);
  await it.draw('new');
  assert.deepEqual(it.asked(), [1, ['new']], 'once');
});

test('where the host does not say which conversation it opens, no call starts by itself: the click is made there', async () => {
  const it = await without();
  assert.match(wordsOf(it.card), /会打开一个新会话，请在那里再点一次“开始通话”/);
  await it.press();
  await it.press().catch(() => {});
  assert.equal(it.started, 1);
  await it.draw('old');
  const row = await it.draw('other');
  assert.deepEqual(it.asked(), [0, []]);
  assert.match(row.text(), /新会话已经打开/);
  const go = row.find((node, text) => node.type === 'button' && text === '开始通话')[0];
  go.props.onClick({ isTrusted: false });
  await turns();
  assert.deepEqual(it.asked(), [0, []]);
  go.props.onClick({ isTrusted: true });
  await turns();
  await row.settle();
  assert.deepEqual(it.asked(), [1, ['other']]);
  assert.equal(row.text(), '');
  // Over again: what led to that call is not said a second time.
  await it.say({ t: 'hello', callId: 'c1' });
  await it.click('结束通话');
  await turns();
  await it.bar.settle();
  await row.settle();
  assert.equal(row.text(), '');
});

test('a call that waits for its conversation is off with the switch, after twenty seconds, and when the page or the way there is left', async () => {
  const ends = {
    switch: async (it) => { it.main.find((node) => node.props.id === 'mgo-voice-switch')[0].props.onChange({ target: { checked: false } }); await it.main.settle(); it.name('new'); },
    time: async (it) => { it.name('new'); await it.later(20_001); assert.equal(callButton(it.main).props.disabled, false); },
    page: async (it) => { it.main.unmount(); it.name('new'); },
    another: async (it) => { it.name('new'); await it.client.mount(DOCK, { sessionId: 'old' }).settle(); },
    hidden: async (it) => { it.name('new'); it.client.hidden(); },
  };
  for (const [name, end] of Object.entries(ends)) {
    const it = await without({ naming: true });
    await it.press();
    await end(it);
    await it.client.mount(DOCK, { sessionId: 'new' }).settle();
    await turns();
    assert.deepEqual(it.asked(), [0, []], name);
  }
  const off = await without();
  await off.press();
  off.main.find((node) => node.props.id === 'mgo-voice-switch')[0].props.onChange({ target: { checked: false } });
  await off.main.settle();
  assert.equal((await off.draw('new')).text(), '');
});

test('a click made by a script opens no conversation and no microphone', async () => {
  for (const event of [undefined, {}, { isTrusted: false }, { isTrusted: true, nativeEvent: { isTrusted: false } }]) {
    const it = await without({ naming: true });
    await it.press(event);
    assert.equal(it.started, undefined);
    const head = await page();
    head.button.find((node) => node.type === 'button')[0].props.onClick(event);
    await turns();
    assert.equal(head.tracks.length, 0);
  }
});

test('no conversation and no default model that works: the button is off, with why and what to do beside it', async () => {
  const it = await page({ header: false, answers: { ...KEYED, firstChat: { model: { id: 'm1', name: 'm1' } } } });
  const { main, card } = await section(it);
  assert.equal(callButton(main).props.disabled, true);
  assert.match(wordsOf(card), /还没有能用的默认模型。先到“模型管理”选一个模型，点“开始会话”，再回来开始通话/);
});

test('what was read before the switch was moved does not move it back', async () => {
  const it = await page({ enabled: false });
  let arrive;
  it.slow = new Promise((resolve) => { arrive = resolve; });
  const { main } = await section(it);
  const toggle = () => main.find((node) => node.props['aria-describedby'] === 'mgo-voice-about')[0];
  toggle().props.onChange({ target: { checked: true } });
  await main.settle();
  assert.equal(toggle().props.checked, true);
  arrive();
  await turns();
  await main.settle();
  assert.equal(toggle().props.checked, true);
  assert.equal(main.find((node, text) => node.type === 'button' && text === '开始通话').length, 1);
});

test('the steps are in the words of DSH\'s conversation, in four languages, this plugin\'s image tool too; a tool it has no words for keeps its name', async () => {
  const steps = ['modelgo_generate_image', 'cua_run_code', 'web_search', 'my_own_tool', 'bash', 'constructor'].map((tool, i) => ({ step: i + 1, tool }));
  for (const [lang, words] of [['zh', /生成图片[\s\S]*操作电脑[\s\S]*网页搜索/], ['en', /Generate image[\s\S]*Computer use[\s\S]*Search the web/], ['ja', /画像を生成[\s\S]*コンピューターを操作[\s\S]*ウェブ検索/], ['ko', /이미지 생성[\s\S]*컴퓨터 조작[\s\S]*웹 검색/]]) {
    const it = await page({ lang });
    await it.open({ task: task({ steps: steps.slice(0, 4) }) });
    assert.match(it.bar.text(), words, lang);
    assert.match(it.bar.text(), /my_own_tool/);
    assert.doesNotMatch(it.bar.text(), /modelgo_generate_image|cua_run_code|web_search/);
    await it.say({ t: 'view', view: base({ task: task({ steps: steps.slice(3) }) }) });
    assert.match(it.bar.text(), /constructor/);
    assert.doesNotMatch(it.bar.text(), /\bbash\b/);
  }
});

test('the Models tab has one line that leads to the switch, only while voice calls are off and possible', async () => {
  const it = await page({ enabled: false });
  const { main } = await section(it);
  const hint = () => main.find((node) => node.props.className === 'mgo-voice-hint');
  assert.equal(hint().length, 1);
  main.find((node) => node.props.className === 'mgo-voice-to')[0].props.onClick();
  await main.settle();
  assert.equal(main.find((node) => node.props.id === 'mgo-panel-usage')[0].props.hidden, false);
  main.find((node) => node.props['aria-describedby'] === 'mgo-voice-about')[0].props.onChange({ target: { checked: true } });
  await main.settle();
  assert.equal(hint().length, 0);
  assert.equal((await section(await page({ enabled: false, info: { supported: false } }))).main.find((node) => node.props.className === 'mgo-voice-hint').length, 0);
});

test('a DSH whose plugin side has no voice calls: nothing at all', async () => {
  const it = await page({ info: { available: false } });
  assert.equal(it.button.text(), '');
  assert.equal(it.button.find((node) => node.type === 'button').length, 0);
});

test('four languages, each whole: no word of another on the bar', async () => {
  const foreign = { zh: /[ぁ-んァ-ヶ가-힣]/, en: /[ぁ-んァ-ヶ가-힣一-龥]/, ja: /[가-힣]/, ko: /[ぁ-んァ-ヶ一-龥]/ };
  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const it = await page({ lang });
    await it.open({ heard: { text: 'x', final: true }, task: task({ title: 'x', state: 'waiting', stopping: 'stuck' }), said: { text: 'y', doubt: true }, problem: 'NO_FUNDS' });
    const text = it.bar.text();
    assert.doesNotMatch(text, /undefined/);
    assert.doesNotMatch(text, foreign[lang], text);
    assert.match(text, { zh: /等你确认/, en: /Waiting for your click/, ja: /確認待ち/, ko: /확인 대기 중/ }[lang]);
  }
});

test('small things have their own switch in the same card, only where they can be done; during a call there is nothing to start', async () => {
  const quick = (main) => main.find((node) => node.props['aria-labelledby'] === 'mgo-voice-quick-title')[0];
  for (const info of [{}, { quick: { possible: false, enabled: true } }]) assert.equal(quick((await section(await page({ info }))).main), undefined);
  assert.equal(quick((await section(await page({ enabled: false, info: { quick: { possible: true, enabled: true } } }))).main), undefined);
  const it = await page({ info: { quick: { possible: true, enabled: true } } });
  const { main, card } = await section(it);
  assert.match(wordsOf(card), /小事直接做.*不经过主模型/);
  assert.equal(quick(main).props.checked, true);
  await it.open();
  await main.settle();
  assert.equal(main.find((node, text) => node.type === 'button' && text === '开始通话').length, 0);
  quick(main).props.onChange({ target: { checked: false } });
  await turns();
  await main.settle();
  assert.equal(quick(main).props.checked, false);
  assert.deepEqual(it.client.calls.filter((call) => call.method === 'modelgo.setVoice').map((call) => call.payload), [{ quick: false }]);
  assert.notEqual(it.tracks[0].stopped, true, 'the call goes on');
});

test('what was done at once is on the bar as it came out, in four languages', async () => {
  const name = 'Zed';
  const all = [{ kind: 'app', name, ok: true }, { kind: 'site', name, ok: true }, { kind: 'search', name, ok: true }, { kind: 'volume', level: 37, muted: false, ok: true }, { kind: 'volume', level: 37, muted: true, ok: true }, ...['unknown', 'which', 'first', 'address', 'ending', 'slow', 'failed'].map((why) => ({ kind: 'app', name, ok: false, why })), { kind: 'volume', ok: false, why: 'device' }, { kind: 'volume', ok: false, why: 'failed' }, { kind: 'app', name, ok: false, why: 'something new' }];
  const foreign = { zh: /[ぁ-んァ-ヶ가-힣]/, en: /[ぁ-んァ-ヶ가-힣一-龥]/, ja: /[가-힣]/, ko: /[ぁ-んァ-ヶ一-龥]/ };
  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const it = await page({ lang });
    const seen = new Set();
    for (const one of all) {
      if (!seen.size) await it.open({ did: [one] }); else await it.say({ t: 'view', view: base({ did: [one] }) });
      const [line] = it.bar.find((node) => node.props.className === 'mgo-voice-did').map(wordsOf);
      assert.ok(line && !/undefined|=>/.test(line) && !foreign[lang].test(line), `${lang}: ${line}`);
      assert.ok(line.startsWith(one.ok ? '✓' : '!'), line);
      if (one.kind !== 'volume') assert.match(line, /Zed/);
      seen.add(line);
    }
    assert.equal(seen.size, all.length - 1, 'each says something of its own');
  }
});

// ---------------------------------------------------------------- the floating bar
test('stopped on the floating bar, where the Host has no agent: DSH\'s own stop, and nothing else a second time', async () => {
  const it = await page({ acts: { cancelling: async () => ({ ok: true, value: { still: true } }) } });
  await it.open({ task: task() });
  await it.say({ t: 'cancel', id: 'r1' });
  assert.deepEqual(it.cancels, [{ sessionId: 's1' }]);
  assert.deepEqual(it.acts(), [{ callId: 'c1', action: 'cancelling', id: 'r1' }]);
});

test('a stop answered late does not end what the next call in that conversation does', async () => {
  let answer;
  const it = await page({ acts: { stop: () => new Promise((resolve) => { answer = () => resolve({ ok: true, value: { reached: false } }); }) } });
  await it.open({ task: task() });
  it.key('Escape');
  await it.click('结束通话');
  await it.start();
  await it.say({ t: 'hello', callId: 'c2', pass: 'p2' }, { t: 'view', view: base({ id: 'c2', task: task() }) });
  answer(); await turns();
  assert.deepEqual(it.cancels, []);
});

/** A page whose window comes and goes, on a clock the test moves. */
const floating = async (options = {}) => {
  let focused = true;
  let tick;
  let now = 1_800_000_000_000;
  const it = await page({ clock: () => now, windowMore: { hasFocus: () => focused }, timers: { setInterval: (run) => { tick = run; return 1; }, clearInterval: () => { tick = undefined; } }, ...options });
  return Object.assign(it, { fronts: () => it.acts().filter((act) => act.action === 'front').map(({ focused: f, hidden }) => [f, hidden]), focus: (on) => { focused = on; }, tick: async (n = 1) => { for (let i = 0; i < n; i += 1) { now += 1000; tick?.(); await turns(); } }, ticks: () => Boolean(tick), bars: (on) => it.say({ t: 'bar', on }) });
};

test('while the floating bar is there the Host hears whether the window is in front, also when focus is lost without a word', async () => {
  const it = await floating();
  await it.open(); await it.bars(true);
  assert.deepEqual(it.fronts(), [[true, false]]);
  await it.tick(20);
  assert.deepEqual(it.fronts(), [[true, false], [true, false], [true, false]], 'again once it has stayed so, and then no more');
  const times = it.acts().map(({ at }) => at);
  assert.ok(times[1] - times[0] === 1000 && times[2] - times[0] === 5000, 'each with the time it was seen');
  it.focus(false); it.client.onWindow('blur', {}); await turns();
  await it.tick(10);
  assert.deepEqual(it.fronts().slice(3), [[false, false]]);
  it.client.hidden(); await turns();
  assert.deepEqual(it.fronts().at(-1), [false, true]);
  it.focus(true); it.client.visible(); await turns();
  assert.deepEqual(it.fronts().at(-1), [true, false]);
  it.focus(false); await it.tick();
  assert.deepEqual(it.fronts().at(-1), [false, false], 'from inside a frame of the page nobody says so');
  const { length } = it.fronts();
  await it.click('结束通话');
  assert.equal(it.ticks(), false);
  assert.equal(it.client.pageListeners().blur, undefined);
  assert.equal(it.fronts().length, length);
});

test('a word on the window that did not arrive is said again, once per look, until it has', async () => {
  let fails = 0;
  const it = await floating({ acts: { front: async () => { if (fails > 0) { fails -= 1; throw new Error('network'); } return { ok: true, value: {} }; } } });
  await it.open(); await it.bars(true);
  fails = 3;
  it.focus(false); await it.tick();
  assert.deepEqual(it.fronts(), [[true, false], [false, false]]);
  await it.tick();
  assert.equal(it.fronts().length, 3);
  await it.tick(2);
  assert.equal(it.fronts().length, 5);
  await it.tick(5);
  assert.equal(it.fronts().length, 5, 'it has arrived');
});

test('without a floating bar the page watches nothing; when it comes, the window is told anew', async () => {
  const it = await floating({ info: { bar: { possible: true, enabled: false } } });
  const watched = () => [it.fronts().length, it.ticks(), Boolean(it.client.pageListeners().blur?.size ?? it.client.pageListeners().blur)];
  await it.open(); await it.tick(3);
  assert.deepEqual(watched(), [0, false, false]);
  await it.bars(true);
  assert.deepEqual([it.fronts().length, it.ticks()], [1, true]);
  await it.bars(false);
  it.focus(false); it.client.onWindow('blur', {}); it.client.hidden(); await it.tick(3);
  assert.deepEqual(watched(), [1, false, false]);
  it.client.visible(); it.focus(true);
  await it.bars(true);
  assert.deepEqual(it.fronts(), [[true, false], [true, false]], 'the same as before, and said all the same');
  await it.click('结束通话');
  await it.open();
  assert.equal(it.ticks(), false, 'the next call asks for itself');
});

test('the floating bar has its switch in the card, only where there can be one', async () => {
  const bar = (main) => main.find((node) => node.props['aria-labelledby'] === 'mgo-voice-bar-title')[0];
  for (const info of [{}, { bar: { possible: false, enabled: true } }]) assert.equal(bar((await section(await page({ info }))).main), undefined);
  const it = await page({ info: { bar: { possible: true, enabled: true } } });
  const { main, card } = await section(it);
  assert.match(wordsOf(card), /切到别的应用时显示悬浮条/);
  assert.equal(bar(main).props.checked, true);
  bar(main).props.onChange({ target: { checked: false } });
  await turns();
  await main.settle();
  assert.equal(bar(main).props.checked, false);
  assert.deepEqual(it.client.calls.filter((call) => call.method === 'modelgo.setVoice').map((call) => call.payload), [{ bar: false }]);
});
