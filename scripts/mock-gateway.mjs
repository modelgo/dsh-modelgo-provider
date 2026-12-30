/**
 * A local stand-in for the ModelGo gateway, for tests that must not touch the
 * real site. It accepts one key and answers with the gateway's real response
 * shapes:
 *
 *   GET  /v1/models                    model list
 *   GET  /v1/models/{id}/endpoints     advertised protocols
 *   GET  /v1/key                       the key's limits and balance, when a test gives them; 404 otherwise, as on a gateway without it
 *   POST /v1/chat/completions          OpenAI SSE stream
 *   POST /v1/messages                  Anthropic SSE stream
 *   POST /v1/images/generations        OpenAI Images; a link, or base64 for gpt-image models
 *   POST /v1/modelgo/images            unified images; refuses undeclared parameters as the site does
 *   GET  /api/v1/catalog/models        the web catalog with list prices; no key, paged by cursor
 *
 * A chat request that offers the image tool and asks to "draw" gets a call to
 * that tool back, so one prompt runs the whole loop. In DSH's Agent mode, where
 * `run_code` is the only tool of a request, it gets a program that calls it.
 *
 * Run it directly to try the plugin by hand:
 *
 *   node scripts/mock-gateway.mjs        # prints the base URL and the key
 */
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

export const MOCK_KEY = 'mgk_smoke_test_key_0001';

const IMAGE_TOOL = 'modelgo_generate_image';
/**
 * How a chat request offers the image tool: `tool`, in its own list; `program`, declared in the system prompt for
 * `run_code` programs (DSH's Agent mode, the default from DSH 0.4.1); undefined, not at all.
 */
export function imageToolIn(body) {
  const names = (body?.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
  if (names.includes(IMAGE_TOOL)) return 'tool';
  const system = JSON.stringify([body?.system, (body?.messages ?? []).filter(({ role }) => role === 'system' || role === 'developer')]);
  return names.includes('run_code') && system.includes(`tools.${IMAGE_TOOL}:`) ? 'program' : undefined;
}

/** An SSE reply; a number among the events is a pause of that many ms, so a stream takes time as a real one does. */
const sse = async (res, events) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const event of events) {
    if (typeof event === 'number') await new Promise((done) => setTimeout(done, event));
    else res.write(event);
  }
  res.end();
};
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
/** The protocols a model is offered on, in the list and at its endpoints alike. `jev-*` answers text, but on no chat protocol. */
const protocolsOf = (id) => IMAGE_PROTOCOL[id]
  ?? [id.startsWith('claude') ? 'anthropic_messages' : id.startsWith('jev-') ? 'typesafe_systemone' : id.startsWith('text-embedding') ? 'openai_embeddings' : 'openai_chat_completions'];
const item = (id) => ({ id, object: 'model', created: 1735689600, context_length: 200000, max_request_bytes: 33554432, input_modalities: ['text', 'image'], output_modalities: ['text'], public_protocols: protocolsOf(id) });

const imageItem = (id) => ({ ...item(id), output_modalities: ['image'] });

/** A real PNG, drawn from scratch: a sun over hills. */
export function samplePng(width = 768, height = 512) {
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      const [u, v] = [x / width, y / height];
      const far = 0.62 + 0.06 * Math.sin(u * 9);
      const near = 0.78 + 0.07 * Math.sin(u * 6 + 2);
      const sun = Math.hypot((u - 0.7) * width, (v - 0.34) * height) < height * 0.13;
      const rgb = v > near ? [38, 70, 83] : v > far ? [42, 124, 120] : sun ? [255, 236, 179] : [244 - 60 * v, 162 + 40 * v, 97 + 110 * v];
      row.set(rgb.map(Math.round), 1 + x * 3);
    }
    rows.push(row);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * Catalog items in the site's real shape (fields as `modelgo-web-api` returns
 * them; figures made up). One plain price with a cache, one with cache writes,
 * one billed by prompt length, one with peak hours, and a per-call image model.
 */
