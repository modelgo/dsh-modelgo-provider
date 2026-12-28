import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { VoiceLink, askWhy, realtimeUrl, refusalCode } from '../lib/voice-link.js';
import { VoiceCall } from '../lib/voice-call.js';
import { VoiceTask } from '../lib/voice-task.js';
import { startRealtime } from '../scripts/mock-realtime.mjs';
import { Clock, startCall } from './support/voice.js';

const KEY = 'test-key';
const wait = async (check, ms = 3000) => { const until = Date.now() + ms; while (!check()) { if (Date.now() > until) throw new Error(`waited in vain: ${check}`); await new Promise((r) => { setTimeout(r, 5); }); } };
const linkTo = (server, options = {}) => {
  const url = realtimeUrl({ baseURL: `${server.url}/v1` });
  const headers = { authorization: `Bearer ${KEY}` };
  return new VoiceLink({ url, headers, session: { instructions: 'x' }, onEvent() {}, onClose() {}, why: () => askWhy(url, headers), secret: KEY, ...options });
};
const withServer = (name, options, run) => test(name, async (t) => { const server = await startRealtime({ key: KEY, ...options }); t.after(() => server.close()); await run(server, t); });

test('the address: the site\'s, over a WebSocket, with the model', () => {
  assert.equal(realtimeUrl({ baseURL: 'https://api.modelgo.ai/v1' }), 'wss://api.modelgo.ai/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime');
});

withServer('connects with the key in the header, sets the session up, and closes', {}, async (server) => {
  const link = await linkTo(server).ready;
  assert.equal(server.last.headers.authorization, `Bearer ${KEY}`);
  assert.equal(server.last.session.instructions, 'x');
  link.close();
  await wait(() => !server.last.open);
  assert.equal(link.send('response.create'), false);
});

const REFUSED = [[401, 'invalid_api_key', 'KEY_REFUSED'], [402, 'insufficient_funds', 'NO_FUNDS'], [402, 'reservation_exceeds_funds', 'NO_FUNDS'], [402, 'budget_exceeded', 'BUDGET'], [403, 'model_protocol_not_offered', 'NO_MODEL'], [404, 'model_not_found', 'NO_MODEL'], [429, 'rate_limited', 'BUSY_LIMIT'], [503, 'x', 'UNREACHABLE']];
for (const [status, code, expected] of REFUSED) {
  withServer(`refused with ${status} ${code}: ${expected}, and the key is not in the message`, {}, async (server) => {
    server.refuse = { status, type: 't', code };
    await assert.rejects(linkTo(server).ready, (error) => error.code === expected && !error.message.includes(KEY));
    assert.equal(refusalCode(status, code) ?? 'UNREACHABLE', expected);
  });
}

/** A socket that only says what a test tells it to. */
class Silent extends EventTarget {
  constructor() { super(); this.readyState = 0; this.closes = 0; Silent.last = this; }
  close() { this.closes += 1; }
  say(...types) { for (const type of types) this.dispatchEvent(new Event(type)); }
}
for (const [node, events] of [['Node 22: `error` and nothing more', ['error']], ['Node 24 and later: `error`, then `close`', ['error', 'close']]]) {
  test(`a refusal as told by ${node}: the reason at once, asked for once, and the socket is closed`, async () => {
    let asked = 0;
    const link = linkTo({ url: 'http://x' }, { Socket: Silent, why: async () => { asked += 1; return 'NO_FUNDS'; } });
    const { last } = Silent;
    last.say(...events);
    await assert.rejects(link.ready, { code: 'NO_FUNDS' });
    // What closing it brings on Node 22.
    last.say('error', 'close');
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.equal(asked, 1);
    assert.equal(last.closes, 1);
    assert.equal(link.closed, true);
  });
}

withServer('refused over a real socket: one attempt, one question for the reason, at once, and nothing stays open', {}, async (server) => {
  server.refuse = { status: 402, type: 't', code: 'insufficient_funds' };
  const started = Date.now();
  await assert.rejects(linkTo(server).ready, { code: 'NO_FUNDS' });
  assert.ok(Date.now() - started < 5_000);
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  assert.deepEqual([server.upgrades, server.asked], [1, 1]);
});

test('nobody there: unreachable', async () => {
  const server = await startRealtime();
  await server.close();
  await assert.rejects(linkTo(server).ready, { code: 'UNREACHABLE' });
});

