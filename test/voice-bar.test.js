import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { BAR_SCRIPT } from '../lib/voice-bar-script.js';
import { GONE_MS, READY_MS, STARTS, VoiceBar, barMessage, barState, barWords } from '../lib/voice-bar.js';
import { Clock } from './support/voice.js';
import { Program, mac, soon } from './support/voice-bar.js';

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
      assert.deepEqual(Object.keys(line).sort(), ['at', 'away', 'canStop', 'hidden', 'mic', 'micText', 'opening', 'show', 'stopText', 'text', 'tone', 'turn']);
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
test('it is told whether the window with the call is in front, and when that was seen; a word held up on its way is no news', async () => {
  const it = bar();
  await soon();
  const last = () => { const { away, hidden, at, show } = it.program.last; return [away, hidden, at, show]; };
  assert.deepEqual(last(), [false, false, 0, true], 'the page has not said yet');
  it.bar.front({ focused: true, hidden: false, at: 100 });
  assert.deepEqual(last(), [false, false, 100, true]);
  it.bar.front({ focused: false, hidden: true, at: 200 });
  assert.deepEqual(last(), [true, true, 200, true]);
  it.bar.front({ focused: true, hidden: false, at: 150 });
  assert.deepEqual(last(), [true, true, 200, true]);
  const { length } = it.program.got;
  it.bar.tell(); it.bar.tell();
  assert.equal(it.program.got.length, length, 'the same again is not told');
});

/** The script's own functions, with a Mac made up here. */
function script(names, more = {}) {
  const front = { isNil: () => false, processIdentifier: 1 };
  const context = { Date: { now: () => context.now }, now: 0, front, out: [], panel: { isVisible: false, windowNumber: 7, get orderFrontRegardless() { this.isVisible = true; return undefined; }, orderOut() { this.isVisible = false; } }, place() {}, $: { NSWorkspace: { sharedWorkspace: { frontmostApplication: front } }, NSProcessInfo: { processInfo: { systemUptime: 100 } }, CGEventGetIntegerValueField: (event) => event.pid }, ...more };
  const from = (start) => { const at = BAR_SCRIPT.indexOf(start); assert.ok(at >= 0, start); return at; };
  vm.runInNewContext(`${BAR_SCRIPT.slice(from('// The application in front and since when'), from('function tell('))}\n${names.map(([a, b]) => BAR_SCRIPT.slice(from(a), from(b))).join('\n')}`, context);
  return Object.assign(context, { run: (code) => vm.runInContext(code, context) });
}

test('which application the window belongs to is learned only from a word that fits; late or lost words never hide the bar in another one', () => {
  const mac = script([['function look()', 'function take(']], { tell: (what, { pid }) => mac.out.push([what, pid]) });
  const at = (now, pid, state) => { mac.now = now; mac.front.processIdentifier = pid; if (state) mac.told = JSON.stringify({ show: true, away: false, hidden: false, at: 0, ...state }); mac.run('if (typeof told === "string") state = JSON.parse(told); look();'); return mac.panel.isVisible; };
  const here = (time) => ({ away: false, at: time });
  const left = (time, hidden = false) => ({ away: true, hidden, at: time });
  assert.equal(at(0, 1, {}), false, 'nothing said yet');
  assert.equal(at(100, 1, here(90)), false);
  // They leave, and the page's word on it is lost.
  assert.equal(at(5000, 2), true);
  assert.equal(at(6000, 1, here(6010)), false, 'back');
  assert.equal(at(7000, 1, here(7000)), false, 'in front for a second: now it is known');
  assert.equal(at(8000, 2), true, 'without a word from the page');
  assert.equal(at(8100, 2, left(8010)), true);
  assert.equal(at(9000, 1), false, 'back, without a word either');
  assert.equal(at(9500, 1, left(9400)), false, 'another window of the same application');
  assert.equal(at(9600, 1, left(9600, true)), true, 'its tab is behind another');
  assert.equal(at(9900, 1, here(9900)), false);
  // They had been back only for a moment: the word on it comes when another one is in front.
  assert.equal(at(12_000, 3), true);
  assert.equal(at(12_100, 3, here(11_990)), true);
  assert.equal(at(13_000, 3, left(12_010)), true);
  assert.equal(at(14_000, 1), false);
  assert.deepEqual(mac.out, [['home', 1]], 'said once');
  // The same where nothing was known before.
  const fresh = script([['function look()', 'function take(']], { tell() {} });
  const say = (now, pid, state) => { fresh.now = now; fresh.front.processIdentifier = pid; fresh.told = JSON.stringify({ show: true, hidden: false, ...state }); fresh.run('state = JSON.parse(told); look();'); return fresh.panel.isVisible; };
  assert.equal(say(0, 1, {}), false);
  assert.equal(say(2000, 5, here(1000)), true, 'late');
  assert.equal(say(2500, 1, left(2001)), true);
  assert.equal(say(2600, 1, here(2550)), false);
});

