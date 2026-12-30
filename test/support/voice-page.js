/** The page's side of a voice call, in the stand-in browser. */
import assert from 'node:assert/strict';
import { loadClient } from './browser.js';

export const BAR = 'shell.overlay#@model-go/dsh-modelgo-provider/voice';
export const BUTTON = 'conversation.session.header.utilities#@model-go/dsh-modelgo-provider/voice';
export const turns = async (n = 8) => { for (let i = 0; i < n; i += 1) await new Promise((r) => { setImmediate(r); }); };
export const base = (more = {}) => ({ id: 'c1', phase: 'listening', mic: true, heard: { text: '', final: true }, said: { text: '', doubt: false }, task: { state: 'idle', open: false, step: 0, steps: [] }, cost: { usd: 0, uncounted: 0 }, startedAt: 0, ...more });
export const task = (more = {}) => ({ state: 'running', open: true, title: '查高铁', step: 3, steps: [{ step: 2, tool: 'computer_screenshot' }, { step: 3, tool: 'computer_click' }], ...more });

/**
 * A page with a microphone the test speaks into, a loudspeaker it reads, and a Host whose lines it writes, or with a real
 * one: `host` ({ open(payload, signal), answer(name, payload) }). `header: false`: no conversation with a header was opened. `answers`: what
 * the rest of the page is told, by the name of the call. `naming`: the host names the conversation it opens, when `it.name(id)` says.
 */
