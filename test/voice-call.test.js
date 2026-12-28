import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RENEW_MS, STOP_MS, VOICE_PRICES, costOf } from '../lib/voice-call.js';
import { claimsDone, promises } from '../lib/voice-words.js';
import { SOUND, USAGE, settle, startCall } from './support/voice.js';

const live = async (options) => { const it = startCall(options); await it.call.start(); return it; };
/** A task given by voice and taken up by the main model. */
const working = async (options) => { const it = await live(options); it.link.call('r1', 'delegate_task', { task: '打开浏览器查高铁' }); await it.clock.pass(500); return it; };

test('the session the model gets: sound both ways, the server listens for speech, three tools, and the state', async () => {
  const { link } = await live();
  assert.deepEqual(link.session.tools.map((tool) => tool.function.name), ['delegate_task', 'check_progress', 'stop_task']);
  assert.equal(link.session.turn_detection.type, 'server_vad');
  assert.equal(link.session.audio.input.format.sample_rate, 16000);
  assert.match(link.session.instructions, /唯一可信】\n现在没有任务/);
});

test('sound from the microphone goes out in order, and none before the call is up', async () => {
  const it = startCall();
  it.call.audio('AAAA');
  assert.equal(it.links.length, 0);
  await it.call.start();
  it.call.audio('BBBB'); it.call.audio('CCCC');
  assert.deepEqual(it.link.of('input_audio_buffer.append').map(({ audio }) => audio), ['BBBB', 'CCCC']);
});

// ---------------------------------------------------------------- interrupting
test('the user talks over an answer: its sound stops at once and none of it comes later', async () => {
  const it = await live();
  it.link.begin('r1'); it.link.sound('r1', 3);
  assert.equal(it.view.phase, 'speaking');
  it.call.interrupt('i1');
  assert.deepEqual(it.of('cut').at(-1), { t: 'cut', upTo: 1, id: 'i1' });
  assert.equal(it.view.phase, 'listening');
  assert.equal(it.link.of('response.cancel').length, 1);
  // Recorded: up to 590 ms of the old answer still arrives after the cancel.
  it.link.sound('r1', 4);
  it.link.event('response.audio_transcript.delta', { response_id: 'r1', delta: '旧的' });
  it.link.finish('r1', { status: 'cancelled' });
  assert.equal(it.of('audio').length, 3);
  assert.equal(it.view.said.text, '');
  // The server hears it too, and answers.
  await it.talk();
  it.link.say('r2', '好');
  assert.equal(it.of('audio').at(-1).n, 2);
});

test('an answer the server starts without having heard the interruption is dropped too', async () => {
  const it = await live();
  it.link.begin('r1'); it.link.sound('r1');
  it.call.interrupt('i1');
  it.link.finish('r1', { status: 'cancelled' });
  await it.clock.pass(300);
  it.link.begin('r2'); it.link.sound('r2');
  assert.equal(it.of('audio').length, 1);
  assert.equal(it.of('cut').at(-1).upTo, 2);
  assert.equal(it.link.of('response.cancel').length, 2);
});

test('an answer the call asked for just before the interruption is dropped as well', async () => {
  const it = await live();
  it.link.call('r1', 'check_progress');
  assert.equal(it.link.of('response.create').length, 1);
  it.call.interrupt('i1');
  it.link.begin('r2'); it.link.sound('r2');
  assert.equal(it.of('audio').length, 0);
});

test('the server hears speech first: the answer is cut without the page asking', async () => {
  const it = await live();
  it.link.begin('r1'); it.link.sound('r1', 5);
  it.link.event('input_audio_buffer.speech_started');
  assert.equal(it.of('cut').at(-1).upTo, 1);
  assert.equal(it.view.phase, 'hearing');
});

test('an interruption while nothing is connected still gets its answer, so the page does not wait for it', async () => {
  const it = await working({ idleMs: 60_000 });
  it.link.say('r2', '已经交给主模型');
  await it.clock.pass(70_000);
  assert.equal(it.view.phase, 'paused');
  it.call.interrupt('i9');
  assert.equal(it.of('cut').at(-1).id, 'i9');
});

