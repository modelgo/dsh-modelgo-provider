import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { BAR_SCRIPT } from '../lib/voice-bar-script.js';
import { GONE_MS, READY_MS, STARTS, VoiceBar, barMessage, barState, barWords } from '../lib/voice-bar.js';
import { Voice } from '../lib/voice.js';
import { Clock, startCall } from './support/voice.js';

/** What `osascript` is to the plugin: a program that reads lines and writes lines. */
class Program extends EventEmitter {
  constructor({ ready = true, ends = true } = {}) {
    super();
    Object.assign(this, { got: [], killed: [], ended: false, over: false, ends });
    this.stdout = new EventEmitter();
    this.stdin = Object.assign(new EventEmitter(), { writableLength: 0, write: (line) => { this.got.push(JSON.parse(line)); this.raw = line; return true; }, end: () => { this.ended = true; if (this.ends) this.exit(0); } });
    if (ready) queueMicrotask(() => this.say({ do: 'ready' }));
  }
  say(message) { this.stdout.emit('data', `${typeof message === 'string' ? message : JSON.stringify(message)}\n`); }
  exit(code, signal = null) { if (this.over) return; this.over = true; this.emit('exit', code, signal); }
  kill(signal) { if (this.over) return false; this.killed.push(signal); this.exit(null, signal); return true; }
  get last() { return this.got.at(-1); }
}
const soon = async (n = 20) => { for (let i = 0; i < n; i += 1) await new Promise((r) => { setImmediate(r); }); };
const until = async (check) => { for (const end = Date.now() + 4000; !check();) { if (Date.now() > end) throw new Error(`waited in vain: ${check}`); await new Promise((r) => { setTimeout(r, 5); }); } };
const task = (more = {}) => ({ state: 'idle', open: false, step: 0, steps: [], title: '', ...more });
const view = (more = {}) => ({ id: 'c1', phase: 'listening', mic: true, heard: { text: '', final: true }, said: { text: '', doubt: false }, task: task(), cost: { usd: 0, uncounted: 0 }, startedAt: 0, ...more });
const running = task({ state: 'running', open: true, step: 3 });

/** A bar alone, on a clock the test moves. */
function bar({ programs = [{}], lang = 'zh', act } = {}) {
  const clock = new Clock();
  const made = [];
  const acts = [];
  const log = [];
  const it = { clock, made, acts, log, view: view(), get program() { return made.at(-1); } };
  it.bar = new VoiceBar({ lang, view: () => it.view, act: act ?? ((action) => acts.push(action)), log: (line) => log.push(line), timers: clock, start: () => {
    const options = programs[Math.min(made.length, programs.length - 1)];
    if (options.fails) { made.push(undefined); throw Object.assign(new Error('no such program'), { code: 'ENOENT' }); }
    made.push(new Program(options));
    return made.at(-1);
  } });
  it.set = (more) => { it.view = view(more); it.bar.tell(); };
  return it;
}

// ------------------------------------------------------------ what it says
test('each state of a call has its line; what only the user can do comes first', () => {
  for (const [more, key, tone] of [
    [{ phase: 'connecting' }, 'connecting', 'wait'],
    [{}, 'listening', 'hear'],
    [{ phase: 'hearing' }, 'hearing', 'hear'],
    [{ phase: 'speaking', task: running }, 'speaking', 'wait'],
    [{ task: running }, 'step', 'work'],
    [{ task: { ...running, step: 0 } }, 'working', 'work'],
    [{ task: { ...running, state: 'queued' } }, 'queued', 'wait'],
    [{ phase: 'speaking', task: { ...running, state: 'waiting' } }, 'needsYou', 'ask'],
    [{ phase: 'reconnecting', task: { ...running, state: 'waiting' } }, 'needsYou', 'ask'],
    [{ phase: 'reconnecting', task: running }, 'reconnecting', 'wait'],
    [{ phase: 'paused', mic: false, problem: 'UNSTABLE', task: running }, 'lost', 'wait'],
    [{ phase: 'paused', mic: false, task: running }, 'step', 'work'],
    [{ task: { ...running, stopping: 'asked' } }, 'stopping', 'wait'],
    [{ task: { ...running, stopping: 'stuck' } }, 'stuck', 'ask'],
    [{ task: task({ state: 'finished', said: '好了' }) }, 'finished', 'work'],
    [{ task: task({ state: 'finished', more: true }) }, 'background', 'work'],
    [{ task: task({ state: 'failed' }) }, 'failed', 'ask'],
    [{ muted: true }, 'deaf', 'wait'],
  ]) assert.deepEqual(barState(view(more)), [key, tone], JSON.stringify(more));
  assert.deepEqual(barState(view({ task: task({ state: 'finished' }) }), true), ['listening', 'hear'], 'they have been back');
});