export async function page({ worklet, enabled = true, lang = 'zh', deny, session = {}, undeclared, browser = true, info = {}, acts = {}, insecure, timers, windowMore, clock, host, header = true, answers = {}, sessionList, naming } = {}) {
  const it = { contexts: [], tracks: [], played: [], prompts: [], cancels: [], fetches: [], lines: undefined, now: 0 };
  /** The page's own recorder, as the browser would run it beside the page: what goes between them waits its turn. */
  class AudioWorkletNode {
    constructor(context) {
      const port = { postMessage: (n) => { this.inner.port.onmessage({ data: n }); } };
      this.port = port;
      const Base = class { constructor() { this.port = { postMessage: (data) => { this.out.push(data); } }; } };
      Function('AudioWorkletProcessor', 'registerProcessor', context.code)(Base, (_name, Made) => { this.inner = new Made(); });
      this.inner.out = [];
      this.record = (samples) => { this.inner.process([[samples]]); const all = this.inner.out.splice(0); return () => { for (const data of all) port.onmessage({ data }); }; };
      context.tap = this;
    }
    connect() {}
  }
  class AudioContext {
    constructor({ sampleRate = 48000 } = {}) { Object.assign(this, { sampleRate, state: 'running', destination: {} }); if (worklet) this.audioWorklet = { addModule: async () => { this.code = await it.code.text(); } }; it.contexts.push(this); }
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
    if (host) { const { payload } = JSON.parse(options.body); const left = new AbortController(); it.reload = () => left.abort(); return host.open(payload, AbortSignal.any([options.signal, left.signal])); }
    if (it.refuse) return Response.json({ result: { ok: false, error: { code: `modelgo/${it.refuse}` } } });
    const body = new ReadableStream({ start: (controller) => { it.lines = controller; } });
    options.signal.addEventListener('abort', () => { it.aborted = true; });
    return new Response(body, { headers: { 'content-type': 'application/x-ndjson' } });
  };
  const client = loadClient({
    lang, services: ['connection', 'uiConversation', 'uiWorkspace', ...(sessionList ? ['sessions'] : []), ...(naming ? ['workspaces'] : [])], ...(undeclared ? { undeclared } : {}),
    session: session && { prompt: async (request) => { it.prompts.push(structuredClone(request)); return { ok: true, value: {} }; }, cancel: async (request) => { it.cancels.push(structuredClone(request)); return { ok: true }; }, ...session },
    ...(sessionList ? { sessionList } : {}),
    workspace: { startSession() { it.started = (it.started ?? 0) + 1; }, openSession: (id) => { it.opened = id; },
      ...(naming ? { openWorkspace: (_id, beforeOpen) => { it.started = (it.started ?? 0) + 1; return new Promise((done) => { it.name = (id) => { beforeOpen(id); done(); }; }); } } : {}) },
    ...(naming ? { workspaces: { list: { getSnapshot: () => ({ phase: 'ready', items: [{ workspaceId: 'w', sessionIds: [] }] }) } } } : {}),
    ...(insecure ? { windowMore: { isSecureContext: false } } : {}), ...(timers ? { timers } : {}), ...(clock ? { clock } : {}), ...(windowMore ? { hasFocus: windowMore.hasFocus } : {}),
    ...(browser ? { mediaDevices, globals: { AudioContext, fetch, atob, btoa, TextDecoder, Blob, Uint8Array, Int16Array, Float32Array, ...(worklet ? { AudioWorkletNode, URL: Object.assign(class extends URL {}, { createObjectURL: (blob) => { it.code = blob; return 'blob:x'; }, revokeObjectURL() {} }) } : {}), ...timers } } : {}),
    answer: async (name, payload) => {
      if (name === 'voiceInfo') await it.slow;
      if (name === 'voiceInfo') return { ok: true, value: { available: true, supported: true, writable: true, enabled, idleSeconds: 90, today: { usd: 0, uncounted: 0, calls: 0 }, ...info } };
      if (host && ['voiceAct', 'voiceSound'].includes(name)) return host.answer(name, payload);
      if (name === 'voiceAct' && acts[payload.action]) return acts[payload.action]();
      if (Object.hasOwn(answers, name)) return { ok: true, value: answers[name] };
      // Where the card goes depends on whether anything was called yet.
      if (name === 'usage') return { ok: true, value: { enabled: false } };
      // The rest of the page is still being read: this test is not about it.
      if (!/voice/i.test(name)) return new Promise(() => {});
      return { ok: true, value: name === 'voiceAct' && payload.action === 'stop' ? { reached: true } : {} };
    },
  });
  Object.assign(it, { client, acts: () => client.calls.filter((call) => call.method === 'modelgo.voiceAct').map((call) => call.payload), sounds: () => client.calls.filter((call) => call.method === 'modelgo.voiceSound').map((call) => call.payload) });
  if (header && client.slots.has(BUTTON)) { it.button = client.mount(BUTTON, { sessionId: 's1' }); await it.button.settle(); }
  if (client.slots.has(BAR)) { it.bar = client.mount(BAR); await it.bar.settle(); }
  it.say = async (...lines) => { for (const line of lines) it.lines.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`)); await turns(); await it.bar.settle(); };
  it.click = async (words) => { const [button] = it.bar.find((node, text) => node.type === 'button' && (text === words || node.props['aria-label'] === words)); assert.ok(button, `no button "${words}" in: ${it.bar.text()}`); button.props.onClick({ isTrusted: true }); await turns(); await it.bar.settle(); };
  it.start = async () => { it.button.find((node) => node.type === 'button')[0].props.onClick({ isTrusted: true }); await turns(); await it.bar.settle(); };
  it.open = async (view = {}) => { await it.start(); await it.say({ t: 'hello', callId: 'c1', pass: 'p1' }, { t: 'view', view: base(view) }); };
  /** Speak into the microphone: `level` 0…1, for `ms`. */
  it.speak = async (level, ms = 100) => {
    it.record(level, ms)();
    await turns();
  };
  /** The same, recorded now and handed to the page by the returned function. */
  it.record = (level, ms = 100) => {
    const { tap } = it.contexts.find((context) => context.tap && context.state !== 'closed');
    const samples = () => Float32Array.from({ length: 320 }, (_, n) => (n % 2 ? level : -level));
    const pieces = Array.from({ length: ms / 20 }, () => (tap.record ? tap.record(samples()) : (({ now }) => () => tap.onaudioprocess({ playbackTime: now + 0.128, inputBuffer: { getChannelData: samples } }))(it)));
    return () => { for (const give of pieces) give(); };
  };
  it.key = (key, more = {}) => client.onWindow('keydown', { key, ...more });
  it.sound = { t: 'audio', n: 1, data: Buffer.alloc(15360).toString('base64') };
  return it;
}
