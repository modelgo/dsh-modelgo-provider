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
import { Clock, startCall } from './support/voice.js';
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
 * the Host (`before`) or before its answer comes back (`after`), and either may fail. The page's timers are due when the
 * test says so (`due`), or by `clock`.
 */
async function both({ before = () => {}, after = () => {}, agent, worklet, clock } = {}) {
  const host = mac({ agent });
  const log = [];
  host.voice.host.log = (line) => log.push(line);
  const links = [];
  host.voice.connect = (_site, { onEvent, onClose }) => { const link = { ready: Promise.resolve(), closed: false, sent: [], event: (type, body = {}) => onEvent({ type, ...body }), drop() { link.closed = true; onClose(); }, send(type, body = {}) { link.sent.push({ type, ...body }); return true; }, close() { link.closed = true; }, of: (type) => link.sent.filter((event) => event.type === type) }; links.push(link); return link; };
  const requests = [];
  const answer = (name, payload) => { try { return { ok: true, value: name === 'voiceAct' ? host.voice.act(payload) : host.voice.sound(payload) }; } catch (error) { return { ok: false, error: { code: `modelgo/${error.code}` } }; } };
  const later = [];
  const it = await page({ worklet, timers: { setInterval: () => 1, clearInterval() {}, ...(clock ? { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout } : { setTimeout: (run) => { later.push(run); return later.length; }, clearTimeout() {} }) }, host: {
    open: (payload, signal) => host.voice.open(payload, signal, new Request('http://dsh.internal/x', { headers: { host: '127.0.0.1:5140' } })),
    answer: async (name, payload) => { requests.push({ name, ...payload }); await before(name, payload); const result = answer(name, payload); await after(name, payload); return result; },
  } });
  const settle = async () => { await soon(30); await turns(); await it.bar.settle(); };
  const begin = async () => { await it.start(); await settle(); };
  await begin();
  const mic = () => it.bar.find((node) => /mgo-voice-mic/.test(node.props.className ?? ''))[0].props;
  return Object.assign(it, {
    host, log, links, requests, settle, begin, mic, later,
    press: async (what, turn) => { host.program.say(what === 'mic-on' ? { do: what, turn: turn ?? host.program.last.turn } : { do: what }); await settle(); },
    /** The user's click on the switch, and all that comes of it. */
    flip: async () => { mic().onClick({ isTrusted: true }); await settle(); },
    /** Nobody was heard by the voice model, on any connection, while `run` ran. */
    async silent(run, what) {
      const from = links.map((link) => link.sent.length);
      await run();
      const loud = links.flatMap((link, i) => heard({ of: (type) => link.sent.slice(from[i] ?? 0).filter((event) => event.type === type) })).filter(Boolean);
      assert.deepEqual(loud, [], what);
    },
    /** The timers of the page that are due by now. */
    due: async () => { later.splice(0).forEach((run) => run()); await settle(); },
    pcm: (n = 1) => links.at(-n).of('input_audio_buffer.append').length,
    /** As a client of DSH that is not this page. */
    other: (payload) => answer('voiceAct', { callId: host.voice.call.id, ...payload }),
    /** What the voice model was given since the last look. */
    heard: () => { const all = heard(links.at(-1)); const fresh = all.slice(it.seen ?? 0); it.seen = all.length; return fresh; },
    /** Whether the microphone is on: on the page, on the Host, on the bar, and the track itself. */
    stands: () => [mic()['aria-checked'], host.voice.call.mic && !host.voice.call.muted, host.program.last.mic, it.tracks.at(-1).enabled !== false && !it.tracks.at(-1).stopped],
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
  it.host.program.say({ do: 'mic-on', turn: it.host.program.last.turn }); it.host.program.say({ do: 'mic-off' });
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
  assert.equal(it.mic().disabled, false, 'and the switch in the window can do the same');
  await it.press('mic-on');
  assert.deepEqual([it.tracks.length, it.tracks[1].stopped], [2, undefined]);
  assert.deepEqual(it.stands(), ON);
  // Turned off by somebody between the press and its arrival: it stays closed.
  call.pause(); await it.settle();
  it.host.program.say({ do: 'mic-on', turn: it.host.program.last.turn });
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
  // Going on with the call is not turning it on: somebody turned it off.
  await it.silent(async () => { await it.click('继续通话'); await it.settle(); await it.speak(0.4, 200); }, 'gone on, still off');
  assert.deepEqual([it.stands(), call.phase, it.tracks.at(-1).stopped], [OFF, 'live', undefined]);
  await it.flip();
  assert.deepEqual(it.stands(), ON);
  // Paused with it on, it goes on with it on; and from a pause the switch itself turns it on.
  call.pause(); await it.settle();
  await it.click('继续通话'); await it.settle();
  assert.deepEqual(it.stands(), ON);
  await it.flip(); call.pause(); await it.settle(); await it.flip();
  assert.deepEqual(it.stands(), ON);
  await it.speak(0.4, 100);
  assert.ok(it.heard().some(Boolean));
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
  const it = await both({ before: (name, payload) => { if (fail && (payload.action === 'mute' || fail === 'all')) throw new Error('network'); } });
  t.after(it.done);
  fail = 'all';
  await it.flip();
  assert.deepEqual([it.mic()['aria-checked'], it.tracks[0].enabled, it.mic()['aria-busy']], [false, false, true]);
  assert.match(it.bar.text(), /正在关闭麦克风/, 'it does not say that it is off yet');
  assert.doesNotMatch(it.bar.text(), /已停止收音/);
  // A second later again, and not before.
  const count = () => it.requests.filter(({ action }) => action === 'mute').length;
  it.host.voice.call.show(); await it.settle();
  assert.equal(count(), 1);
  await it.due();
  assert.equal(count(), 2);
  fail = false;
  await it.due();
  assert.deepEqual([it.stands(), count(), it.mic()['aria-busy']], [OFF, 3, false]);
  assert.match(it.bar.text(), /已停止收音/);
  await it.due(); it.host.voice.call.show(); await it.settle();
  assert.equal(count(), 3);
  // Where that word never arrives, the silence that goes out instead of the sound says it.
  await it.flip();
  assert.deepEqual(it.stands(), ON);
  fail = true;
  await it.flip();
  assert.deepEqual(it.stands(), [false, true, true, false]);
  await it.silent(() => it.speak(0.4, 200)); await it.settle();
  assert.deepEqual([it.stands(), it.mic()['aria-busy']], [OFF, false]);
  fail = false;
  await it.flip();
  assert.deepEqual(it.stands(), ON, 'and it can be turned on again');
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

// ------------------------------------------------------------ off is off, whatever happens meanwhile
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const until = async (check, what) => { for (const end = Date.now() + 5000; !check();) { if (Date.now() > end) throw new Error(`waited in vain: ${what}`); await wait(5); } };

test('the connection is made again while the word "off" is still on its way: nothing from before goes out, and all then say off', async (t) => {
  // `lost`: that word never arrives; `held`: it waits, and so does everything else but the answer to the Host's question.
  for (const way of ['lost', 'held']) {
    let away = false;
    const held = [];
    const it = await both({ before: (name, payload) => { if (!away || payload.action === 'checked') return undefined; if (way === 'lost') throw new Error('network'); return new Promise((resolve) => { held.push(resolve); }); } });
    t.after(it.done);
    it.links[0].drop();
    await it.speak(0.4, 200); await it.settle();
    assert.ok(it.host.voice.call.ring.some(({ data }) => loudIn(data)), 'the Host keeps what the voice model has not heard');
    away = true;
    await it.silent(async () => {
      await it.flip();
      assert.deepEqual([it.mic()['aria-checked'], it.mic()['aria-busy'], it.tracks[0].enabled], [false, true, false], way);
      await it.speak(0.4, 100);
      await until(() => it.links.length === 2 && it.host.voice.call.phase === 'live', 'the new connection');
      await it.settle();
    }, way);
    assert.deepEqual(it.stands(), OFF, way);
    assert.equal(it.mic()['aria-busy'], false);
    away = false;
    await it.silent(async () => { for (const go of held) go(); await it.due(); }, 'what was held up');
    assert.deepEqual(it.stands(), OFF, way);
    await it.flip();
    assert.deepEqual(it.stands(), ON, way);
    await it.speak(0.4, 200); await it.settle();
    assert.ok(it.heard().some(Boolean), way);
  }
});

test('without the page\'s word nothing is said again: the user is asked to say it again; and only its own window can give it', async (t) => {
  const call = startCall({ silent: true });
  await call.call.start();
  call.link.event('input_audio_buffer.speech_started');
  await call.clock.pass(300); call.call.audio(PCM); call.link.drop();
  await call.clock.pass(520);
  assert.deepEqual(call.of('check').map(({ n }) => n), [1]);
  assert.equal(call.view.phase, 'reconnecting');
  await call.clock.pass(5000);
  assert.deepEqual([heard(call.link), call.view.phase], [[], 'listening']);
  assert.ok(call.link.notices().some((text) => text.includes(SAY_AGAIN)));

  let held;
  const it = await both({ before: (name, payload) => (payload.action === 'checked' ? new Promise((resolve) => { held = resolve; }) : undefined) });
  t.after(it.done);
  it.links[0].drop();
  await it.speak(0.4, 100); await it.settle();
  await until(() => held, 'the question');
  assert.equal(it.other({ action: 'checked', n: 1, muted: false, turn: 0 }).error.code, 'modelgo/NOT_YOURS');
  // Said that it is on, and turned off by somebody before that arrives.
  it.other({ action: 'mute' }); held();
  await until(() => it.host.voice.call.phase === 'live', 'the new connection'); await it.settle();
  assert.deepEqual([heard(it.links[1]).filter(Boolean), it.stands()], [[], OFF]);
});

test('with the microphone on, what was said while the connection was gone is said again as before', async (t) => {
  const it = await both();
  t.after(it.done);
  it.links[0].drop();
  await it.speak(0.4, 200);
  await until(() => it.links.length === 2 && it.host.voice.call.phase === 'live', 'the new connection'); await it.settle();
  assert.deepEqual(heard(it.links[1]).map(Boolean), [true, true]);
});

test('off through everything at once: a new connection, the planned change, a pause, a failed piece, quick clicks, another window', async (t) => {
  let fail = false;
  const it = await both({ before: (name) => { if (fail && name === 'voiceSound') throw new Error('network'); } });
  t.after(it.done);
  const { call } = it.host.voice;
  await it.speak(0.4, 300);
  fail = true; await it.speak(0.4, 100); fail = false;
  await it.flip();
  assert.deepEqual(it.stands(), OFF);
  const still = (what) => { assert.deepEqual(it.stands(), OFF, what); assert.equal(it.tracks.filter((track) => !track.stopped && track.enabled !== false).length, 0, what); };
  await it.silent(async () => {
    await it.speak(0.4, 200); still('a failed piece');
    it.links.at(-1).drop(); await it.speak(0.4, 100);
    await until(() => it.links.length === 2 && call.phase === 'live', 'the new connection'); await it.speak(0.4, 100); still('a new connection');
    call.linkAt -= 290_000; await until(() => it.links.length === 3 && call.link === it.links[2], 'the change'); await it.speak(0.4, 100); await it.settle(); still('the planned change');
    call.task.become('running'); call.pause(); await it.settle();
    await it.click('继续通话'); await it.settle(); await it.speak(0.4, 200); still('a pause');
    for (const action of ['unmute', 'resume', 'mute']) it.other({ action, turn: call.turn, on: true });
    await it.settle(); await it.speak(0.4, 100); still('another client');
  });
  // On and off in one go, an odd and an even number of times: the last one counts, and nothing from in between gets out late.
  for (const clicks of [2, 3, 4, 5]) {
    for (let i = 0; i < clicks; i += 1) { it.mic().onClick({ isTrusted: true }); await it.bar.settle(); await it.speak(0.4, 20); }
    await it.settle();
    const [on] = it.stands();
    assert.deepEqual(it.stands(), on ? ON : OFF, `${clicks} clicks`);
    if (on) await it.flip();
    await it.silent(async () => { await it.speak(0.4, 200); await it.settle(); }, `${clicks} clicks`);
    still(`${clicks} clicks`);
  }
  await it.flip();
  assert.deepEqual(it.stands(), ON);
});

test('two windows: the other one has no call and no way to turn this one on; a reload ends the call with all it kept', async (t) => {
  const it = await both();
  t.after(it.done);
  await it.flip();
  const { voice } = it.host;
  const answer = (name, payload) => { try { return { ok: true, value: name === 'voiceAct' ? voice.act(payload) : voice.sound(payload) }; } catch (error) { return { ok: false, error: { code: `modelgo/${error.code}` } }; } };
  const second = await page({ host: { open: (payload, signal) => { try { return voice.open(payload, signal); } catch (error) { return Response.json({ result: { ok: false, error: { code: `modelgo/${error.code}` } } }); } }, answer: async (name, payload) => answer(name, payload) } });
  await it.silent(async () => {
    await second.start(); await it.settle(); await second.bar.settle();
    assert.match(second.bar.text(), /已经有一个通话/);
    assert.equal(second.tracks[0].stopped, true);
    // Sound from elsewhere, for this call.
    assert.equal(answer('voiceSound', { callId: voice.call.id, turn: 99, data: PCM }).value.muted, true);
    assert.deepEqual(it.stands(), OFF);
  });
  await it.flip();
  const { call } = voice;
  it.links[0].drop(); await it.speak(0.4, 200);
  assert.ok(call.ring.length);
  await it.silent(async () => {
    it.reload(); await it.settle();
    assert.deepEqual([call.over, call.ring.length, voice.call, voice.pass], [true, 0, undefined, undefined]);
    await wait(700);
    assert.equal(it.links.length, 1);
  });
});

// ------------------------------------------------------------ the last word is the one that counts
test('on, pressed here before the last "off", never comes after it', async (t) => {
  // Off here, whose word is held up; on here; then off on the floating bar; then the first word arrives.
  for (const last of ['bar', 'window']) {
    let release;
    const it = await both({ before: (name, payload) => (payload.action === 'mute' && !release ? new Promise((resolve) => { release = resolve; }) : undefined) });
    t.after(it.done);
    await it.flip(); await it.flip();
    if (last === 'bar') await it.press('mic-off'); else it.other({ action: 'mute' });
    await it.settle();
    release(); await it.settle(); await it.due();
    assert.deepEqual(it.stands(), OFF, last);
    await it.silent(async () => { await it.speak(0.4, 200); await it.settle(); }, last);
    await it.flip();
    assert.deepEqual(it.stands(), ON, `${last}: and on again`);
  }
  // Off here has arrived, its answer has not; on here; off by another window.
  let release;
  const it = await both({ after: (name, payload) => (payload.action === 'mute' && !release ? new Promise((resolve) => { release = resolve; }) : payload.action === 'unmute' ? wait(20) : undefined) });
  t.after(it.done);
  await it.flip();
  it.mic().onClick({ isTrusted: true }); it.other({ action: 'mute' });
  release(); await wait(40); await it.settle();
  assert.deepEqual(it.stands(), OFF);
  await it.silent(async () => { await it.speak(0.4, 200); await it.settle(); });
});

test('on, pressed on the floating bar, counts for what the bar showed: held up on its way, it turns nothing on', async (t) => {
  const it = await both();
  t.after(it.done);
  await it.press('mic-off');
  const { turn } = it.host.program.last;
  assert.equal(turn, 1);
  // Its line is half written while it is turned on and off again in the window.
  it.host.program.stdout.emit('data', '{"do":"mic-on",');
  await it.flip(); await it.flip();
  assert.deepEqual(it.stands(), OFF);
  await it.silent(async () => { it.host.program.stdout.emit('data', `"turn":${turn}}\n`); await it.settle(); await it.speak(0.4, 200); });
  assert.deepEqual(it.stands(), OFF);
  await it.press('mic-on');
  assert.deepEqual(it.stands(), ON);
});

test('a word "off" from before it was turned on again is late, from this window; from anybody else it counts', async (t) => {
  let release;
  const it = await both({ before: (name, payload) => (payload.action === 'mute' && !release ? new Promise((resolve) => { release = resolve; }) : undefined) });
  t.after(it.done);
  await it.flip();
  // The silence has said it: so it is known, and can be turned on again, though the word itself is still on its way.
  await it.speak(0.4, 100); await it.settle();
  assert.deepEqual(it.stands(), OFF);
  await it.flip();
  assert.deepEqual(it.stands(), ON);
  release(); await it.settle();
  assert.deepEqual(it.stands(), ON);
  it.other({ action: 'mute' }); await it.settle();
  assert.deepEqual(it.stands(), OFF);
});

test('clicked again while it is being turned on: it is off, and stays so when the answer comes', async (t) => {
  let release;
  const it = await both({ after: (name, payload) => (payload.action === 'unmute' && !release ? new Promise((resolve) => { release = resolve; }) : undefined) });
  t.after(it.done);
  await it.flip(); await it.flip();
  assert.deepEqual([it.mic()['aria-checked'], it.mic()['aria-busy'], it.tracks[0].enabled], [false, true, false]);
  await it.flip();
  await it.silent(async () => { release(); await it.settle(); await it.speak(0.4, 200); });
  assert.deepEqual(it.stands(), OFF);
  await it.flip();
  assert.deepEqual(it.stands(), ON);
});

test('"go on" whose answer was lost: the three agree afterwards, whether it had arrived or not', async (t) => {
  for (const arrived of [true, false]) {
    let fail = false;
    const lose = (name, payload) => { if (fail && payload.action === 'resume') throw new Error('network'); };
    const it = await both(arrived ? { after: lose } : { before: lose });
    t.after(it.done);
    const { call } = it.host.voice;
    call.task.become('running'); call.pause(); await it.settle();
    fail = true;
    await it.click('继续通话'); await it.settle();
    fail = false;
    assert.deepEqual(it.stands().slice(0, 3), [false, false, false]);
    if (arrived) assert.deepEqual([call.phase, it.tracks.at(-1).enabled, it.tracks.at(-1).stopped], ['live', false, undefined]);
    else assert.deepEqual([call.phase, it.tracks.at(-1).stopped], ['paused', true]);
    await it.flip();
    assert.deepEqual(it.stands(), ON);
    await it.speak(0.4, 200); await it.settle();
    assert.ok(it.heard().some(Boolean));
  }
});

test('sound on its way before a pause is not for the connection after it', async (t) => {
  let release;
  const it = await both({ before: (name) => (name === 'voiceSound' && !release ? new Promise((resolve) => { release = resolve; }) : undefined) });
  t.after(it.done);
  const { call } = it.host.voice;
  await it.speak(0.4, 100);
  call.task.become('running'); call.pause(); await it.settle();
  await it.click('继续通话'); await it.settle();
  assert.deepEqual(it.stands(), ON);
  await it.silent(async () => { release(); await it.settle(); });
  await it.speak(0.4, 200); await it.settle();
  assert.ok(it.heard().some(Boolean));
});

test('a piece the browser recorded before "off" and hands over after "on" is not sent, in either way of recording', async (t) => {
  for (const worklet of [true, false]) {
    const it = await both({ worklet });
    t.after(it.done);
    const early = it.record(0.4, 200);
    it.now += 0.2;
    await it.flip(); await it.flip();
    assert.deepEqual(it.stands(), ON);
    it.now += 1;
    await it.silent(async () => { early(); await it.settle(); await it.speak(0, 200); await it.settle(); }, String(worklet));
    await it.speak(0.4, 200); await it.settle();
    assert.ok(it.heard().some(Boolean), String(worklet));
  }
});

/** Holds the call's own lines of kind `view` back until the returned function lets them go. */
const holdViews = (call) => { const { emit } = call; const kept = []; call.emit = (line) => (line.t === 'view' ? kept.push(line) : emit(line)); return () => { call.emit = emit; kept.forEach((line) => emit(line)); }; };
const tracksOpen = (it) => it.tracks.filter((track) => !track.stopped && track.enabled !== false).length;

test('turned on or gone on, and the answer is late: the silence sent meanwhile does not turn it off again', async (t) => {
  for (const action of ['unmute', 'resume']) for (const end of ['on', 'clicked off', 'off on the bar', 'the line breaks']) {
    const what = `${action}, ${end}`;
    let release;
    let hold = false;
    const it = await both({ after: (name, payload) => (hold && payload.action === action ? new Promise((resolve) => { release = resolve; }) : undefined) });
    t.after(it.done);
    const { call } = it.host.voice;
    if (action === 'unmute') await it.flip(); else { call.task.become('running'); call.pause(); await it.settle(); }
    hold = true;
    await it.silent(async () => {
      if (action === 'unmute') await it.flip(); else await it.click('继续通话');
      await it.settle();
      const { turn } = call;
      for (let i = 0; i < 5; i += 1) { await it.speak(0.4, 100); await it.settle(); }
      assert.deepEqual([call.muted, call.turn], [false, turn], `${what}: nobody turned it off`);
      assert.equal(tracksOpen(it), 0, what);
      if (end === 'clicked off') await it.flip();
      if (end === 'off on the bar') await it.press('mic-off');
      if (end === 'the line breaks') { const n = it.links.length; it.links.at(-1).drop(); await until(() => it.links.length > n && call.phase === 'live', 'the new connection'); await it.settle(); }
      if (/off/.test(end)) { await it.speak(0.4, 100); await it.settle(); assert.equal(call.muted, true, what); }
    }, what);
    hold = false;
    release(); await it.settle();
    if (/off/.test(end)) {
      await it.silent(async () => { await it.speak(0.4, 200); await it.settle(); }, what);
      assert.deepEqual(it.stands(), OFF, what);
      await it.flip();
    }
    assert.deepEqual(it.stands(), ON, what);
    it.seen = it.pcm();
    await it.speak(0.4, 200); await it.settle();
    assert.ok(it.heard().some(Boolean), what);
  }
});

test('while it is being turned on, the page answers the Host\'s question without turning it off', async () => {
  let answer;
  const it = await page({ acts: { unmute: () => new Promise((resolve) => { answer = resolve; }) } });
  await it.open();
  const mic = () => it.bar.find((node) => /mgo-voice-mic/.test(node.props.className ?? ''))[0].props;
  await it.say({ t: 'view', view: base({ muted: true, turn: 1 }) });
  mic().onClick({ isTrusted: true }); await turns();
  await it.say({ t: 'view', view: base({ turn: 2 }) }, { t: 'check', n: 1 });
  const said = it.acts().find(({ action }) => action === 'checked');
  assert.deepEqual([said.muted, said.turn], [true, undefined]);
  answer({ ok: true, value: { mic: true, muted: false, turn: 2 } }); await turns();
  await it.say({ t: 'check', n: 2 });
  assert.deepEqual(it.acts().filter(({ action }) => action === 'checked').map(({ muted, turn }) => [muted, turn])[1], [false, 2]);
  const call = startCall();
  await call.call.start();
  call.call.checks.set(9, () => {}); call.call.checked(9, true, undefined);
  assert.equal(call.view.muted, undefined);
});

test('a pause, or the end, stops the microphone from whichever answer the page hears of it first', async (t) => {
  for (const way of ['sound', 'mute']) {
    const it = await both();
    t.after(it.done);
    const { call } = it.host.voice;
    call.task.become('running'); await it.settle();
    const release = holdViews(call);
    call.pause(); it.host.voice.bar.tell(); await it.settle();
    if (way === 'sound') { await it.speak(0.4, 100); await it.settle(); } else await it.flip();
    assert.equal(it.tracks[0].stopped, true, way);
    assert.deepEqual(it.stands().slice(0, 1), [false]);
    const count = it.sounds().length;
    await it.speak(0.4, 200).catch(() => {}); await it.settle();
    assert.equal(it.sounds().length, count, `${way}: nothing more is recorded`);
    release(); await it.settle();
    await it.flip();
    assert.deepEqual(it.stands(), ON, `${way}: and on again`);
  }
  // Paused again while the page still opens it.
  let go;
  const it = await both({ after: (name, payload) => (payload.action === 'resume' && !go ? new Promise((resolve) => { go = resolve; }) : undefined) });
  t.after(it.done);
  const { call } = it.host.voice;
  call.task.become('running'); call.pause(); await it.settle();
  await it.click('继续通话'); await it.settle();
  call.pause(); await it.settle();
  assert.equal(it.tracks[1].stopped, true);
  go(); await it.settle();
  assert.equal(it.mic()['aria-checked'], false);
  await it.flip();
  assert.deepEqual(it.stands(), ON);

  // The call is over on the Host, and its last line is not here yet.
  const over = await both();
  t.after(over.done);
  const { emit } = over.host.voice.call;
  let last;
  over.host.voice.call.emit = (line) => { if (line.t === 'end') last = line; };
  over.host.voice.call.end('idle');
  over.host.voice.call = undefined;
  await over.speak(0.4, 100); await over.settle();
  assert.deepEqual([over.tracks[0].stopped, over.mic()['aria-checked']], [true, false]);
  emit(last); await over.settle();
  assert.doesNotMatch(over.bar.text(), /意外中断/);
});

test('a call starts from the user\'s own click only, and is silent until its switch is in sight', async () => {
  const it = await page();
  const [button] = it.button.find((node) => node.type === 'button');
  for (const event of [undefined, {}, { isTrusted: false }, { isTrusted: true, nativeEvent: { isTrusted: false } }]) { button.props.onClick(event); await turns(); }
  assert.deepEqual([it.tracks.length, it.fetches.length], [0, 0]);
  await it.start();
  const mic = () => it.bar.find((node) => /mgo-voice-mic/.test(node.props.className ?? ''))[0].props;
  const stands = () => [mic()['aria-checked'], it.tracks[0].enabled];
  assert.deepEqual([stands(), mic().disabled], [[false, false], true]);
  await it.say({ t: 'hello', callId: 'c1', pass: 'p1' });
  await it.speak(0.4, 300);
  assert.deepEqual([it.sounds().length, stands()], [0, [false, false]], 'no sound while the page says that it is off');
  await it.say({ t: 'view', view: base({ phase: 'connecting' }) });
  assert.deepEqual([stands(), mic().disabled, it.sounds().length], [[true, true], false, 0]);
  await it.speak(0.4, 100);
  assert.ok(it.sounds().some(({ data }) => loudIn(data)));
  mic().onClick({ isTrusted: true }); await turns();
  assert.equal(it.tracks[0].enabled, false, 'and it can be turned off while it connects');
  // Turned off elsewhere before the page showed anything: it never opens.
  const off = await page();
  await off.start();
  await off.say({ t: 'hello', callId: 'c1', pass: 'p1' }, { t: 'view', view: base({ muted: true, turn: 1 }) });
  await off.speak(0.4, 200);
  assert.deepEqual([off.tracks[0].enabled, off.sounds().some(({ data }) => loudIn(data))], [false, false]);
});

test('an error of the network that has a code is an answer that did not come, like any other', async (t) => {
  for (const arrived of [true, false]) {
    let fail = false;
    const lose = (name, payload) => { if (fail && (payload.action === 'resume' || name === 'voiceSound')) throw Object.assign(new Error('socket'), { code: 'ECONNRESET' }); };
    const it = await both(arrived ? { after: lose } : { before: lose });
    t.after(it.done);
    const { call } = it.host.voice;
    call.task.become('running'); call.pause(); await it.settle();
    fail = true;
    const release = holdViews(call);
    await it.click('继续通话'); await it.settle();
    release(); await it.settle();
    fail = false;
    assert.deepEqual([it.stands().slice(0, 3), tracksOpen(it)], [[false, false, false], 0], String(arrived));
    await it.flip();
    assert.deepEqual(it.stands(), ON, String(arrived));
    await it.speak(0.4, 200); await it.settle();
    assert.ok(it.heard().some(Boolean));
  }
  // The same for sound: it is said again with the next piece.
  let fail = true;
  const it = await both({ before: (name) => { if (fail && name === 'voiceSound') throw Object.assign(new Error('socket'), { code: 'ECONNRESET' }); } });
  t.after(it.done);
  await it.speak(0.4, 100); await it.settle();
  assert.equal(it.pcm(), 0);
  fail = false;
  await it.speak(0.4, 20); await it.settle();
  assert.equal(it.heard().reduce((sum, n) => sum + n, 0) > 3200, true);
});

test('a page from before the update is told to reload, in its language, and gets no call; the word for the switch stays needed', async () => {
  const host = mac();
  for (const [lang, words] of [['zh', /^请先刷新页面/], ['en', /^Reload this page first/], ['ja', /^先にページを再読み込み/], ['ko', /^먼저 페이지를 새로 고/], ['fr', /^Reload this page first/]]) {
    const response = host.voice.open({ sessionId: 's1', lang });
    const [line, ...more] = (await response.text()).trim().split('\n').map((text) => JSON.parse(text));
    assert.deepEqual([line.t, more.length, host.voice.call], ['end', 0, undefined]);
    assert.match(line.view.task.title, words);
    // As the page of 0.15 shows it: the same code draws the task there.
    if (lang !== 'zh') continue;
    const it = await page();
    await it.start(); await it.say(line);
    assert.match(it.bar.text(), /请先刷新页面/);
    assert.equal(it.tracks[0].stopped, true);
  }
});

test('with the microphone off nothing says that somebody is heard', async () => {
  const it = await page();
  await it.open({ phase: 'hearing' });
  assert.match(it.bar.text(), /正在听你说/);
  for (const more of [{ muted: true, turn: 1 }, { mic: false, turn: 2 }]) {
    await it.say({ t: 'view', view: base({ phase: 'hearing', ...more }) });
    assert.doesNotMatch(it.bar.text(), /正在听/);
    assert.match(it.bar.text(), /已停止收音/);
    assert.deepEqual(barState({ ...base({ phase: 'hearing', ...more }) }), ['deaf', 'wait']);
  }
  assert.deepEqual(barState(base({ phase: 'hearing' })), ['hearing', 'hear']);
});

test('stop falls back to DSH\'s own only for a voice task that is under way', async (t) => {
  for (const [state, cancels] of [[undefined, 0], ['queued', 0], ['finished', 0], ['running', 1], ['waiting', 1]]) for (const from of ['bar', 'window']) {
    const it = await both();
    t.after(it.done);
    const { call } = it.host.voice;
    // No agent to stop here.
    it.host.voice.host.agent = () => undefined;
    if (state) call.task.become(state);
    await it.settle();
    if (from === 'bar') await it.press('stop');
    else { it.links[0].event('response.created', { response: { id: 'a' } }); it.links[0].event('response.audio.delta', { response_id: 'a', delta: it.sound.data }); await it.settle(); it.key('Escape', { type: 'keydown' }); await it.settle(); }
    assert.equal(it.cancels.length, cancels, `${state} ${from}`);
  }
});

/** What must hold at any moment: as long as the track may give sound, the page does not say that it is off, and it can be turned off. */
const honest = (it, what) => { if (tracksOpen(it)) { const { disabled, 'aria-checked': on } = it.mic(); assert.deepEqual([on, disabled, /已停止收音|正在关闭麦克风/.test(it.bar.text())], [true, false, false], `${what}: ${it.bar.text()}`); } };
/** The session's log of a voice task, as DSH writes it. */
const dshLog = (it) => { const { voice } = it.host; const { call } = voice; const add = (type, data) => voice.sessionEvent({ id: call.task.sessionId }, { type, data }); return { begin: (n, rpcId = `${call.prefix}${n}`) => { add('turn/start', { turn: n }); add('user/message', { source: { kind: 'user', rpcId } }); }, end: (n, kind = 'completed') => add('turn/end', { turn: n, reason: { kind } }) }; };

test('gone on, taken back here and turned on from the floating bar while the first answer is still out: shown as on, and can be turned off', async (t) => {
  for (const again of [true, false]) for (const late of ['never', 'ok', 'failed']) {
    const what = `${again ? 'on from the bar' : 'left off'}, the answer: ${late}`;
    let release;
    const it = await both({ after: (name, payload) => (payload.action === 'resume' ? new Promise((resolve, reject) => { release = () => (late === 'failed' ? reject(new Error('network')) : resolve()); }) : undefined) });
    t.after(it.done);
    const log = dshLog(it);
    log.begin(1); it.host.voice.call.pause(); await it.settle();
    await it.click('继续通话'); await it.settle(); await it.flip();
    if (again) await it.press('mic-on');
    log.end(1); await it.settle();
    const look = async () => {
      // First what is shown, then the sound, then what the voice model got of it.
      const { disabled, 'aria-checked': on } = it.mic();
      const title = it.bar.text();
      it.seen = it.pcm();
      await it.speak(0.4, 300); await it.settle();
      assert.equal(it.heard().some(Boolean), again, what);
      assert.deepEqual([on, disabled, /已停止收音/.test(title)], [again, false, !again], what);
    };
    await look();
    if (late !== 'never') { release(); await it.settle(); await look(); }
    if (again) await it.flip();
    await it.silent(async () => { await it.speak(0.4, 200); await it.settle(); }, what);
    assert.deepEqual(it.stands(), OFF, what);
    await it.flip();
    assert.deepEqual(it.stands(), ON, what);
  }
});

test('an answer that never comes: the bar says that it is being turned on, then all are off, and it can be turned on at once', async (t) => {
  for (const action of ['unmute', 'resume']) for (const where of ['before', 'after']) for (const way of ['time', 'bar', 'window']) {
    const what = `${action}, held ${where} the Host, ended by: ${way}`;
    let release;
    const it = await both({ [where]: (name, payload) => (payload.action === action && !release ? new Promise((resolve) => { release = resolve; }) : undefined) });
    t.after(it.done);
    const { call } = it.host.voice;
    if (action === 'unmute') await it.flip(); else { call.task.become('running'); call.pause(); await it.settle(); }
    if (action === 'unmute') await it.flip(); else { await it.click('继续通话'); await it.settle(); }
    await it.silent(async () => { await it.speak(0.4, 200); await it.settle(); }, what);
    const { last } = it.host.program;
    assert.deepEqual([last.mic, last.micText], where === 'after' ? [true, '正在打开麦克风'] : [false, '麦克风已关闭'], what);
    assert.doesNotMatch(last.text, /正在听/);
    if (way === 'time') await it.due(); else if (way === 'bar') await it.press('mic-off'); else await it.flip();
    assert.deepEqual([it.stands(), it.mic()['aria-busy']], [OFF, false], what);
    if (where === 'before') await it.flip(); else await it.press('mic-on');
    assert.deepEqual(it.stands(), ON, `${what}: tried again`);
    it.seen = it.pcm(); await it.speak(0.4, 200); await it.settle();
    assert.ok(it.heard().some(Boolean), what);
    assert.equal(it.host.program.last.micText, '麦克风已打开', what);
    await it.flip();
    release(); await it.settle();
    await it.silent(async () => { await it.speak(0.4, 200); await it.settle(); }, what);
    assert.deepEqual(it.stands(), OFF, `${what}: the late answer opens nothing`);
  }
});

test('the answer that never comes is waited for about five seconds, no less and no more', async (t) => {
  for (const action of ['unmute', 'resume']) for (const where of ['before', 'after']) {
    const what = `${action}, held ${where} the Host`;
    const clock = new Clock();
    const it = await both({ clock, [where]: (name, payload) => (payload.action === action ? new Promise(() => {}) : undefined) });
    t.after(it.done);
    const { call } = it.host.voice;
    if (action === 'unmute') { await it.flip(); await it.flip(); } else { call.task.become('running'); call.pause(); await it.settle(); await it.click('继续通话'); await it.settle(); }
    const opening = () => assert.deepEqual([it.mic()['aria-busy'], it.host.program.last.micText], [true, where === 'after' ? '正在打开麦克风' : '麦克风已关闭'], `${what}, at ${clock.time}`);
    opening();
    await clock.pass(4900); await it.settle();
    opening();
    await clock.pass(200); await it.settle();
    assert.deepEqual([it.stands(), it.mic()['aria-busy'], it.host.program.last.micText], [OFF, false, '麦克风已关闭'], what);
  }
});

test('turned off again while both words are still out: the late "on" opens nothing, before "off" has arrived or after', async (t) => {
  for (const action of ['unmute', 'resume']) for (const where of ['before', 'after']) {
    const what = `${action}, "off" held ${where} the Host`;
    let on; let off;
    const holdOff = (name, payload) => (payload.action === 'mute' && on && !off ? new Promise((resolve) => { off = resolve; }) : undefined);
    const it = await both({
      before: (...of) => (where === 'before' ? holdOff(...of) : undefined),
      after: (name, payload) => (payload.action === action && !on ? new Promise((resolve) => { on = resolve; }) : where === 'after' ? holdOff(name, payload) : undefined),
    });
    t.after(it.done);
    const { call } = it.host.voice;
    if (action === 'unmute') { await it.flip(); await it.flip(); } else { call.task.become('running'); call.pause(); await it.settle(); await it.click('继续通话'); await it.settle(); }
    await it.flip();
    assert.ok(on && off, `${what}: both are out`);
    for (const release of [on, off]) {
      release(); await it.settle();
      // First what is shown, then the sound, then what the voice model got of it.
      const { 'aria-checked': checked, 'aria-label': label } = it.mic();
      const title = it.bar.text();
      await it.silent(async () => { await it.speak(0.4, 200); await it.settle(); }, what);
      assert.equal(checked, false, what);
      assert.match(label, /^(麦克风已关闭|正在关闭麦克风)$/, what);
      // While the main model works, the title may be about that instead.
      assert.match(title, action === 'unmute' ? /已停止收音|正在关闭麦克风/ : /正在关闭麦克风|正在操作电脑/, what);
      assert.equal(tracksOpen(it), 0, what);
    }
    assert.deepEqual(it.stands(), OFF, what);
  }
});

test('Esc before the page has heard of the task: the Host knows whose it is; nothing else is stopped, however late the answers are', async (t) => {
  for (const ours of [true, false]) {
    const it = await both();
    t.after(it.done);
    const { call } = it.host.voice;
    it.links[0].event('response.created', { response: { id: 'a' } }); it.links[0].event('response.audio.delta', { response_id: 'a', delta: it.sound.data }); await it.settle();
    const release = holdViews(call);
    dshLog(it).begin(1, ours ? undefined : 'typed'); await it.settle();
    it.key('Escape', { type: 'keydown' }); await it.settle();
    assert.deepEqual([it.played[0].stopped, it.cancels.length], [true, ours ? 1 : 0]);
    release(); await it.settle();
    assert.equal(it.cancels.length, ours ? 1 : 0);
  }
  // The page is about to stop it, and meanwhile the task is over and something else is under way.
  for (const next of ['typed', 'voice', 'end']) {
    let release;
    const it = await both({ before: (name, payload) => (payload.action === 'cancelling' ? new Promise((resolve) => { release = resolve; }) : undefined) });
    t.after(it.done);
    const { call } = it.host.voice;
    const log = dshLog(it);
    log.begin(1); await it.settle();
    await it.click('停止 Esc'); await it.settle();
    log.end(1, 'aborted');
    if (next === 'end') call.end('user');
    log.begin(2, next === 'typed' ? 'typed' : undefined); await it.settle();
    release(); await it.settle();
    assert.deepEqual(it.cancels, [], next);
  }
});

test('in any order of clicks, answers and lines: what the page shows is never "off" while its microphone may be heard, and all agree in the end', async (t) => {
  for (let seed = 1; seed <= 60; seed += 1) {
    let n = seed * 2654435761 % 4294967296;
    const pick = (of) => { n = (n * 1664525 + 1013904223) % 4294967296; return Math.floor((n / 4294967296) * of); };
    let calm = false;
    const held = [];
    const maybe = (name, payload) => (calm || !['mute', 'unmute', 'resume'].includes(payload.action) || pick(3) ? undefined : new Promise((resolve, reject) => { held.push(() => (pick(4) ? resolve() : reject(new Error('network')))); }));
    const it = await both({ before: maybe, after: maybe });
    t.after(it.done);
    const { call } = it.host.voice;
    call.task.become('running'); await it.settle();
    let release;
    const did = [];
    const talk = async () => { if (it.contexts.some((context) => context.tap && context.state !== 'closed')) await it.speak(0.4, 100); };
    const moves = {
      switch: () => it.mic().disabled || it.mic().onClick({ isTrusted: true }),
      'bar on': () => it.host.program.say({ do: 'mic-on', turn: it.host.program.last.turn }),
      'bar off': () => it.host.program.say({ do: 'mic-off' }),
      pause: () => call.phase === 'live' && call.pause(),
      'go on': () => it.bar.find((node, text) => node.type === 'button' && text === '继续通话')[0]?.props.onClick({ isTrusted: true }),
      answer: () => held.splice(pick(held.length || 1), 1)[0]?.(),
      time: () => it.due(),
      lines: () => { if (release) { release(); release = undefined; } else release = holdViews(call); },
      sound: () => talk(),
    };
    // Those that make the microphone go on and off come more often.
    const names = [...Object.keys(moves), 'switch', 'switch', 'bar on', 'bar on', 'go on', 'go on', 'pause'];
    for (let i = 0; i < 25; i += 1) {
      const name = names[pick(names.length)];
      did.push(name);
      await moves[name]();
      if (pick(4)) await it.settle(); else { await turns(1); await it.bar.settle(); }
      honest(it, `seed ${seed}: ${did.join(', ')}`);
    }
    calm = true; release?.();
    for (let i = 0; i < 6; i += 1) { held.splice(0).forEach((go) => go()); await it.due(); await talk(); await it.settle(); honest(it, `seed ${seed}, at the end`); }
    const [on] = it.stands();
    assert.deepEqual(it.stands(), on ? ON : OFF, `seed ${seed}: ${did.join(', ')}`);
    if (!on) await it.flip();
    assert.deepEqual(it.stands(), ON, `seed ${seed}, on again: ${did.join(', ')}`);
    await it.flip();
    await it.silent(async () => { await it.speak(0.4, 200); await it.settle(); }, `seed ${seed}`);
  }
});

// ------------------------------------------------------------ on the floating bar
test('the bar says how the microphone stands', () => {
  const view = (more) => ({ phase: 'listening', mic: true, task: { state: 'idle', open: false }, ...more });
  assert.deepEqual(barState(view({ muted: true })), ['deaf', 'wait']);
  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const words = barWords(lang);
    const starting = barMessage(view({ opening: true }), lang);
    assert.deepEqual([starting.mic, starting.opening, starting.micText, starting.text, starting.tone], [true, true, words.opening, words.opening, 'wait'], 'a press on it turns it off');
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
