import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadClient } from './support/browser.js';

const BAR = 'shell.overlay#@model-go/dsh-modelgo-provider/voice';
const BUTTON = 'conversation.session.header.utilities#@model-go/dsh-modelgo-provider/voice';
const turns = async (n = 8) => { for (let i = 0; i < n; i += 1) await new Promise((r) => { setImmediate(r); }); };
const base = (more = {}) => ({ id: 'c1', phase: 'listening', mic: true, heard: { text: '', final: true }, said: { text: '', doubt: false }, task: { state: 'idle', open: false, step: 0, steps: [] }, cost: { usd: 0, uncounted: 0 }, startedAt: 0, ...more });
const task = (more = {}) => ({ state: 'running', open: true, title: '查高铁', step: 3, steps: [{ step: 2, tool: 'computer_screenshot' }, { step: 3, tool: 'computer_click' }], ...more });

/** A page with a microphone the test speaks into, a loudspeaker it reads, and a Host whose lines it writes. */
async function page({ enabled = true, lang = 'zh', deny, session = {}, undeclared, browser = true, info = {}, acts = {}, insecure, timers, windowMore } = {}) {
  const it = { contexts: [], tracks: [], played: [], prompts: [], cancels: [], fetches: [], lines: undefined, now: 0 };
  class AudioContext {
    constructor({ sampleRate = 48000 } = {}) { Object.assign(this, { sampleRate, state: 'running', destination: {} }); it.contexts.push(this); }
    get currentTime() { return it.now; }
    resume() { return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createGain() { return { gain: {}, connect() {} }; }
    createMediaStreamSource() { return { connect() {} }; }
    // No worklet, so that the page takes the older way, which a test can feed.
    createScriptProcessor() { this.tap = { connect() {} }; return this.tap; }
    createBuffer(_channels, length, rate) { return { duration: length / rate, getChannelData: () => new Float32Array(length) }; }
    createBufferSource() {
      const source = { connect() {}, disconnect() {}, start: (at) => { it.played.push(source); source.at = at; }, stop: () => { source.stopped = true; } };
      return source;
    }
  }
  const mediaDevices = { getUserMedia: async (wanted) => {
    it.wanted = structuredClone(wanted);
    await it.gate;
    if (deny) throw Object.assign(new Error('no'), { name: deny });
    const track = { stop: () => { track.stopped = true; } };
    it.tracks.push(track);
    return { getTracks: () => [track] };
  } };
  const fetch = async (url, options) => {
    it.fetches.push({ url, body: JSON.parse(options.body) });
    if (it.refuse) return Response.json({ result: { ok: false, error: { code: `modelgo/${it.refuse}` } } });
    const body = new ReadableStream({ start: (controller) => { it.lines = controller; } });
    options.signal.addEventListener('abort', () => { it.aborted = true; });
    return new Response(body, { headers: { 'content-type': 'application/x-ndjson' } });
  };
  const client = loadClient({
    lang, services: ['connection', 'uiConversation', 'uiWorkspace'], ...(undeclared ? { undeclared } : {}),
    session: session && { prompt: async (request) => { it.prompts.push(structuredClone(request)); return { ok: true, value: {} }; }, cancel: async (request) => { it.cancels.push(structuredClone(request)); return { ok: true }; }, ...session },
    workspace: { startSession() {}, openSession: (id) => { it.opened = id; } },
    ...(insecure ? { windowMore: { isSecureContext: false } } : {}), ...(timers ? { timers } : {}), ...(windowMore ? { hasFocus: windowMore.hasFocus } : {}),
    ...(browser ? { mediaDevices, globals: { AudioContext, fetch, atob, btoa, TextDecoder, Blob, Uint8Array, Int16Array, Float32Array, ...timers } } : {}),
    answer: async (name, payload) => {
      if (name === 'voiceInfo') await it.slow;
      if (name === 'voiceInfo') return { ok: true, value: { available: true, supported: true, writable: true, enabled, idleSeconds: 90, today: { usd: 0, uncounted: 0, calls: 0 }, ...info } };
      if (name === 'voiceAct' && acts[payload.action]) return acts[payload.action]();
      // The rest of the page is still being read: this test is not about it.
      if (!/voice/i.test(name)) return new Promise(() => {});
      return { ok: true, value: name === 'voiceAct' && payload.action === 'stop' ? { reached: true } : {} };
    },
  });
  Object.assign(it, { client, acts: () => client.calls.filter((call) => call.method === 'modelgo.voiceAct').map((call) => call.payload), sounds: () => client.calls.filter((call) => call.method === 'modelgo.voiceSound').map((call) => call.payload) });
  if (client.slots.has(BUTTON)) { it.button = client.mount(BUTTON, { sessionId: 's1' }); await it.button.settle(); }
  if (client.slots.has(BAR)) { it.bar = client.mount(BAR); await it.bar.settle(); }
  it.say = async (...lines) => { for (const line of lines) it.lines.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`)); await turns(); await it.bar.settle(); };
  it.click = async (words) => { const [button] = it.bar.find((node, text) => node.type === 'button' && (text === words || node.props['aria-label'] === words)); assert.ok(button, `no button "${words}" in: ${it.bar.text()}`); button.props.onClick(); await turns(); await it.bar.settle(); };
  it.start = async () => { it.button.find((node) => node.type === 'button')[0].props.onClick(); await turns(); await it.bar.settle(); };
  it.open = async (view = {}) => { await it.start(); await it.say({ t: 'hello', callId: 'c1' }, { t: 'view', view: base(view) }); };
  /** Speak into the microphone: `level` 0…1, for `ms`. */
  it.speak = async (level, ms = 100) => {
    const { tap } = it.contexts.find((context) => context.tap && context.state !== 'closed');
    for (let i = 0; i < ms / 20; i += 1) tap.onaudioprocess({ inputBuffer: { getChannelData: () => Float32Array.from({ length: 320 }, (_, n) => (n % 2 ? level : -level)) } });
    await turns();
  };
  it.key = (key, more = {}) => client.onWindow('keydown', { key, ...more });
  it.sound = { t: 'audio', n: 1, data: Buffer.alloc(15360).toString('base64') };
  return it;
}

test('switched off, a conversation has no button and nothing is asked of the microphone', async () => {
  const it = await page({ enabled: false });
  assert.equal(it.button.find((node) => node.type === 'button').length, 0);
  assert.equal(it.tracks.length, 0);
  assert.equal(it.bar.text(), '');
});

test('a click asks for the microphone with echo cancellation, then opens the call for that conversation', async () => {
  const it = await page();
  assert.equal(it.wanted, undefined);
  await it.start();
  assert.deepEqual(it.wanted, { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  assert.equal(it.fetches[0].url, 'http://dsh.local/api/modelgo.voice');
  assert.deepEqual(it.fetches[0].body.payload, { sessionId: 's1', lang: 'zh' });
  assert.match(it.bar.text(), /正在连接/);
  await it.say({ t: 'hello', callId: 'c1' }, { t: 'view', view: base() });
  assert.match(it.bar.text(), /正在听/);
  assert.equal(it.bar.find((node) => node.props['aria-label'] === '麦克风已打开').length, 1);
});

test('no microphone: nothing is connected, and the reason is said', async () => {
  for (const [deny, words] of [['NotAllowedError', /没有麦克风权限/], ['NotFoundError', /没有找到可用的麦克风/]]) {
    const it = await page({ deny });
    await it.start();
    assert.equal(it.fetches.length, 0);
    assert.match(it.bar.text(), words);
    await it.click('关闭');
    assert.equal(it.bar.text(), '');
  }
});

test('sound goes up in order, one request at a time, and what piled up goes together', async () => {
  let release;
  const it = await page();
  await it.open();
  await it.speak(0.001, 100);
  assert.equal(it.sounds().length, 1);
  assert.equal(Buffer.from(it.sounds()[0].data, 'base64').length, 3200, '100 ms at 16 kHz');
  assert.equal(release, undefined);
  await it.speak(0.001, 300);
  const bytes = it.sounds().reduce((sum, { data }) => sum + Buffer.from(data, 'base64').length, 0);
  assert.ok(bytes >= 12800 - 3200 && bytes <= 12800, String(bytes));
});

test('talking over an answer silences it here at once, before the Host has answered', async () => {
  let answer;
  const it = await page({ acts: { interrupt: () => new Promise((resolve) => { answer = resolve; }) } });
  await it.open();
  await it.say(it.sound, it.sound);
  assert.equal(it.played.length, 2);
  await it.speak(0.3, 60);
  assert.equal(it.played[0].stopped, undefined, 'a click or a cough is too short');
  await it.speak(0.001, 20);
  await it.speak(0.3, 80);
  assert.ok(it.played.every((source) => source.stopped));
  assert.equal(it.acts().at(-1).action, 'interrupt');
  assert.ok(answer, 'and that without the Host having answered yet');
  // What was on its way is dropped, until the Host says where the old answers end.
  await it.say(it.sound, { ...it.sound, n: 2 });
  assert.equal(it.played.length, 2);
  await it.say({ t: 'cut', upTo: 1, id: it.acts().at(-1).id }, it.sound, { ...it.sound, n: 2 });
  assert.equal(it.played.length, 3);
});

test('a quiet room does not interrupt, nor does speech while nothing plays', async () => {
  const it = await page();
  await it.open();
  await it.say(it.sound);
  await it.speak(0.01, 400);
  assert.equal(it.acts().length, 0);
  it.now = 60;
  await it.speak(0.3, 400);
  assert.equal(it.acts().length, 0);
});

test('an interruption that does not reach the Host does not leave the call silent for ever', async () => {
  const it = await page({ acts: { interrupt: async () => { throw new Error('network'); } } });
  await it.open();
  await it.say(it.sound);
  await it.speak(0.3, 100);
  await it.say(it.sound, { ...it.sound, n: 2 });
  assert.equal(it.played.length, 2, 'the old answer stays silent, the next one is heard');
});

test('a task is handed to DSH as the user\'s message, and the Host is told that it went out or did not', async () => {
  const it = await page();
  await it.open();
  await it.say({ t: 'do', requestId: 'modelgo-voice/c1/1', mode: 'steer', text: '查高铁' });
  assert.deepEqual(it.prompts, [{ requestId: 'modelgo-voice/c1/1', sessionId: 's1', mode: 'steer', content: [{ type: 'text', text: '查高铁' }] }]);
  assert.deepEqual(it.acts().at(-1), { callId: 'c1', action: 'handed', requestId: 'modelgo-voice/c1/1', ok: true });
  const no = await page({ session: { prompt: async () => ({ ok: false }) } });
  await no.open();
  await no.say({ t: 'do', requestId: 'x', mode: 'queue', text: 'y' });
  assert.equal(no.acts().at(-1).ok, false);
});

test('Esc: silence at once and the Host told, from anywhere in the window; with nothing to stop it is left alone', async () => {
  const it = await page();
  await it.open();
  it.key('Escape');
  assert.equal(it.acts().length, 0);
  await it.say(it.sound, { t: 'view', view: base({ task: task() }) });
  it.key('Escape', { isComposing: true });
  assert.equal(it.acts().length, 0, 'an input method is being closed');
  it.key('Escape');
  assert.ok(it.played[0].stopped);
  assert.equal(it.acts()[0].action, 'stop');
  await turns();
  assert.equal(it.cancels.length, 0);
});

test('the stop reaches DSH itself when the Host cannot stop the agent, or cannot be reached', async () => {
  for (const stop of [async () => ({ ok: true, value: { reached: false } }), async () => { throw new Error('network'); }]) {
    const it = await page({ acts: { stop } });
    await it.open({ task: task() });
    await it.click('停止 Esc');
    assert.deepEqual(it.cancels, [{ sessionId: 's1' }]);
  }
});

test('the four states, each with its own mark, and the task as the log has it', async () => {
  const it = await page();
  await it.open();
  const mark = () => it.bar.find((node) => /mgo-voice-dot/.test(node.props.className))[0].props.className;
  await it.say({ t: 'view', view: base({ phase: 'hearing', heard: { text: '打开浏览器', final: false } }) });
  assert.match(it.bar.text(), /正在听你说.*你 打开浏览器/); assert.match(mark(), /hear/);
  await it.say({ t: 'view', view: base({ phase: 'speaking', said: { text: '好的', doubt: false } }) });
  assert.match(it.bar.text(), /正在回答.*语音 好的/); assert.match(mark(), /say/);
  await it.say({ t: 'view', view: base({ task: task() }) });
  assert.match(it.bar.text(), /正在操作电脑.*主模型正在做 第 3 步.*computer_screenshot.*computer_click.*停止 Esc/); assert.match(mark(), /work/);
  await it.say({ t: 'view', view: base({ phase: 'speaking', task: task({ state: 'waiting' }) }) });
  assert.match(it.bar.text(), /等你确认.*口头同意不算/); assert.match(mark(), /ask/);
  await it.click('去会话里确认');
  assert.equal(it.opened, 's1');
  await it.say({ t: 'view', view: base({ task: task({ state: 'finished', open: false, said: '没能写进备忘录' }) }) });
  assert.match(it.bar.text(), /它说： 没能写进备忘录/);
  assert.doesNotMatch(it.bar.text(), /停止 Esc/);
  await it.say({ t: 'view', view: base({ said: { text: '已经做好了', doubt: true }, task: task({ stopping: 'stuck' }) }) });
  assert.match(it.bar.text(), /以这里的任务状态为准/);
  assert.match(it.bar.text(), /还没有停下来/);
});

test('nothing in the bar confirms anything: waiting for a click, it only leads to the conversation', async () => {
  const it = await page();
  await it.open({ task: task({ state: 'waiting' }) });
  assert.deepEqual(it.bar.find((node) => node.type === 'button').map((node) => node.props['aria-label'] ?? node.children.join('')), ['麦克风已打开', '结束通话', '去会话里确认', '停止 Esc']);
});

test('paused: the microphone is let go, and only the user\'s click opens it again', async () => {
  const it = await page();
  await it.open();
  await it.say({ t: 'view', view: base({ phase: 'paused', mic: false, task: task() }) });
  assert.equal(it.tracks[0].stopped, true);
  assert.equal(it.bar.find((node) => node.props['aria-label'] === '麦克风已关闭').length, 1);
  // Even if the Host said so.
  await it.say({ t: 'view', view: base({ mic: true, task: task() }) }, { t: 'view', view: base({ phase: 'paused', mic: false, task: task() }) });
  assert.equal(it.tracks.length, 1);
  await it.click('继续通话');
  assert.equal(it.tracks.length, 2);
  assert.equal(it.acts().at(-1).action, 'resume');
  // The Host's first word after that still is about the pause it is leaving.
  await it.say({ t: 'view', view: base({ phase: 'connecting', task: task() }) });
  assert.equal(it.tracks[1].stopped, undefined);
});

test('gone on talking, and refused at once: the microphone is closed, in whatever order the news comes, and can be opened again', async () => {
  const on = { t: 'view', view: base({ phase: 'connecting', task: task() }) };
  const off = { t: 'view', view: base({ phase: 'paused', mic: false, problem: 'MISSING_CREDENTIAL', task: task() }) };
  const ways = {
    'the lines before the answer': (it) => async () => { await it.say(on, off); return { ok: true, value: { mic: false } }; },
    'the lines before the answer, which is older': (it) => async () => { await it.say(on, off); return { ok: true, value: { mic: true } }; },
    'the answer before the lines': (it) => async () => { setTimeout(() => { it.lines.enqueue(new TextEncoder().encode(`${JSON.stringify(on)}\n${JSON.stringify(off)}\n`)); }, 5); return { ok: true, value: { mic: true } }; },
    'only the answer': () => async () => ({ ok: true, value: { mic: false } }),
    'the call to the Host fails': () => async () => { throw new Error('network'); },
    'the Host refuses': () => async () => ({ ok: false, error: { code: 'modelgo/NO_CALL', message: 'over' } }),
  };
  for (const [way, make] of Object.entries(ways)) {
    const acts = {};
    const it = await page({ acts });
    acts.resume = make(it);
    await it.open({ task: task() });
    await it.say({ t: 'view', view: base({ phase: 'paused', mic: false, task: task() }) });
    await it.click('继续通话');
    await new Promise((resolve) => { setTimeout(resolve, 15); }); await turns(); await it.bar.settle();
    assert.equal(it.tracks.length, 2, way);
    assert.equal(it.tracks[1].stopped, true, way);
    assert.equal(it.bar.find((node) => node.props['aria-label'] === '麦克风已关闭').length, 1, way);
    acts.resume = async () => { await it.say(on); return { ok: true, value: { mic: true } }; };
    await it.click('继续通话');
    assert.equal(it.tracks.length, 3, way);
    assert.equal(it.tracks[2].stopped, undefined, way);
  }
});

test('a line from before the click on "go on" does not close the microphone it opened', async () => {
  const it = await page({ acts: { resume: async () => ({ ok: true, value: { mic: true } }) } });
  await it.open({ task: task() });
  const paused = { t: 'view', view: base({ phase: 'paused', mic: false, task: task() }) };
  await it.say(paused);
  await it.click('继续通话');
  await it.say(paused, { t: 'view', view: base({ phase: 'connecting', task: task() }) }, { t: 'view', view: base({ task: task() }) });
  assert.equal(it.tracks[1].stopped, undefined);
  await it.say(paused);
  assert.equal(it.tracks[1].stopped, true);
});

test('ended while the microphone is being opened, at the start or to go on: closed as soon as it is there', async () => {
  const it = await page();
  await it.open({ task: task() });
  await it.say({ t: 'view', view: base({ phase: 'paused', mic: false, task: task() }) });
  let release;
  it.gate = new Promise((resolve) => { release = resolve; });
  await it.click('继续通话');
  await it.click('结束通话');
  release(); await turns();
  assert.equal(it.tracks.length, 2);
  assert.ok(it.tracks.every((track) => track.stopped));
  it.gate = new Promise((resolve) => { release = resolve; });
  await it.start();
  await it.click('结束通话');
  release(); await turns();
  assert.equal(it.tracks.length, 3);
  assert.equal(it.tracks[2].stopped, true);
});

test('the call is near its longest time: how long it still has; and at the end why, without a state that is soon old', async () => {
  const it = await page();
  await it.open({ task: task(), minutesLeft: 4 });
  assert.match(it.bar.text(), /通话最长 60 分钟，大约 4 分钟后自动结束。任务会照常继续/);
  await it.say({ t: 'end', reason: 'limit', view: base({ task: task() }) });
  assert.match(it.bar.text(), /已满 60 分钟.*任务会照常继续/);
  assert.doesNotMatch(it.bar.text(), /主模型正在做/);
  assert.equal(it.tracks[0].stopped, true);
});

test('something still runs in the background: the bar does not say that all is done', async () => {
  const it = await page();
  await it.open({ task: task({ state: 'finished', open: false, more: true, said: '测试在跑' }) });
  assert.match(it.bar.text(), /这一步做完了，还有后台任务在跑.*测试在跑/);
  assert.doesNotMatch(it.bar.text(), /主模型已结束/);
});

test('ended by the user: microphone, sound and connection go at once', async () => {
  const it = await page();
  await it.open();
  await it.say(it.sound);
  await it.click('结束通话');
  assert.equal(it.tracks[0].stopped, true);
  assert.ok(it.contexts.every((context) => context.state === 'closed'));
  assert.equal(it.aborted, true);
  assert.equal(it.acts().at(-1).action, 'end');
  assert.equal(it.bar.text(), '');
});

test('ended by itself: why, and how the task really stands', async () => {
  const it = await page();
  await it.open();
  await it.say({ t: 'end', reason: 'refused', code: 'NO_FUNDS', view: base({ task: task({ state: 'failed', open: false, reason: 'boom' }) }) });
  assert.match(it.bar.text(), /余额不足.*任务失败，没有做完/);
  assert.equal(it.tracks[0].stopped, true);
});

test('refused before it began, a Host that vanishes, a microphone that is pulled out', async () => {
  const busy = await page(); busy.refuse = 'BUSY';
  await busy.start();
  assert.match(busy.bar.text(), /已经有一个通话/);
  const gone = await page();
  await gone.open();
  gone.lines.close(); await turns(); await gone.bar.settle();
  assert.match(gone.bar.text(), /意外中断/);
  assert.equal(gone.tracks[0].stopped, true);
  const pulled = await page();
  await pulled.open();
  pulled.tracks[0].onended(); await turns(); await pulled.bar.settle();
  assert.match(pulled.bar.text(), /麦克风断开/);
});

test('the window losing focus or being hidden changes nothing', async () => {
  const it = await page();
  await it.open();
  it.client.onWindow('blur', {}); it.client.hidden();
  await it.bar.settle();
  assert.equal(it.tracks[0].stopped, undefined);
  assert.equal(it.client.pageListeners().blur, undefined);
  await it.speak(0.001, 100);
  assert.equal(it.sounds().length, 1);
});

/** The section on the plugin page, below the usage. */
const section = async (it) => { const main = it.client.mount('main#modelgo-usage'); await main.settle(); await main.settle(); return { main, card: main.find((node) => node.props.className === 'mgo-voice-card')[0] }; };
const wordsOf = (node) => (Array.isArray(node) ? node.map(wordsOf).join(' ') : node && typeof node === 'object' ? wordsOf(node.children) : String(node ?? ''));

for (const [what, options, words] of [['the overlay', { undeclared: ['shell.overlay'] }], ['the session calls', { session: null }], ['microphone access', { browser: false }], ['a Host with WebSocket', { info: { supported: false } }], ['a secure address', { insecure: true }, /https/]]) {
  test(`without ${what}: no button in the conversation, and the page says what is needed with the switch out of reach`, async () => {
    const it = await page(options);
    assert.equal(it.button.find((node) => node.type === 'button').length, 0);
    const { main, card } = await section(it);
    assert.match(wordsOf(card), words ?? /需要更新的 DSH/);
    assert.equal(main.find((node) => node.props['aria-describedby'] === 'mgo-voice-about')[0].props.disabled, true);
  });
}

test('the switch says what it means; on, there is a start button and the day\'s cost', async () => {
  const off = await section(await page({ enabled: false }));
  assert.match(wordsOf(off.card), /声音会发给 ModelGo 的实时语音模型，按用量计费.*主模型/);
  assert.doesNotMatch(wordsOf(off.card), /开始通话/);
  const it = await page({ info: { today: { usd: 0.0123, uncounted: 2, calls: 3 } } });
  const on = await section(it);
  assert.match(wordsOf(on.card), /建议戴耳机.*开始通话.*约 \$0\.012（3 次通话）.*2 次回答被打断/s);
  on.main.find((node, text) => node.type === 'button' && text === '开始通话')[0].props.onClick();
  await turns();
  assert.equal(it.fetches[0].body.payload.sessionId, 's1');
  on.main.find((node) => node.props['aria-describedby'] === 'mgo-voice-about')[0].props.onChange({ target: { checked: false } });
  await turns();
  assert.deepEqual(it.client.calls.filter((call) => call.method === 'modelgo.setVoice').map((call) => call.payload), [{ enabled: false }]);
  assert.equal(it.tracks[0].stopped, true, 'switched off, the call is over here too');
});

test('what was read before the switch was moved does not move it back', async () => {
  const it = await page({ enabled: false });
  let arrive;
  it.slow = new Promise((resolve) => { arrive = resolve; });
  const { main } = await section(it);
  const toggle = () => main.find((node) => node.props['aria-describedby'] === 'mgo-voice-about')[0];
  toggle().props.onChange({ target: { checked: true } });
  await main.settle();
  assert.equal(toggle().props.checked, true);
  arrive();
  await turns();
  await main.settle();
  assert.equal(toggle().props.checked, true);
  assert.equal(main.find((node, text) => node.type === 'button' && text === '开始通话').length, 1);
});

test('the steps are in the words of DSH\'s conversation, in four languages; a tool it has no words for keeps its name', async () => {
  const steps = ['bash', 'cua_run_code', 'web_search', 'my_own_tool', 'constructor'].map((tool, i) => ({ step: i + 1, tool }));
  for (const [lang, words] of [['zh', /操作电脑[\s\S]*网页搜索/], ['en', /Computer use[\s\S]*Search the web/], ['ja', /コンピューターを操作[\s\S]*ウェブ検索/], ['ko', /컴퓨터 조작[\s\S]*웹 검색/]]) {
    const it = await page({ lang });
    await it.open({ task: task({ steps: steps.slice(0, 4) }) });
    assert.match(it.bar.text(), words, lang);
    assert.match(it.bar.text(), /my_own_tool/);
    assert.doesNotMatch(it.bar.text(), /\bbash\b|cua_run_code|web_search/);
    await it.say({ t: 'view', view: base({ task: task({ steps: steps.slice(3) }) }) });
    assert.match(it.bar.text(), /constructor/);
  }
});

test('the Models tab has one line that leads to the switch, only while voice calls are off and possible', async () => {
  const it = await page({ enabled: false });
  const { main } = await section(it);
  const hint = () => main.find((node) => node.props.className === 'mgo-voice-hint');
  assert.equal(hint().length, 1);
  main.find((node) => node.props.className === 'mgo-voice-to')[0].props.onClick();
  await main.settle();
  assert.equal(main.find((node) => node.props.id === 'mgo-panel-usage')[0].props.hidden, false);
  main.find((node) => node.props['aria-describedby'] === 'mgo-voice-about')[0].props.onChange({ target: { checked: true } });
  await main.settle();
  assert.equal(hint().length, 0);
  assert.equal((await section(await page({ enabled: false, info: { supported: false } }))).main.find((node) => node.props.className === 'mgo-voice-hint').length, 0);
});

test('a DSH whose plugin side has no voice calls: nothing at all', async () => {
  const it = await page({ info: { available: false } });
  assert.equal(it.button.text(), '');
  assert.equal(it.button.find((node) => node.type === 'button').length, 0);
});

test('four languages, each whole: no word of another on the bar', async () => {
  const foreign = { zh: /[ぁ-んァ-ヶ가-힣]/, en: /[ぁ-んァ-ヶ가-힣一-龥]/, ja: /[가-힣]/, ko: /[ぁ-んァ-ヶ一-龥]/ };
  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const it = await page({ lang });
    await it.open({ heard: { text: 'x', final: true }, task: task({ title: 'x', state: 'waiting', stopping: 'stuck' }), said: { text: 'y', doubt: true }, problem: 'NO_FUNDS' });
    const text = it.bar.text();
    assert.doesNotMatch(text, /undefined/);
    assert.doesNotMatch(text, foreign[lang], text);
    assert.match(text, { zh: /等你确认/, en: /Waiting for your click/, ja: /確認待ち/, ko: /확인 대기 중/ }[lang]);
  }
});

test('small things have their own switch in the same card, only where they can be done; during a call there is nothing to start', async () => {
  const quick = (main) => main.find((node) => node.props['aria-labelledby'] === 'mgo-voice-quick-title')[0];
  for (const info of [{}, { quick: { possible: false, enabled: true } }]) assert.equal(quick((await section(await page({ info }))).main), undefined);
  assert.equal(quick((await section(await page({ enabled: false, info: { quick: { possible: true, enabled: true } } }))).main), undefined);
  const it = await page({ info: { quick: { possible: true, enabled: true } } });
  const { main, card } = await section(it);
  assert.match(wordsOf(card), /小事直接做.*不经过主模型/);
  assert.equal(quick(main).props.checked, true);
  await it.open();
  await main.settle();
  assert.equal(main.find((node, text) => node.type === 'button' && text === '开始通话').length, 0);
  quick(main).props.onChange({ target: { checked: false } });
  await turns();
  await main.settle();
  assert.equal(quick(main).props.checked, false);
  assert.deepEqual(it.client.calls.filter((call) => call.method === 'modelgo.setVoice').map((call) => call.payload), [{ quick: false }]);
  assert.notEqual(it.tracks[0].stopped, true, 'the call goes on');
});

test('what was done at once is on the bar as it came out, in four languages', async () => {
  const name = 'Zed';
  const all = [{ kind: 'app', name, ok: true }, { kind: 'site', name, ok: true }, { kind: 'search', name, ok: true }, { kind: 'volume', level: 37, muted: false, ok: true }, { kind: 'volume', level: 37, muted: true, ok: true }, ...['unknown', 'which', 'first', 'address', 'ending', 'slow', 'failed'].map((why) => ({ kind: 'app', name, ok: false, why })), { kind: 'volume', ok: false, why: 'device' }, { kind: 'volume', ok: false, why: 'failed' }, { kind: 'app', name, ok: false, why: 'something new' }];
  const foreign = { zh: /[ぁ-んァ-ヶ가-힣]/, en: /[ぁ-んァ-ヶ가-힣一-龥]/, ja: /[가-힣]/, ko: /[ぁ-んァ-ヶ一-龥]/ };
  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const it = await page({ lang });
    const seen = new Set();
    for (const one of all) {
      if (!seen.size) await it.open({ did: [one] }); else await it.say({ t: 'view', view: base({ did: [one] }) });
      const [line] = it.bar.find((node) => node.props.className === 'mgo-voice-did').map(wordsOf);
      assert.ok(line && !/undefined|=>/.test(line) && !foreign[lang].test(line), `${lang}: ${line}`);
      assert.ok(line.startsWith(one.ok ? '✓' : '!'), line);
      if (one.kind !== 'volume') assert.match(line, /Zed/);
      seen.add(line);
    }
    assert.equal(seen.size, all.length - 1, 'each says something of its own');
  }
});

// ---------------------------------------------------------------- the microphone's switch, and the floating bar
const switched = (it) => it.bar.find((node) => /mgo-voice-mic/.test(node.props.className ?? ''))[0].props;
const loud = ({ data }) => Buffer.from(data, 'base64').some((byte) => byte !== 0);

test('the microphone is turned off and on in the bar: silence goes out at once, and nothing interrupts an answer', async () => {
  let answer;
  const it = await page({ acts: { mute: () => new Promise((resolve) => { answer = () => resolve({ ok: true, value: {} }); }) } });
  await it.open();
  assert.deepEqual([switched(it)['aria-checked'], switched(it).title], [true, '关闭麦克风']);
  await it.click('麦克风已打开');
  assert.equal(it.tracks[0].enabled, false, 'before the Host has answered');
  await it.speak(0.3, 100);
  assert.equal(loud(it.sounds().at(-1)), false);
  // A line from before it changes nothing.
  await it.say({ t: 'view', view: base() });
  await it.speak(0.3, 100);
  assert.equal(loud(it.sounds().at(-1)), false);
  answer();
  await turns(); await it.bar.settle();
  assert.deepEqual([switched(it)['aria-checked'], switched(it).title], [false, '打开麦克风']);
  assert.match(it.bar.text(), /已停止收音/);
  await it.say({ t: 'view', view: base({ muted: true }) }, it.sound);
  await it.speak(0.3, 200);
  assert.equal(it.acts().filter((act) => act.action === 'interrupt').length, 0);
  await it.click('麦克风已关闭');
  assert.equal(it.tracks[0].enabled, true);
  assert.notEqual(it.tracks[0].stopped, true);
  await it.say({ t: 'view', view: base() });
  await it.speak(0.3, 100);
  assert.equal(loud(it.sounds().at(-1)), true);
  assert.deepEqual(it.acts().map((act) => act.action).filter((name) => /mute/.test(name)), ['mute', 'unmute']);
});

test('turned off from the floating bar: the page follows the Host; what did not reach the Host is taken back', async () => {
  const it = await page({ acts: { mute: async () => ({ ok: false, error: { code: 'x', message: 'x' } }) } });
  await it.open();
  await it.say({ t: 'view', view: base({ muted: true }) });
  assert.deepEqual([it.tracks[0].enabled, switched(it)['aria-checked']], [false, false]);
  await it.say({ t: 'view', view: base() });
  assert.deepEqual([it.tracks[0].enabled, switched(it)['aria-checked']], [true, true]);
  await it.click('麦克风已打开');
  assert.deepEqual([it.tracks[0].enabled, switched(it)['aria-checked']], [true, true]);
});

test('stop and go on, pressed on the floating bar, do in the page what its own key and button do', async () => {
  const it = await page({ acts: { stop: async () => ({ ok: true, value: { reached: false } }) } });
  await it.open({ task: task() });
  await it.say({ t: 'stop' });
  assert.equal(it.acts().at(-1).action, 'stop');
  assert.deepEqual(it.cancels, [{ sessionId: 's1' }], 'by DSH\'s own stop, as with the key');
  await it.say({ t: 'view', view: base({ phase: 'paused', mic: false, task: task() }) });
  assert.equal(it.tracks[0].stopped, true);
  await it.say({ t: 'resume' });
  assert.equal(it.tracks.length, 2);
  assert.equal(it.acts().at(-1).action, 'resume');
});

/** A page that can have the floating bar, whose window comes and goes. */
const floating = async (options = {}) => {
  let focused = true;
  let tick;
  const it = await page({ info: { bar: { possible: true, enabled: true } }, windowMore: { hasFocus: () => focused }, timers: { setInterval: (run) => { tick = run; return 1; }, clearInterval: () => { tick = undefined; } }, ...options });
  return Object.assign(it, { fronts: () => it.acts().filter((act) => act.action === 'front').map(({ focused: f, hidden }) => [f, hidden]), focus: (on) => { focused = on; }, tick: async () => { tick?.(); await turns(); }, ticks: () => Boolean(tick) });
};

test('the Host hears whether the window is in front: once per change, also when focus is lost without a word, and not after the call', async () => {
  const it = await floating();
  await it.open();
  assert.deepEqual(it.fronts(), [[true, false]]);
  it.focus(false); it.client.onWindow('blur', {}); await turns();
  await it.tick();
  assert.deepEqual(it.fronts(), [[true, false], [false, false]]);
  it.client.hidden(); await turns();
  assert.deepEqual(it.fronts().at(-1), [false, true]);
  it.focus(true); it.client.visible(); await turns();
  assert.deepEqual(it.fronts().at(-1), [true, false]);
  it.focus(false); await it.tick();
  assert.deepEqual(it.fronts().at(-1), [false, false], 'from inside a frame of the page nobody says so');
  const { length } = it.fronts();
  await it.click('结束通话');
  assert.equal(it.ticks(), false);
  assert.equal(it.client.pageListeners().blur, undefined);
  assert.equal(it.fronts().length, length);
});

test('where there can be no floating bar the page watches nothing', async () => {
  for (const info of [{}, { bar: { possible: false, enabled: true } }]) {
    const it = await floating({ info });
    await it.open();
    assert.deepEqual([it.fronts(), it.ticks(), it.client.pageListeners().blur], [[], false, undefined]);
  }
});

test('the floating bar has its switch in the card, only where there can be one', async () => {
  const bar = (main) => main.find((node) => node.props['aria-labelledby'] === 'mgo-voice-bar-title')[0];
  for (const info of [{}, { bar: { possible: false, enabled: true } }]) assert.equal(bar((await section(await page({ info }))).main), undefined);
  const it = await page({ info: { bar: { possible: true, enabled: true } } });
  const { main, card } = await section(it);
  assert.match(wordsOf(card), /切到别的应用时显示悬浮条/);
  assert.equal(bar(main).props.checked, true);
  bar(main).props.onChange({ target: { checked: false } });
  await turns();
  await main.settle();
  assert.equal(bar(main).props.checked, false);
  assert.deepEqual(it.client.calls.filter((call) => call.method === 'modelgo.setVoice').map((call) => call.payload), [{ bar: false }]);
});
