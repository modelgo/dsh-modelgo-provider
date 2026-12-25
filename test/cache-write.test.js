/**
 * Cache writes and thinking tokens the site reports but DSH does not pass on (lib/adapter.js `withFullUsage`): in the usage
 * DSH gets and in the plugin's record alike, on both ways into the adapter.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CATALOG, MOCK_KEY, startMockGateway } from '../scripts/mock-gateway.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-cache-write-'));
process.env.DSH_HOME = home;
delete process.env.MODELGO_API_KEY;
const { startPlugin } = await import('./support/host.js');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const usageFile = path.join(home, 'plugin-data', 'dsh-modelgo-provider', 'usage-modelgo.jsonl');
const ERGO = 'amazon.ergo-1.0';
const RESPONSES = 'gpt-5.6-sol';
const CLAUDE = 'claude-sonnet-5';
/** amazon.ergo-1.0 as the public catalog had it on 2026-12-25. */
const ergo = { ...CATALOG[0], model_id: ERGO, promotion: undefined, input_price: '1', output_price: '3', pricing: { ...CATALOG[0].pricing, input_per_1m: '1', output_per_1m: '3', cache_read_per_1m: '0.03' }, cache_write_5m_per_1m: '1.25' };

/**
 * pi-ai 1.11.0 and DSH's `mapUsage`, as far as usage goes: each event is shown to `onProviderStreamEvent` first, then
 * read with the names pi-ai knows; DSH leaves thinking tokens out. The real ones run in scripts/smoke-e2e.mjs.
 */
const wire = (events, read) => ({
  async *streamSimple(model, context, options) {
    let usage;
    for (const event of events()) {
      await options.onProviderStreamEvent?.(event, model);
      usage = read(event) ?? usage;
    }
    yield { type: 'text-delta', text: 'pong' };
    if (usage) {
      const { input, output, cacheRead = 0, cacheWrite = 0 } = usage;
      yield { type: 'usage', usage: { inputTokens: input, outputTokens: output, totalTokens: input + output + cacheRead + cacheWrite, ...(cacheRead ? { cacheReadTokens: cacheRead } : {}), ...(cacheWrite ? { cacheWriteTokens: cacheWrite } : {}) } };
    }
    yield { type: 'finish', reason: { kind: 'stop' } };
  },
});
const readChat = (event) => {
  const usage = event.usage || event.choices?.[0]?.usage;
  if (!usage) return undefined;
  const { cached_tokens: cacheRead = 0, cache_write_tokens: cacheWrite = 0 } = usage.prompt_tokens_details ?? {};
  return { input: usage.prompt_tokens - cacheRead - cacheWrite, output: usage.completion_tokens, cacheRead, cacheWrite };
};
const readResponses = ({ response }) => {
  if (!response?.usage) return undefined;
  const { cached_tokens: cacheRead = 0, cache_write_tokens: cacheWrite = 0 } = response.usage.input_tokens_details ?? {};
  return { input: response.usage.input_tokens - cacheRead - cacheWrite, output: response.usage.output_tokens, cacheRead, cacheWrite };
};
const readMessages = ({ usage }) => usage && { input: usage.input_tokens, output: usage.output_tokens, cacheWrite: usage.cache_creation_input_tokens };

/** Freeze an event all through: pi-ai's events are to be read, not changed. */
const frozen = (value) => { if (value && typeof value === 'object') { Object.values(value).forEach(frozen); Object.freeze(value); } return value; };

