/**
 * A stand-in for ModelGo's realtime voice model: the same events over a WebSocket at
 * /api-ws/v1/realtime, with the order of events recorded from the real one (test/fixtures/voice/*.json). It costs
 * nothing, needs no key and no dependency, and "hears" what a test tells it to:
 *
 *   const voice = await startRealtime();
 *   voice.hear('打开浏览器')   the user says this: speech_started, the words, speech_stopped, then what `script` answers
 *   voice.script = (heard) => ({ say: '好的' }) | { call: 'delegate_task', args: {…} | 'broken json' } | undefined
 *
 * Without `hear`, sound with a tone in it counts as speech, so that a browser's fake microphone works too.
 * Run by itself (`node scripts/mock-realtime.mjs`) it prints its address.
 */
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const id = (kind) => `${kind}_${randomUUID().replaceAll('-', '').slice(0, 21)}`;
const text = (payload) => { const body = Buffer.from(JSON.stringify(payload)); const head = body.length < 126 ? Buffer.from([0x81, body.length]) : body.length < 65536 ? Buffer.from([0x81, 126, body.length >> 8, body.length & 255]) : (() => { const h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(body.length), 2); return h; })(); return Buffer.concat([head, body]); };

/** Whole client frames in `buffer`, and what is left of it. */
function frames(buffer) {
  const found = [];
  let at = 0;
  while (buffer.length - at >= 6) {
    const opcode = buffer[at] & 15;
    const fin = (buffer[at] & 128) !== 0;
    let size = buffer[at + 1] & 127;
    let head = at + 2;
    if (size === 126) { size = buffer.readUInt16BE(head); head += 2; } else if (size === 127) { if (buffer.length - head < 8) break; size = Number(buffer.readBigUInt64BE(head)); head += 8; }
    if (buffer.length < head + 4 + size) break;
    const mask = buffer.subarray(head, head + 4);
    const body = Buffer.from(buffer.subarray(head + 4, head + 4 + size));
    for (let i = 0; i < body.length; i += 1) body[i] ^= mask[i & 3];
    found.push({ opcode, fin, body });
    at = head + 4 + size;
  }
  return { found, rest: buffer.subarray(at) };
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const loud = (base64) => {
  const data = Buffer.from(base64, 'base64');
  let sum = 0;
  const count = data.length >> 1;
  for (let i = 0; i < count; i += 1) sum += (data.readInt16LE(i * 2) / 32768) ** 2;
  return count > 0 && Math.sqrt(sum / count) > 0.02;
};

/** One connection. `pace`: milliseconds between two pieces of sound. */
class Connection {
  constructor(server, socket) {
    Object.assign(this, { server, socket, received: [], session: undefined, active: undefined, speaking: false, items: [], open: true });
    if (server.limitMs) this.limit = server.timers.setTimeout(() => { if (this.open) { this.cut = true; this.drop(); } }, server.limitMs);
    this.push('session.created', { session: { id: id('sess'), object: 'realtime.session', model: 'qwen3.8-omni-flash-realtime', voice: 'Tina', turn_detection: { type: 'server_vad' } } });
  }

  push(type, body = {}) { if (this.open) this.socket.write(text({ event_id: id('event'), type, ...body })); }

  message(event) {
    this.received.push(event);
    this.server.onMessage?.(event, this);
    switch (event.type) {
      case 'session.update':
        this.session = { ...this.session, ...event.session };
        this.push('session.updated', { session: { object: 'realtime.session', ...this.session } });
        break;
      case 'input_audio_buffer.append': this.sound(event.audio); break;
      case 'conversation.item.create':
        this.items.push(event.item);
        if (this.server.refuseMessages && event.item?.type === 'message') { this.push('error', { error: { type: 'invalid_request_error', message: 'unsupported item type' } }); break; }
        this.push('conversation.item.created', { item: { id: id('item'), object: 'realtime.item', status: 'completed', ...event.item } });
        break;
      case 'response.create':
        if (this.active) { this.push('error', { error: { type: 'invalid_request_error', message: 'conversation already has an active response' } }); break; }
        void this.respond(this.server.script(this.items.at(-1), this));
        break;
      case 'response.cancel':
        if (!this.active) this.push('error', { error: { type: 'invalid_request_error', message: 'no active response' } });
        else setTimeout(() => this.stop('client_cancelled'), this.server.cancelMs);
        break;
      default: this.push('error', { error: { type: 'invalid_request_error', message: `unknown event ${event.type}` } });
    }
  }

  /** The browser's fake microphone: a tone is speech, 800 ms without one ends it. */
  sound(base64) {
    if (!this.server.listen) return;
    if (loud(base64)) {
      this.quietSince = undefined;
      if (!this.speaking) this.startSpeech();
    } else if (this.speaking) {
      this.quietSince ??= Date.now();
      if (Date.now() - this.quietSince >= 800) { this.quietSince = undefined; void this.endSpeech(this.server.words.shift() ?? '你好'); }
    }
  }

  startSpeech() {
    this.stop('turn_detected');
    this.speaking = true;
    this.item = id('item');
    this.push('input_audio_buffer.speech_started', { audio_start_ms: 0, item_id: this.item });
    this.push('conversation.item.created', { item: { id: this.item, object: 'realtime.item', type: 'message', status: 'in_progress', role: 'user', content: [{ type: 'input_audio' }] } });
  }

  async endSpeech(words) {
    this.speaking = false;
    const item = this.item;
    this.push('conversation.item.input_audio_transcription.delta', { item_id: item, content_index: 0, text: words.slice(0, words.length >> 1), stash: words.slice(words.length >> 1), language: 'zh' });
    this.push('input_audio_buffer.speech_stopped', { audio_end_ms: 0, item_id: item });
    this.push('input_audio_buffer.committed', { item_id: item });
    this.items.push({ type: 'message', role: 'user', heard: words });
    await sleep(this.server.thinkMs);
    // The real one often starts its answer first and says what it heard a moment later.
    setTimeout(() => this.push('conversation.item.input_audio_transcription.completed', { item_id: item, content_index: 0, transcript: words, language: 'zh', emotion: 'neutral' }), 1);
    if (!this.speaking && !this.active) await this.respond(this.server.script({ role: 'user', heard: words }, this));
  }

  async hear(words) { this.startSpeech(); await sleep(this.server.thinkMs); await this.endSpeech(words); }

  async respond(answer = { say: '嗯。' }) {
    const response = { id: id('resp'), item: id('item'), output: [], audio: 0, ...answer };
    this.active = response;
    const ids = { response_id: response.id, item_id: response.item, output_index: 0 };
    this.push('response.created', { response: { id: response.id, object: 'realtime.response', status: 'in_progress', output: [] } });
    // It may say something and call a tool in one answer.
    if (answer.call && answer.say) {
      this.push('response.audio_transcript.delta', { ...ids, content_index: 0, delta: answer.say });
      this.push('response.audio.delta', { ...ids, content_index: 0, delta: TONE });
      response.audio += 1;
      this.push('response.audio_transcript.done', { ...ids, content_index: 0, transcript: answer.say });
    }
    if (answer.call) {
      const call = { id: response.item, object: 'realtime.item', type: 'function_call', call_id: id('call'), name: answer.call };
      const args = typeof answer.args === 'string' ? answer.args : JSON.stringify(answer.args ?? {});
      this.push('response.output_item.added', { response_id: response.id, output_index: 0, item: { ...call, status: 'in_progress', arguments: '' } });
      this.push('response.function_call_arguments.delta', { ...ids, call_id: call.call_id, delta: args });
      if (!answer.loseDone) this.push('response.function_call_arguments.done', { ...ids, call_id: call.call_id, name: call.name, arguments: args });
      const item = { ...call, status: 'completed', arguments: args };
      this.push('response.output_item.done', { response_id: response.id, output_index: 0, item });
      response.output.push(item);
    } else {
      this.push('response.output_item.added', { response_id: response.id, output_index: 0, item: { id: response.item, type: 'message', role: 'assistant', content: [] } });
      const words = answer.say ?? '';
      const pieces = answer.pieces ?? Math.max(1, Math.ceil(words.length / 4));
      for (let i = 0; i < pieces; i += 1) {
        if (this.active !== response) return;
        const delta = words.slice(Math.floor((i * words.length) / pieces), Math.floor(((i + 1) * words.length) / pieces));
        if (delta) this.push('response.audio_transcript.delta', { ...ids, content_index: 0, delta });
        // 320 ms of a quiet tone, as large as the real pieces.
        this.push('response.audio.delta', { ...ids, content_index: 0, delta: TONE });
        response.audio += 1;
        await sleep(this.server.pace);
      }
      if (this.active !== response) return;
      this.push('response.audio_transcript.done', { ...ids, content_index: 0, transcript: words });
      this.push('response.audio.done', { ...ids, content_index: 0 });
      this.push('response.output_item.done', { response_id: response.id, output_index: 0, item: { id: response.item, type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'audio' }] } });
    }
    this.finish('completed');
  }

  stop(reason) { if (this.active) this.finish('cancelled', reason); }

  finish(status, reason) {
    const response = this.active;
    this.active = undefined;
    const input = 300;
    const sound = Math.round(response.audio * 4);
    this.push('response.done', { response: {
      id: response.id, object: 'realtime.response', status, output: response.output,
      ...(reason ? { status_details: { reason, type: 'cancelled' } } : {}),
      // As recorded: an answer that was cut off comes without usage.
      ...(status === 'completed' ? { usage: { total_tokens: input + 20 + sound, input_tokens: input, output_tokens: 20 + sound, input_tokens_details: { text_tokens: 260, audio_tokens: 40 }, output_tokens_details: { text_tokens: 20, audio_tokens: sound } } } : {}),
    } });
    // Recorded: speech that goes on right after the answer began takes the user's item before it out of the talk.
    if (reason === 'turn_detected' && response.audio <= 15 && this.item) this.push('conversation.item.deleted', { item_id: this.item });
  }

  /** Cut off: no close message, no code. */
  drop() { this.open = false; this.socket.destroy(); }
}

