/**
 * The microphone's switch of a voice call: what was heard before it was turned off goes out no more, only the window with
 * the call turns it on, and no late answer moves it. Where it can, the page's real code talks to the Host's real code
 * here, and what counts is what the connection to the voice model was given.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { barMessage, barState, barWords } from '../lib/voice-bar.js';
import { BAR_SCRIPT } from '../lib/voice-bar-script.js';
import { createPanel, panelRoutes } from '../lib/panel.js';
import { RENEW_MS } from '../lib/voice-call.js';
import { SAY_AGAIN } from '../lib/voice-words.js';
import { startCall } from './support/voice.js';
import { mac, soon } from './support/voice-bar.js';
import { base, page, task, turns } from './support/voice-page.js';

const PCM = Buffer.alloc(3200, 7).toString('base64');
const loudIn = (data) => Buffer.from(data, 'base64').filter(Boolean).length;
/** Per piece, how many bytes were not silence. */
const heard = (link) => link.of('input_audio_buffer.append').map(({ audio }) => loudIn(audio));

// ------------------------------------------------------------ the call on the Host
test('off: silence of the same length goes out instead of the sound, and the sentence can end', async () => {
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

test('turned off while the connection is gone: the new one gets nothing of what was said before, sent or not', async () => {
  for (const speaking of [true, false]) for (const onAgain of [false, true]) {
    const what = `${speaking ? 'in a sentence' : 'before one'}${onAgain ? ', and on again' : ''}`;
    const it = startCall();
    await it.call.start();
    if (speaking) { it.link.event('input_audio_buffer.speech_started'); await it.clock.pass(100); it.call.audio(PCM); }
    it.link.drop();
    await it.clock.pass(30);
    it.call.audio(PCM);
    it.call.mute(true);
    it.call.audio(PCM);
    if (onAgain) { it.call.mute(false); it.call.audio(PCM); }
    await it.clock.pass(2000);
    assert.equal(it.links.length, 2, what);
    assert.deepEqual(heard(it.links[1]), onAgain ? [0, 3200] : [0], what);
    assert.equal(it.links[1].of('input_audio_buffer.append').length, onAgain ? 2 : 1);
    assert.equal(it.links[1].notices().some((text) => text.includes(SAY_AGAIN)), speaking, `${what}: a sentence that is gone is asked for again`);
    assert.equal(it.view.phase, 'listening', what);
  }
});

test('turned off just before the planned change of connections, and in the middle of a sentence at the last moment', async () => {
  const it = startCall({ idleMs: 300_000 });
  await it.call.start();
  await it.clock.pass(RENEW_MS - 200);
  it.call.audio(PCM); it.call.mute(true); it.call.audio(PCM);
  await it.clock.pass(1500);
  assert.equal(it.links.length, 2);
  assert.deepEqual([heard(it.links[0]), heard(it.links[1]).filter(Boolean)], [[3200, 0], []]);

  const late = startCall({ idleMs: 600_000 });
  await late.call.start();
  await late.clock.pass(RENEW_MS - 1000);
  late.link.event('input_audio_buffer.speech_started');
  for (let i = 0; i < 380 && late.links.length < 2; i += 1) { late.call.audio(PCM); await late.clock.pass(100); }
  late.call.mute(true);
  for (let i = 0; i < 200; i += 1) { late.call.audio(PCM); await late.clock.pass(100); }
  assert.ok(late.links.length >= 2);
  const after = late.links.slice(1).flatMap(heard);
  assert.ok(after.length > 0 && !after.some(Boolean));
});

test('a sentence nobody had answered yet is not said again after it was turned off: the user is asked to say it again', async () => {
  const it = startCall();
  await it.call.start();
  it.link.event('input_audio_buffer.speech_started');
  it.call.audio(PCM);
  await it.clock.pass(500);
  it.link.event('input_audio_buffer.speech_stopped');
  it.call.mute(true);
  await it.clock.pass(100);
  it.link.drop();
  await it.clock.pass(3000);
  assert.equal(it.links.length, 2);
  assert.deepEqual(heard(it.link).filter(Boolean), []);
  assert.ok(it.link.notices().some((text) => text.includes(SAY_AGAIN)));
});

test('sound the page sent before it was turned off is silence whenever it arrives', async () => {
  const it = startCall();
  await it.call.start();
  const { turn } = it.call;
  it.call.mute(true); it.call.mute(false);
  it.call.audio(PCM, turn); it.call.audio(PCM, it.call.turn);
  assert.deepEqual(heard(it.link), [0, 3200]);
});

test('on counts only for the switch as it stands: whatever was done to it since comes first', async () => {
  const it = startCall();
  await it.call.start();
  it.call.mute(true);
  const { turn } = it.view;
  it.call.mute(true);
  it.call.mute(false, turn);
  assert.equal(it.view.muted, true);
  it.call.mute(false, undefined ?? it.view.turn);
  assert.equal(it.view.muted, undefined);
  assert.ok(it.view.turn > turn);
});

// ------------------------------------------------------------ the page and the Host
/**
 * The page on the Host's real voice calls. `hold(name, payload)` may give a promise a request waits for before it reaches
 * the Host (`before`) or before its answer comes back (`after`), and either may fail.
 */
async function both({ before = () => {}, after = () => {}, agent } = {}) {
  const host = mac({ agent });
  const log = [];
  host.voice.host.log = (line) => log.push(line);
  const links = [];
  host.voice.connect = () => { const link = { ready: Promise.resolve(), closed: false, sent: [], send(type, body = {}) { link.sent.push({ type, ...body }); return true; }, close() { link.closed = true; }, of: (type) => link.sent.filter((event) => event.type === type) }; links.push(link); return link; };
  const requests = [];
  const answer = (name, payload) => { try { return { ok: true, value: name === 'voiceAct' ? host.voice.act(payload) : host.voice.sound(payload) }; } catch (error) { return { ok: false, error: { code: `modelgo/${error.code}` } }; } };
  const later = [];
  const it = await page({ timers: { setInterval: () => 1, clearInterval() {}, setTimeout: (run) => { later.push(run); return later.length; }, clearTimeout() {} }, host: {
    open: (payload, signal) => host.voice.open(payload, signal, new Request('http://dsh.internal/x', { headers: { host: '127.0.0.1:5140' } })),
    answer: async (name, payload) => { requests.push({ name, ...payload }); await before(name, payload); const result = answer(name, payload); await after(name, payload); return result; },
  } });
  const settle = async () => { await soon(30); await turns(); await it.bar.settle(); };
  const begin = async () => { await it.start(); await settle(); };
  await begin();
  const mic = () => it.bar.find((node) => /mgo-voice-mic/.test(node.props.className ?? ''))[0].props;
  return Object.assign(it, {
    host, log, links, requests, settle, begin, mic, later,
    press: async (what) => { host.program.say({ do: what }); await settle(); },
    /** As a client of DSH that is not this page. */
    other: (payload) => answer('voiceAct', { callId: host.voice.call.id, ...payload }),
    /** What the voice model was given since the last look. */
    heard: () => { const all = heard(links.at(-1)); const fresh = all.slice(it.seen ?? 0); it.seen = all.length; return fresh; },
    /** Whether the microphone is on: on the page, on the Host, on the bar, and the track itself. */
    stands: () => [mic()['aria-checked'], !host.voice.call.muted, host.program.last.mic, it.tracks.at(-1).enabled !== false],
    done: () => host.voice.close(),
  });
}
const ON = [true, true, true, true];
const OFF = [false, false, false, false];

test('off and on in the page: what was not sent yet is gone, also half a piece, and new sound goes out', async (t) => {
  const it = await both();
  t.after(it.done);
  assert.deepEqual(it.stands(), ON);
  await it.speak(0.4, 80);
  const { tap } = it.contexts.find((context) => context.tap && context.state !== 'closed');
  const half = (level) => tap.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(160).fill(level) } });
  half(0.4);
  it.mic().onClick({ isTrusted: true });
  await it.settle();
  assert.deepEqual(it.stands(), OFF);
  it.mic().onClick({ isTrusted: true });
  await it.settle();
  assert.deepEqual(it.stands(), ON);
  half(0);
  await it.speak(0, 100);
  assert.deepEqual([...new Set(it.heard())], [0], 'nothing of before');
  await it.speak(0.4, 100);
  assert.ok(it.heard().some(Boolean));
});

