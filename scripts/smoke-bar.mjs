#!/usr/bin/env node
/**
 * The floating bar of a voice call, for real, on this Mac: run by hand, never by the tests. It shows the bar in the
 * corner of the screen for a few seconds and checks what a stand-in cannot: that the application in front stays the
 * same, that a press comes back fast, that every word fits in four languages, and that the bar is gone when its parent
 * is. It moves no mouse, presses no key, takes no picture of the screen, makes no sound and asks for no permission.
 *
 *   node scripts/smoke-bar.mjs
 *   SHOTS=/tmp/shots node scripts/smoke-bar.mjs   also the bar as it draws itself, light and dark
 */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { BAR_SCRIPT } from '../lib/voice-bar-script.js';
import { barMessage, barWords, startBar } from '../lib/voice-bar.js';

const { SHOTS } = process.env;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

if (process.argv[2] === 'parent') {
  // Stands in for DSH: starts the bar as the plugin does, and waits for its end.
  const bar = startBar();
  bar.stdout.once('data', () => { console.log(bar.pid); if (process.argv[3] === 'exit') process.exit(0); if (process.argv[3] === 'crash') process.abort(); });
  setTimeout(() => process.exit(1), 20_000);
} else if (process.platform !== 'darwin') {
  console.log('skipped: the floating bar is for macOS');
} else await main();

/** Put before the script, whose functions it can replace and whose window it can reach. Not in the plugin. */
function checks() {
  return String.raw`
var given = take;
take = function (line) {
  const ask = JSON.parse(line);
  const answer = (value) => output.writeData($(JSON.stringify({ answer: value }) + '\n').dataUsingEncoding(4));
  if (ask.press) {
    const box = (ask.press === 'stop' ? stop : mic).frame;
    const event = (type) => $.NSEvent.mouseEventWithTypeLocationModifierFlagsTimestampWindowNumberContextEventNumberClickCountPressure(type, $.NSMakePoint(box.origin.x + 9, box.origin.y + 9), 0, $.NSProcessInfo.processInfo.systemUptime, panel.windowNumber, $(), 1, 1, 1);
    app.postEventAtStart(event(2), false);
    app.sendEvent(event(1));
  } else if (ask.places) {
    const box = mic.frame;
    answer(ask.places.map(([x, y]) => on(mic, $.NSEvent.mouseEventWithTypeLocationModifierFlagsTimestampWindowNumberContextEventNumberClickCountPressure(2, $.NSMakePoint(box.origin.x + x, box.origin.y + y), 0, 0, panel.windowNumber, $(), 1, 1, 1))));
  } else if (ask.hand !== undefined) {
    // The number of the program that made it: 0 is the hardware.
    const made = $.CGEventCreateMouseEvent($(), 2, $.CGPointMake(5, 5), 0);
    if (ask.hand !== 'own') $.CGEventSetIntegerValueField(made, 41, ask.hand);
    $.CGEventSetTimestamp(made, Math.round(Number($.NSProcessInfo.processInfo.systemUptime) * 1e9));
    const event = $.NSEvent.eventWithCGEvent(made);
    answer([byHand(event), byHand(event)]);
  } else if (ask.widths) {
    const wide = (one, text) => { one.stringValue = $(text); return Number(one.cell.cellSize.width); };
    const title = (text) => { stop.title = $(text); return Number(stop.cell.cellSize.width); };
    answer({ status: ask.widths.map((text) => wide(status, text)), mic: ask.mics.map((text) => wide(micLabel, text)), stop: ask.stops.map(title), room: [Number(status.frame.size.width), Number(edge.frame.origin.x - micLabel.frame.origin.x), Number(edge.frame.size.width)] });
  } else if (ask.draw) {
    panel.appearance = $.NSAppearance.appearanceNamed($(ask.dark ? 'NSAppearanceNameDarkAqua' : 'NSAppearanceNameAqua'));
    const picture = view.bitmapImageRepForCachingDisplayInRect(view.bounds);
    view.cacheDisplayInRectToBitmapImageRep(view.bounds, picture);
    picture.representationUsingTypeProperties(4, $()).writeToFileAtomically($(ask.draw), true);
    answer(true);
  } else if (ask.window) {
    answer({ visible: Boolean(panel.isVisible), key: Boolean(panel.canBecomeKeyWindow), main: Boolean(panel.canBecomeMainWindow), active: Boolean(app.isActive), level: Number(panel.level), behavior: Number(panel.collectionBehavior), mask: Number(panel.styleMask), sharing: Number(panel.sharingType), policy: Number(app.activationPolicy) });
  } else given(line);
};
`;
}