withServer('a connection that ends by itself says so once', {}, async (server) => {
  let ends = 0;
  await linkTo(server, { onClose: () => { ends += 1; } }).ready;
  server.last.drop();
  await wait(() => ends === 1);
});

withServer('the log has how long a connection lasted, who ended it and the close code, and nothing that was said', { limitMs: 60 }, async (server) => {
  const lines = [];
  const first = await linkTo(server, { log: (line) => lines.push(line) }).ready;
  first.send('conversation.item.create', { item: { type: 'message', content: [{ type: 'input_text', text: 'a secret' }] } });
  await wait(() => lines.length === 1);
  assert.match(lines[0], /^voice: connection over after \d+ s, ended by the other side or the network, no close code$/);
  assert.equal(server.last.cut, true);
  server.limitMs = 0;
  let now = 0;
  const second = await linkTo(server, { log: (line) => lines.push(line), now: () => now }).ready;
  now = 241_000;
  second.close('renewed');
  await wait(() => lines.length === 2);
  assert.match(lines[1], /^voice: connection over after 241 s, closed here \(renewed\), (close code \d+|no close code)$/);
  assert.equal(lines.join().includes(KEY) || lines.join().includes('secret'), false);
});

test('half an hour over real sockets that are cut after five minutes without a word: changed in time, each time, and the old ones are closed', async (t) => {
  const clock = new Clock();
  const server = await startRealtime({ key: KEY, limitMs: 300_000, timers: clock, pace: 0, thinkMs: 0 });
  t.after(() => server.close());
  const lines = [];
  const it = await talk(server, { now: clock.now, timers: clock, idleMs: 300_000, linkOptions: { log: (line) => lines.push(line), now: clock.now, timers: clock } });
  const io = () => new Promise((resolve) => { setTimeout(resolve, 1); });
  for (let s = 0; s < 1_800; s += 1) {
    if (s % 60 === 0) { const { length } = it.of('audio'); void server.connections.findLast((one) => one.open).hear(`第${s}秒`); await wait(() => it.of('audio').length > length); await wait(() => !server.last.active); }
    await clock.pass(1_000);
    await io();
    // Real sockets take real time to open; the clock, a second for each millisecond, waits for them.
    await it.connected();
  }
  await wait(() => server.connections.filter((one) => one.open).length === 1);
  assert.equal(server.connections.some((one) => one.cut), false);
  assert.ok(server.connections.length >= 7 && server.connections.length <= 9, String(server.connections.length));
  assert.equal(lines.length, server.connections.length - 1);
  assert.ok(lines.every((line) => /after 2[4-8]\d s, closed here \(renewed\)/.test(line)), lines.join('\n'));
  it.call.end('user');
  await wait(() => !server.connections.some((one) => one.open));
});

/** The whole Host side against the stand-in server: real sockets, real time. */
async function talk(server, { linkOptions = {}, ...rest } = {}) {
  const out = [];
  const links = [];
  const url = realtimeUrl({ baseURL: server.url });
  const headers = { authorization: `Bearer ${KEY}` };
  const task = new VoiceTask({ sessionId: 's' });
  const call = new VoiceCall({
    id: 'c', task, stopTask() { if (task.turn) task.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } }, call.prefix); }, emit: (message) => {
      out.push(message);
      if (message.t !== 'do') return;
      const user = { content: [], source: { rpcId: message.requestId } };
      for (const [type, data] of [['agent/inbox/spliced', { inserted: [user] }], ['turn/start', { turn: 1 }], ['user/message', user]]) task.event({ type, data }, call.prefix);
    },
    connect: (options) => { const link = new VoiceLink({ url, headers, secret: KEY, why: () => askWhy(url, headers), ...linkOptions, ...options }); links.push(link); return link; },
    ...rest,
  });
  await call.start();
  return { call, task, out, connected: () => Promise.allSettled(links.map(({ ready }) => ready)), of: (t) => out.filter((message) => message.t === t) };
}