test('a piece that did not go through is not said again after it was turned off', async (t) => {
  let fail;
  const it = await both({ before: (name) => (name === 'voiceSound' && fail ? new Promise((_, reject) => { fail = () => reject(new Error('network')); }) : undefined) });
  t.after(it.done);
  fail = true;
  await it.speak(0.4, 100);
  const failed = fail;
  assert.equal(typeof failed, 'function', 'it is on its way');
  await it.speak(0.4, 60);
  fail = undefined;
  it.mic().onClick({ isTrusted: true }); await it.settle();
  await it.speak(0.4, 60);
  it.mic().onClick({ isTrusted: true }); await it.settle();
  assert.deepEqual(it.stands(), ON);
  failed();
  await it.settle();
  await it.speak(0, 200);
  const got = it.heard();
  assert.ok(got.length && !got.some(Boolean), String(got));
  // Without the switch it is said again, as before.
  fail = true;
  await it.speak(0.4, 100);
  const again = fail;
  fail = undefined;
  again();
  await it.settle(); await it.speak(0, 100);
  assert.ok(it.heard().some(Boolean));
});

test('a piece on its way while it was turned off and on again arrives as silence', async (t) => {
  let release;
  let hold = false;
  const it = await both({ before: (name) => (name === 'voiceSound' && hold ? new Promise((resolve) => { release = resolve; }) : undefined) });
  t.after(it.done);
  hold = true;
  await it.speak(0.4, 100);
  hold = false;
  it.mic().onClick({ isTrusted: true }); await it.settle();
  it.mic().onClick({ isTrusted: true }); await it.settle();
  assert.deepEqual(it.stands(), ON);
  release(); await it.settle();
  assert.deepEqual(it.heard(), [0]);
});