/** Run `events` through both ways into the adapter. @returns for each: the usage DSH got and the row recorded. */
async function answered(model, events) {
  const all = () => events.map((event) => frozen(structuredClone(event)));
  globalThis.mockWireApis = { completions: wire(all, readChat), responses: wire(all, readResponses), messages: wire(all, readMessages) };
  fs.rmSync(path.join(home, 'plugin-data'), { recursive: true, force: true });
  const gateway = await startMockGateway({ models: [ERGO, RESPONSES, CLAUDE], catalog: [ergo, ...CATALOG], listing: { [RESPONSES]: { public_protocols: ['openai_responses'] } } });
  const plugin = startPlugin({ key: MOCK_KEY, config: { sites: { modelgo: { baseURL: gateway.origin } } } });
  try {
    await plugin.call('pricing');
    const { adapter } = plugin;
    const { inner } = await adapter.bind('modelgo');
    const { piProvider } = inner.config.profiles().get('modelgo');
    const target = piProvider.models.find((m) => m.id === model);
    // A generator, as DSH's own: the request goes out when its first step is taken.
    inner.stream = async function* stream(options) { yield* piProvider.api[target.api].streamSimple(target, options, {}); };
    inner.prepareCall = async (provider, id) => ({ model: { provider, id }, stream: inner.stream });
    const out = {};
    const ways = { stream: (options) => adapter.stream(options), prepareCall: async (options) => (await adapter.prepareCall('modelgo', model)).stream(options) };
    // A call with a level and one without take different paths to the SDK.
    for (const [way, open] of Object.entries(ways)) {
      for (const level of [undefined, 'high']) {
        const chunks = [];
        for await (const chunk of await open({ provider: 'modelgo', model, sessionId: `${way} ${level}`, messages: [], ...(level ? { reasoningEffort: level } : {}) })) chunks.push(chunk);
        assert.deepEqual(chunks.map((c) => c.type), ['text-delta', 'usage', 'finish']);
        out[`${way} ${level}`] = { usage: chunks[1].usage };
      }
    }
    const until = Date.now() + 5000;
    let rows = [];
    while (rows.length < 4) {
      if (Date.now() > until) throw new Error(`only ${rows.length} calls recorded`);
      await new Promise((done) => setTimeout(done, 5));
      try { rows = fs.readFileSync(usageFile, 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line)); } catch { /* not whole yet */ }
    }
    for (const row of rows) out[row.s].row = row;
    return out;
  } finally { plugin.dispose(); gateway.close(); delete globalThis.mockWireApis; }
}

/** Every way in must give the same figures to DSH and to the record. */
function same(out, { i, o, cr = 0, cw = 0, rk, cost }) {
  for (const [way, { usage, row }] of Object.entries(out)) {
    assert.deepEqual([usage.inputTokens, usage.outputTokens, usage.cacheReadTokens ?? 0, usage.cacheWriteTokens ?? 0, usage.reasoningTokens], [i, o, cr, cw, rk], `${way}: what DSH gets`);
    assert.equal(usage.totalTokens, i + o + cr + cw, `${way}: the total does not change`);
    assert.deepEqual([row.i, row.o, row.cr, row.cw, row.rk], [i, o, cr, cw, rk], `${way}: the record`);
    if (cost !== undefined) assert.ok(Math.abs(row.c - cost) < 1e-12, `${way}: ${row.c}, not ${cost}`);
  }
}
const chat = (prompt, completion) => [{ choices: [{ delta: { content: 'pong' } }] }, { choices: [], usage: { prompt_tokens: 5379, completion_tokens: 39, prompt_tokens_details: prompt, ...(completion ? { completion_tokens_details: completion } : {}) } }];

test('cache writes come out of the input and are billed at their own price', async () => {
  // 3 × $1 + 5,376 × $1.25 + 39 × $3, per million; $0.005496 when they were billed as input.
  same(await answered(ERGO, chat({ cached_tokens: 0, cached_creation_tokens: 5376 }, { reasoning_tokens: 22 })), { i: 3, o: 39, cw: 5376, rk: 22, cost: 0.00684 });
});

test('cache reads beside cache writes stay what they are', async () => {
  // 79 × $1 + 1,300 × $1.25 + 4,000 × $0.03 + 39 × $3.
  same(await answered(ERGO, chat({ cached_tokens: 4000, cached_creation_tokens: 1300 })), { i: 79, o: 39, cr: 4000, cw: 1300, cost: 0.001941 });
});