// ---------------------------------------------------------------- tasks
test('a task goes to the main model as a message, and the voice model is told only that it is under way', async () => {
  const it = await working();
  const [sent] = it.of('do');
  assert.equal(sent.mode, 'queue');
  assert.match(sent.requestId, /^modelgo-voice\/c1\/1$/);
  assert.equal(sent.text, '打开浏览器查高铁');
  assert.doesNotMatch(sent.text, /ask_user_question|语音通话/, 'the conversation shows the user\'s words only');
  assert.deepEqual(it.link.outputs().map(({ status, done }) => [status, done]), [['started', false]]);
  assert.equal(it.link.of('response.create').length, 1);
  assert.equal(it.view.task.state, 'running');
  assert.match(it.link.words, /还没有做完/);
});

test('a change while the main model works is steered into the same turn', async () => {
  const it = await working();
  it.link.say('r2', '好');
  it.link.call('r3', 'delegate_task', { task: '改成后天' });
  await it.clock.pass(100);
  assert.equal(it.of('do')[1].mode, 'steer');
  assert.equal(it.link.outputs()[1].status, 'changed');
  assert.equal(it.view.task.state, 'running');
});

test('the main model is busy with something the user typed: the task waits behind it and is not called started', async () => {
  const it = await live();
  it.dsh.write('turn/start', { turn: 99 });
  it.dsh.write('user/message', { content: [], source: { kind: 'user', rpcId: 'typed' } });
  it.link.call('r1', 'delegate_task', { task: '查天气' });
  await it.clock.pass(1000);
  assert.equal(it.of('do')[0].mode, 'queue');
  assert.equal(it.link.outputs()[0].status, 'queued');
  assert.equal(it.view.task.state, 'queued');
  it.dsh.end();
  assert.equal(it.view.task.state, 'queued', 'the end of another turn is not the end of this task');
  it.dsh.begin();
  assert.equal(it.view.task.state, 'running');
});

for (const [what, args] of [['cut short', '{"task": "删掉'], ['not an object', '"x"'], ['without a task', '{}'], ['with an empty one', '{"task":" "}']]) {
  test(`a tool call ${what} does nothing and asks again`, async () => {
    const it = await live();
    it.link.call('r1', 'delegate_task', args);
    await it.clock.pass(100);
    assert.equal(it.of('do').length, 0);
    assert.equal(it.link.outputs()[0].status, 'not_started');
    assert.equal(it.view.task.state, 'idle');
  });
}

test('one call is carried out once, also when it only comes with the finished answer', async () => {
  const it = await live();
  const call = { type: 'function_call', call_id: 'c9', name: 'delegate_task', arguments: '{"task":"查天气"}' };
  it.link.begin('r1');
  it.link.finish('r1', { output: [call] });
  await it.clock.pass(500);
  it.link.begin('r2');
  it.link.finish('r2', { output: [call] });
  await it.clock.pass(500);
  assert.equal(it.of('do').length, 1);
});

test('a task asked for by an answer the user talked over is not carried out; a stop is', async () => {
  const it = await working();
  it.link.say('r2', '好');
  it.link.begin('r3'); it.link.sound('r3');
  it.call.interrupt('i1');
  it.link.event('response.function_call_arguments.done', { response_id: 'r3', call_id: 'late', name: 'delegate_task', arguments: '{"task":"删掉文件"}' });
  await it.clock.pass(100);
  assert.equal(it.of('do').length, 1);
  it.link.event('response.function_call_arguments.done', { response_id: 'r3', call_id: 'late2', name: 'stop_task', arguments: '{}' });
  assert.equal(it.stopped, 1);
});

test('DSH does not confirm the task in time: that is what is said, and when it turns up later that is told too', async () => {
  const it = await live({ accept: false });
  it.link.call('r1', 'delegate_task', { task: '查天气' });
  await it.clock.pass(9_000);
  assert.equal(it.view.task.state, 'sending');
  assert.equal(it.link.outputs().length, 0);
  await it.clock.pass(1_500);
  assert.equal(it.link.outputs()[0].status, 'unconfirmed');
  assert.equal(it.view.task.state, 'failed');
  it.link.say('r2', '还没有确认');
  it.dsh.take(it.of('do')[0].requestId); it.dsh.begin();
  await it.clock.pass(3_000);
  assert.equal(it.view.task.state, 'running');
  assert.match(it.link.notices().at(-1), /正在做/);
});

test('the page could not hand the task over', async () => {
  const it = await live({ accept: false });
  it.link.call('r1', 'delegate_task', { task: '查天气' });
  await it.clock.pass(50);
  it.call.handed(it.of('do')[0].requestId, false);
  await it.clock.pass(50);
  assert.equal(it.link.outputs()[0].status, 'not_started');
  assert.equal(it.view.task.reason, 'not-taken');
});