const priced = (model_id, input, output, extra = {}) => ({
  id: `cat-${model_id}`, model_id, name: model_id, display_name: model_id, provider: 'Mock', vendor: 'Mock',
  input_modalities: ['text', 'image'], output_modalities: ['text'], context_length: 200000,
  input_price: input, output_price: output,
  pricing: { input_per_1m: input, output_per_1m: output, cache_read_per_1m: '0', currency: 'USD', mode: 'token', per_call_price: '0' },
  free: false, status: 'available', cache_write_5m_per_1m: '0', cache_write_1h_per_1m: '0', pricing_rules: [], ...extra,
});
export const CATALOG = [
  priced('gpt-5', '1.25', '10', { pricing: { input_per_1m: '1.25', output_per_1m: '10', cache_read_per_1m: '0.125', currency: 'USD', mode: 'token', per_call_price: '0' }, promotion: { original_input_per_1m: '2.5', original_output_per_1m: '20', discount_label_en: '50% OFF' } }),
  priced('claude-sonnet-5', '3', '15', { pricing: { input_per_1m: '3', output_per_1m: '15', cache_read_per_1m: '0.3', currency: 'USD', mode: 'token', per_call_price: '0' }, cache_write_5m_per_1m: '3.75', cache_write_1h_per_1m: '6' }),
  priced('long-context-demo', '2', '8', {
    pricing_rules: [
      { dimension: 'context_length', label: '0–128K', label_en: '0–128K', min: 0, max: 127999, input_per_1m: '2', output_per_1m: '8', cache_read_per_1m: '0.2', unit: 'M' },
      { dimension: 'context_length', label: '128K以上', label_en: '128K+', min: 128000, input_per_1m: '4', output_per_1m: '16', unit: 'M' },
    ],
  }),
  priced('peak-demo', '0.5', '2', {
    pricing: { input_per_1m: '0.5', output_per_1m: '2', cache_read_per_1m: '0.01', currency: 'USD', mode: 'token', per_call_price: '0' },
    pricing_rules: [
      { dimension: 'peak_time', label: '09:00–12:00', input_per_1m: '2', output_per_1m: '8', start_time: '09:00', end_time: '12:00', timezone: 'Asia/Shanghai', mode: 'multiplier', rate: '2', unit: 'M', unit_en: 'M' },
      { dimension: 'peak_time', label: '14:00–18:00', input_per_1m: '2', output_per_1m: '8', start_time: '14:00', end_time: '18:00', timezone: 'Asia/Shanghai', mode: 'multiplier', rate: '2', unit: 'M', unit_en: 'M' },
    ],
  }),
  priced('gpt-image-2', '0', '0', { output_modalities: ['image'], pricing: { input_per_1m: '0', output_per_1m: '0', cache_read_per_1m: '0', currency: 'USD', mode: 'per_call', per_call_price: '0.04' } }),
];

const UNIFIED_SIZES = ['1024x1024', '1536x1024', '1024x1536'];
const IMAGE_PROTOCOL = { 'gpt-image-2': ['openai_images', 'openai_images_edits'], 'doubao-seedream-5.0-pro': ['openai_images', 'ark_images_generations'], 'unified-image-demo': ['openai_images', 'modelgo_images'], 'gemini-3-pro-image': ['gemini_generate_content_managed'] };

