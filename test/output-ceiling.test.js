/**
 * How much output a request asks for at most (lib/profiles.js, lib/adapter.js `withCeiling`). ModelGo sets aside money for
 * all of it before the call runs, so no number, whoever named it, may come near the whole context.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MOCK_KEY, startMockGateway } from '../scripts/mock-gateway.mjs';
import { startPlugin } from './support/host.js';
import { DEFAULT_MAX_TOKENS, resolveModel } from '../lib/profiles.js';
import { compareCaps, justified } from '../scripts/output-caps.mjs';
import { resolveSites } from '../lib/sites.js';

const [site] = resolveSites({});
const M = 1_048_576;
const { models } = JSON.parse(fs.readFileSync(new URL('./fixtures/chat-models.json', import.meta.url), 'utf8'));
const cap = (entry, options) => resolveModel(site, { id: 'brand-new-model', ...entry }, options);

test('what the site, the snapshot or the default gives is held to 128,000, and a small context changes nothing', () => {
  for (const contextWindow of [M, 500_000, 262_144, 200_000]) {
    assert.equal(cap({ contextWindow, maxTokens: contextWindow }).model.maxTokens, 128_000, 'published by the site');
    assert.equal(cap({ contextWindow }, { profiles: { 'brand-new-model': { maxTokens: contextWindow } } }).model.maxTokens, 128_000, 'from the snapshot');
    assert.equal(cap({ contextWindow }).model.maxTokens, DEFAULT_MAX_TOKENS, 'by default');
  }
  assert.equal(cap({ contextWindow: M, maxTokens: 64_000 }).model.maxTokens, 64_000, 'a lower one stays');
  assert.equal(cap({ contextWindow: 32_000 }).model.maxTokens, 16_000, 'half of a small context, as before');
  assert.equal(cap({}).model.maxTokens, DEFAULT_MAX_TOKENS, 'no context known');
  assert.equal(cap({ contextWindow: M }).cut, undefined, 'nobody set anything: nothing to tell');
});

test('of the chat models on sale, only what is over 128,000 or over the known limit is sent smaller than before', () => {
  const smaller = {};
  for (const contextWindow of [undefined, 200_000, 100_000, 32_000]) {
    const rows = compareCaps(models, contextWindow ? { contextWindow } : {});
    assert.equal(rows.length, models.length * 3);
    for (const row of rows) {
      assert.ok(row.after === row.before || (row.after < row.before && justified(row)), JSON.stringify({ contextWindow, ...row }));
      if (row.after < row.before) (smaller[row.case] ??= new Set()).add(row.id);
    }
  }
  assert.equal(smaller.default, undefined, 'no default is lower');
  assert.deepEqual([...smaller.compaction], ['gemini-3.1-flash-lite', 'qwen3.6-plus', 'qwen3.7-max', 'qwen3.7-plus', 'step-5', 'step-5-preview']);
  assert.equal(smaller['DSH asks 128,000'].size, 14);
  // Not on sale, with a context of 200,000 and a known limit of 64,000: the default stays.
  for (const id of ['claude-opus-4.5', 'claude-sonnet-4.5', 'claude-haiku-4.5']) assert.equal(resolveModel(site, { id, contextWindow: 200_000 }).model.maxTokens, 64_000, id);
});

const pin = (id, contextWindow, override) => { const { model, pinnedMaxTokens, cut } = resolveModel(site, { id, contextWindow, ...override.site }, { override: { id, ...override } }); assert.equal(model.maxTokens, pinnedMaxTokens); return cut ?? pinnedMaxTokens; };
test('the user\'s own value goes as far as the model\'s limit, where that is known, and to 128,000 where it is not', () => {
  assert.equal(pin('deepseek-flash', 1_000_000, { maxTokens: 393_216 }), 393_216, 'more than any default');
  assert.deepEqual(pin('deepseek-flash', 1_000_000, { maxTokens: 1_000_000 }), { asked: 1_000_000, sent: 393_216, why: 'model' });
  assert.equal(pin('claude-sonnet-4.6', 1_000_000, { maxTokens: 128_000 }), 128_000, 'the default stays at 64,000');
  assert.deepEqual(pin('claude-opus-5', 1_000_000, { maxTokens: 200_000 }), { asked: 200_000, sent: 128_000, why: 'model' }, 'a limit the snapshot has');
  assert.equal(pin('glm-5', 200_000, { maxTokens: 128_000 }), 128_000);
  assert.deepEqual(pin('new-one', 1_000_000, { maxTokens: 300_000, site: { maxTokens: 256_000 } }), { asked: 300_000, sent: 256_000, why: 'model' }, 'a limit the site publishes');
  assert.equal(pin('deepseek-flash', 1_000_000, { maxTokens: 8000 }), 8000, 'lower is always the user\'s to choose');
  assert.deepEqual(pin('brand-new-model', M, { maxTokens: M }), { asked: M, sent: 128_000, why: 'unknown' });
  assert.equal(pin('brand-new-model', 200_000, { maxTokens: 64_000 }), 64_000);
  assert.equal(pin('qwen3.8-max', 1_000_000, { maxTokens: 128_000 }), 128_000, 'its limit is not on record');
});

test('a limit that is the whole context leaves half of it for the input: the model\'s own context, not a smaller one the user set nor the assumed one', () => {
  assert.deepEqual(pin('kimi-k2.6', 262_144, { maxTokens: 262_144 }), { asked: 262_144, sent: 131_072, why: 'context' });
  assert.deepEqual(pin('grok-4.7', 500_000, { maxTokens: 500_000 }), { asked: 500_000, sent: 250_000, why: 'context' });
  assert.equal(pin('claude-opus-5.6', 1_000_000, { maxTokens: 64_000, contextWindow: 100_000 }), 64_000);
  assert.equal(pin('claude-opus-5', undefined, { maxTokens: 64_000, contextWindow: 100_000 }), 64_000, 'the site gives no context');
  assert.equal(pin('gpt-5.6-sol', undefined, { maxTokens: 100_000 }), 100_000, 'the snapshot has an outdated context');
  assert.deepEqual(pin('kimi-k2.6', undefined, { maxTokens: 262_144 }), { asked: 262_144, sent: 131_072, why: 'context' }, 'known without the site saying so');
  assert.equal(pin('gpt-6.3-astra', undefined, { maxTokens: 100_000 }), 100_000, 'no context known anywhere');
});

test('the models marked as having their whole context for a limit are those of the catalog, all of them and no other', () => {
  const { outputLimits } = JSON.parse(fs.readFileSync(new URL('../data/model-profiles.json', import.meta.url), 'utf8'));
  // As lib/profiles.js tells it when the site gives the context. `limit` is the catalog's; null where it has none.
  const whole = models.filter(({ limit, context }) => limit > context * 0.9).map(({ id }) => id);
  assert.deepEqual([...outputLimits.wholeContext].sort(), whole.sort());
  // A model whose limit is put on record must be in the fixture too, or the check above would not see it.
  const catalog = new Map(models.map(({ id, limit }) => [id, limit]));
  for (const [id, limit] of Object.entries(outputLimits.models)) assert.equal(catalog.get(id), limit, `${id}: add it to test/fixtures/chat-models.json, as the catalog has it`);
});

// pi-ai 1.9 to 1.12, as far as the cap goes; the real one runs in scripts/smoke-e2e.mjs.
const BUDGETS = { low: 2048, medium: 8192, high: 16_384, xhigh: 16_384, max: 16_384 };
const wireApis = (seen) => {
  const send = (field) => ({ async *streamSimple(model, _context, options) { seen.push({ [field]: options.maxTokens ?? model.maxTokens }); yield { type: 'finish', reason: { kind: 'stop' } }; } });
  return {
    completions: send('max_completion_tokens'), responses: send('max_output_tokens'),
    messages: { async *streamSimple(model, _context, options) {
      const base = options.maxTokens ?? model.maxTokens;
      const budget = BUDGETS[options.reasoningEffort];
      const max = budget && !model.compat?.forceAdaptiveThinking ? Math.min(base + budget, model.maxTokens) : base;
      seen.push({ max_tokens: max, ...(budget && !model.compat?.forceAdaptiveThinking ? { budget: Math.min(budget, max - 1024) } : {}) });
      yield { type: 'finish', reason: { kind: 'stop' } };
    } },
  };
};
/** What each call puts on the wire, on both ways into the adapter. */
async function sent({ listing, models }, calls) {
  const seen = [];
  globalThis.mockWireApis = wireApis(seen);
  const gateway = await startMockGateway({ models: Object.keys(listing), listing });
  const plugin = startPlugin({ key: MOCK_KEY, config: { pricing: { enabled: false }, sites: { modelgo: { baseURL: gateway.origin, ...(models ? { models } : {}) } } } });
  try {
    const { inner } = await plugin.adapter.bind('modelgo');
    const profile = inner.config.profiles().get('modelgo');
    inner.stream = async function* stream(options) { const target = profile.piProvider.models.find((m) => m.id === options.model); yield* profile.piProvider.api[target.api].streamSimple(target, {}, options); };
    inner.prepareCall = async (provider, id) => ({ model: { provider, id }, stream: inner.stream });
    const out = [];
    for (const call of calls) {
      const options = { provider: 'modelgo', sessionId: 's', messages: [], ...call };
      const from = seen.length;
      for await (const _ of plugin.adapter.stream(options)) { /* read to the end */ }
      for await (const _ of (await plugin.adapter.prepareCall('modelgo', call.model)).stream(options)) { /* read to the end */ }
      assert.deepEqual(seen[from], seen[from + 1]);
      out.push(seen[from]);
    }
    return { out, defaults: Object.fromEntries(profile.configuredMaxTokens), page: (await plugin.call('models')).value.models };
  } finally { plugin.dispose(); gateway.close(); delete globalThis.mockWireApis; }
}
const COMPACTION = { maxTokens: 65_536, purpose: 'compaction' };