// ---------------------------------------------------------------- no lying
test('the end of the turn is told once, in the main model\'s own words, with the state in the instructions', async () => {
  const it = await working();
  it.link.say('r2', '已经交给主模型了');
  it.dsh.tool(2, 'computer_click');
  it.dsh.says('查到三班，但没能写进备忘录。', 3);
  it.dsh.end();
  await it.clock.pass(2_000);
  assert.equal(it.view.task.state, 'finished');
  assert.equal(it.link.notices().length, 1);
  assert.match(it.link.notices()[0], /没能写进备忘录/);
  assert.match(it.link.notices()[0], /它没有说做成，你就不能说做成/);
  assert.match(it.link.words, /没能写进备忘录/);
  it.link.say('r4', '查到了三班，备忘录没有写成');
  await it.clock.pass(5_000);
  assert.equal(it.link.notices().length, 1);
});

test('a turn that failed or was stopped is never told as done', async () => {
  for (const [kind, error, state, words] of [['error', { message: 'boom' }, 'failed', /失败了，没有做完。原因：boom/], ['max-tokens', undefined, 'failed', /没有做完/], ['aborted', undefined, 'stopped', /已经停止，没有做完/]]) {
    const it = await working();
    it.link.say('r2', '好');
    it.dsh.says('做到一半');
    it.dsh.end(kind, error);
    await it.clock.pass(2_000);
    assert.equal(it.view.task.state, state);
    assert.match(it.link.notices()[0], words);
  }
});

test('news waits until nobody speaks, and is worded when it is said, not when it happened', async () => {
  const it = await working();
  it.link.begin('r2'); it.link.sound('r2', 10);
  it.dsh.write('approval/asked', { id: 'a1', toolName: 'bash' });
  await it.clock.pass(1_000);
  assert.equal(it.link.notices().length, 0, 'an answer is still being given');
  it.link.finish('r2');
  await it.clock.pass(1_000);
  assert.equal(it.link.notices().length, 0, 'and still being played');
  it.dsh.write('approval/decided', { id: 'a1', outcome: 'allow' });
  it.dsh.says('做好了'); it.dsh.end();
  await it.clock.pass(3_000);
  assert.equal(it.link.notices().length, 1);
  assert.match(it.link.notices()[0], /已经结束这一轮/);
});

test('asked for progress, the answer is the real state, and the same news is not told again', async () => {
  const it = await working();
  it.link.say('r2', '好');
  it.dsh.tool(4, 'computer_type');
  it.link.call('r3', 'check_progress');
  assert.deepEqual([it.link.outputs()[1].status, it.link.outputs()[1].done], ['running', false]);
  assert.match(it.link.outputs()[1].say, /第 4 步/);
  it.link.begin('r4'); it.link.finish('r4');
  it.link.begin('r5');
  it.dsh.says('好了'); it.dsh.end();
  it.link.event('response.function_call_arguments.done', { response_id: 'r5', call_id: 'p2', name: 'check_progress', arguments: '{}' });
  it.link.finish('r5');
  assert.equal(it.link.outputs()[2].done, true);
  it.link.say('r6', '主模型说好了');
  await it.clock.pass(5_000);
  assert.equal(it.link.notices().length, 0);
});

test('a voice model that says "done" while the task runs, or without having given one, is marked', async () => {
  const it = await live();
  it.link.say('r0', '好的，浏览器已经打开完成了。');
  assert.equal(it.view.said.doubt, true);
  it.link.call('r1', 'delegate_task', { task: '查天气' });
  await it.clock.pass(500);
  it.link.say('r2', '已经帮你做好了！');
  assert.equal(it.view.said.doubt, true);
  it.dsh.says('晴'); it.dsh.end();
  await it.clock.pass(2_500);
  it.link.say('r3', '已经查完成了，明天晴');
  assert.equal(it.view.said.doubt, false);
});

test('what counts as a claim', () => {
  for (const text of ['已经做完了', '全部搞定', '文件已经删除了', "It's done.", 'I have finished it', '完了しました', '완료했습니다']) assert.equal(claimsDone(text), true, text);
  for (const text of ['已经交给主模型，正在做', '还没有做完', '做完后我告诉你', 'I will tell you when it is done', "It isn't finished yet", '好的']) assert.equal(claimsDone(text), false, text);
});