const TOPUP = 'Your available balance cannot cover this request. Add funds or reduce the request size, then retry. Top up at https://console.modelgo.ai/billing?from=api_reservation_exceeds_funds';
const BUDGET = 'This request exceeds the configured budget. Adjust the budget in the console or contact your administrator.';
const BALANCE = { error_class: 'billing_insufficient', app_error_id: 4021, error_code: 'TENANT_BALANCE_INSUFFICIENT', block_layer: 'tenant_billing' };
/** Sample refusals, by name: the message, `error.metadata`, and the HTTP status where that is not 402. */
export const REFUSALS = {
  billing_insufficient: [TOPUP, BALANCE],
  reservation_exceeds_funds: [TOPUP, { ...BALANCE, reason: 'reservation_exceeds_funds' }],
  temporary_hold: [TOPUP, { ...BALANCE, reason: 'reservation_exceeds_funds', shortfall_cause: 'temporary_hold' }],
  member_budget_limit_reached: [BUDGET, { error_class: 'member_budget_limit_reached', app_error_id: 4024, error_code: 'MEMBER_BUDGET_LIMIT_REACHED', block_layer: 'member_budget' }],
  workspace_budget_limit_reached: [BUDGET, { error_class: 'workspace_budget_limit_reached', app_error_id: 4023, error_code: 'WORKSPACE_BUDGET_LIMIT_REACHED' }],
  key_budget_limit_reached: [BUDGET, { error_class: 'key_budget_limit_reached', app_error_id: 4025, error_code: 'KEY_BUDGET_LIMIT_REACHED' }],
  api_key_limit_reached: [BUDGET, { error_class: 'api_key_limit_reached', app_error_id: 4022 }],
  billing_unavailable: ['Billing is temporarily unavailable. Please try again later.', { error_class: 'billing_unavailable', app_error_id: 5033 }, 503],
  service_unavailable: ['Service temporarily unavailable.', {}, 503],
};

/**
 * Start the mock on a free loopback port.
 * @param options.models - chat model ids to list; the array may be changed while running.
 * @param options.imageDelayMs - how long an image takes.
 * @param options.listing - extra or changed `/v1/models` fields, by model id; `undefined` leaves a field out.
 * @param options.catalog - web catalog items; the array may be changed while running. `null` answers the catalog with 503.
 * @param options.catalogDelayMs - how long the catalog takes to answer.
 * @param options.hidden - items the catalog lists only to a coding tool that asks for hidden ones
 *   (`coding_tool` and `include_hidden=true`), as the website does; `null` answers that read with 503.
 * @param options.hiddenDelayMs - how much longer than the catalog that read takes.
 * @param options.usage - tokens each chat reports: `{ input, cached, written, output, reasoning }` (input excludes cache reads and
 *   writes; output includes reasoning). Chat Completions names the writes `cached_creation_tokens`, as the site does.
 * @param options.thinkMs - pause inside the Messages reply's thinking and its text, so their times can be told apart.
 * @param options.keyInfo - () => `[status, body, headers]` for `GET /v1/key`.
 * @param options.gemini - the whole answer to a Gemini image request, instead of one with a picture.
 * @param options.unlisted - `{ id: protocols }`: models it answers for that its list does not name.
 * @param options.chat - `(body) => undefined | { text } | { call: { name, args } }`, or a promise of it: what a Chat Completions request gets, instead of the usual reply.
 * @param options.onList - called as the model list is asked for; an HTTP status it answers with is the refusal sent instead.
 * @param options.refuse - (body) => why to refuse chats, a name in {@link REFUSALS}, or undefined.
 * @param options.image - `(body, model) => undefined | { status, body } | { hangUp: true } | { usage, width, height }`, or a promise of it: how one image request
 *   ends, instead of the usual picture; the last kind is a picture of that size, with the tokens it took.
 * @returns the origin, every request seen so far, a close function, and one that also ends what is still being answered (`drop`).
 */