test('only the plugin\'s own words and a number go out: nothing said, no title, no name, no reason', async () => {
  const secret = 'SECRET 秘密 /Users/x/报告.pdf https://example.com';
  const every = ['connecting', 'listening', 'hearing', 'speaking', 'reconnecting', 'announcing', 'paused'];
  for (const lang of ['zh', 'en', 'ja', 'ko', 'fr']) {
    const words = new Set(Object.values(barWords(lang === 'fr' ? 'en' : lang)));
    const it = bar({ lang });
    await soon();
    for (const phase of every) for (const state of ['idle', 'sending', 'queued', 'running', 'waiting', 'finished', 'failed', 'stopped']) {
      it.set({ phase, problem: phase === 'paused' ? secret : undefined, heard: { text: secret }, said: { text: secret }, did: [{ kind: 'app', name: secret, ok: true }], task: task({ state, open: ['sending', 'queued', 'running', 'waiting'].includes(state), title: secret, said: secret, reason: secret, tool: secret, step: 999, steps: [{ step: 1, tool: secret }] }) });
    }
    assert.ok(it.program.got.length > 10);
    for (const line of it.program.got) {
      assert.deepEqual(Object.keys(line).sort(), ['away', 'canStop', 'hidden', 'home', 'mic', 'micText', 'show', 'stopText', 'text', 'tone']);
      for (const text of [line.text, line.micText, line.stopText]) assert.ok(words.has(text), `${lang}: ${text}`);
      assert.match(line.tone, /^(hear|wait|work|ask)$/);
    }
    assert.match(it.program.raw, /^[\x20-\x7e]+\n$/, 'ASCII, one line');
  }
  assert.equal(barMessage(view({ task: { ...running, step: '3; rm -rf' } }), 'zh').text, '正在操作电脑', 'a step is a number');
});

