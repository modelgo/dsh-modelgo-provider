import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startPlugin } from './support/host.js';
import { LINES_KEPT, Voice, VoiceSpend, stopVoice } from '../lib/voice.js';
import { VoiceTask } from '../lib/voice-task.js';
import { startRealtime } from '../scripts/mock-realtime.mjs';

const KEY = 'mgk_voicehosttest';
const wait = async (check, ms = 4000) => { const until = Date.now() + ms; while (!check()) { if (Date.now() > until) throw new Error(`waited in vain: ${check}`); await new Promise((r) => { setTimeout(r, 5); }); } };
const envelope = (name, payload) => new Request(`http://dsh/api/modelgo.${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId: 'r', method: `modelgo.${name}`, payload }) });

async function begin(t, { voice = { enabled: true }, key = KEY, agents, services = {}, ...rest } = {}) {
  process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-voice-'));
  const server = await startRealtime({ key: KEY });
  const cancelled = [];
  const agent = { id: 's1', inbox: { nextTurn: [], nextStep: [] }, cancel: (cause) => cancelled.push(cause) };
  const plugin = startPlugin({ key, config: { sites: { modelgo: { baseURL: server.url } }, ...(voice ? { voice } : {}), pricing: { enabled: false } }, extra: { agents: agents ?? { get: (id) => (id === 's1' ? agent : undefined), list: () => [] }, ...services }, ...rest });
  t.after(async () => { await plugin.dispose(); await server.close(); });
  /** Open a call the way the page does, and read its lines as they come. */
  const open = async (payload = { sessionId: 's1', lang: 'zh', mic: true }) => {
    const response = await plugin.routes.get('/api/modelgo.voice').fetch(envelope('voice', payload));
    if (!/ndjson/.test(response.headers.get('content-type'))) return { refused: (await response.json()).result?.error?.code };
    const lines = [];
    const reader = response.body.getReader();
    const it = { lines, ended: false, reader, of: (type) => lines.filter((line) => line.t === type), get view() { return it.of('view').at(-1)?.view ?? it.of('end').at(-1)?.view; } };
    void (async () => {
      const decoder = new TextDecoder();
      for (let rest2 = ''; ;) {
        const { value, done } = await reader.read();
        if (done) { it.ended = true; return; }
        const parts = (rest2 + decoder.decode(value, { stream: true })).split('\n');
        rest2 = parts.pop();
        for (const part of parts) lines.push(JSON.parse(part));
      }
    })();
    await wait(() => it.of('hello').length);
    it.callId = it.of('hello')[0].callId;
    it.act = (action, more) => plugin.call('voiceAct', { callId: it.callId, action, ...more });
    return it;
  };
  return { plugin, server, cancelled, open, agent };
}

test('off by default: no call can be opened, and nothing connects', async (t) => {
  const { plugin, server, open } = await begin(t, { voice: null });
  assert.equal((await plugin.call('voiceInfo')).value.enabled, false);
  assert.equal((await open()).refused, 'modelgo/OFF');
  assert.equal(server.connections.length, 0);
});

test('turning it on and off is one setting, and off ends the call that is open', async (t) => {
  const { plugin, server, open } = await begin(t);
  await plugin.call('setVoice', { enabled: true });
  assert.deepEqual(plugin.writes.at(-1).ops, [{ op: 'set', path: ['voice', 'enabled'], value: true }]);
  const call = await open();
  await wait(() => call.view?.phase === 'listening');
  await plugin.call('setVoice', { enabled: false });
  await wait(() => call.ended && !server.last.open);
  assert.equal(call.of('end')[0].reason, 'off');
  const file = path.join(process.env.DSH_HOME, 'plugin-data', 'dsh-modelgo-provider', 'voice-connections.log');
  await wait(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').endsWith('\n'));
  assert.match(fs.readFileSync(file, 'utf8'), /^\d{4}-\S+Z voice: connection over after \d+ s, closed here \(call\), (close code \d+|no close code)\n$/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('a call: sound up, sound down, the state in DSH\'s words, and the day\'s cost', async (t) => {
  const { plugin, server, open, cancelled } = await begin(t);
  server.script = (last) => (last?.heard ? { call: 'delegate_task', args: { task: last.heard } } : { say: '已经交给主模型。' });
  const call = await open();
  await wait(() => call.view?.phase === 'listening');
  assert.equal(server.connections.length, 1);
  assert.equal(server.last.headers.authorization, `Bearer ${KEY}`);
  assert.equal((await plugin.call('voiceSound', { callId: call.callId, data: 'AAAA' })).ok, true);
  await wait(() => server.last.received.some((event) => event.type === 'input_audio_buffer.append'));
  await server.hear('打开浏览器');
  await wait(() => call.of('do').length === 1);
  const { requestId } = call.of('do')[0];
  const message = { content: [], source: { kind: 'user', rpcId: requestId } };
  const write = (type, data, id = 's1') => plugin.fire('session/event', { id }, { type, data });
  write('agent/inbox/spliced', { inserted: [message] }, 'other');
  assert.equal(call.view.task.state, 'sending', 'another session\'s log says nothing about this one');
  write('agent/inbox/spliced', { inserted: [message] }); write('turn/start', { turn: 1 }); write('user/message', message);
  await wait(() => call.view.task.state === 'running');
  // DSH asks the user something: seen on its way, answered by DSH as ever.
  let answer;
  let answered;
  plugin.fire('user-questions/request', { agent: { id: 's1' }, questions: [] }, () => new Promise((resolve) => { answered = resolve; answer = true; }));
  assert.equal(answer, true);
  await wait(() => call.view.task.state === 'waiting');
  answered({});
  await wait(() => call.view.task.state === 'running');
  assert.deepEqual((await call.act('stop', { id: 'e' })).value, { reached: true });
  assert.deepEqual(cancelled, [{ kind: 'user' }]);
  await wait(() => call.of('audio').length || call.of('cut').some((cut) => cut.id === 'e'));
  await call.act('end');
  await wait(() => call.ended);
  assert.equal(call.of('end')[0].reason, 'user');
  const { today, call: open2 } = (await plugin.call('voiceInfo')).value;
  assert.equal(open2, undefined);
  assert.equal(today.calls, 1);
  assert.ok(today.usd > 0);
  assert.equal(JSON.stringify(call.lines).includes(KEY), false);
  const kept = fs.readFileSync(path.join(process.env.DSH_HOME, 'plugin-data', 'dsh-modelgo-provider', 'voice-spend.json'), 'utf8');
  assert.equal(/浏览器|s1|mgk_/.test(kept), false, 'amounts only');
});

test('one call at a time; the page leaving ends it', async (t) => {
  const { server, open } = await begin(t);
  const call = await open();
  await wait(() => call.view?.phase === 'listening');
  assert.equal((await open()).refused, 'modelgo/BUSY');
  await call.reader.cancel();
  await wait(() => !server.last.open);
  const again = await open();
  assert.ok(again.callId);
});

for (const [what, options, status, code] of [
  ['no money', {}, { status: 402, code: 'insufficient_funds' }, 'NO_FUNDS'],
  ['no key', { key: '' }, undefined, 'MISSING_CREDENTIAL'],
]) {
  test(`${what}: the call ends with that reason and nothing is counted`, async (t) => {
    const { plugin, server, open } = await begin(t, options);
    server.refuse = status;
    const call = await open();
    await wait(() => call.ended);
    assert.deepEqual([call.of('end')[0].reason, call.of('end')[0].code], ['refused', code]);
    assert.equal((await plugin.call('voiceInfo')).value.today.calls, 0);
  });
}

test('unloaded during a call: the connection closes', async (t) => {
  const { plugin, server, open } = await begin(t);
  const call = await open();
  await wait(() => call.view?.phase === 'listening');
  await plugin.dispose();
  await wait(() => call.ended && !server.last.open);
});

test('what is not a call of the page, or is about a call that is over, is refused', async (t) => {
  const { plugin, open } = await begin(t);
  const route = plugin.routes.get('/api/modelgo.voice');
  assert.equal((await route.fetch(new Request('http://dsh/api/modelgo.voice', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }))).status, 415);
  assert.equal((await open({})).refused, 'modelgo/BAD_REQUEST');
  assert.equal((await plugin.call('voiceSound', { callId: 'x', data: 'AAAA' })).error.code, 'modelgo/NO_CALL');
  const call = await open();
  assert.equal((await plugin.call('voiceSound', { callId: call.callId, data: '<script>' })).error.code, 'modelgo/BAD_REQUEST');
  assert.equal((await call.act('dance')).error.code, 'modelgo/BAD_REQUEST');
});

test('a DSH without the agents service: the rest works, and a stop says that it reached nobody', async (t) => {
  const { plugin, open } = await begin(t, { agents: { list: () => [] } });
  const call = await open();
  await wait(() => call.view?.phase === 'listening');
  assert.deepEqual((await call.act('stop')).value, { reached: false });
  assert.equal(plugin.warnings.length, 0);
});

test('the day\'s cost adds up over calls and files, and starts at nothing the next day', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-spend-')), 'x', 'spend.json');
  let time = new Date(2026, 11, 28, 23, 0).getTime();
  const spend = new VoiceSpend({ file, now: () => time });
  spend.add({ usd: 0.5, calls: 1 }); spend.flush(); spend.add({ usd: 0.25, uncounted: 1 });
  assert.deepEqual(spend.today(), { usd: 0.75, uncounted: 1, calls: 1 });
  spend.flush();
  assert.deepEqual(new VoiceSpend({ file, now: () => time }).today(), { usd: 0.75, uncounted: 1, calls: 1 });
  time += 2 * 3600_000;
  assert.deepEqual(spend.today(), { usd: 0, uncounted: 0, calls: 0 });
});

test('the file of ended connections stays small, and a disk that refuses it stops nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-lines-'));
  const linesFile = path.join(dir, 'x', 'voice-connections.log');
  const said = [];
  const voice = new Voice({ file: path.join(dir, 'spend.json'), linesFile, log: (line) => said.push(line) });
  for (let n = 0; n < LINES_KEPT * 3; n += 1) voice.note(`line ${n}`);
  const lines = fs.readFileSync(linesFile, 'utf8').trimEnd().split('\n');
  assert.ok(lines.length <= LINES_KEPT * 2);
  assert.match(lines.at(-1), new RegExp(`line ${LINES_KEPT * 3 - 1}$`));
  voice.host.linesFile = dir;
  voice.note('x');
  assert.match(said[0], /not noted/);
});

/** DSH's agent as far as a stop goes: a queue that is written down before it shows, as DSH does it. */
function agentWith(task) {
  const it = { cancelled: 0, agent: undefined };
  const inbox = { nextTurn: [], nextStep: [], remove(id) { const at = inbox.nextTurn.findIndex((message) => message.id === id); if (at < 0) return false; inbox.nextTurn.splice(at, 1); task.event({ type: 'agent/inbox/spliced', data: { inserted: [], removedCount: 1, outcome: 'canceled' } }, 'modelgo-voice/c1/'); return true; } };
  it.agent = { inbox, cancel: (cause, { keepInbox = false } = {}) => { it.cancelled += 1; if (!keepInbox) inbox.nextTurn.length = 0; } };
  it.queue = (rpcId) => { const message = { id: `m-${rpcId}`, source: { kind: 'user', rpcId }, content: [] }; task.event({ type: 'agent/inbox/spliced', data: { inserted: [message] } }, 'modelgo-voice/c1/'); inbox.nextTurn.push(message); return message; };
  it.typed = () => { task.event({ type: 'turn/start', data: { turn: 1 } }, 'modelgo-voice/c1/'); task.event({ type: 'user/message', data: { source: { kind: 'user', rpcId: 'web-1' } } }, 'modelgo-voice/c1/'); };
  return it;
}
const settled = async () => { for (let i = 0; i < 5; i += 1) await null; };

test('stop while the voice task waits behind a typed one: only the voice task goes', async () => {
  const task = new VoiceTask({ sessionId: 's1', pending: () => it.agent.inbox.nextTurn.map(({ source }) => source.rpcId) });
  const it = agentWith(task);
  it.typed();
  void task.send('modelgo-voice/c1/1', 'x');
  it.queue('modelgo-voice/c1/1');
  it.queue('web-2');
  assert.equal(task.state, 'queued');
  stopVoice(it.agent, task, 'modelgo-voice/c1/');
  await settled();
  assert.equal(it.cancelled, 0);
  assert.deepEqual(it.agent.inbox.nextTurn.map(({ source }) => source.rpcId), ['web-2']);
  assert.equal(task.state, 'stopped');
});

test('stop while it is on its way: taken out when it arrives; while it runs or is just beginning: DSH stops', async () => {
  const pending = () => it.agent.inbox.nextTurn.map(({ source }) => source.rpcId);
  let task = new VoiceTask({ sessionId: 's1', pending: () => pending(), onRevoked: () => stopVoice(it.agent, task, 'modelgo-voice/c1/') });
  let it = agentWith(task);
  it.typed();
  void task.send('modelgo-voice/c1/1', 'x');
  task.revoke(); stopVoice(it.agent, task, 'modelgo-voice/c1/');
  it.queue('modelgo-voice/c1/1');
  await settled();
  assert.deepEqual([it.cancelled, it.agent.inbox.nextTurn.length, task.state], [0, 0, 'stopped']);

  task = new VoiceTask({ sessionId: 's1', pending: () => pending() });
  it = agentWith(task);
  void task.send('modelgo-voice/c1/1', 'x');
  const message = it.queue('modelgo-voice/c1/1');
  it.agent.inbox.nextTurn.length = 0;
  task.event({ type: 'turn/start', data: { turn: 1 } }, 'modelgo-voice/c1/');
  stopVoice(it.agent, task, 'modelgo-voice/c1/');
  await settled();
  assert.equal(it.cancelled, 1, 'taken out of the queue, not yet in the turn');
  task.event({ type: 'user/message', data: message }, 'modelgo-voice/c1/');
  stopVoice(it.agent, task, 'modelgo-voice/c1/');
  assert.equal(it.cancelled, 2);
  stopVoice(undefined, task, 'modelgo-voice/c1/');
});

test('stop while the voice task runs: what the user typed stays in the queue, what was said does not', async () => {
  const task = new VoiceTask({ sessionId: 's1', pending: () => it.agent.inbox.nextTurn.map(({ source }) => source.rpcId) });
  const it = agentWith(task);
  const log = (type, data) => task.event({ type, data }, 'modelgo-voice/c1/');
  void task.send('modelgo-voice/c1/1', 'x');
  log('turn/start', { turn: 1 });
  log('user/message', { source: { kind: 'user', rpcId: 'modelgo-voice/c1/1' } });
  it.queue('web-1'); it.queue('modelgo-voice/c1/2'); it.queue('web-2');
  assert.equal(task.state, 'running');
  task.revoke(); stopVoice(it.agent, task, 'modelgo-voice/c1/');
  await settled();
  log('turn/end', { turn: 1, reason: { kind: 'aborted' } });
  assert.equal(it.cancelled, 1);
  assert.deepEqual(it.agent.inbox.nextTurn.map(({ source }) => source.rpcId), ['web-1', 'web-2']);
  assert.equal(task.state, 'stopped');
});

test('stopped between two steps or before the first: what DSH puts back into its queue is taken out again', async () => {
  for (const running of [false, true]) {
    const task = new VoiceTask({ sessionId: 's1', pending: () => it.agent.inbox.nextTurn.map(({ source }) => source.rpcId), onRevoked: () => stopVoice(it.agent, task, 'modelgo-voice/c1/') });
    const it = agentWith(task);
    const log = (type, data) => task.event({ type, data }, 'modelgo-voice/c1/');
    log('turn/start', { turn: 1 });
    if (running) { void task.send('modelgo-voice/c1/1', 'x'); log('user/message', { source: { kind: 'user', rpcId: 'modelgo-voice/c1/1' } }); }
    void task.send('modelgo-voice/c1/2', 'y');
    it.queue('modelgo-voice/c1/2');
    // Claimed for a step that does not open any more.
    it.agent.inbox.nextTurn.length = 0;
    it.queue('web-1');
    task.revoke(); stopVoice(it.agent, task, 'modelgo-voice/c1/');
    await settled();
    assert.ok(it.cancelled);
    it.queue('modelgo-voice/c1/2');
    log('turn/end', { turn: 1, reason: { kind: 'aborted' } });
    const before = it.cancelled;
    await settled();
    assert.deepEqual(it.agent.inbox.nextTurn.map(({ source }) => source.rpcId), ['web-1']);
    assert.deepEqual([task.state, it.cancelled], ['stopped', before], 'and nothing typed is stopped');
  }
});

test('a DSH that cannot take one message out of its queue: everything stops, so that no voice task begins later', () => {
  const task = new VoiceTask({ sessionId: 's1' });
  const calls = [];
  stopVoice({ cancel: (...args) => calls.push(args), inbox: { nextTurn: [], nextStep: [] } }, task, 'modelgo-voice/c1/');
  assert.deepEqual(calls, [[{ kind: 'user' }]]);
});

test('what still runs by itself: commands and agents of this conversation, begun since the task', async (t) => {
  const kid = { session: { id: 'kid', header: { origin: 'subagent', parentSession: 's1' } }, status: 'running' };
  const jobs = [{ owner: 's1', status: 'running', startedAt: 1 }, { owner: undefined, status: 'running', startedAt: Infinity }];
  const main = { id: 's1', session: { id: 's1', header: {} }, status: 'idle', inbox: { nextTurn: [], nextStep: [], remove() {} }, cancel() {} };
  const { plugin, server, open } = await begin(t, { agents: { get: () => main, list: () => [main, kid, { session: { id: 'other', header: {} }, status: 'running' }] }, services: { jobs: { list: () => jobs } } });
  server.script = (last) => (last?.heard ? { call: 'delegate_task', args: { task: last.heard } } : { say: '好。' });
  const call = await open();
  await wait(() => call.view?.phase === 'listening');
  await server.hear('跑测试');
  await wait(() => call.of('do').length === 1);
  const message = { content: [], source: { kind: 'user', rpcId: call.of('do')[0].requestId } };
  const write = (type, data) => plugin.fire('session/event', { id: 's1' }, { type, data });
  const turn = () => { write('turn/start', { turn: 1 }); write('user/message', message); write('turn/end', { reason: { kind: 'completed' } }); };
  write('agent/inbox/spliced', { inserted: [message] });
  turn();
  await wait(() => call.view.task.state === 'finished');
  assert.equal(call.view.task.more, true, 'the subagent');
  kid.status = 'idle';
  turn();
  await wait(() => call.view.task.state === 'finished' && !call.view.task.more);
  jobs.push({ owner: 's1', status: 'running', startedAt: Date.now() + 1000 });
  turn();
  await wait(() => call.view.task.more === true);
});

// ---------------------------------------------------------------- small things at once
/** Everything DSH says when its window can only be on this Mac, and programs that only write down what they are told. */
function sameMac({ peers = '/Applications/Safari.app/Contents/MacOS/Safari', host = '127.0.0.1', remote = false } = {}) {
  const ran = [];
  const run = async (program, args) => {
    ran.push([program, ...args]);
    if (program.endsWith('lsof')) return { code: 0, stdout: 'p1\nn127.0.0.1:5140->127.0.0.1:6001\np20\nn127.0.0.1:6001->127.0.0.1:5140' };
    if (program.endsWith('ps')) return { code: 0, stdout: `20 ${peers}` };
    if (args[1] === 'JavaScript') return { code: 0, stdout: JSON.stringify([{ path: '/System/Applications/Notes.app', id: 'com.apple.Notes', names: ['Notes', '备忘录'] }]) };
    return { code: program.endsWith('xattr') ? 1 : 0, stdout: '' };
  };
  const config = { enabled: true, idleSeconds: 90, quick: true };
  const sessions = [];
  const voice = new Voice({ config: () => config, platform: 'darwin', env: {}, run, here: () => ({ server: { host, port: 5140 }, remote }), begin: () => () => {}, agent: () => undefined, site: () => ({}), requireKey: async () => { throw Object.assign(new Error('no key here'), { code: 'MISSING_CREDENTIAL' }); }, headers: () => ({}), log: () => {}, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-voice-')), 'x.json') });
  const { connect } = voice;
  voice.connect = (site, options) => { sessions.push(options.session); return connect.call(voice, site, options); };
  const from = (headers = {}) => new Request('http://dsh.internal/api/modelgo.voice', { headers: { host: '127.0.0.1:5140', ...headers } });
  const tools = async (request = from()) => { sessions.length = 0; voice.open({ sessionId: 's1', lang: 'zh', mic: true }, undefined, request); await wait(() => sessions.length && !voice.call); return sessions[0].tools.map((tool) => tool.function.name); };
  return { voice, config, ran, tools, from };
}

test('small things are offered only when DSH, its window and nothing else are on this Mac, and the user left them on', async () => {
  const here = sameMac();
  assert.deepEqual(here.voice.info().quick, { possible: true, enabled: true });
  assert.ok((await here.tools()).includes('open_app'));
  assert.equal((await here.tools(here.from({ host: 'dsh.example.com' }))).length, 3, 'asked for by another name');
  assert.equal((await here.tools(here.from({ 'x-forwarded-for': '1.2.3.4' }))).length, 3);
  here.config.quick = false;
  here.ran.length = 0;
  assert.equal((await here.tools()).length, 3);
  assert.equal(here.ran.length, 0, 'off: nothing is even looked at');
  assert.equal((await sameMac({ peers: '/usr/bin/ssh' }).tools()).length, 3);
  for (const other of [sameMac({ host: '0.0.0.0' }), sameMac({ remote: true }), sameMac({ remote: null }), sameMac({ host: null })]) { assert.equal(other.voice.info().quick.possible, false); assert.equal((await other.tools()).length, 3); assert.equal(other.ran.length, 0); }
});

test('another computer came in after the call began: the next small thing is left to the main model', async () => {
  let peers = '/Applications/Safari.app/Contents/MacOS/Safari';
  const here = sameMac();
  const { run } = here.voice.actions;
  here.voice.actions.run = (program, args) => (program.endsWith('ps') ? Promise.resolve({ code: 0, stdout: `20 ${peers}` }) : run(program, args));
  const quick = await here.voice.quickFor(here.from({ host: 'localhost:5140' }));
  assert.equal((await quick('open_app', { name: '备忘录' }, ['打开备忘录'])).output.done, true);
  peers = '/usr/bin/ssh';
  assert.equal(await quick('open_app', { name: '备忘录' }, ['打开备忘录']), undefined);
  assert.equal(here.ran.filter(([program]) => program.endsWith('/open')).length, 1);
});

test('no longer wanted by the time it is known who is connected: nothing is started', async () => {
  const here = sameMac();
  const quick = await here.voice.quickFor(here.from());
  await quick('open_app', { name: '备忘录' }, ['打开备忘录']);
  here.ran.length = 0;
  let wanted = true;
  const going = quick('open_app', { name: '备忘录' }, ['打开备忘录'], () => wanted);
  wanted = false;
  assert.equal((await going).gone, true);
  assert.deepEqual(here.ran.map(([program]) => program.split('/').at(-1)), ['lsof', 'ps']);
});

test('where it cannot be told, as without DSH\'s web server, nothing changes and nothing fails', async (t) => {
  const { plugin, server, open } = await begin(t);
  assert.equal((await plugin.call('voiceInfo')).value.quick.possible, false);
  const call = await open();
  await wait(() => call.view?.phase === 'listening');
  const update = server.last.received.find((event) => event.type === 'session.update');
  assert.equal(update.session.tools.length, 3);
});

test('small things have a switch of their own, which ends no call', async (t) => {
  const { plugin, open } = await begin(t);
  const call = await open();
  await wait(() => call.view?.phase === 'listening');
  assert.equal((await plugin.call('setVoice', { quick: false })).ok, true);
  assert.deepEqual(plugin.writes.at(-1).ops, [{ op: 'set', path: ['voice', 'quick'], value: false }]);
  assert.equal(call.ended, false);
  assert.equal((await plugin.call('setVoice', { quick: 'yes' })).ok, false);
});

test('what a program calls is shown as the step, in place of the program (DSH\'s Agent mode)', () => {
  const task = new VoiceTask({ sessionId: 's1' });
  const prefix = 'modelgo-voice/c1/';
  const at = (type, data) => task.event({ type, data }, prefix);
  const calls = (name) => at('tool/ptc-dispatch-start', { name, arguments: { command: 'secret' } });
  const steps = () => task.view().steps.map(({ step, tool }) => `${step} ${tool}`);
  at('turn/start', { turn: 1 });
  calls('bash');
  assert.deepEqual(steps(), [], 'nothing of a turn that is not ours');
  at('user/message', { source: { kind: 'user', rpcId: `${prefix}1` } });
  at('tool/call', { step: 1, name: 'run_code' });
  assert.deepEqual(steps(), ['1 run_code']);
  for (const name of ['read', 'read', 'bash']) calls(name);
  assert.deepEqual(steps(), ['1 read', '1 bash']);
  assert.equal(task.view().tool, 'bash');
  at('tool/call', { step: 2, name: 'cua_run_code' });
  calls('cua');
  assert.deepEqual(steps(), ['1 read', '1 bash', '2 cua_run_code'], 'the desktop program stays as it is');
  assert.doesNotMatch(JSON.stringify(task.view()), /secret/);
});