test('on every protocol, a call goes out under the ceiling, also when DSH names the cap', async () => {
  const listing = {
    'chat-new': { context_length: M, max_output_tokens: M, public_protocols: ['openai_chat_completions'] },
    'responses-new': { context_length: M, max_output_tokens: M, public_protocols: ['openai_responses'] },
    'claude-new': { context_length: M, max_output_tokens: M, public_protocols: ['anthropic_messages'] },
  };
  const { out } = await sent({ listing }, Object.keys(listing).flatMap((model) => [{ model }, { model, maxTokens: M }, { model, maxTokens: 4096 }]));
  assert.deepEqual(out, ['max_completion_tokens', 'max_output_tokens', 'max_tokens'].flatMap((field) => [{ [field]: 128_000 }, { [field]: 128_000 }, { [field]: 4096 }]));
});

test('a compaction keeps its 65,536 whatever the context, up to the model\'s known limit', async () => {
  const listing = Object.fromEntries([M, 262_144, 200_000, 128_000].map((size) => [`ctx-${size}`, { context_length: size, public_protocols: ['openai_chat_completions'] }]));
  for (const id of ['step-5', 'gemini-3.1-flash-lite']) listing[id] = { context_length: 1_000_000, public_protocols: ['openai_chat_completions'] };
  const { out } = await sent({ listing }, Object.keys(listing).map((model) => ({ model, ...COMPACTION })));
  assert.deepEqual(out.map((body) => body.max_completion_tokens), [65_536, 65_536, 65_536, 65_536, 64_000, 65_535]);
});

