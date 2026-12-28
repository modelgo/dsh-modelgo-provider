/**
 * One connection to ModelGo's realtime voice model: its events are JSON over a WebSocket
 * (`/api-ws/v1/realtime`), which the gateway passes on as it is. This file knows the wire and nothing else;
 * what a call does with it is lib/voice-call.js.
 */
import { SiteError, readCapped, redact, siteRoot } from './util.js';

export const VOICE_MODEL = 'qwen3.8-omni-flash-realtime';
/** What the microphone's sound is sent as, and what the answer comes as: 16-bit mono PCM. */
export const RATE_IN = 16_000;
export const RATE_OUT = 24_000;
/** From opening the connection to a session that is set up. */
export const OPEN_MS = 20_000;

export const realtimeUrl = (site) => `${siteRoot(site.baseURL).replace(/^http/i, 'ws')}/api-ws/v1/realtime?model=${encodeURIComponent(VOICE_MODEL)}`;

/** Why a connection was refused, as the page tells it: only what the gateway's own status and code say. */
export function refusalCode(status, code) {
  if (status === 401) return 'KEY_REFUSED';
  if (status === 402) return code === 'budget_exceeded' ? 'BUDGET' : 'NO_FUNDS';
  if (status === 429) return 'BUSY_LIMIT';
  if (status === 403 || status === 404) return 'NO_MODEL';
  return undefined;
}

/**
 * A refused WebSocket says nothing but "failed": Node hides the answer. The gateway checks key, model, limits and
 * balance before it looks at the upgrade, so the same address asked without one names the reason. A 400 there means
 * all of that passed, and what failed was the connection itself.
 */
export async function askWhy(url, headers, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(url.replace(/^ws/i, 'http'), { headers, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    const text = await readCapped(res, 64 * 1024, () => new Error('too large'));
    return refusalCode(res.status, argumentsOf(text)?.error?.code);
  } catch { return undefined; }
}

/** `text` as an object, or undefined when it is cut short or is no object: half a task is never carried out. */
export function argumentsOf(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  } catch { return undefined; }
}

export class VoiceLink {
  /**
   * @param options.url, options.headers - where to, and what with; the key is in the headers and never leaves them.
   * @param options.session - the first `session.update`.
   * @param options.onEvent - every event after the session is set up.
   * @param options.onClose - the connection ended by itself, once; not after `close()`.
   * @param options.log - one line when the connection is over: how long it lasted, who ended it, and the close code.
   * @param options.why - `() => Promise<code | undefined>`, asked when the connection is refused.
   */
  constructor({ url, headers, session, onEvent, onClose, why, secret, log = () => {}, now = Date.now, Socket = globalThis.WebSocket, timers = globalThis }) {
    Object.assign(this, { onEvent, onClose, secret, log, now, timers, closed: false, live: false, count: 0 });
    this.ready = new Promise((resolve, reject) => {
      let settled = false;
      const fail = (code, message) => {
        if (settled) return;
        settled = true;
        this.timers.clearTimeout(this.timer);
        this.closed = true;
        try { this.socket?.close(); } catch { /* it never opened */ }
        reject(new SiteError(redact(message, this.secret), code));
      };
      this.abandon = () => fail('STOPPED', 'the call ended');
      this.timer = this.timers.setTimeout(() => fail('UNREACHABLE', 'the voice model did not answer in time'), OPEN_MS);
      try { this.socket = new Socket(url, { headers }); } catch (error) { fail('UNREACHABLE', String(error?.message ?? error)); return; }
      let opened = false;
      this.socket.addEventListener('open', () => { opened = true; this.openedAt = this.now(); });
      // Never opened: the gateway refused, or nobody is there. Node 22 says so with `error` alone and leaves the socket
      // "connecting"; later versions send `close` after it. Whichever comes first counts, and the reason is asked for once.
      let refused = false;
      const refuse = async () => {
        if (refused || settled) return;
        refused = true;
        const code = why ? await why() : undefined;
        fail(code ?? 'UNREACHABLE', 'the connection was refused');
      };
      this.socket.addEventListener('error', () => { if (!opened) void refuse(); });
      this.socket.addEventListener('close', (event) => {
        if (opened) this.report(event?.code);
        if (settled) { this.ended(); return; }
        if (opened) fail('UNREACHABLE', 'the connection ended before the session was set up'); else void refuse();
      });
      this.socket.addEventListener('message', ({ data }) => {
        let event;
        try { event = JSON.parse(data); } catch { return; }
        if (!event || typeof event.type !== 'string') return;
        if (settled) { if (!this.closed) this.onEvent(event); return; }
        if (event.type === 'session.created') this.send('session.update', { session });
        else if (event.type === 'session.updated') { settled = true; this.live = true; this.timers.clearTimeout(this.timer); resolve(this); }
        else if (event.type === 'error') fail(event.error?.code === 'provider_unavailable' ? 'UNREACHABLE' : 'SESSION_REFUSED', String(event.error?.message ?? 'the session was refused'));
      });
    });
    this.ready.catch(() => {});
  }

  /** 1005 and 1006 are not sent by anybody: they stand for "no code" and "cut off without a word". */
  report(code) {
    const given = Number.isInteger(code) && code !== 1005 && code !== 1006 ? `close code ${code}` : 'no close code';
    this.log(`voice: connection over after ${Math.round((this.now() - this.openedAt) / 1000)} s, ${this.closedFor ? `closed here (${this.closedFor})` : 'ended by the other side or the network'}, ${given}`);
  }

  ended() {
    if (this.closed) return;
    this.closed = true;
    this.live = false;
    this.onClose?.();
  }

  /** @returns whether it went out: a connection that is gone takes nothing, and that is not an error. */
  send(type, body = {}) {
    if (this.closed || this.socket.readyState !== 1) return false;
    this.count += 1;
    try { this.socket.send(JSON.stringify({ event_id: `mgo_${this.count}`, type, ...body })); return true; } catch { return false; }
  }

  /** `why`: a word for the log. */
  close(why = 'call') {
    if (!this.closed) this.closedFor = why;
    if (!this.live) { this.abandon?.(); return; }
    this.closed = true;
    this.live = false;
    try { this.socket.close(1000); } catch { /* already gone */ }
  }
}