test('on is only for the window with the call: another client of DSH can turn it off, and not on', async (t) => {
  const it = await both();
  t.after(it.done);
  const panel = createPanel({ voice: it.host.voice, settings: () => ({}) });
  const route = (name) => panelRoutes(panel, import.meta.dirname, null, it.host.voice).find((one) => one.path === `/api/modelgo.${name}`);
  const ask = async (name, payload = {}) => (await (await route(name).fetch(new Request('http://dsh.internal/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', method: `modelgo.${name}`, rpcId: 'r', payload }) }))).json()).result;
  const { value: { call } } = await ask('voiceInfo');
  assert.equal((await ask('voiceAct', { callId: call.id, action: 'mute' })).ok, true);
  await it.settle();
  assert.deepEqual(it.stands(), OFF);
  const { turn } = (await ask('voiceInfo')).value.call;
  for (const pass of [undefined, null, '', call.id, 'x', {}, ['x']]) for (const action of ['unmute', 'resume']) {
    const result = await ask('voiceAct', { callId: call.id, action, pass, turn });
    assert.deepEqual([result.ok, result.error?.code], [false, 'modelgo/NOT_YOURS'], `${action} with ${JSON.stringify(pass)}`);
  }
  await it.settle(); await it.speak(0.4, 200);
  assert.deepEqual(it.stands(), OFF);
  assert.ok(!it.heard().some(Boolean));
});