async function main() {
  const inFront = async () => (await promisify(execFile)('/usr/bin/lsappinfo', ['front'])).stdout.trim();
  const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', checks(), '-e', BAR_SCRIPT], { cwd: '/', stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' } });
  const came = [];
  const waiting = [];
  let rest = '';
  child.stdout.on('data', (data) => { const lines = (rest + data).split('\n'); rest = lines.pop(); for (const line of lines) { const one = JSON.parse(line); const next = waiting.shift(); if (next) next(one); else came.push(one); } });
  const next = () => (came.length ? Promise.resolve(came.shift()) : new Promise((resolve, reject) => { waiting.push(resolve); setTimeout(() => reject(new Error('the bar said nothing')), 8000).unref(); }));
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const ask = async (message) => { send(message); return (await next()).answer; };
  const view = (more = {}) => ({ phase: 'listening', mic: true, task: { state: 'running', open: true, step: 3 }, ...more });
  const show = (message, more = {}) => send({ ...message, show: true, away: true, hidden: false, at: 0, ...more });
  const seen = new Map();
  let sampling = true;
  try {
    const before = await inFront();
    const sampler = (async () => { while (sampling) { const one = await inFront(); seen.set(one, (seen.get(one) ?? 0) + 1); await sleep(20); } })();
    assert.equal((await next()).do, 'ready');

    // The window as macOS has it: floats, on every desktop and over full screens, not in the Dock, never active.
    show(barMessage(view(), 'zh'));
    const window = await ask({ window: true });
    assert.deepEqual(window, { visible: true, key: false, main: false, active: false, level: 3, behavior: 1 | 16 | 64 | 256, mask: 128, sharing: 0, policy: 1 });
    console.log('ok: a floating window that cannot become active, on every desktop, left out of pictures of the screen');

    const times = [];
    for (let i = 0; i < 12; i += 1) { const what = i % 2 ? 'mic' : 'stop'; const at = performance.now(); send({ press: what }); assert.equal((await next()).do, i % 2 ? 'mic-off' : 'stop'); times.push(performance.now() - at); show(barMessage(view({ task: { state: 'running', open: true, step: i } }), 'zh')); await sleep(40); }
    assert.ok(Math.max(...times) < 200, `a press took ${Math.max(...times)} ms`);
    console.log(`ok: 12 presses came back, the slowest in ${Math.round(Math.max(...times))} ms`);

    show(barMessage(view({ muted: true, turn: 5 }), 'zh'));
    send({ press: 'mic' });
    assert.deepEqual([await ask({ hand: 'own' }), await ask({ hand: 4242 }), await ask({ hand: 0 })], [[false, false], [false, false], [true, false]]);
    assert.deepEqual(await ask({ places: [[5, 5], [200, 5], [5, 40]] }), [true, false, false], 'on the switch, on the stop button, above');
    assert.equal(came.length, 0, 'a program turned the microphone on');
    console.log('ok: a press that carries a program\'s number does not turn the microphone on; one without counts once, and only on the switch');

    show(barMessage(view(), 'zh'), { show: false });
    assert.equal((await ask({ window: true })).visible, false);
    sampling = false;
    await sampler;
    assert.deepEqual([...seen.keys()], [before], 'the application in front changed (by the bar, or by you: then run it again)');
    console.log(`ok: the application in front was the same in ${seen.get(before)} samples, from before the bar to after it`);

    // From here on it is hidden: words are measured, and drawn into files.
    for (const lang of ['zh', 'en', 'ja', 'ko']) {
      const { micOn, micOff, stop, ...lines } = barWords(lang);
      const { status, mic, stop: stops, room } = await ask({ widths: Object.values(lines), mics: [micOn, micOff, lines.opening], stops: [stop] });
      for (const [i, width] of status.entries()) assert.ok(width <= room[0], `${lang}: "${Object.values(lines)[i]}" is ${width} wide, there is room for ${room[0]}`);
      assert.ok(Math.max(...mic) <= room[1] && Math.max(...stops) <= room[2] - 8, `${lang}: ${JSON.stringify({ mic, stops, room })}`);
      if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true });
        for (const [name, more] of [['work', {}], ['ask', { task: { state: 'waiting', open: true, step: 3 } }], ['muted', { muted: true, task: { state: 'idle', open: false } }], ['lost', { phase: 'reconnecting' }], ['opening', { opening: true, task: { state: 'idle', open: false } }]]) for (const dark of [false, true]) {
          show(barMessage(view(more), lang), { show: false });
          await ask({ draw: path.join(SHOTS, `bar-${name}-${lang}-${dark ? 'dark' : 'light'}.png`), dark });
        }
      }
    }
    console.log('ok: every line fits, in four languages');

    const at = Date.now();
    child.stdin.end();
    while (alive(child.pid) && child.exitCode === null && Date.now() - at < 2000) await sleep(5);
    assert.equal(child.exitCode, 0, 'still there after its input ended');
    console.log(`ok: gone ${Date.now() - at} ms after its input ended`);
    await Promise.all(['exit', 'crash', 'SIGTERM', 'SIGKILL'].map(async (how) => {
      const parent = spawn(process.execPath, [fileURLToPath(import.meta.url), 'parent', how], { stdio: ['ignore', 'pipe', 'ignore'] });
      const gone = new Promise((resolve) => { parent.once('exit', () => resolve(Date.now())); });
      const pid = Number(await new Promise((resolve) => { parent.stdout.once('data', resolve); }));
      assert.ok(pid > 0);
      if (how.startsWith('SIG')) parent.kill(how);
      const when = await gone;
      while (alive(pid) && Date.now() - when < 2000) await sleep(5);
      assert.equal(alive(pid), false, `${how}: the bar outlived its parent`);
    }));
    console.log('ok: gone within two seconds when its parent ends, crashes, is asked to end or is killed');
  } finally { sampling = false; child.kill('SIGKILL'); }
}