test('the script is one fixed text: nothing is put into it, and it uses nothing that needs a permission', () => {
  assert.doesNotMatch(BAR_SCRIPT, /\$\{|eval|doShellScript|System Events|Application\(|CGEventTap|addGlobalMonitor|CGEventPost|AXUIElement|CGWindowList|currentApplication/);
  assert.match(BAR_SCRIPT, /sharingType = \$\.NSWindowSharingNone/);
  assert.match(BAR_SCRIPT, /canBecomeKeyWindow: .*false/);
});

// ------------------------------------------------------------ when it is there
test('it is told whether the window with the call is in front; until the page has said so it stays away', async () => {
  const it = bar();
  await soon();
  assert.deepEqual([it.program.last.away, it.program.last.home], [false, 0]);
  it.bar.front({ focused: true, hidden: false });
  assert.deepEqual([it.program.last.away, it.program.last.home, it.program.last.show], [false, 1, true]);
  it.bar.front({ focused: false, hidden: false });
  assert.deepEqual([it.program.last.away, it.program.last.hidden, it.program.last.home], [true, false, 1]);
  it.bar.front({ focused: false, hidden: true });
  assert.equal(it.program.last.hidden, true);
  it.bar.front({ focused: true, hidden: false });
  assert.deepEqual([it.program.last.away, it.program.last.home], [false, 2]);
  const { length } = it.program.got;
  it.bar.tell(); it.bar.tell();
  assert.equal(it.program.got.length, length, 'the same again is not told');
});

test('after a stop it goes, and comes back with a new task or the next time the user leaves DSH', async () => {
  const it = bar();
  await soon();
  it.bar.front({ focused: false, hidden: false });
  it.set({ task: running });
  assert.equal(it.program.last.show, true);
  it.view = view({ task: { ...running, stopping: 'asked' } });
  it.program.say({ do: 'stop' });
  assert.deepEqual(it.acts, ['stop']);
  assert.deepEqual([it.program.last.show, it.program.last.text], [true, '正在停止…'], 'still stopping: that is seen');
  it.set({ task: { ...running, stopping: 'stuck' } });
  assert.deepEqual([it.program.last.show, it.program.last.tone], [true, 'ask'], 'it did not stop: that is seen too');
  it.set({ task: task({ state: 'stopped' }) });
  assert.equal(it.program.last.show, false);
  it.set({ phase: 'hearing', task: task({ state: 'stopped' }) });
  assert.equal(it.program.last.show, false);
  it.set({ task: running });
  assert.equal(it.program.last.show, true, 'something new to do');
  it.set({ task: task({ state: 'stopped' }) });
  assert.equal(it.program.last.show, false, 'stopped by voice or in DSH: the same');
  it.bar.front({ focused: true, hidden: false });
  it.bar.front({ focused: false, hidden: false });
  assert.equal(it.program.last.show, true);
});

test('how a task ended is said until the user has been back or speaks again', async () => {
  const it = bar();
  await soon();
  it.bar.front({ focused: false, hidden: false });
  it.set({ task: running });
  it.set({ task: task({ state: 'finished' }) });
  assert.match(it.program.last.text, /已结束/);
  it.set({ phase: 'hearing', task: task({ state: 'finished' }) });
  it.set({ task: task({ state: 'finished' }) });
  assert.equal(it.program.last.text, '正在听');
  it.set({ task: running });
  it.set({ task: task({ state: 'failed' }) });
  assert.match(it.program.last.text, /没有做完/);
  it.bar.front({ focused: true, hidden: false });
  assert.equal(it.program.last.text, '正在听');
});

test('stop is out of reach where the stop key would do nothing', () => {
  assert.equal(barMessage(view(), 'zh').canStop, false);
  assert.equal(barMessage(view({ phase: 'speaking' }), 'zh').canStop, true);
  assert.equal(barMessage(view({ task: { ...running, state: 'waiting' } }), 'zh').canStop, true);
});

// ------------------------------------------------------------ what it may say
test('two things can be done from it; anything else is nothing', async () => {
  const it = bar({ programs: [{ ready: false }] });
  it.program.say({ do: 'stop' });
  assert.deepEqual(it.acts, [], 'not before it is there');
  it.program.say({ do: 'ready' });
  for (const line of ['', 'stop', '{', '[]', 'null', '"stop"', '{"do":["stop"]}', '{"do":"allow"}', '{"do":"approve","id":1}', '{"do":"mic"}', '{"do":"end"}', '{"do":"constructor"}', '{"stop":true}', '{"do":"STOP"}']) it.program.say(line);
  assert.deepEqual(it.acts, []);
  it.program.stdout.emit('data', '{"do":"mic-');
  it.program.stdout.emit('data', 'off"}\n{"do":"mic-on"}\n{"do":"stop"}\n');
  assert.deepEqual(it.acts, ['mic-off', 'mic-on', 'stop']);
  assert.equal(it.made.length, 1);
  it.program.stdout.emit('data', 'x'.repeat(5000));
  assert.deepEqual(it.made[0].killed, ['SIGKILL'], 'no end of a line: this is not the script');
});

test('what goes wrong when something is pressed stays there', async () => {
  const it = bar({ act: () => { throw new Error('call over'); } });
  await soon();
  it.program.say({ do: 'stop' });
  assert.match(it.log[0], /call over/);
  assert.equal(it.made.length, 1);
});

// ------------------------------------------------------------ the program
test('gone in the middle of a call it is started once more, and not again', async () => {
  for (const end of [(p) => p.exit(1), (p) => p.exit(null, 'SIGSEGV'), (p) => p.emit('error', Object.assign(new Error('x'), { code: 'EACCES' })), (p) => p.stdin.emit('error', new Error('EPIPE'))]) {
    const it = bar();
    await soon();
    it.bar.front({ focused: false, hidden: true });
    end(it.made[0]);
    assert.equal(it.made.length, 2);
    await soon();
    assert.deepEqual([it.made[1].last.away, it.made[1].last.hidden], [true, true], 'told all it needs');
    end(it.made[1]);
    await soon();
    assert.equal(it.made.length, STARTS);
    it.bar.front({ focused: true, hidden: false }); it.set({ task: running }); it.bar.close();
    assert.equal(it.made.length, STARTS);
  }
});

test('it cannot be started, or says nothing, or reads nothing', async () => {
  const none = bar({ programs: [{ fails: true }] });
  assert.equal(none.made.length, STARTS);
  none.set({ task: running }); none.bar.close();
  const mute = bar({ programs: [{ ready: false }] });
  await mute.clock.pass(READY_MS);
  assert.deepEqual(mute.made[0].killed, ['SIGKILL']);
  assert.equal(mute.made.length, 2);
  await mute.clock.pass(READY_MS * 3);
  assert.deepEqual([mute.made.length, mute.made[1].killed.length], [2, 1]);
  const full = bar({ programs: [{}, {}] });
  await soon();
  full.made[0].stdin.writableLength = 100_000;
  full.set({ task: running });
  assert.deepEqual([full.made[0].killed.length, full.made.length], [1, 2]);
});

test('closed, it is gone: by the end of its input, or by force within a second', async () => {
  const it = bar();
  await soon();
  it.bar.close();
  assert.deepEqual([it.program.ended, it.program.over, it.program.killed.length], [true, true, 0]);
  const stuck = bar({ programs: [{ ends: false }] });
  await soon();
  stuck.bar.close(); stuck.bar.close();
  assert.equal(stuck.program.over, false);
  await stuck.clock.pass(GONE_MS);
  assert.deepEqual(stuck.program.killed, ['SIGKILL']);
  assert.equal(stuck.made.length, 1, 'and is not started again');
  const early = bar({ programs: [{ ready: false }] });
  early.bar.close();
  early.program.say({ do: 'stop' });
  assert.deepEqual([early.program.over, early.acts], [true, []]);
});

// ------------------------------------------------------------ in a call
/** The Host's voice calls on a Mac whose programs and floating bar are the test's. */
function mac({ platform = 'darwin', env = {}, host = '127.0.0.1', remote = false, peers = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', bar: on = true, agent } = {}) {
  const made = [];
  const ran = [];
  const run = async (program) => { ran.push(program); return program.endsWith('lsof') ? { code: 0, stdout: 'p10\nn127.0.0.1:5140->127.0.0.1:60001\np20\nn127.0.0.1:60001->127.0.0.1:5140\n' } : { code: 0, stdout: `20 ${peers}` }; };
  const config = { enabled: true, idleSeconds: 90, quick: false, bar: on };
  const voice = new Voice({
    config: () => config, platform, env, run, here: () => ({ server: { host, port: 5140 }, remote }), begin: () => () => {}, agent: () => agent, log: () => {}, site: () => ({}),
    file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-bar-')), 'x.json'), bar: () => { made.push(new Program()); return made.at(-1); },
  });
  // A connection that is there and says nothing.
  voice.connect = () => ({ ready: Promise.resolve(), closed: false, send: () => true, close() { this.closed = true; } });
  const lines = [];
  const stop = new AbortController();
  const start = async (headers = {}) => {
    const response = voice.open({ sessionId: 's1', lang: 'zh' }, stop.signal, new Request('http://dsh.internal/x', { headers: { host: '127.0.0.1:5140', ...headers } }));
    void (async () => { const decoder = new TextDecoder(); try { for await (const chunk of response.body) for (const line of decoder.decode(chunk).split('\n')) if (line) lines.push(JSON.parse(line)); } catch { /* it was left */ } })();
    await soon();
    await until(() => !voice.call || voice.call.phase === 'listening' || voice.call.phase === 'live');
  };
  const front = (focused, hidden = false) => voice.act({ callId: voice.call.id, action: 'front', focused, hidden });
  return { voice, config, made, ran, lines, start, front, leave: () => stop.abort(), get program() { return made.at(-1); } };
}

test('in a call it follows the window and the call, and goes with it', async (t) => {
  for (const [how, end] of [['hung up', (it) => it.voice.act({ callId: it.voice.call.id, action: 'end' })], ['the page or DSH is gone', (it) => it.leave()], ['switched off, or the plugin unloaded', (it) => it.voice.close()], ['the connection is lost for good', (it) => it.voice.call.end('lost', 'UNSTABLE')]]) {
    const it = mac();
    t.after(() => it.voice.close());
    await it.start();
    assert.equal(it.made.length, 1);
    it.front(true); it.front(false);
    assert.deepEqual([it.program.last.show, it.program.last.away, it.program.last.text], [true, true, '正在听']);
    it.front(true);
    assert.equal(it.program.last.away, false);
    end(it);
    assert.equal(it.program.over, true, how);
    assert.equal(it.voice.bar, undefined);
    assert.equal(it.made.length, 1);
  }
});

test('where the window came to the front before the bar was there, it is told', async (t) => {
  const it = mac();
  t.after(() => it.voice.close());
  const going = it.start();
  it.front(true); it.front(false);
  await going;
  assert.deepEqual([it.program.last.away, it.program.last.home], [true, 0]);
});

test('no bar: another system, a remote login, another computer, another name, a tunnel, or switched off', async (t) => {
  for (const [what, options, headers] of [
    ['Linux', { platform: 'linux' }], ['Windows', { platform: 'win32' }], ['ssh', { env: { SSH_CONNECTION: 'x' } }], ['open to the network', { host: '0.0.0.0' }], ['remote names allowed', { remote: true }], ['not known', { remote: null }],
    ['a tunnel', { peers: '/usr/bin/ssh' }], ['another name', {}, { host: 'dsh.example.com' }], ['passed on', {}, { 'x-forwarded-for': '1.2.3.4' }], ['switched off', { bar: false }],
  ]) {
    const it = mac(options);
    t.after(() => it.voice.close());
    await it.start(headers);
    assert.equal(it.made.length, 0, what);
    assert.equal(it.voice.call.over, false, `${what}: the call goes on`);
    it.front(false);
    if (options.bar === false) assert.equal(it.ran.length, 0, 'off: nothing is even looked at');
  }
});

test('its switch works during a call, in both directions', async (t) => {
  const it = mac({ bar: false });
  t.after(() => it.voice.close());
  await it.start();
  it.front(false);
  it.config.bar = true;
  await it.voice.showBar();
  await soon();
  assert.deepEqual([it.made.length, it.program.last.away], [1, true]);
  await it.voice.showBar();
  assert.equal(it.made.length, 1);
  it.config.bar = false;
  await it.voice.showBar();
  assert.equal(it.program.over, true);
  assert.equal(it.voice.call.over, false);
  assert.deepEqual(it.voice.info().bar, { possible: true, enabled: false });
});

test('switched off while it is still being looked whether it can be shown: it is not', async (t) => {
  const it = mac();
  t.after(() => it.voice.close());
  const going = it.start();
  it.config.bar = false;
  await going;
  assert.equal(it.made.length, 0);
});

test('stop on the bar is the stop key: the same call on the Host; where that cannot reach the agent, the page is asked', async (t) => {
  const stops = [];
  const it = mac({ agent: { inbox: { nextTurn: [], nextStep: [], remove() {} }, cancel: () => stops.push('cancel') } });
  t.after(() => it.voice.close());
  await it.start();
  const asked = [];
  const { act } = it.voice;
  it.voice.act = (what) => { asked.push(what); return act.call(it.voice, what); };
  it.program.say({ do: 'stop' });
  assert.deepEqual(asked, [{ callId: it.voice.call.id, action: 'stop' }]);
  await soon();
  assert.equal(it.lines.filter((line) => line.t === 'stop').length, 0);
  assert.equal(it.lines.at(-1).t, 'view');
  assert.ok(it.lines.some((line) => line.t === 'cut'), 'the page falls silent');
  assert.equal(it.voice.call.over, false, 'the call goes on, as with the key');
  const other = mac();
  t.after(() => other.voice.close());
  await other.start();
  other.program.say({ do: 'stop' });
  await soon();
  assert.equal(other.lines.filter((line) => line.t === 'stop').length, 1);
});

test('the microphone off and on from the bar is the call\'s own state; after a pause the page has to open it', async (t) => {
  const it = mac();
  t.after(() => it.voice.close());
  await it.start();
  it.program.say({ do: 'mic-off' });
  assert.deepEqual([it.voice.call.view().muted, it.program.last.mic, it.program.last.text], [true, false, '没有在听']);
  it.program.say({ do: 'mic-on' });
  assert.deepEqual([it.voice.call.view().muted, it.program.last.mic], [undefined, true]);
  it.voice.act({ callId: it.voice.call.id, action: 'mute' });
  assert.equal(it.program.last.mic, false, 'from the page: the same');
  it.voice.call.mic = false;
  it.program.say({ do: 'mic-on' });
  await soon();
  assert.equal(it.lines.at(-1).t, 'resume');
});

test('whatever happens to the program, the call goes on', async (t) => {
  const it = mac();
  t.after(() => it.voice.close());
  await it.start();
  it.made[0].exit(1);
  await soon();
  it.made[1].exit(1);
  await soon();
  assert.equal(it.made.length, 2);
  assert.equal(it.voice.call.over, false);
  await it.voice.showBar();
  assert.equal(it.made.length, 2, 'a change of the settings does not start it again');
});

// ------------------------------------------------------------ the microphone's switch, in the call
test('muted: silence of the same length goes out instead of the sound, and the sentence can end', async () => {
  const it = startCall();
  await it.call.start();
  it.call.audio('AQID'); it.call.mute(true);
  assert.equal(it.view.muted, true);
  it.call.audio('AQID'); it.call.audio('AQI='); it.call.audio('AQ==');
  it.call.mute(false);
  it.call.audio('BBBB');
  assert.deepEqual(it.link.of('input_audio_buffer.append').map(({ audio }) => audio), ['AQID', 'AAAA', 'AAA=', 'AA==', 'BBBB']);
  assert.equal(it.view.muted, undefined);
});