test('the word that turns it on is in the call\'s own answer and nowhere else', async (t) => {
  const it = await both();
  t.after(it.done);
  await it.press('mic-off'); await it.press('mic-on'); await it.press('stop');
  it.mic().onClick({ isTrusted: true }); await it.settle();
  const { pass } = it.host.voice;
  assert.ok(typeof pass === 'string' && pass.length >= 32);
  assert.ok(it.requests.some((one) => one.action === 'unmute' && one.pass === pass));
  assert.ok(it.requests.filter((one) => one.pass !== undefined).every((one) => ['unmute', 'resume'].includes(one.action)));
  for (const [where, what] of Object.entries({ state: it.host.voice.info(), view: it.host.voice.call.view(), bar: it.host.program.got, log: it.log, page: it.bar.text() })) assert.ok(!JSON.stringify(what).includes(pass), where);
  it.done();
  assert.equal(it.host.voice.pass, undefined, 'it ends with the call');
});

test('pressed on the floating bar: off by the Host, on by the window with the call, which has the last word', async (t) => {
  const it = await both();
  t.after(it.done);
  await it.speak(0.4, 80);
  await it.press('mic-off');
  assert.deepEqual(it.stands(), OFF);
  await it.speak(0.4, 200);
  assert.ok(!it.heard().some(Boolean));
  const { length } = it.requests;
  await it.press('mic-on');
  assert.deepEqual(it.stands(), ON);
  assert.deepEqual(it.requests.slice(length).map(({ action }) => action), ['unmute'], 'through the page');
  await it.speak(0.4, 200);
  assert.ok(it.heard().some(Boolean));
  // On and at once off again, before the page has heard of either.
  await it.press('mic-off');
  it.host.program.say({ do: 'mic-on' }); it.host.program.say({ do: 'mic-off' });
  await it.settle();
  assert.deepEqual(it.stands(), OFF);
});

test('in a pause the floating bar has the page open its microphone again', async (t) => {
  const it = await both();
  t.after(it.done);
  const { call } = it.host.voice;
  call.task.become('running');
  it.mic().onClick({ isTrusted: true }); await it.settle();
  call.pause(); await it.settle();
  assert.equal(it.tracks[0].stopped, true);
  await it.press('mic-on');
  assert.deepEqual([it.tracks.length, it.tracks[1].stopped], [2, undefined]);
  assert.deepEqual(it.stands(), ON);
  // Turned off by somebody between the press and its arrival: it stays closed.
  call.pause(); await it.settle();
  it.host.program.say({ do: 'mic-on' });
  it.other({ action: 'mute' });
  await it.settle();
  assert.deepEqual([call.mic, it.tracks.at(-1).stopped], [false, true]);
  // The same while the page still waits for the microphone after a click of its own.
  let open;
  it.gate = new Promise((resolve) => { open = resolve; });
  await it.click('继续通话');
  it.other({ action: 'mute' }); await it.settle();
  open(); await it.settle();
  assert.deepEqual([call.mic, it.tracks.at(-1).stopped], [false, true]);
  await it.click('继续通话'); await it.settle();
  assert.deepEqual(it.stands(), ON);
});

test('the state of the call never turns the page\'s microphone on, and a click made by a script does not either', async () => {
  const it = await page();
  const mic = () => it.bar.find((node) => /mgo-voice-mic/.test(node.props.className ?? ''))[0].props;
  await it.open();
  await it.say({ t: 'view', view: base({ muted: true, turn: 1 }) });
  await it.say({ t: 'view', view: base({ turn: 2 }) }, { t: 'view', view: base({ turn: 3 }) });
  assert.deepEqual([it.tracks[0].enabled, mic()['aria-checked']], [false, false]);
  await it.speak(0.4, 200);
  assert.ok(it.sounds().length && !it.sounds().some(({ data }) => loudIn(data)));
  const asked = () => it.acts().filter(({ action }) => /^(unmute|resume)$/.test(action)).length;
  for (const event of [undefined, {}, { isTrusted: false }, { isTrusted: true, nativeEvent: { isTrusted: false } }]) { mic().onClick(event); await turns(); }
  assert.equal(asked(), 0);
  await it.say({ t: 'view', view: base({ phase: 'paused', mic: false, turn: 3, task: task() }) });
  const [go] = it.bar.find((node, text) => node.type === 'button' && text === '继续通话');
  for (const event of [undefined, { isTrusted: false }]) { go.props.onClick(event); await turns(); }
  assert.deepEqual([asked(), it.tracks.length], [0, 1]);
  go.props.onClick({ isTrusted: false, nativeEvent: { isTrusted: true } }); await turns();
  assert.deepEqual([asked(), it.tracks.length], [1, 2]);
});