export async function startMockGateway({ port = 0, models = ['gpt-5', 'claude-sonnet-5'], imageDelayMs = 0, catalog = CATALOG, catalogDelayMs = 0, hidden = [], hiddenDelayMs = 0, usage = { input: 5, cached: 0, output: 3 }, thinkMs = 0, listing = {}, onList, keyInfo, refuse, gemini, unlisted = {}, chat, image } = {}) {
  const offered = (id) => unlisted[id] ?? protocolsOf(id);
  const seen = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://mock');
    const route = url.pathname;
    if (req.method === 'GET' && route === '/files/seedream.png') { seen.push({ method: 'GET', route, download: true, authorization: req.headers.authorization }); res.writeHead(200, { 'content-type': 'image/png' }); return res.end(samplePng()); }
    if (req.method === 'GET' && route === '/api/v1/catalog/models') {
      // Public, like the real one: a key sent here would be a leak, so it is recorded.
      const withHidden = Boolean(url.searchParams.get('coding_tool')) && url.searchParams.get('include_hidden') === 'true';
      seen.push({ method: 'GET', route, catalog: true, ...(withHidden ? { hidden: true } : {}), authorization: req.headers.authorization, cursor: url.searchParams.get('cursor') });
      const delay = catalogDelayMs + (withHidden ? hiddenDelayMs : 0);
      if (delay) await new Promise((done) => setTimeout(done, delay));
      if (catalog === null || (withHidden && hidden === null)) return json(res, 503, { code: 503, msg: 'catalog unavailable' });
      // The website answers that read with the coding tools' models only, hidden ones among them.
      const list = withHidden ? [...catalog, ...hidden] : catalog;
      const size = Math.max(1, Number(url.searchParams.get('page_size') ?? 20));
      const from = Number(url.searchParams.get('cursor') ?? 0);
      const items = list.slice(from, from + size);
      const more = from + size < list.length;
      return json(res, 200, { code: 0, msg: null, data: { items, page_size: size, has_more: more, next_cursor: more ? String(from + size) : null }, request_id: 'mock', trace_id: 'mock' });
    }
    const key = (req.headers.authorization ?? '').replace(/^Bearer /, '') || req.headers['x-api-key'];
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = body ? JSON.parse(body) : undefined;
    const tools = (payload?.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
    seen.push({ method: req.method, route, key, model: payload?.model, tools, body: payload });
    if (key !== MOCK_KEY) return json(res, 401, { error: { code: 401, message: 'unauthorized' } });

    if (req.method === 'GET' && route === '/v1/key' && keyInfo) {
      const [status, answer, headers = {}] = keyInfo();
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store', ...headers });
      return res.end(JSON.stringify(answer));
    }
    const refused = req.method === 'POST' && ['/v1/chat/completions', '/v1/messages'].includes(route) ? refuse?.(payload) : undefined;
    if (refused) {
      const [message, metadata, status = 402] = REFUSALS[refused];
      const error = { message, code: status, metadata: { request_id: 'gw_mock', ...metadata } };
      return json(res, status, route === '/v1/messages'
        ? { type: 'error', error: { type: status === 402 ? 'billing_error' : 'api_error', ...error }, request_id: 'gw_mock' }
        : { error: { type: status === 402 ? 'insufficient_quota' : 'server_error', param: null, ...error }, trace_id: 'mock' });
    }
    if (req.method === 'GET' && route === '/v1/models') {
      const status = await onList?.();
      if (status) return json(res, status, { error: { code: status, message: 'refused' } });
      return json(res, 200, { object: 'list', data: [...models.map((id) => ({ ...item(id), ...listing[id] })), ...Object.keys(IMAGE_PROTOCOL).map(imageItem), { ...item('text-embedding-3-large'), output_modalities: ['embedding'] }] });
    }
    const endpoints = route.match(/^\/v1\/models\/([^/]+)\/endpoints$/);
    if (req.method === 'GET' && endpoints) {
      return json(res, 200, { object: 'list', model: endpoints[1], data: offered(endpoints[1]).map((code) => ({ code })) });
    }
    const drawing = req.method === 'POST' && (/^\/v1\/(images\/generations|modelgo\/images)$/.test(route) || route.endsWith(':generateContent'));
    const drawn = drawing ? await image?.(payload, payload.model ?? /models\/([^/]+):/.exec(route)?.[1]) : undefined;
    if (drawn?.hangUp) return req.socket.destroy();
    if (drawn?.status) return json(res, drawn.status, drawn.body ?? {});
    if (drawn) {
      const picture = samplePng(drawn.width, drawn.height).toString('base64');
      return json(res, 200, route.endsWith(':generateContent')
        ? { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: picture } }] }, finishReason: 'STOP' }], usageMetadata: drawn.usage }
        : { created: 1795395612, data: [{ b64_json: picture }], ...(drawn.usage ? { usage: drawn.usage } : {}) });
    }
    if (req.method === 'POST' && offered(route.match(/^\/v1beta\/models\/([^/]+):generateContent$/)?.[1] ?? '').includes('gemini_generate_content_managed')) {
      if (gemini) return json(res, 200, gemini);
      const inlineData = { mimeType: 'image/png', data: samplePng().toString('base64') };
      const parts = [{ text: 'interleaved text' }, { thought: true, inlineData }, { inlineData }];
      return json(res, 200, { candidates: [{ content: { parts }, finishReason: 'STOP' }] });
    }
    if (req.method === 'POST' && route === '/v1/images/generations') {
      await new Promise((done) => setTimeout(done, imageDelayMs));
      if (!offered(payload.model).includes('openai_images')) return json(res, 400, { error: { code: 'model_protocol_not_offered', message: 'model protocol not offered' } });
      const count = payload.n ?? 1;
      const one = payload.model.startsWith('gpt-image') ? { b64_json: samplePng().toString('base64') } : { url: `http://${req.headers.host}/files/seedream.png` };
      return json(res, 200, { created: 1795395612, data: Array.from({ length: count }, () => one) });
    }
    if (req.method === 'POST' && route === '/v1/modelgo/images') {
      await new Promise((done) => setTimeout(done, imageDelayMs));
      if (!IMAGE_PROTOCOL[payload.model]?.includes('modelgo_images')) return json(res, 400, { error: { code: 'model_protocol_not_offered', message: 'model protocol not offered' } });
      const details = [];
      for (const param of Object.keys(payload)) if (!['model', 'prompt', 'n', 'size', 'quality', 'response_format'].includes(param)) details.push({ param, code: 'unsupported_parameter', reason: 'model does not support this parameter' });
      if (payload.size && !UNIFIED_SIZES.includes(payload.size)) details.push({ param: 'size', code: 'unsupported_value', reason: 'value is outside the guaranteed enum', allowed: UNIFIED_SIZES });
      if (details.length) return json(res, 400, { error: { details, message: `Parameter '${details[0].param}': ${details[0].reason}`, type: 'invalid_request_error', param: details[0].param, code: details[0].code } });
      const data = Array.from({ length: payload.n ?? 1 }, (_, index) => ({ index, b64_json: samplePng().toString('base64'), content_type: 'image/png', width: 768, height: 512 }));
      return json(res, 200, { id: 'gw_mock', object: 'image.generation', created: 1795395612, model: payload.model, parameters: { n: data.length }, data, usage: { image_count: data.length } });
    }
    // Made up for the tests: a refusal of the kind the vendor documents for the Kimi K3 series, not an answer recorded from the site.
    if (req.method === 'POST' && /^kimi-k3/.test(payload?.model ?? '') && (payload.temperature ?? 1) !== 1) {
      return json(res, 400, { error: { message: 'invalid temperature: only 1 is allowed for this model', type: 'invalid_request_error', param: null, code: 400 } });
    }
    if (req.method === 'POST' && route === '/v1/chat/completions') {
      const planned = await chat?.(payload);
      if (planned) {
        const part = (delta, finish = null) => `data: ${JSON.stringify({ id: 'chatcmpl-smoke', object: 'chat.completion.chunk', created: 1, model: payload.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        return sse(res, planned.call
          ? [part({ role: 'assistant', content: '' }), part({ tool_calls: [{ index: 0, id: `call_${seen.length}`, type: 'function', function: { name: planned.call.name, arguments: JSON.stringify(planned.call.args) } }] }), part({}, 'tool_calls'), 'data: [DONE]\n\n']
          : [part({ role: 'assistant', content: planned.text }), part({}, 'stop'), 'data: [DONE]\n\n']);
      }
      // What came in since the model last spoke; DSH may add context messages of its own after the prompt.
      const since = payload.messages.slice(payload.messages.findLastIndex((m) => m.role === 'assistant') + 1);
      const asked = since.filter((m) => m.role === 'user');
      const answered = since.some((m) => m.role === 'tool');
      const offer = imageToolIn(payload);
      if (offer && !answered && /\bdraw\b|画/.test(JSON.stringify(asked))) {
        const args = { prompt: 'A warm sunset over layered green hills, flat illustration' };
        const call = offer === 'tool' ? { name: IMAGE_TOOL, args } : { name: 'run_code', args: { code: `inspect(await tools.${IMAGE_TOOL}(${JSON.stringify(args)}));`, description: 'Draw the picture', timeoutMs: 600_000 } };
        const tool = (delta, finish = null) => `data: ${JSON.stringify({ id: 'chatcmpl-smoke', object: 'chat.completion.chunk', created: 1, model: payload.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        return sse(res, [
          tool({ role: 'assistant', content: '' }),
          tool({ tool_calls: [{ index: 0, id: 'call_draw_1', type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] }),
          tool({}, 'tool_calls'),
          'data: [DONE]\n\n',
        ]);
      }
      const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: 'chatcmpl-smoke', object: 'chat.completion.chunk', created: 1, model: 'gpt-5', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      const prompt = usage.input + (usage.cached ?? 0) + (usage.written ?? 0);
      return sse(res, [
        chunk({ role: 'assistant', content: '' }),
        chunk({ content: answered ? 'image-done' : 'pong-chat' }),
        chunk({}, 'stop'),
        `data: ${JSON.stringify({ id: 'chatcmpl-smoke', object: 'chat.completion.chunk', created: 1, model: 'gpt-5', choices: [], usage: { prompt_tokens: prompt, completion_tokens: usage.output, total_tokens: prompt + usage.output, ...(usage.cached || usage.written ? { prompt_tokens_details: { cached_tokens: usage.cached ?? 0, ...(usage.written ? { cached_creation_tokens: usage.written } : {}) } } : {}), ...(usage.reasoning ? { completion_tokens_details: { reasoning_tokens: usage.reasoning } } : {}) } })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    }
    if (req.method === 'POST' && route === '/v1/messages') {
      const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
      return sse(res, [
        event('message_start', { message: { id: 'msg_smoke', type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: usage.input, ...(usage.cached ? { cache_read_input_tokens: usage.cached } : {}), ...(usage.written ? { cache_creation_input_tokens: usage.written } : {}), output_tokens: 1 } } }),
        // A short thinking block first, as reasoning models answer: the usage record splits thinking from text.
        event('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }),
        event('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'The user wants ' } }),
        thinkMs,
        event('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'one word.' } }),
        event('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'c2lnbmF0dXJl' } }),
        event('content_block_stop', { index: 0 }),
        event('content_block_start', { index: 1, content_block: { type: 'text', text: '' } }),
        event('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'pong-' } }),
        thinkMs,
        event('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'messages' } }),
        event('content_block_stop', { index: 1 }),
        event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: usage.output, ...(usage.reasoning ? { output_tokens_details: { thinking_tokens: usage.reasoning } } : {}) } }),
        event('message_stop', {}),
      ]);
    }
    return json(res, 404, { error: { code: 404, message: `no mock for ${req.method} ${route}` } });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close(), drop: () => server.closeAllConnections(), server };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mock = await startMockGateway({ port: Number(process.env.PORT ?? 0) });
  console.log(`mock ModelGo gateway: baseURL ${mock.origin}   key ${MOCK_KEY}`);
}