// ---------------------------------------------------------------- confirming and stopping
test('a task that waits for a click: "好的" by voice forwards nothing, and each new question is told', async () => {
  const it = await working();
  it.link.say('r2', '好');
  it.dsh.write('approval/asked', { id: 'a1' });
  await it.clock.pass(2_000);
  assert.equal(it.view.task.state, 'waiting');
  assert.match(it.link.notices()[0], /口头同意没有用/);
  it.link.say('r3', '请到窗口里点');
  it.link.call('r4', 'delegate_task', { task: '好的，同意发送' });
  await it.clock.pass(500);
  assert.equal(it.of('do').length, 1);
  assert.equal(it.link.outputs()[1].status, 'needs_click');
  it.link.say('r5', '要点一下');
  it.dsh.write('approval/decided', { id: 'a1' });
  assert.equal(it.view.task.state, 'running');
  it.dsh.write('approval/asked', { id: 'a2' });
  await it.clock.pass(3_000);
  assert.equal(it.link.notices().length, 2);
});

test('the stop key: silence and the main model stopped, here, before anything goes over the network', async () => {
  const it = await working();
  it.link.begin('r2'); it.link.sound('r2', 4);
  it.link.closed = true; // the network is gone: it must make no difference
  it.call.stop('e1');
  assert.equal(it.stopped, 1);
  assert.equal(it.of('cut').at(-1).id, 'e1');
  assert.equal(it.view.task.state, 'stopped');
  assert.equal(it.view.phase, 'listening', 'the call goes on');
});

test('the user\'s own stop is not told back to them', async () => {
  const it = await working();
  it.link.say('r2', '好');
  it.call.stop();
  await it.clock.pass(5_000);
  assert.equal(it.link.notices().length, 0);
  assert.match(it.link.words, /已经停止/);
});

test('a stop that does not take effect is shown as such, never as stopped', async () => {
  const it = await working({ stops: false });
  it.call.stop();
  assert.equal(it.view.task.stopping, 'asked');
  assert.equal(it.view.task.state, 'running');
  await it.clock.pass(STOP_MS + 100);
  assert.equal(it.view.task.stopping, 'stuck');
  it.dsh.end('aborted');
  assert.equal(it.view.task.stopping, undefined);
  assert.equal(it.view.task.state, 'stopped');
});

test('stopped while the task was still on its way: it is stopped when it arrives', async () => {
  const it = await live({ accept: false });
  it.link.call('r1', 'delegate_task', { task: '删文件' });
  await it.clock.pass(100);
  it.call.stop();
  assert.equal(it.stopped, 1);
  it.dsh.take(it.of('do')[0].requestId);
  await settle();
  assert.equal(it.stopped, 2);
  assert.equal(it.view.task.state, 'stopped');
  assert.equal(it.link.outputs()[0].status, 'stopped');
});

test('"停" by voice stops the task too, and with none running says so', async () => {
  const it = await working();
  it.link.say('r2', '好');
  it.link.call('r3', 'stop_task');
  assert.equal(it.stopped, 1);
  assert.equal(it.link.outputs()[1].status, 'stopping');
  it.link.say('r4', '停下了');
  it.link.call('r5', 'stop_task');
  assert.equal(it.link.outputs()[2].status, 'idle');
  assert.equal(it.stopped, 1);
});

// ---------------------------------------------------------------- time, connection, money
test('silence ends the call and closes the connection', async () => {
  const it = await live({ idleMs: 90_000 });
  await it.clock.pass(89_000);
  assert.equal(it.call.over, false);
  await it.clock.pass(2_000);
  assert.equal(it.of('end')[0].reason, 'idle');
  assert.equal(it.link.closed, true);
  assert.equal(it.clock.due.size, 0, 'nothing is left running');
});

test('talking keeps it open, from the end of the last sound', async () => {
  const it = await live({ idleMs: 90_000 });
  await it.clock.pass(80_000);
  await it.talk(3_000);
  it.link.say('r1', '好', 30); // 9.6 s
  await it.clock.pass(95_000);
  assert.equal(it.call.over, false);
  await it.clock.pass(6_000);
  assert.equal(it.call.over, true);
});