test('a late answer of the call before does nothing to this one: neither its display, nor its microphone, nor its sound', async (t) => {
  for (const [action, early] of [['mute', true], ['mute', false], ['unmute', false]]) {
    let release;
    let hold = false;
    const it = await both({ after: (name, payload) => (hold && payload.action === action ? new Promise((resolve) => { release = resolve; }) : undefined) });
    t.after(it.done);
    if (action === 'unmute') { it.mic().onClick({ isTrusted: true }); await it.settle(); }
    hold = true;
    it.mic().onClick({ isTrusted: true }); await it.settle();
    hold = false;
    await it.click('结束通话'); await it.settle();
    if (early) await it.start(); else await it.begin();
    if (action === 'unmute') { it.mic().onClick({ isTrusted: true }); await it.settle(); }
    release(); await it.settle();
    it.seen = 0;
    await it.speak(0.4, 200);
    const on = action === 'mute';
    assert.deepEqual(it.stands(), on ? ON : OFF, action);
    assert.equal(it.heard().some(Boolean), on, action);
    assert.match(it.bar.text(), on ? /正在听/ : /已停止收音/);
  }
});

test('turned on here and off on the floating bar meanwhile: whichever answer comes last, off stays', async (t) => {
  for (const where of ['before', 'after']) {
    let release;
    const it = await both({ [where]: (name, payload) => (payload.action === 'unmute' ? new Promise((resolve) => { release = resolve; }) : undefined) });
    t.after(it.done);
    await it.press('mic-off');
    it.mic().onClick({ isTrusted: true }); await it.settle();
    await it.press('mic-off');
    // On the way back it had been turned on, and the bar turns it off again.
    release(); await it.settle();
    assert.deepEqual(it.stands(), OFF, where);
    await it.speak(0.4, 200);
    assert.ok(!it.heard().some(Boolean), where);
    assert.match(it.bar.text(), /已停止收音/);
  }
});

test('turned on and off again here before the answer: off stays, on both sides', async (t) => {
  let release;
  const it = await both({ after: (name, payload) => (payload.action === 'unmute' ? new Promise((resolve) => { release = resolve; }) : undefined) });
  t.after(it.done);
  it.mic().onClick({ isTrusted: true }); await it.settle();
  it.mic().onClick({ isTrusted: true }); await it.settle();
  it.client.calls.length = 0;
  // The page still shows off; what turns it off for sure is anybody's word.
  it.other({ action: 'mute' }); await it.settle();
  release(); await it.settle();
  assert.deepEqual(it.stands(), OFF);
});

test('off that did not reach the Host is off here all the same, and is said again until it has', async (t) => {
  let fail = false;
  const it = await both({ before: (name, payload) => { if (fail && payload.action === 'mute') throw new Error('network'); } });
  t.after(it.done);
  fail = true;
  it.mic().onClick({ isTrusted: true }); await it.settle();
  assert.deepEqual([it.mic()['aria-checked'], it.tracks[0].enabled], [false, false]);
  await it.speak(0.4, 200);
  assert.ok(!it.heard().some(Boolean));
  // Again a moment later, and with each state of the call that shows the Host still wrong.
  const count = () => it.requests.filter(({ action }) => action === 'mute').length;
  assert.equal(count(), 1);
  it.later.splice(0).forEach((run) => run()); await it.settle();
  assert.equal(count(), 2);
  fail = false;
  it.host.voice.call.show(); await it.settle();
  assert.deepEqual([it.stands(), count()], [OFF, 3]);
  it.later.splice(0).forEach((run) => run()); it.host.voice.call.show(); await it.settle();
  assert.equal(count(), 3);
});

