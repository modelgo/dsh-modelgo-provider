#!/usr/bin/env node
/**
 * A voice call from end to end on the real DSH (`dsh web`) in a real browser: this repo's plugin, installed into an
 * isolated home, a stand-in for the voice model (scripts/mock-realtime.mjs) and one for the main model
 * (scripts/mock-gateway.mjs). The microphone is a file, the loudspeaker is mute, no real key is used and nothing
 * reaches the network. It proves what unit tests cannot: DSH's own log, questions, prompts and stop are what
 * lib/voice-task.js takes them for, on the DSH it is run with. At the end, typed: two pictures in one conversation, each
 * under its own reply.
 *
 *   node scripts/smoke-voice.mjs
 *   DSH_BIN=/path/to/dsh SHOTS=/tmp/shots node scripts/smoke-voice.mjs      DARK=1: in DSH's dark colours
 */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { NOT_PRESSED, VoiceGate } from '../lib/voice-gate.js';
import { MOCK_KEY, startMockGateway } from './mock-gateway.mjs';
import { startRealtime } from './mock-realtime.mjs';
import { pack } from './pack.mjs';
import { openPage, writeWav } from './voice-browser.mjs';

const bin = process.env.DSH_BIN ?? 'dsh';
const { SHOTS } = process.env;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-modelgo-voice-'));
const home = path.join(root, 'home');
fs.mkdirSync(home);
const env = { PATH: process.env.PATH, HOME: home, DSH_HOME: path.join(home, '.dsh'), TMPDIR: root, NO_COLOR: '1', LANG: 'zh_CN.UTF-8', MODELGO_API_KEY: MOCK_KEY };
const waitFor = async (check, what, ms = 10_000) => { for (const end = Date.now() + ms; ;) { const value = await check(); if (value) return value; if (Date.now() > end) throw new Error(`waited in vain for: ${what}`); await new Promise((r) => { setTimeout(r, 30); }); } };
const step = (text) => console.log(`ok: ${text}`);

/** The main model: what it does next is decided here, request by request. */
let answer = () => ({ text: '你好' });
const asked = [];
const gateway = await startMockGateway({ chat: (body) => {
  // DSH's own side calls (a title) are not the conversation.
  if (!body.tools?.length) return { text: '标题' };
  asked.push(body);
  return answer(body);
} });
const voice = await startRealtime({ key: MOCK_KEY, pace: 60, thinkMs: 60, handle: (req, res) => {
  const { hostname, port } = new URL(gateway.origin);
  req.pipe(http.request({ hostname, port, path: req.url, method: req.method, headers: req.headers }, (from) => { res.writeHead(from.statusCode, from.headers); from.pipe(res); })).on('error', () => res.destroy());
  return true;
} });