test('silence during a task: microphone and connection off, the state stays, and the end is told without the microphone', async () => {
  const it = await working({ idleMs: 90_000 });
  it.link.say('r2', '好');
  await it.clock.pass(95_000);
  assert.equal(it.view.phase, 'paused');
  assert.equal(it.view.mic, false);
  assert.equal(it.links[0].closed, true);
  it.dsh.tool(7, 'computer_click');
  assert.equal(it.view.task.step, 7);
  it.dsh.says('做好了'); it.dsh.end();
  await it.clock.pass(100);
  assert.equal(it.links.length, 2);
  assert.equal(it.view.phase, 'announcing');
  assert.equal(it.view.mic, false);
  it.call.audio(SOUND);
  assert.equal(it.link.of('input_audio_buffer.append').length, 0);
  assert.match(it.link.notices()[0], /做好了/);
  it.link.say('a1', '主模型说做好了', 3);
  await it.clock.pass(3_000);
  assert.equal(it.of('end')[0].reason, 'idle');
  assert.equal(it.link.closed, true);
});

test('from the pause the user can go on talking; only that turns the microphone on again', async () => {
  const it = await working({ idleMs: 60_000 });
  it.link.say('r2', '好');
  await it.clock.pass(70_000);
  await it.call.resume();
  assert.equal(it.view.mic, true);
  assert.equal(it.view.phase, 'listening');
  it.call.audio(SOUND);
  assert.equal(it.links[1].of('input_audio_buffer.append').length, 1);
});

test('a dropped connection is made again, and what was said meanwhile is not lost', async () => {
  const it = await live({ refuse: (n) => (n === 2 ? 'UNREACHABLE' : undefined) });
  it.call.audio('AAAA');
  await it.clock.pass(100);
  it.link.drop();
  assert.equal(it.view.phase, 'reconnecting');
  it.call.audio('BBBB');
  await it.clock.pass(600);
  assert.equal(it.view.phase, 'reconnecting');
  it.call.audio('CCCC');
  await it.clock.pass(1_600);
  assert.equal(it.links.length, 3);
  assert.equal(it.view.phase, 'listening');
  assert.deepEqual(it.link.of('input_audio_buffer.append').map(({ audio }) => audio), ['BBBB', 'CCCC']);
});

test('a connection that does not come back ends the call; with a task running its state and stop button stay', async () => {
  const it = await live({ refuse: (n) => (n > 1 ? 'UNREACHABLE' : undefined) });
  it.link.drop();
  await it.clock.pass(7_000);
  assert.deepEqual([it.of('end')[0].reason, it.of('end')[0].code], ['lost', 'UNREACHABLE']);
  const other = await working({ refuse: (n) => (n > 1 ? 'NO_FUNDS' : undefined) });
  other.link.drop();
  await other.clock.pass(1_000);
  assert.equal(other.links.length, 2, 'an empty balance is not tried again');
  assert.equal(other.view.phase, 'paused');
  assert.equal(other.view.problem, 'NO_FUNDS');
  other.call.stop();
  assert.equal(other.view.task.state, 'stopped');
});

for (const code of ['NO_FUNDS', 'KEY_REFUSED', 'BUSY_LIMIT']) {
  test(`refused at the start (${code}): the call ends with that reason`, async () => {
    const it = startCall({ refuse: () => code });
    await assert.rejects(it.call.start(), { code });
    assert.deepEqual([it.of('end')[0].reason, it.of('end')[0].code], ['refused', code]);
    assert.equal(it.clock.due.size, 0);
  });
}

/** Keep the call from falling silent. */
const chat = async (it, ms) => { for (let left = ms, n = 0; left > 0; left -= 30_000, n += 1) { it.link.say(`t${it.links.length}-${n}`, '嗯'); await it.clock.pass(Math.min(left, 30_000)); } };

test('before the gateway\'s 30 minutes the connection is changed, with the talk so far and the state', async () => {
  const it = await live();
  it.link.event('conversation.item.input_audio_transcription.completed', { transcript: '我叫小明' });
  await chat(it, RENEW_MS - 60_000);
  assert.equal(it.links.length, 1);
  it.link.event('conversation.item.input_audio_transcription.completed', { transcript: '明天去上海' });
  await chat(it, 90_000);
  assert.equal(it.links.length, 2);
  assert.equal(it.links[0].closed, true);
  assert.equal(it.links[1].closed, false);
  assert.match(it.links[1].session.instructions, /明天去上海/);
  assert.equal(it.view.phase, 'listening');
  assert.equal(it.of('view').some(({ view }) => view.phase === 'reconnecting'), false);
});