test('started again, it knows from the one before which application the window belongs to: another window of it does not bring the bar', async () => {
  const it = bar();
  await soon();
  it.bar.front({ focused: true, hidden: false, at: 5000 });
  it.program.say({ do: 'home', pid: 41 });
  it.program.exit(1);
  await soon();
  assert.equal(it.made.length, 2);
  // Another window of the same application, the first one still in sight.
  it.bar.front({ focused: false, hidden: false, at: 6000 });
  const mac = script([['function look()', 'function take(']], { tell() {} });
  const look = (now, pid) => { mac.now = now; mac.front.processIdentifier = pid; mac.told = JSON.stringify(it.program.last); mac.run('state = JSON.parse(told); look();'); return mac.panel.isVisible; };
  assert.equal(look(6100, 41), false);
  assert.equal(look(7000, 7), true, 'another application does');
  assert.equal(look(8000, 41), false);
  it.bar.front({ focused: false, hidden: true, at: 9000 });
  assert.equal(look(9100, 41), true, 'and so does a window that cannot be seen');
});

test('after a stop it goes, and comes back with a new task or the next time the user leaves DSH', async () => {
  const it = bar();
  await soon();
  it.bar.front({ focused: false, hidden: false, at: it.clock.now() });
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
  it.bar.front({ focused: true, hidden: false, at: it.clock.now() });
  it.bar.front({ focused: false, hidden: false, at: it.clock.now() });
  assert.equal(it.program.last.show, true);
});

test('an answer cut off, with no task: the talk goes on and the bar stays', async () => {
  const it = bar();
  await soon();
  it.bar.front({ focused: false, hidden: false, at: it.clock.now() });
  it.set({ phase: 'speaking' });
  assert.equal(it.program.last.canStop, true);
  it.view = view();
  it.program.say({ do: 'stop' });
  assert.deepEqual([it.acts, it.program.last.show, it.program.last.text], [['stop'], true, '正在听']);
  it.set({ phase: 'hearing' });
  assert.deepEqual([it.program.last.show, it.program.last.text], [true, '正在听你说']);
});

test('how a task ended is said until the user has been back or speaks again', async () => {
  const it = bar();
  await soon();
  it.bar.front({ focused: false, hidden: false, at: it.clock.now() });
  it.set({ task: running });
  it.set({ task: task({ state: 'finished' }) });
  assert.match(it.program.last.text, /已结束/);
  it.set({ phase: 'hearing', task: task({ state: 'finished' }) });
  it.set({ task: task({ state: 'finished' }) });
  assert.equal(it.program.last.text, '正在听');
  it.set({ task: running });
  it.set({ task: task({ state: 'failed' }) });
  assert.match(it.program.last.text, /没有做完/);
  it.bar.front({ focused: true, hidden: false, at: it.clock.now() });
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
  for (const line of ['{"do":"stop","extra":1}', '', 'stop', '{', '[]', 'null', '"stop"', '{"do":["stop"]}', '{"do":"allow"}', '{"do":"approve","id":1}', '{"do":"mic"}', '{"do":"end"}', '{"do":"constructor"}', '{"stop":true}', '{"do":"STOP"}', '{"do":"mic-on"}', '{"do":"mic-on","turn":"1"}', '{"do":"mic-on","turn":-1}', '{"do":"mic-on","turn":1.5}', '{"do":"mic-on","turn":1,"x":1}', '{"do":"mic-off","turn":1}', '{"do":"home"}', '{"do":"home","pid":"7"}', '{"do":"home","turn":7}', '{"do":"__proto__"}']) it.program.say(line);
  assert.deepEqual(it.acts, []);
  it.program.stdout.emit('data', '{"do":"mic-');
  it.program.stdout.emit('data', 'off"}\n{"do":"mic-on","turn":3}\n{"do":"stop"}\n');
  assert.deepEqual(it.acts, ['mic-off', 'mic-on', 'stop']);
  assert.equal(it.made.length, 1);
  it.program.stdout.emit('data', 'x'.repeat(5000));
  assert.deepEqual(it.made[0].killed, ['SIGKILL'], 'no end of a line: this is not the script');
});