/** What DSH answers when a tool was cancelled before it ran: the value, read in its own package. The plugin takes it for "nothing was pressed". */
function cancelCode() {
  const file = bin.includes('/') ? bin : process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, bin)).find((one) => fs.existsSync(one));
  let dir = fs.realpathSync(file);
  while (path.basename(dir) !== '@deepseek-ai') { if (dir === path.dirname(dir)) throw new Error(`the packages of DSH were not found from ${file}`); dir = path.dirname(dir); }
  const lib = [path.join(dir, 'dsh-tools', 'lib'), path.join(dir, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib')].find((one) => fs.existsSync(one));
  const values = fs.readdirSync(lib).filter((name) => name.endsWith('.js')).flatMap((name) => [...fs.readFileSync(path.join(lib, name), 'utf8').matchAll(/\bTOOL_ABORTED_BEFORE_DISPATCH\s*=\s*["'`](\w+)["'`]/g)].map(([, value]) => value));
  assert.ok(values.length, 'the code is in the package');
  for (const value of values) assert.ok(NOT_PRESSED.has(value), `DSH says ${value}`);
  step(`a press cancelled before it was made is told apart (${values[0]})`);
}

let child;
let page;
try {
  cancelCode();
  const { tarball } = await pack(root);
  await promisify(execFile)(bin, ['plugin', '--profile', 'web', 'add', '--workspace-root', tarball], { env, cwd: home, timeout: 120_000 });
  // The first conversation works in a folder under "Documents", which DSH asks the system for: HOME alone does not move it.
  // DSH's question tool for the model leaves out the lines under a question, which the plugin's own questions have. This puts them back.
  const lines = path.join(root, 'detail.txt');
  const helper = path.join(root, 'smoke-detail.mjs');
  fs.writeFileSync(helper, `import fs from 'node:fs';\nexport const name = 'smoke-detail';\nexport const apply = (ctx) => { ctx.on('user-questions/request', (request, next) => { for (const one of request.questions) if (one.id === 'modelgo-voice' && !one.detail) one.detail = fs.readFileSync(${JSON.stringify(lines)}, 'utf8'); return next(); }, { prepend: true }); };\n`);
  // The image tool is before `voice`: what is looked for below, after `voice:`, is the switch for calls.
  // The floating bar would come up on the screen of whoever runs this: scripts/smoke-bar.mjs is for that.
  const patch = path.join(env.DSH_HOME, 'profiles', 'web', 'cordis.patch.yml');
  fs.writeFileSync(patch, `- id: modelgo\n  config:\n    sites:\n      modelgo: ${JSON.stringify({ baseURL: voice.url })}\n    imageTool: { enabled: true, model: gpt-image-2 }\n    voice: { bar: false }\n- id: agent-default-model\n  config: { provider: modelgo, model: gpt-5 }\n- id: workspace-controller\n  config: { documentsDirectory: ${JSON.stringify(home)} }\n- insert:\n    - id: smoke-detail\n      name: ${JSON.stringify(helper)}\n`);
  let out = '';
  child = spawn(bin, ['web', '--no-open', '--port', '0'], { env, cwd: home });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { out += data; });
  const url = await waitFor(() => /https?:\/\/(?:127|localhost)\S+/.exec(out)?.[0], 'dsh web', 60_000);
  // 0.8 s of a hum every 5 s: somebody who speaks up now and then, which rightly cuts off any answer.
  const microphone = path.join(root, 'mic.wav');
  writeWav(microphone, [[0.8, 0.8], [4.2, 0]]);
  page = await openPage(url, { microphone, dark: process.env.DARK === '1' });
  const { evaluate, until } = page;
  // The plugin page is 280 px narrower than the window: 895 and 1100.
  const shot = async (name, widths = [[1280, 860]]) => { if (SHOTS) for (const [w, h] of widths) { await page.resize(w, h); await new Promise((r) => { setTimeout(r, 250); }); await page.shot(path.join(SHOTS, `${name}-${w}.png`)); } await page.resize(1280, 860); };
  /** The page from its top, brand and all. */
  const top = () => evaluate('(() => { for (let el = document.querySelector(".mgo-voice-card, .mgo-voice-hint"); el; el = el.parentElement) el.scrollTop = 0; })()');
  const showConversation = () => evaluate('[...document.querySelectorAll(".mgo-voice button")].find((b) => /^(打开会话|去会话里确认)$/.test(b.innerText.trim()))?.click()');
  /** The bar lies on nothing the user has to read or press at that moment, in both widths; a picture of each. */
  const apart = async (name, asking = '/^(\\d\\s*)?(要发送吗？|要运行这条命令吗？|确认发送|先不发|只允许这一次|这个任务里的命令都允许|不允许|跳过|提交)/') => {
    for (const [w, h] of [[1175, 860], [1380, 860], [1175, 700]]) {
      await page.resize(w, h);
      await new Promise((r) => { setTimeout(r, 350); });
      const found = await evaluate(`(() => {
        const seen = (el) => el && el.checkVisibility() && el.getBoundingClientRect().width > 0 && !el.closest('.mgo-voice');
        const bar = document.querySelector('.mgo-voice').getBoundingClientRect();
        const onPage = seen(document.querySelector('.mgo-main'));
        const asks = [...document.querySelectorAll('button,label,[role=radio],[role=option],h1,h2,h3,h4,p,span,div')].filter((el) => seen(el) && ${asking}.test(el.innerText?.trim() ?? '') && el.innerText.length < 160);
        const els = onPage ? [document.querySelector('.mgo-main .mgo-hero'), document.querySelector('.mgo-main .mgo-tabs'), document.querySelector('.mgo-voice-card')].filter(seen) : [...document.querySelectorAll('textarea,[contenteditable=true]')].filter(seen).concat(asks);
        const hit = (b) => b.right > bar.left && b.left < bar.right && b.bottom > bar.top && b.top < bar.bottom;
        const stop = [...document.querySelectorAll('.mgo-voice button')].every((b) => { const r = b.getBoundingClientRect(); return r.top >= bar.top && r.bottom <= bar.bottom && r.bottom <= innerHeight; });
        return { onPage, count: els.length, stop, bar: [bar.top, bar.bottom].map(Math.round), hits: els.filter((el) => hit(el.getBoundingClientRect())).map((el) => (el.className || el.tagName) + ' ' + (el.innerText ?? '').slice(0, 30)) };
      })()`);
      if (SHOTS) await page.shot(path.join(SHOTS, `${name}-${w}${h === 860 ? '' : `x${h}`}.png`));
      assert.ok(found.count && found.stop && !found.hits.length, `${name} at ${w}x${h}: ${JSON.stringify(found)}`);
    }
    await page.resize(1280, 860);
  };
  const press = (words, scope = 'document', ms = 8000) => until(`(() => { const b = [...${scope}.querySelectorAll('button,[role=button],[role=radio],[role=option],label')].find((b) => !b.disabled && ((b.getAttribute('aria-label') ?? '') === ${JSON.stringify(words)} || b.innerText?.trim() === ${JSON.stringify(words)})); if (!b) return false; b.click(); return true; })()`, `a button "${words}"`, ms);
  /** With the mouse, as the user does it: what turns the microphone on takes no click made by a script in the page. */
  const pressByHand = async (words) => {
    const at = JSON.parse(await until(`(() => { const b = [...document.querySelectorAll('button')].find((b) => !b.disabled && ((b.getAttribute('aria-label') ?? '') === ${JSON.stringify(words)} || b.innerText?.trim() === ${JSON.stringify(words)})); if (!b) return false; const { x, y, width, height } = b.getBoundingClientRect(); const at = [x + width / 2, y + height / 2]; return b.contains(document.elementFromPoint(...at)) && JSON.stringify(at); })()`, `a button "${words}" in reach`));
    await page.click(...at);
  };
  const showPlugin = async () => { await press('ModelGo'); await until('document.querySelector(".mgo-main")?.checkVisibility()', 'the plugin\'s page'); };
  const bar = () => evaluate('document.querySelector(".mgo-voice")?.innerText ?? ""');
  const barSays = (pattern, what = String(pattern), ms) => waitFor(async () => { const text = await bar(); return pattern.test(text) && text; }, `${what} on the bar`, ms).catch(async (error) => { throw new Error(`${error.message}\nit says: ${await bar()}`); });

  // ------------------------------------------------------------ off until turned on
  await until('[...document.querySelectorAll("button")].some((b) => b.innerText.trim() === "ModelGo" || b.getAttribute("aria-label") === "ModelGo")', 'the plugin in the sidebar', 40_000);
  // DSH's welcome comes a moment after the page, on the versions that have one: later on a busy machine, and then over
  // the message box, where it takes the typing. So it is looked for until the message can be sent.
  await press('继续', 'document', 4000).catch(() => {});
  const box = '[...document.querySelectorAll("[contenteditable=true],textarea")].find((el) => el.offsetParent)';
  const say = async (text) => {
    await waitFor(async () => {
      await press('继续', 'document', 50).catch(() => {});
      if (!await evaluate(`(() => { const el = ${box}; el?.focus(); return Boolean(el) && document.activeElement === el; })()`)) return false;
      if (!await evaluate(`(${box}.value ?? ${box}.textContent).includes(${JSON.stringify(text)})`)) await page.type(text);
      return press('发送消息', 'document', 1000).then(() => true, () => false);
    }, `"${text}" sent`, 20_000);
  };
  await say('打个招呼');
  await waitFor(() => asked.length === 1, 'the first message at the main model');
  assert.equal(await evaluate('document.querySelectorAll(".mgo-voice-button").length'), 0, 'a button though voice calls are off');
  await press('ModelGo');
  await until('Boolean(document.querySelector(".mgo-voice-card"))', 'the voice section');
  assert.equal(await evaluate('document.querySelector(".mgo-voice-card .mgo-switch").checked'), false, 'voice calls are on by default');
  await top();
  await shot('panel-off', [[1175, 860], [1380, 860]]);
  await evaluate('document.getElementById("mgo-tab-models").click()');
  await until('Boolean(document.querySelector(".mgo-voice-hint")?.offsetParent)', 'the line on the Models tab');
  await top();
  await shot('models-hint', [[1175, 860], [1380, 860]]);
  await evaluate('document.querySelector(".mgo-voice-to").click()');
  await until('document.activeElement?.id === "mgo-voice-switch" && (() => { const b = document.querySelector(".mgo-voice-card").getBoundingClientRect(); return b.height > 0 && b.top >= 0 && b.bottom <= innerHeight; })()', 'the switch, in sight and focused');
  await evaluate('document.querySelector(".mgo-voice-card .mgo-switch").click()');
  await waitFor(() => /voice:[\s\S]*enabled: true/.test(fs.readFileSync(patch, 'utf8')), 'the switch in the configuration');
  assert.equal(voice.connections.length, 0, 'switching on connected something');
  step('off by default; the Models tab leads to the switch, which is kept in DSH\'s settings, and nothing connects');

  // ------------------------------------------------------------ a call from the panel
  await until('!document.querySelector(".mgo-voice-card .mgo-btn.primary").disabled', 'the start button');
  voice.script = () => ({ say: '嗯。', pieces: 1 });
  await press('开始通话');
  await new Promise((r) => { setTimeout(r, 500); });
  assert.deepEqual([await bar(), voice.connections.length], ['', 0], 'a script in the page started a call');
  await pressByHand('开始通话');
  await barSays(/正在听/);
  const peak = () => voice.last.received.reduce((most, event) => (event.type === 'input_audio_buffer.append' ? new Int16Array(Uint8Array.from(Buffer.from(event.audio, 'base64')).buffer).reduce((a, b) => Math.max(a, Math.abs(b)), most) : most), 0);
  await waitFor(() => peak() > 3000, 'the microphone\'s sound at the voice model').catch((error) => { throw new Error(`${error.message}; the loudest was ${peak()} in ${voice.last.received.length} messages`); });
  // What the voice model is made to hear next starts right after a hum, with some 4 s until the one that interrupts.
  let hummed = 0;
  voice.onMessage = (event) => { if (event.type === 'input_audio_buffer.append' && new Int16Array(Uint8Array.from(Buffer.from(event.audio, 'base64')).buffer).some((v) => Math.abs(v) > 1000)) hummed = Date.now(); };
  const hear = async (words) => { await waitFor(() => { const quiet = Date.now() - hummed; return quiet > 400 && quiet < 1500; }, 'the end of a hum'); await voice.hear(words); };
  await top();
  await apart('plugin-call');
  await showPlugin();
  step('a call starts from the panel; the microphone\'s sound reaches the voice model');

  // ------------------------------------------------------------ talking over an answer
  voice.script = (last) => (last?.heard === '讲个故事' ? { say: '从前有座山，山里有座庙，庙里有个老和尚。'.repeat(6), pieces: 200 } : { say: '嗯。', pieces: 1 });
  await hear('讲个故事');
  await barSays(/讲个故事[\s\S]*从前有座山/);
  await waitFor(() => voice.last.received.some((event) => event.type === 'response.cancel'), 'the interruption', 15_000);
  step('speech over an answer cuts it off from the page');
  await evaluate('[...document.querySelectorAll("a,button,[role=button],[role=treeitem],[role=option],li,div")].filter((el) => el.innerText?.trim().split("\\n")[0] === "标题" && el.checkVisibility()).at(-1)?.click()');
  await until('!document.querySelector(".mgo-main") && [...document.querySelectorAll("textarea,[contenteditable=true]")].some((el) => el.checkVisibility())', 'the conversation from the sidebar');
  await apart('chat-call');

  // ------------------------------------------------------------ the microphone's switch
  const soundSince = (from) => voice.last.received.slice(from).filter((event) => event.type === 'input_audio_buffer.append').map((event) => new Int16Array(Uint8Array.from(Buffer.from(event.audio, 'base64')).buffer));
  const loudest = (pieces) => pieces.reduce((most, piece) => piece.reduce((a, b) => Math.max(a, Math.abs(b)), most), 0);
  const seconds = (pieces) => pieces.reduce((sum, piece) => sum + piece.length, 0) / 16_000;
  await pressByHand('麦克风已打开');
  await barSays(/已停止收音/);
  let from = voice.last.received.length + 5;
  await new Promise((r) => { setTimeout(r, 5500); });
  assert.ok(seconds(soundSince(from)) > 3 && loudest(soundSince(from)) === 0, `muted: ${seconds(soundSince(from))} s, the loudest ${loudest(soundSince(from))}`);
  await apart('chat-muted');
  // The line breaks while it is off: the new one hears silence and nothing from before.
  const cutOff = voice.connections.length;
  voice.last.drop();
  await waitFor(() => voice.connections.length > cutOff && seconds(soundSince(0)) > 1.5, 'silence on the new connection');
  assert.equal(loudest(soundSince(0)), 0, 'sound from before on the new connection');
  await barSays(/已停止收音/);
  await press('麦克风已关闭');
  await new Promise((r) => { setTimeout(r, 500); });
  assert.match(await bar(), /已停止收音/, 'a script in the page turned the microphone on');
  await pressByHand('麦克风已关闭');
  await barSays(/正在听/);
  from = voice.last.received.length;
  await waitFor(() => loudest(soundSince(from)) > 3000, 'the microphone\'s sound again');
  step('the microphone\'s switch: silence goes out while it is off, also on a new connection, and sound again after it');
  // The answer to "on" comes 450 ms after the call's own line about it, with silence going out in between.
  await evaluate(`(() => { const read = Response.prototype.json; Response.prototype.json = async function () { const answer = await read.call(this); const value = answer?.result?.value; if (window.mgoLate && value?.mic === true && value.muted === false) { window.mgoWaited = (window.mgoWaited ?? 0) + 1; await new Promise((r) => { setTimeout(r, 450); }); } return answer; }; })()`);
  const onLate = async (words) => {
    await evaluate('window.mgoLate = true; window.mgoWaited = 0;');
    await pressByHand(words);
    await new Promise((r) => { setTimeout(r, 1500); });
    await evaluate('window.mgoLate = false');
    assert.ok(await evaluate('window.mgoWaited') > 0, 'no answer was late');
    await until('document.querySelector(".mgo-voice-mic")?.getAttribute("aria-checked") === "true"', `the microphone on after "${words}", answered late`);
    const since = voice.last.received.length;
    await waitFor(() => loudest(soundSince(since)) > 3000, 'the microphone\'s sound after a late answer');
  };
  for (let i = 0; i < 3; i += 1) { await pressByHand('麦克风已打开'); await barSays(/已停止收音/); await onLate('麦克风已关闭'); }
  step('turned on three times with the answer 450 ms late: it is on, and the sound arrives');

  // ------------------------------------------------------------ another tab in front of the page
  const back = await page.hide();
  if (await evaluate('document.visibilityState') === 'hidden') {
    from = voice.last.received.length;
    const at = Date.now();
    voice.script = (last) => (last?.heard === '你还在吗' ? { say: '我在。', pieces: 3 } : { say: '嗯。', pieces: 1 });
    await hear('你还在吗');
    await barSays(/你还在吗[\s\S]*我在/, 'the talk going on out of sight');
    await new Promise((r) => { setTimeout(r, Math.max(0, 6000 - (Date.now() - at))); });
    const heard = seconds(soundSince(from));
    const passed = (Date.now() - at) / 1000;
    assert.ok(heard > passed * 0.9 && loudest(soundSince(from)) > 3000, `out of sight ${heard} s of sound came in ${passed} s`);
    step(`with the page out of sight the call goes on: ${heard.toFixed(1)} s of sound in ${passed.toFixed(1)} s, and an answer`);
  } else console.log('not checked: this Chrome does not say that a page behind another tab is hidden');
  await back();

  // ------------------------------------------------------------ a task, and its real state
  let release;
  const hold = () => new Promise((resolve) => { release = resolve; });
  answer = hold;
  voice.script = (last) => (last?.heard ? { call: 'delegate_task', args: { task: last.heard } } : last?.type === 'function_call_output' ? { say: '已经交给主模型。', pieces: 1 } : { say: '好。', pieces: 1 });
  await hear('把报告发给老师');
  await waitFor(() => asked.length === 2, 'the task at the main model');
  const told = asked[1].messages.filter((message) => message.role === 'user').map((message) => JSON.stringify(message.content));
  assert.ok(told.some((text) => /把报告发给老师/.test(text)) && told.some((text) => /语音通话转来[\s\S]*ask_user_question/.test(text)), `the task and the note on it: ${told.slice(-3)}`);
  await barSays(/正在操作电脑|正在回答/);
  await barSays(/主模型正在做/);
  await showConversation();
  await until('document.querySelector(".mgo-voice") && document.body.innerText.includes("把报告发给老师")', 'the task in the conversation');
  assert.equal(await evaluate('/ask_user_question|可能有听错的字/.test(document.body.innerText)'), false, 'the note on the task is in sight');
  const output = () => voice.connections.flatMap((c) => c.received).filter((event) => event.item?.type === 'function_call_output').map((event) => JSON.parse(event.item.output));
  await waitFor(() => output().length, 'the tool\'s result');
  assert.deepEqual([output()[0].status, output()[0].done], ['started', false]);
  step('a task given by voice runs in the conversation, and the voice model is told "started", not "done"');

  // In DSH's Agent mode, the default from DSH 0.4.1, `run_code` is the only tool and its programs call the others, which the system prompt declares.
  const names = asked[1].tools.map((tool) => tool.function.name);
  const programs = names.includes('run_code') && !names.includes('bash');
  const question = programs ? /tools\.(ask_user\w*):/.exec(JSON.stringify(asked[1].messages))?.[1] : names.find((name) => /ask_user/.test(name));
  assert.ok(question, 'this DSH offers no question tool');
  const use = (name, args) => ({ call: programs ? { name: 'run_code', args: { code: `inspect(await tools.${name}(${JSON.stringify(args)}));`, description: args.description ?? 'Ask the user', timeoutMs: 600_000 } } : { name, args } });
  release(use(question, { questions: [{ id: 'send', question: '要发送吗？', header: '发送', multiSelect: false, options: [{ label: '确认发送', description: '发出去' }, { label: '先不发', description: '不发' }] }] }));
  await barSays(/等你确认[\s\S]*口头同意不算/, 'waiting for the click');
  const notices = () => voice.connections.flatMap((c) => c.received).filter((event) => event.item?.type === 'message').map((event) => event.item.content[0].text);
  await waitFor(() => notices().some((text) => /口头同意没有用/.test(text)), 'the voice model told about the click');
  const before = asked.length;
  await hear('好的，发送吧');
  await waitFor(() => output().some((result) => result.status === 'needs_click'), 'the refusal of a spoken yes');
  assert.equal(asked.length, before, 'a spoken yes went to the main model');
  await showPlugin();
  await top();
  await apart('plugin-waiting');
  await press('去会话里确认');
  await until('document.body.innerText.includes("要发送吗？")', 'DSH\'s own question');
  await apart('chat-question');
  step('DSH\'s question makes the task "waiting"; saying yes changes nothing');

  answer = hold;
  await evaluate('[...document.querySelectorAll("button,label,[role=radio],[role=option]")].find((el) => el.innerText?.includes("确认发送"))?.click()');
  await new Promise((r) => { setTimeout(r, 300); });
  if (asked.length === before) await evaluate('[...document.querySelectorAll("button")].find((b) => /^(提交|确认|完成|发送|继续)/.test(b.innerText.trim()) && !b.disabled && !b.closest(".mgo-voice"))?.click()');
  await waitFor(() => asked.length === before + 1, 'the clicked answer at the main model');
  await barSays(/主模型正在做/);
  release({ text: '报告已写好，但邮件没有发出去：收件人不对。' });
  await barSays(/主模型已结束[\s\S]*邮件没有发出去/);
  await waitFor(() => notices().some((text) => /邮件没有发出去/.test(text)), 'the result at the voice model');
  await shot('finished', [[1280, 860], [895, 860]]);
  step('a click lets it go on; what is told at the end is what the main model said');

  const choose = async (label) => {
    await until(`document.body.innerText.includes(${JSON.stringify(label)})`, `the choice "${label}"`);
    const open = asked.length;
    await evaluate(`[...document.querySelectorAll("button,label,[role=radio],[role=option]")].find((el) => el.innerText?.includes(${JSON.stringify(label)}))?.click()`);
    await new Promise((r) => { setTimeout(r, 300); });
    if (asked.length === open) await evaluate('[...document.querySelectorAll("button")].find((b) => /^(提交|确认|完成|发送|继续)/.test(b.innerText.trim()) && !b.disabled && !b.closest(".mgo-voice"))?.click()');
    await waitFor(() => asked.length > open, `the main model after "${label}"`);
  };

  // ------------------------------------------------------------ small things, where DSH and its window are on one Mac
  const offered = voice.last.received.find((event) => event.type === 'session.update').session.tools.map((tool) => tool.function.name);
  assert.equal(offered.includes('open_app'), process.platform === 'darwin', `offered: ${offered}`);
  if (process.platform === 'darwin') {
    // An application nobody has: it goes all the way to the list of this Mac's, and nothing is opened.
    const said = output().length;
    voice.script = (last) => (last?.heard === '打开没有这个应用' ? { call: 'open_app', args: { name: '没有这个应用' } } : last?.heard ? { call: 'delegate_task', args: { task: last.heard } } : { say: '好。', pieces: 1 });
    await hear('打开没有这个应用');
    await barSays(/没有找到应用“没有这个应用”/);
    assert.equal(output()[said].status, 'no_such_app');
    await apart('chat-quick');
    step('small things are offered on this Mac; an application it does not have is said to be missing');
  } else step('small things are not offered here');

  // ------------------------------------------------------------ the question for an application, as DSH shows it
  // Built by the plugin's own code and put through DSH's question tool: this check does not touch any real application.
  for (const [lang, button, why] of [['zh', '删除备忘录', '删掉昨天的购物清单'], ['en', 'Delete Note', 'Remove the shopping list from yesterday'], ['ja', 'メモを削除', '昨日の買い物リストを消す'], ['ko', '메모 삭제', '어제 쓴 장보기 목록 지우기']]) {
    let asks;
    const gate = new VoiceGate({ agent: () => undefined, isRoot: () => true, lang: () => lang, callId: () => 'c1', ask: async ({ questions }) => { [asks] = questions; return { answers: [] }; } });
    const agent = { session: { id: 's1', header: {} } };
    const run = (method, params) => ({ name: 'cua', callId: method, agent, arguments: { method, params } });
    gate.sessionEvent(agent.session, { type: 'user/message', data: { source: { kind: 'user', rpcId: 'modelgo-voice/c1/1' } } });
    gate.result(run('getApp', {}), { value: { appHandle: 'h', name: lang === 'zh' ? '备忘录' : 'Notes', bundleId: 'com.apple.Notes' } });
    gate.result(run('getState', { appHandle: 'h' }), { value: { appHandle: 'h', windowId: null, snapshotId: 's', tree: `AX scope=app\n- [1] AXButton "${button}"` } });
    await gate.preExecute({ ...run('', {}), name: 'cua_run_code', callId: 'program', arguments: { code: 'x', description: why } }, async () => ({ kind: 'allow' }));
    await gate.preExecute({ ...run('click', { appHandle: 'h', snapshotId: 's', elementId: '1' }), rootCallId: 'program' }, async () => ({ kind: 'allow' }));
    assert.equal(asks.options.length, 4);
    // The button, what it is for, and that it looks like a deed.
    const under = asks.detail.split('\n').filter((line) => line.trim() && !/^`+$/.test(line));
    assert.equal(under.length, 3, asks.detail);
    fs.writeFileSync(lines, asks.detail);
    const from = asked.length;
    answer = () => (asked.length === from + 1 ? use(question, { questions: [{ id: asks.id, question: asks.question, header: asks.header, multiSelect: false, options: asks.options }] }) : { text: '这一步处理完了。' });
    await hear('在备忘录里新建一条');
    await until(`document.body.innerText.includes(${JSON.stringify(asks.options[1].label)})`, `the question in ${lang}`);
    // The questions answered before are still in the conversation, and nobody has to read them now.
    await apart(`chat-app-${lang}`, `{ test: (text) => ${JSON.stringify([asks.question, ...asks.options.map(({ label }) => label)])}.some((one) => text.includes(one)) }`);
    for (const [w, h] of [[1175, 860], [1380, 860]]) {
      await page.resize(w, h);
      await new Promise((r) => { setTimeout(r, 250); });
      const cut = await evaluate(`(() => {
        const words = ${JSON.stringify([...under, ...asks.options.flatMap(({ label, description }) => [label, description])])};
        const all = [...document.querySelectorAll('body *')].filter((el) => el.checkVisibility() && !el.closest('.mgo-voice'));
        return words.filter((text) => {
          const el = all.filter((one) => one.textContent.includes(text)).at(-1);
          if (!el) return true;
          for (let at = el; at && at !== document.body; at = at.parentElement) if (getComputedStyle(at).overflowX !== 'visible' && at.scrollWidth > at.clientWidth + 1) return true;
          const range = document.createRange(); range.selectNodeContents(el);
          const [text_, box] = [range.getBoundingClientRect(), el.getBoundingClientRect()];
          return text_.right > innerWidth || (getComputedStyle(el).overflowY !== 'visible' && text_.height > box.height + 1);
        });
      })()`);
      assert.deepEqual(cut, [], `cut off in ${lang} at ${w}`);
      // "Do not allow" is the last of the four: it is there to be seen without scrolling. (4 px: the space under a line's letters.)
      const seen = await evaluate(`(() => {
        const el = [...document.querySelectorAll('body *')].filter((one) => one.checkVisibility() && !one.closest('.mgo-voice') && one.textContent.trim() === ${JSON.stringify(asks.options[3].label)}).at(-1);
        if (!el) return 'no such choice';
        const { top, bottom } = el.getBoundingClientRect();
        for (let at = el.parentElement; at; at = at.parentElement) if (getComputedStyle(at).overflowY !== 'visible') { const box = at.getBoundingClientRect(); if (top < box.top - 1 || bottom > box.bottom + 4) return Math.round(bottom - box.bottom) + ' px below what is shown'; }
        return top >= 0 && bottom <= innerHeight ? '' : 'outside the window';
      })()`);
      assert.equal(seen, '', `the refusal is out of sight in ${lang} at ${w}`);
    }
    await page.resize(1280, 860);
    await choose(asks.options[3].label);
    await barSays(/主模型已结束/);
  }
  step('the question for an application, with the button, the reason and its four choices, is whole in both widths and four languages');

  // ------------------------------------------------------------ nothing runs without a click, whatever the main model does
  const made = () => fs.readdirSync(root, { recursive: true }).some((file) => /made-by-voice/.test(String(file)));
  const run = use('bash', { command: `touch made-by-voice.txt${'\n# 很长的命令'.repeat(40)}`, description: 'Make a file' });
  for (const [label, ran] of [['不允许', false], ['只允许这一次', true]]) {
    const from = asked.length;
    answer = () => (asked.length === from + 1 ? run : { text: '这一步处理完了。' });
    await hear('建一个文件');
    await barSays(/等你确认/, 'waiting for the click on a command');
    assert.equal(made(), false, 'the command ran without a click');
    if (ran) { await until('/touch made-by-voice\\.txt\\s*\\n\\s*# 很长的命令/.test(document.body.innerText)', 'the command as it is'); await barSays(/运行命令|等你确认/); await apart('chat-waiting'); }
    await choose(label);
    assert.equal(made(), ran, `after "${label}": ${JSON.stringify(asked.at(-1).messages.at(-1)).slice(0, 600)}`);
    if (!ran) assert.match(JSON.stringify(asked.at(-1).messages.at(-1)), /did not allow/);
    await barSays(/主模型已结束/);
  }
  const typed = asked.length;
  answer = () => (asked.length === typed + 1 ? use('bash', { command: 'touch typed-by-hand.txt', description: 'Make a file' }) : { text: '好了。' });
  await say('手动建一个文件');
  await waitFor(() => asked.length === typed + 2, 'the typed task, without a question');
  step('a command of a voice task runs only after the click in DSH; "no" keeps it from running; typed tasks are not asked about');

  // ------------------------------------------------------------ the stop key
  answer = hold;
  await hear('再检查一遍文件');
  await waitFor(() => asked.length === typed + 3, 'the next task');
  await barSays(/主模型正在做/);
  // The connection is lost for good: a pause, and on again with a late answer.
  voice.refuse = { status: 401, type: 'authentication_error', code: 'invalid_api_key' };
  voice.last.drop();
  await until('[...document.querySelectorAll(".mgo-voice button")].some((b) => b.innerText.trim() === "继续通话")', 'the pause', 20_000);
  voice.refuse = undefined;
  await onLate('继续通话');
  step('gone on after a pause with the answer 450 ms late: the microphone is on');
  release(use('bash', { command: 'ls', description: 'Look' }));
  await waitFor(() => asked.length === typed + 4, 'the step after a command that only reads');
  await barSays(/运行命令/, 'the step in plain words');
  await apart('chat-working');
  await showPlugin();
  await top();
  await apart('plugin-working');
  const under = await evaluate('(() => { const main = document.querySelector(".mgo-main"); main.scrollTop = main.scrollHeight; const bar = document.querySelector(".mgo-voice").getBoundingClientRect(); const last = [...main.querySelectorAll("button,a,input")].filter((el) => el.checkVisibility()).slice(-6); return { count: last.length, hits: last.filter((el) => el.getBoundingClientRect().bottom > bar.top && el.getBoundingClientRect().right > bar.left).map((el) => el.innerText) }; })()');
  assert.ok(under.count && !under.hits.length, `at the end of the page the bar lies on ${JSON.stringify(under)}`);
  await barSays(/主模型正在做/, 'the task on another page of the window');
  await page.key('Escape');
  await barSays(/任务已停止，没有做完/);
  release({ text: '太晚了' });
  await new Promise((r) => { setTimeout(r, 500); });
  assert.match(await bar(), /任务已停止/);
  step('Esc stops the main model from another page of the window; a late answer changes nothing');

  // ------------------------------------------------------------ the end
  await press('结束通话');
  await waitFor(() => !voice.last.open, 'the connection closed');
  assert.equal(await bar(), '');
  await until('/今天的语音费用约/.test(document.querySelector(".mgo-voice-card").innerText)', 'the day\'s cost');
  await top();
  assert.equal(await evaluate('document.getElementById("mgo-voice-quick")?.checked ?? null'), process.platform === 'darwin' ? true : null, 'the switch for small things');
  await shot('panel-on', [[1175, 860], [1380, 860]]);
  if (process.platform === 'darwin') {
    await evaluate('document.getElementById("mgo-voice-quick").click()');
    await waitFor(() => /voice:[\s\S]*quick: false/.test(fs.readFileSync(patch, 'utf8')), 'the switch for small things in the configuration');
  }
  assert.equal(await evaluate('document.getElementById("mgo-voice-bar")?.checked ?? null'), process.platform === 'darwin' ? false : null, 'the switch for the floating bar');
  if (process.platform === 'darwin') {
    // No call is open: nothing comes up.
    await evaluate('document.getElementById("mgo-voice-bar").click()');
    await waitFor(() => /voice:[\s\S]*bar: true/.test(fs.readFileSync(patch, 'utf8')), 'the switch for the floating bar in the configuration');
  }
  step('ending closes the connection, and the page has the day\'s cost');

  // ------------------------------------------------------------ two pictures in one conversation
  // The task Esc stopped ends in a tool's result, which the stand-in would take for the picture's: something else is said first.
  answer = () => ({ text: '你好' });
  const greeted = asked.length;
  await evaluate('[...document.querySelectorAll("a,button,[role=button],[role=treeitem],[role=option],li,div")].filter((el) => el.innerText?.trim().split("\\n")[0] === "标题" && el.checkVisibility()).at(-1)?.click()');
  await until(`!document.querySelector(".mgo-main") && Boolean(${box}?.checkVisibility())`, 'the conversation from the sidebar');
  await say('先打个招呼');
  await waitFor(() => asked.length === greeted + 1, 'the greeting at the main model');
  await until('document.querySelectorAll("[data-turn-tail]").length > 0', 'its reply');
  // Left to itself the stand-in for the main model draws, and gives every such call the same id, as some models do.
  answer = () => undefined;
  const drawn = () => evaluate('[...document.querySelectorAll("[data-turn-tail]")].map((el) => [...el.querySelectorAll(".mgo-gallery img")].map((img) => img.alt))');
  const pictures = path.join(env.DSH_HOME, 'plugin-data', 'dsh-modelgo-provider', 'images');
  const files = [];
  for (const words of ['画一张日落', '再画一张日落']) {
    const from = asked.length;
    await say(words);
    await waitFor(() => asked.length === from + 2, 'the picture told to the main model');
    files.push(...fs.readdirSync(pictures).filter((file) => !files.includes(file)));
    const want = JSON.stringify(files.map((file) => [file]));
    await waitFor(async () => JSON.stringify((await drawn()).slice(-files.length)) === want, `one picture under each reply, ${want}`).catch(async (error) => { throw new Error(`${error.message}\nthere are: ${JSON.stringify(await drawn())}`); });
  }
  assert.equal(files.length, 2);
  await shot('two-pictures');
  await evaluate('void setTimeout(() => location.reload(), 0)');
  await new Promise((r) => { setTimeout(r, 1000); });
  await until('document.querySelector("[data-turn-tail]")?.checkVisibility()', 'the conversation after a reload', 40_000);
  await waitFor(async () => JSON.stringify((await drawn()).slice(-2)) === JSON.stringify(files.map((file) => [file])), 'the same pictures after a reload').catch(async (error) => { throw new Error(`${error.message}\nthere are: ${JSON.stringify(await drawn())}`); });
  step('two pictures in one conversation, their calls with the same id: one under each reply, also after a reload');

  assert.doesNotMatch(out, /did not activate|failed to import|mgk_smoke/, out.slice(-2000));
  assert.deepEqual(page.log.filter((line) => /mgo|modelgo|voice/i.test(line)), [], 'errors of the plugin in the page');
} catch (error) {
  if (page && SHOTS) await page.shot(path.join(SHOTS, 'failed.png')).catch(() => {});
  throw error;
} finally {
  await page?.close();
  if (child && child.exitCode === null) { const gone = new Promise((resolve) => { child.once('exit', resolve); }); child.kill('SIGTERM'); const timer = setTimeout(() => child.kill('SIGKILL'), 5000); await gone; clearTimeout(timer); }
  await voice.close();
  gateway.close();
  fs.rmSync(root, { recursive: true, force: true });
}
