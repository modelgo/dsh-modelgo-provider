/** `osascript` and a Mac, for the floating bar of a voice call: nothing is started and nothing shown. */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Voice } from '../../lib/voice.js';

/** What `osascript` is to the plugin: a program that reads lines and writes lines. */
export class Program extends EventEmitter {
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
export const soon = async (n = 20) => { for (let i = 0; i < n; i += 1) await new Promise((r) => { setImmediate(r); }); };
export const until = async (check) => { for (const end = Date.now() + 4000; !check();) { if (Date.now() > end) throw new Error(`waited in vain: ${check}`); await new Promise((r) => { setTimeout(r, 5); }); } };

/** The Host's voice calls on a Mac whose programs and floating bar are the test's. */
export function mac({ platform = 'darwin', env = {}, host = '127.0.0.1', remote = false, peers = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', bar: on = true, agent } = {}) {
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
    const response = voice.open({ sessionId: 's1', lang: 'zh', mic: true }, stop.signal, new Request('http://dsh.internal/x', { headers: { host: '127.0.0.1:5140', ...headers } }));
    void (async () => { const decoder = new TextDecoder(); try { for await (const chunk of response.body) for (const line of decoder.decode(chunk).split('\n')) if (line) lines.push(JSON.parse(line)); } catch { /* it was left */ } })();
    await soon();
    await until(() => !voice.call || voice.call.phase === 'listening' || voice.call.phase === 'live');
  };
  const front = (focused, hidden = false, at = Date.now()) => voice.act({ callId: voice.call.id, action: 'front', focused, hidden, at });
  return { voice, config, made, ran, lines, start, front, leave: () => stop.abort(), get program() { return made.at(-1); } };
}