test('a thinking budget stays under the cap, whatever set the cap', async () => {
  const model = 'claude-haiku-4.5';
  const calls = [{ model }, { model, maxTokens: 200_000 }, { model, ...COMPACTION }].flatMap((call) => Object.keys(BUDGETS).map((reasoningEffort) => ({ ...call, reasoningEffort })));
  for (const [context_length, models] of [[200_000], [32_000], [200_000, [{ id: model, maxTokens: 8000 }]], [200_000, [{ id: model, maxTokens: 200_000 }]]]) {
    const { out } = await sent({ listing: { [model]: { context_length, public_protocols: ['anthropic_messages'] } }, models }, calls);
    for (const { max_tokens: max, budget } of out) {
      assert.ok(budget > 0 && budget < max, `${budget} of ${max}`);
      assert.ok(max <= (models ? Math.min(models[0].maxTokens, 64_000) : 64_000), String(max));
    }
  }
});

test('a value of the user\'s that is cut is what DSH is told and what is sent, and the page is told of it', async () => {
  const listing = { 'deepseek-flash': { context_length: 1_000_000, public_protocols: ['openai_chat_completions'] }, 'brand-new-model': { context_length: M, public_protocols: ['openai_chat_completions'] } };
  const { out, defaults, page } = await sent({ listing, models: [{ id: 'deepseek-flash', maxTokens: 300_000 }, { id: 'brand-new-model', maxTokens: M }] }, [{ model: 'deepseek-flash' }, { model: 'deepseek-flash', maxTokens: 300_000 }, { model: 'brand-new-model' }]);
  assert.deepEqual(out.map((body) => body.max_completion_tokens), [300_000, 300_000, 128_000]);
  assert.deepEqual(defaults, { 'deepseek-flash': 300_000, 'brand-new-model': 128_000 }, 'DSH keeps this much of the context free');
  assert.deepEqual(page.map((m) => m.outputCut), [undefined, { asked: M, sent: 128_000, why: 'unknown' }]);
});

test('the page is told why an `off` the user lists is not offered', async () => {
  const ids = ['gpt-6.3-astra', 'brand-new-model', 'deepseek-flash'];
  const { page } = await sent({ listing: Object.fromEntries(ids.map((id) => [id, { public_protocols: ['openai_chat_completions'] }])), models: ids.map((id) => ({ id, reasoningLevels: ['off', 'low', 'high'] })) }, []);
  assert.deepEqual(Object.fromEntries(page.map((m) => [m.id, m.offLeftOut])), { 'gpt-6.3-astra': 'never', 'brand-new-model': 'unknown', 'deepseek-flash': undefined });
});