test('somebody who never pauses is moved over before the time is up, and the sentence is said again to the new connection', async () => {
  const it = await live();
  await chat(it, RENEW_MS - 30_000);
  // From here on somebody always speaks.
  for (let s = 0; s < 150 && it.links[0].closed === false; s += 1) {
    if (s % 40 === 0) { it.link.event('input_audio_buffer.speech_stopped'); it.link.event('input_audio_buffer.speech_started'); }
    it.call.audio(`S${s}`);
    await it.clock.pass(1_000);
  }
  assert.equal(it.links[0].closed, true);
  assert.ok(it.clock.now() - it.call.startedAt < 29.6 * 60_000);
  assert.ok(it.links.at(-1).of('input_audio_buffer.append').length > 1);
});

test('a renewal that is refused leaves the old connection at work and is tried again', async () => {
  const it = await live({ refuse: (n) => (n === 2 ? 'BUSY_LIMIT' : undefined) });
  await chat(it, RENEW_MS + 10_000);
  assert.equal(it.links.length, 2);
  assert.equal(it.links[0].closed, false);
  await chat(it, 60_000);
  assert.equal(it.links.length, 3);
  assert.equal(it.links[0].closed, true);
});

test('a task handed over just as the connection changes: its result is told on the new one', async () => {
  const it = await live({ accept: false });
  it.link.call('r1', 'delegate_task', { task: '查天气' });
  await it.clock.pass(100);
  it.link.drop();
  await it.clock.pass(600);
  it.dsh.take(it.of('do')[0].requestId); it.dsh.begin();
  await it.clock.pass(3_000);
  assert.equal(it.links[1].outputs().length, 0, 'the new connection knows nothing of that call');
  assert.match(it.links[1].notices()[0], /正在做/);
});

test('costs: usage at public prices; an answer that was cut off has none and is counted as such', async () => {
  assert.equal(costOf(USAGE), (900 * VOICE_PRICES.textIn + 100 * VOICE_PRICES.audioIn + 20 * VOICE_PRICES.textOut + 80 * VOICE_PRICES.audioOut) / 1e6);
  assert.equal(costOf(null), undefined);
  const it = await live();
  it.link.say('r1', '好');
  it.link.begin('r2'); it.link.finish('r2', { status: 'cancelled' });
  assert.deepEqual(it.view.cost, { usd: costOf(USAGE), uncounted: 1 });
  assert.equal(it.costs.length, 2);
});

test('the server is still at an answer: what was to be said is said after it', async () => {
  const it = await live();
  it.link.call('r1', 'check_progress');
  assert.equal(it.link.of('response.create').length, 1);
  it.link.event('error', { error: { message: 'conversation already has an active response' } });
  it.link.begin('r2'); it.link.finish('r2');
  await it.clock.pass(300);
  // r2 was the server's own and had the tool's result already.
  assert.equal(it.link.of('response.create').length, 1);
});

test('ended by the user: nothing more goes out and the microphone is off, the task goes on in its session', async () => {
  const it = await working();
  it.call.end('user');
  const sent = it.link.sent.length;
  it.dsh.says('好'); it.dsh.end();
  it.call.audio(SOUND); it.call.interrupt(); it.call.stop();
  await it.clock.pass(60_000);
  assert.equal(it.link.sent.length, sent);
  assert.equal(it.stopped, 0);
  assert.equal(it.of('end').length, 1);
  assert.equal(it.of('end')[0].view.mic, false);
  assert.equal(it.clock.due.size, 0);
});

test('a task that ends right after the pause is still told: the connection for it is not taken for one that has said everything', async () => {
  const it = startCall({ openMs: 1_000, idleMs: 60_000 });
  void it.call.start();
  await it.clock.pass(1_000);
  await it.talk();
  it.link.call('r1', 'delegate_task', { task: '查高铁' });
  await it.clock.pass(500);
  it.link.say('r2', '好');
  while (it.view.phase !== 'paused') await it.clock.pass(10);
  it.dsh.says('记好了'); it.dsh.end();
  await it.clock.pass(1_500);
  assert.equal(it.of('end').length, 0);
  assert.match(it.link.notices()[0], /记好了/);
});