test('an "on" whose answer was lost: the page stays off, and the Host is told so', async (t) => {
  let fail = false;
  const it = await both({ after: (name, payload) => { if (fail && payload.action === 'unmute') throw new Error('network'); } });
  t.after(it.done);
  it.mic().onClick({ isTrusted: true }); await it.settle();
  fail = true;
  it.mic().onClick({ isTrusted: true }); await it.settle();
  assert.deepEqual(it.stands(), OFF);
  fail = false;
  it.mic().onClick({ isTrusted: true }); await it.settle();
  assert.deepEqual(it.stands(), ON);
});

// ------------------------------------------------------------ on the floating bar
test('the bar says how the microphone stands', () => {
  const view = (more) => ({ phase: 'listening', mic: true, task: { state: 'idle', open: false }, ...more });
  assert.deepEqual(barState(view({ muted: true })), ['deaf', 'wait']);
  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const words = barWords(lang);
    for (const [more, on] of [[{}, true], [{ muted: true }, false], [{ mic: false }, false]]) {
      const { mic, micText } = barMessage(view(more), lang);
      assert.deepEqual([mic, micText], [on, on ? words.micOn : words.micOff]);
    }
  }
});

test('on the bar one release of the mouse button counts once, whatever it pressed, and only on the switch turns it on', () => {
  const out = [];
  const box = { origin: { x: 14, y: 14 }, size: { width: 34, height: 19 } };
  const context = { state: { mic: true }, tell: (what) => out.push(what), panel: { windowNumber: 7 }, mic: { frame: box }, app: {}, $: { NSProcessInfo: { processInfo: { systemUptime: 100 } }, CGEventGetIntegerValueField: (event) => event.pid } };
  const cut = (from, to) => BAR_SCRIPT.slice(BAR_SCRIPT.indexOf(from), BAR_SCRIPT.indexOf(to, BAR_SCRIPT.indexOf(from)));
  const handler = (name) => cut(`'${name}:': {`, '\n').replace(/^.*implementation: /, '').replace(/ \},$/, '');
  vm.runInNewContext(`${cut('let used = 0', 'ObjC.registerSubclass')}\nvar pressMic = ${handler('mic')}, pressStop = ${handler('stop')};`, context);
  let time = 99;
  const event = (more = {}) => { time += 0.01; context.app.currentEvent = { isNil: () => false, type: 2, timestamp: time, windowNumber: 7, locationInWindow: { x: 20, y: 20 }, CGEvent: { pid: 0 }, ...more }; };
  const mic = (on) => { context.state.mic = on; out.length = 0; context.pressMic(); return out[0]; };
  event(); assert.equal(mic(true), 'mic-off');
  assert.equal(mic(false), undefined, 'the release that turned it off');
  event(); context.pressStop();
  assert.equal(mic(false), undefined, 'the one that pressed stop');
  event(); assert.equal(mic(false), 'mic-on');
  assert.equal(mic(false), undefined);
  for (const [what, more] of [['made by a program', { CGEvent: { pid: 4242 } }], ['beside the switch', { locationInWindow: { x: 150, y: 60 } }], ['in another window', { windowNumber: 8 }], ['a press, not a release', { type: 1 }], ['long ago', { timestamp: 98 }]]) { event(more); assert.equal(mic(false), undefined, what); }
  context.app.currentEvent = { isNil: () => true };
  assert.equal(mic(false), undefined);
  assert.equal(mic(true), 'mic-off', 'off is for everybody');
});