withServer('from start to end over real sockets: talk, interrupt, hand over, hear the real result', {}, async (server, t) => {
  server.script = (last) => {
    if (last?.heard === '讲个故事') return { say: '从前有座山，山里有座庙。'.repeat(10), pieces: 60 };
    if (last?.heard?.startsWith('打开')) return { call: 'delegate_task', args: { task: last.heard } };
    if (last?.type === 'function_call_output') return { say: '已经交给主模型。' };
    if (last?.content?.[0]?.text?.includes('任务状态变了')) return { say: '主模型说打开了。', pieces: 1 };
    return { say: '嗯。', pieces: 1 };
  };
  const it = await talk(server);
  t.after(() => it.call.end('user'));
  void server.hear('讲个故事');
  await wait(() => it.of('audio').length > 3);
  it.call.interrupt('i1');
  const heard = it.of('audio').length;
  await wait(() => !server.last.active);
  assert.equal(it.of('audio').length, heard);
  await server.hear('打开浏览器');
  await wait(() => it.task.state === 'running' && it.call.view().said.text === '已经交给主模型。');
  await wait(() => !server.last.active);
  it.task.event({ type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '打开了' }] } } }, it.call.prefix);
  it.task.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }, it.call.prefix);
  await wait(() => it.call.view().said.text === '主模型说打开了。', 5000);
  assert.match(server.last.session.instructions, /主模型的原话[\s\S]*打开了/);
  assert.ok(it.call.view().cost.usd > 0);
  assert.equal(it.call.view().cost.uncounted, 1);
});

withServer('a tool answer whose own event was lost is still acted on', {}, async (server, t) => {
  server.script = (last) => (last?.heard ? { call: 'delegate_task', args: { task: 'x' }, loseDone: true } : { say: '好' });
  const it = await talk(server);
  t.after(() => it.call.end('user'));
  await server.hear('打开浏览器');
  await wait(() => it.of('do').length === 1);
});

// ---------------------------------------------------------------- against what the real server sent
const recorded = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/voice/${name}.json`, import.meta.url), 'utf8')).filter((event) => !event.type.startsWith('session.'));
const replay = async (name, before = () => {}) => {
  const it = startCall();
  await it.call.start();
  for (const { type, bytes, ...body } of recorded(name)) {
    before(it, type, body);
    it.link.event(type, bytes ? { ...body, delta: Buffer.alloc(bytes).toString('base64') } : body);
    await it.clock.pass(10);
  }
  return it;
};

test('recorded: a task given by voice', async () => {
  const it = await replay('delegate');
  assert.equal(it.of('do').length, 1);
  assert.match(it.of('do')[0].text, /高铁/);
  assert.match(it.view.said.text, /任务已经启动/);
  assert.equal(it.view.said.doubt, false);
  assert.ok(it.view.cost.usd > 0);
});

test('recorded: the user talks over an answer, and the next one is heard', async () => {
  const it = await replay('barge-in');
  const cut = it.out.findIndex((message) => message.t === 'cut' && message.upTo === 1);
  assert.ok(cut > 0);
  assert.equal(it.out.slice(cut).some((message) => message.t === 'audio' && message.n === 1), false);
  assert.equal(it.of('audio').at(-1).n, 2);
  assert.equal(it.view.cost.uncounted, 1);
});

test('recorded: the client cancels, and the sound still on its way is dropped', async () => {
  let done = false;
  const it = await replay('client-cancel', (call, type) => { if (!done && type === 'response.audio.delta') { done = true; call.call.interrupt('i'); } });
  assert.equal(it.of('audio').length, 0);
  assert.equal(it.view.cost.uncounted, 1);
});

withServer('the stand-in sends what was recorded, in the recorded order', { pace: 1 }, async (server) => {
  const order = (events) => events.map((event) => event.type).filter((type, i, all) => type !== all[i - 1] && !/transcription|content_part|speech_|committed|item\.created/.test(type));
  const seen = [];
  server.script = (last) => (last?.heard ? { call: 'delegate_task', args: { task: 'x' } } : { say: '好的' });
  const link = await linkTo(server, { onEvent: (event) => seen.push(event) }).ready;
  await server.hear('打开浏览器');
  link.send('conversation.item.create', { item: { type: 'function_call_output', call_id: 'c', output: '{}' } });
  link.send('response.create');
  await wait(() => seen.filter((event) => event.type === 'response.done').length === 2);
  const real = order(recorded('delegate')).filter((type, i, all) => !(type === 'response.audio_transcript.delta' && all.indexOf(type) !== i));
  const ours = order(seen).filter((type, i, all) => !(type === 'response.audio_transcript.delta' && all.indexOf(type) !== i));
  assert.deepEqual(ours, real);
  link.close();
});