const TONE = (() => { const data = Buffer.alloc(15360); for (let i = 0; i < 7680; i += 1) data.writeInt16LE(Math.round(Math.sin((i * 2 * Math.PI * 440) / 24000) * 3000), i * 2); return data.toString('base64'); })();

/**
 * @param options.key - the only key it takes; any, when not given.
 * @param options.limitMs - every connection is cut after this long without a close message, whatever goes on in it (`cut` is then true).
 * @param options.timers - the clock for that.
 * @param options.handle - `(req, res) => boolean`: other HTTP requests, for a server that is a whole gateway.
 */
export async function startRealtime({ key, port = 0, pace = 5, thinkMs = 5, cancelMs = 5, listen = false, words = [], limitMs = 0, timers = globalThis, handle } = {}) {
  const self = {
    connections: [], upgrades: 0, asked: 0, refuse: undefined, pace, thinkMs, cancelMs, listen, words, limitMs, timers,
    script: () => ({ say: '好的。' }),
    get last() { return self.connections.at(-1); },
    hear: (said) => self.last.hear(said),
  };
  /** The gateway's own checks, in its order; undefined when all pass. */
  const refusal = (req) => {
    if (!req.headers.authorization || (key && req.headers.authorization !== `Bearer ${key}`)) return { status: 401, type: 'authentication_error', code: 'invalid_api_key' };
    return self.refuse;
  };
  const isVoice = (req) => new URL(req.url, 'http://x').pathname === '/api-ws/v1/realtime';
  const server = http.createServer((req, res) => {
    if (!isVoice(req)) { if (!handle?.(req, res)) res.writeHead(404).end(); return; }
    self.asked += 1;
    const { status, type, code } = refusal(req) ?? { status: 400, type: 'invalid_request_error', code: 'upgrade_required' };
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { type, code, message: 'refused' } }));
  });
  const sockets = new Set();
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  server.on('upgrade', (req, socket) => {
    self.upgrades += 1;
    const no = !isVoice(req) ? { status: 404, type: 'not_found', code: 'not_found' } : refusal(req);
    if (no) { const body = JSON.stringify({ error: { type: no.type, code: no.code, message: 'refused' } }); socket.end(`HTTP/1.1 ${no.status} Refused\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`); return; }
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`);
    const connection = new Connection(self, socket);
    connection.headers = req.headers;
    self.connections.push(connection);
    let buffer = Buffer.alloc(0);
    let parts = [];
    socket.on('data', (chunk) => {
      const { found, rest } = frames(Buffer.concat([buffer, chunk]));
      buffer = rest;
      for (const { opcode, fin, body } of found) {
        if (opcode === 8) { connection.open = false; socket.end(Buffer.from([0x88, 0])); return; }
        if (opcode === 9) { socket.write(Buffer.concat([Buffer.from([0x8a, body.length]), body])); continue; }
        if (opcode > 2) continue;
        parts.push(body);
        if (!fin) continue;
        const whole = Buffer.concat(parts).toString();
        parts = [];
        connection.message(JSON.parse(whole));
      }
    });
    socket.on('close', () => { connection.open = false; timers.clearTimeout(connection.limit); });
    socket.on('error', () => {});
  });
  await new Promise((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  self.port = server.address().port;
  self.url = `http://127.0.0.1:${self.port}`;
  self.close = () => { for (const socket of sockets) socket.destroy(); return new Promise((resolve) => { server.close(resolve); }); };
  return self;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const server = await startRealtime({ port: Number(process.env.PORT ?? 0), listen: true });
  console.log(server.url);
}