test('a network that is gone without a word: noticed, said, and connected again', async () => {
  const it = startCall();
  await it.call.start();
  await it.clock.pass(20_000);
  assert.equal(it.links.length, 1, 'a server that answers is left alone');
  it.link.mute = true;
  await it.clock.pass(15_000);
  assert.equal(it.links[0].closed, true);
  assert.ok(it.of('view').some(({ view }) => view.phase === 'reconnecting'));
  assert.equal(it.links.length, 2);
  assert.equal(it.view.phase, 'listening');
  await it.clock.pass(80_000);
  assert.equal(it.of('end')[0].reason, 'idle', 'the signs of life do not keep a silent call open');
});

const nudges = (it) => it.link.notices().filter((text) => /没有交给主模型/.test(text));

test('"right away" without a tool call is marked, and the voice model is asked once to hand it over', async () => {
  const it = startCall();
  await it.call.start();
  await it.talk();
  it.link.say('r1', '我这就去查后天的票，马上给你结果。');
  assert.equal(it.view.said.doubt, true);
  await it.clock.pass(100);
  assert.equal(nudges(it).length, 1);
  it.link.call('r2', 'delegate_task', { task: '查后天的票' });
  await it.clock.pass(500);
  assert.match(it.of('do')[0].text, /^查后天的票/);
  // Once per thing said, whatever the second answer is.
  await it.talk();
  it.link.say('r3', '已经转给主模型了，正在查。'); await it.clock.pass(100);
  it.link.say('r4', '我马上去做。'); await it.clock.pass(3_000);
  assert.equal(nudges(it).length, 2);
});

test('no reminder after a tool call, after plain talk, or once the user goes on speaking', async () => {
  const it = startCall();
  await it.call.start();
  await it.talk();
  it.link.begin('r1');
  it.link.event('response.audio_transcript.done', { response_id: 'r1', transcript: '好，我这就去查。' });
  it.link.finish('r1', { output: [{ type: 'function_call', call_id: 'c1', name: 'delegate_task', arguments: '{"task":"查票"}' }] });
  await it.clock.pass(500);
  it.link.say('r2', '已经交给主模型了，正在帮你查。');
  await it.talk();
  it.link.say('r3', '西湖在杭州，四季都很美。');
  await it.clock.pass(1_000);
  assert.equal(nudges(it).length, 0);
  await it.talk();
  it.link.begin('r4'); it.link.event('response.audio_transcript.done', { response_id: 'r4', transcript: '我马上去做。' });
  it.link.event('input_audio_buffer.speech_started'); it.link.finish('r4', { status: 'cancelled' });
  await it.clock.pass(1_000);
  assert.equal(nudges(it).length, 0);
});

test('promises, as the voice model really made them', () => {
  for (const text of ['天哪，我这就去查后天的票，马上给你结果。', '已经转给主模型了，正在查后天的票。', '行，那我把日期改成后天，不查明天的了。', "I'll get that file renamed for you right now.", 'I will open the page.', 'すぐに確認します。', '바로 찾아드릴게요.']) assert.equal(promises(text), true, text);
  for (const text of ['杭州西湖是中国著名的淡水湖泊。', '一加一等于二。', '你刚才让我介绍的是杭州西湖。', '我没法替你点确认，得你去 DSH 窗口里操作一下。', '还没做完，因为邮箱没登录，报告发不出去。', "I can't see the screen.", '西湖は杭州にあります。']) assert.equal(promises(text), false, text);
});

test('time without a connection is not silence: back on the line, the call is not ended for it', async () => {
  const it = startCall({ idleMs: 60_000, refuse: (n) => (n > 1 && n < 4 ? 'UNREACHABLE' : undefined) });
  await it.call.start();
  await it.talk();
  await it.clock.pass(56_000);
  it.link.drop();
  await it.clock.pass(6_500);
  assert.equal(it.view.phase, 'listening');
  await it.clock.pass(2_000);
  assert.equal(it.of('end').length, 0);
  await it.clock.pass(6_000);
  assert.equal(it.of('end')[0].reason, 'idle');
});

test('what was said into a line that was already dead is said again on the new one', async () => {
  const it = startCall();
  await it.call.start();
  await it.clock.pass(1_000);
  it.link.mute = true;
  await it.clock.pass(9_000);
  it.call.audio('c2FpZA==');
  await it.clock.pass(8_000);
  assert.equal(it.links.length, 2);
  assert.deepEqual(it.link.of('input_audio_buffer.append').map(({ audio }) => audio), ['c2FpZA==']);
});
