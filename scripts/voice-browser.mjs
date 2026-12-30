/**
 * A headless Chrome on one page, with a file for a microphone and no loudspeaker, for scripts/smoke-voice.mjs: no real
 * device is opened and no permission is asked for. Started through scripts/chrome.mjs like every Chrome here.
 */
import fs from 'node:fs';
import { startChrome } from './chrome.mjs';

const PLACES = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'];
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** A WAV of `parts`, each `[seconds, level]`: a hum in syllables, as the browser's noise suppression takes a steady tone away. */
export function writeWav(file, parts, rate = 16_000) {
  const samples = parts.flatMap(([seconds, level]) => Array.from({ length: Math.round(seconds * rate) }, (_, i) => Math.round([1, 2, 3, 5].reduce((sum, n) => sum + Math.sin((i * 2 * Math.PI * 150 * n * (1 + 0.1 * Math.sin(i / rate * 9))) / rate) / n, 0) * 0.5 * (0.5 - 0.5 * Math.cos((i * 2 * Math.PI * 5) / rate)) * level * 32767)));
  const data = Buffer.alloc(44 + samples.length * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + samples.length * 2, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, i) => data.writeInt16LE(sample, 44 + i * 2));
  fs.writeFileSync(file, data);
}

/** @returns `{ evaluate, until, key, shot, resize, hide, close, log }`: `hide` puts another tab in front, and gives what takes it away again; `until` waits for an expression to be true in the page. */
export async function openPage(url, { microphone, width = 1280, height = 860, lang = 'zh-CN', dark = false }) {
  const chrome = PLACES.find((file) => file && fs.existsSync(file));
  if (!chrome) throw new Error('no Chrome here; set CHROME_PATH');
  const { child, close } = startChrome(chrome, [
    '--remote-debugging-pipe', '--mute-audio', '--autoplay-policy=no-user-gesture-required', `--lang=${lang}`,
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${microphone}`,
    // The sandbox of Chrome's audio process keeps that file from it. The last such list counts, so it repeats the one in chrome.mjs.
    '--disable-features=AudioServiceOutOfProcess,MacAppCodeSignClone', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const waiting = new Map();
  const log = [];
  let rest = '';
  child.stdio[3].on('error', () => {});
  child.once('close', () => { for (const { reject } of waiting.values()) reject(new Error('Chrome is gone')); waiting.clear(); });
  child.stdio[4].setEncoding('utf8').on('data', (data) => {
    const messages = (rest + data).split('\0');
    rest = messages.pop();
    for (const message of messages.map((text) => JSON.parse(text))) {
      if (message.method === 'Runtime.consoleAPICalled' && /error|warn/.test(message.params.type)) log.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '));
      if (message.method === 'Runtime.exceptionThrown') log.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      const call = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) call?.reject(new Error(message.error.message)); else call?.resolve(message.result);
    }
  });
  let id = 0;
  let sessionId;
  const send = (method, params = {}) => new Promise((resolve, reject) => { id += 1; waiting.set(id, { resolve, reject }); child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`); });
  const evaluate = async (expression) => { const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }); if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text); return result.value; };
  const until = async (expression, what = expression, ms = 10_000) => { for (const end = Date.now() + ms; ;) { try { const value = await evaluate(expression); if (value) return value; } catch (error) { if (Date.now() > end) throw error; } if (Date.now() > end) throw new Error(`waited in vain for: ${what}`); await sleep(50); } };
  const other = (method, params) => { const own = sessionId; sessionId = undefined; const sent = send(method, params); sessionId = own; return sent; };
  let target;
  const resize = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: false });
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    target = targetId;
    ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
    await send('Runtime.enable');
    await send('Emulation.setLocaleOverride', { locale: lang }).catch(() => {});
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
    await resize(width, height);
    await send('Page.navigate', { url });
  } catch (error) { await close(); throw error; }
  return {
    evaluate, until, close, log, resize,
    async hide() {
      const { targetId } = await other('Target.createTarget', { url: 'about:blank' });
      await other('Target.activateTarget', { targetId });
      return async () => { await other('Target.activateTarget', { targetId: target }); await other('Target.closeTarget', { targetId }); };
    },
    async key(key, code = key, keyCode = 27) { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: keyCode }); },
    type: (text) => send('Input.insertText', { text }),
    async click(x, y) { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); },
    async shot(file) { const { data } = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(data, 'base64')); },
  };
}