test('a line that is too long is not the script\'s either; what follows the end of a program in the same piece is nobody\'s', async () => {
  const long = bar();
  await soon();
  long.program.say(`{"do":"stop"${' '.repeat(2000)}}`);
  assert.deepEqual([long.acts, long.made[0].killed, long.made.length], [[], ['SIGKILL'], 2]);
  const it = bar({ programs: [{}, { ready: false }] });
  await soon();
  it.set({ task: running });
  // What the first line leads to finds the program hanging, and ends it.
  it.made[0].stdin.writableLength = 100_000;
  it.view = view({ task: { ...running, stopping: 'asked' } });
  it.made[0].stdout.emit('data', '{"do":"stop"}\n{"do":"ready"}\n{"do":"stop"}\n');
  assert.deepEqual([it.acts, it.made.length, it.bar.ready], [['stop'], 2, false]);
  it.made[0].say({ do: 'stop' });
  assert.deepEqual(it.acts, ['stop']);
});

test('only its output is gone, and it still runs: ended and started once more, not for ever', async () => {
  const it = bar();
  await soon();
  it.made[0].stdout.emit('end');
  assert.deepEqual([it.made[0].killed, it.made.length], [['SIGKILL'], 2]);
  await soon();
  it.made[1].stdout.emit('close');
  assert.deepEqual([it.made[1].killed, it.made.length], [['SIGKILL'], STARTS]);
  const closed = bar();
  await soon();
  closed.bar.close();
  closed.program.stdout.emit('end');
  assert.deepEqual([closed.program.killed, closed.made.length], [[], 1]);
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
    it.bar.front({ focused: false, hidden: true, at: it.clock.now() });
    end(it.made[0]);
    assert.equal(it.made.length, 2);
    await soon();
    assert.deepEqual([it.made[1].last.away, it.made[1].last.hidden], [true, true], 'told all it needs');
    end(it.made[1]);
    await soon();
    assert.equal(it.made.length, STARTS);
    it.bar.front({ focused: true, hidden: false, at: it.clock.now() }); it.set({ task: running }); it.bar.close();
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

test('the page is asked to say where its window is once the bar is there, and told when it is gone', async (t) => {
  const it = mac();
  t.after(() => it.voice.close());
  const words = () => it.lines.filter((line) => line.t === 'bar').map((line) => line.on);
  await it.start();
  assert.deepEqual(words(), [true]);
  it.config.bar = false;
  await it.voice.showBar(); await it.voice.showBar(); await soon();
  assert.deepEqual(words(), [true, false]);
  it.config.bar = true;
  await it.voice.showBar(); await soon();
  assert.deepEqual(words(), [true, false, true]);
  it.voice.act({ callId: it.voice.call.id, action: 'front', focused: true, hidden: false, at: Date.now() + 1e9 });
  assert.ok(it.program.last.at <= Date.now(), 'nothing is seen in the future: later words would not count');
  for (const options of [{ bar: false }, { platform: 'linux' }, { peers: '/usr/bin/ssh' }]) {
    const none = mac(options);
    t.after(() => none.voice.close());
    await none.start();
    assert.equal(none.lines.some((line) => line.t === 'bar'), false);
  }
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
  it.config.bar = true;
  await it.voice.showBar();
  await soon();
  it.front(false);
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
  const { call } = other.voice;
  call.task.become('running');
  other.program.say({ do: 'stop' });
  await soon();
  assert.deepEqual([call.halts, other.lines.filter((line) => line.t === 'cut').length, other.lines.filter((line) => line.t === 'cancel').length], [1, 1, 1], 'once, and only DSH\'s own stop is left to the page');
  call.task.become('queued');
  other.program.say({ do: 'stop' });
  await soon();
  assert.equal(other.lines.filter((line) => line.t === 'cancel').length, 1, 'what is under way is not the voice task');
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
  assert.deepEqual(it.lines.filter(({ t: what }) => what === 'bar').map(({ on }) => on), [true, false], 'the page need not look any more');
});