test('without cache writes nothing moves; thinking tokens alone are added', async () => {
  for (const prompt of [undefined, {}, { cached_creation_tokens: 0 }, { cached_creation_tokens: null }, { cached_creation_tokens: -5 }, { cached_creation_tokens: '5376' }]) same(await answered(ERGO, chat(prompt)), { i: 5379, o: 39, cost: 0.005496 });
  same(await answered(ERGO, chat(undefined, { reasoning_tokens: 22 })), { i: 5379, o: 39, rk: 22, cost: 0.005496 });
});

test('thinking tokens given beside the details count too; the details win when both are there', async () => {
  const usage = (more) => [{ choices: [], usage: { prompt_tokens: 100, completion_tokens: 39, ...more } }];
  same(await answered(ERGO, usage({ reasoning_tokens: 22 })), { i: 100, o: 39, rk: 22 });
  same(await answered(ERGO, usage({ reasoning_tokens: 22, completion_tokens_details: {} })), { i: 100, o: 39, rk: 22 });
  same(await answered(ERGO, usage({ reasoning_tokens: 22, completion_tokens_details: { reasoning_tokens: 7 } })), { i: 100, o: 39, rk: 7 });
});

test('cache writes on Responses: the name pi-ai knows is recorded, `cached_creation_tokens` is still input', async () => {
  const events = (details) => [{ type: 'response.completed', response: { usage: { input_tokens: 5379, output_tokens: 39, input_tokens_details: details } } }];
  same(await answered(RESPONSES, events({ cached_tokens: 300, cache_write_tokens: 5000 })), { i: 79, o: 39, cr: 300, cw: 5000 });
  // How things stand, not how they must be: what the site calls cache writes on this protocol is not known, so nothing is read
  // there. Should it turn out to be this name, read it in LOST_COUNTS (lib/adapter.js) and change this.
  same(await answered(RESPONSES, events({ cached_tokens: 0, cached_creation_tokens: 5000 })), { i: 5379, o: 39 });
});

test('cache writes pi-ai already told apart are not taken out twice', async () => {
  same(await answered(ERGO, chat({ cache_write_tokens: 5376 })), { i: 3, o: 39, cw: 5376, cost: 0.00684 });
  same(await answered(ERGO, chat({ cache_write_tokens: 5000, cached_creation_tokens: 5376 })), { i: 379, o: 39, cw: 5000 });
});

test('more cache writes than input never make the input negative', async () => {
  same(await answered(ERGO, chat({ cached_tokens: 5000, cached_creation_tokens: 5376 })), { i: 0, o: 39, cr: 5000, cw: 379 });
});

test('usage inside the choice is read too, and the last one counts', async () => {
  const usage = { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_creation_tokens: 90 } };
  same(await answered(ERGO, [{ choices: [{ usage }] }]), { i: 10, o: 5, cw: 90 });
  same(await answered(ERGO, [{ choices: [], usage }, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 6 } }]), { i: 100, o: 6 });
});

test('Responses and Messages: thinking tokens are added, cache writes stay as pi-ai read them', async () => {
  same(await answered(RESPONSES, [{ type: 'response.output_text.delta' }, { type: 'response.completed', response: { usage: { input_tokens: 50, output_tokens: 39, output_tokens_details: { reasoning_tokens: 22 } } } }]), { i: 50, o: 39, rk: 22 });
  const usage = { input_tokens: 3, output_tokens: 39, cache_creation_input_tokens: 5376 };
  same(await answered(CLAUDE, [{ type: 'message_delta', usage: { ...usage, output_tokens_details: { thinking_tokens: 22 } } }, { type: 'message_stop' }]), { i: 3, o: 39, cw: 5376, rk: 22 });
  same(await answered(CLAUDE, [{ type: 'message_delta', usage }]), { i: 3, o: 39, cw: 5376 });
});
