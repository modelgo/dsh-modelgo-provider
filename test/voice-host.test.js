import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startPlugin } from './support/host.js';
import { LINES_KEPT, Voice, VoiceSpend } from '../lib/voice.js';
import { startRealtime } from '../scripts/mock-realtime.mjs';

const KEY = 'mgk_voicehosttest';
const wait = async (check, ms = 4000) => { const until = Date.now() + ms; while (!check()) { if (Date.now() > until) throw new Error(`waited in vain: ${check}`); await new Promise((r) => { setTimeout(r, 5); }); } };
const envelope = (name, payload) => new Request(`http://dsh/api/modelgo.${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId: 'r', method: `modelgo.${name}`, payload }) });

async function begin(t, { voice = { enabled: true }, key = KEY, agents, ...rest } = {}) {
  process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-voice-'));
  const server = await startRealtime({ key: KEY });
  const cancelled = [];
  const agent = { id: 's1', inbox: { nextTurn: [], nextStep: [] }, cancel: (cause) => cancelled.push(cause) };
  const plugin = startPlugin({ key, config: { sites: { modelgo: { baseURL: server.url } }, ...(voice ? { voice } : {}), pricing: { enabled: false } }, extra: { agents: agents ?? { get: (id) => (id === 's1' ? agent : undefined), list: () => [] } }, ...rest });
  t.after(async () => { await plugin.dispose(); await server.close(); });
  /** Open a call the way the page does, and read its lines as they come. */
  const open = async (payload = { sessionId: 's1', lang: 'zh' }) => {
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
