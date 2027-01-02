import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS, LEVELS, mergeProfiles, pickApi, resolveModel, shippedProfiles } from '../lib/profiles.js';
import { SITES, resolveSites } from '../lib/sites.js';
import { baseUrlFor, redact, siteRoot } from '../lib/util.js';

const [site] = resolveSites({});

test('the site is one fixed route with one key reference', () => {
  assert.deepEqual(SITES.map((s) => [s.id, s.displayName, s.baseURL, s.apiKeyEnv]), [
    ['modelgo', 'ModelGo', 'https://api.modelgo.ai', 'MODELGO_API_KEY'],
  ]);
  assert.equal(site.enabled, true);
});

test('resolveSites applies stored configuration', () => {
  const [a] = resolveSites({ sites: { modelgo: { baseURL: 'https://gateway.example/v1/', displayName: 'Mine', models: [{ id: 'gpt-5' }, { name: 'no id' }] } } });
  assert.equal(a.baseURL, 'https://gateway.example');
  assert.deepEqual(a.models, [{ id: 'gpt-5' }]);
  assert.deepEqual([a.enabled, a.displayName, a.apiKeyEnv], [true, 'Mine', 'MODELGO_API_KEY']);
  assert.equal(resolveSites({ sites: { modelgo: { enabled: false } } })[0].enabled, false);
});

test('url helpers and redaction', () => {
  assert.equal(siteRoot('https://api.modelgo.ai/v1//'), 'https://api.modelgo.ai');
  assert.equal(baseUrlFor('https://api.modelgo.ai', 'openai-completions'), 'https://api.modelgo.ai/v1');
  assert.equal(baseUrlFor('https://api.modelgo.ai/v1', 'anthropic-messages'), 'https://api.modelgo.ai');
  assert.equal(redact('key mgk_abcdefgh1234 and custom-secret', 'custom-secret'), 'key mgk_<redacted> and <redacted>');
});

test('pickApi honours what the site advertises', () => {
  assert.equal(pickApi('claude-sonnet-5'), 'anthropic-messages');
  assert.equal(pickApi('gpt-5'), 'openai-completions');
  assert.equal(pickApi('claude-sonnet-5', ['openai_chat_completions', 'anthropic_messages']), 'anthropic-messages');
  assert.equal(pickApi('claude-sonnet-5', ['openai_chat_completions']), 'openai-completions');
  assert.equal(pickApi('gpt-5.4-pro', ['openai_responses']), 'openai-responses');
  assert.equal(pickApi('some-image-model', ['openai_images']), undefined);
});

test('a shipped model gets its wire quirks from the snapshot and its sizes from the site', () => {
  const { model } = resolveModel(site, { id: 'deepseek-v4-pro', contextWindow: 500000, input: ['text'] });
  assert.equal(model.api, 'openai-completions');
  assert.equal(model.baseUrl, 'https://api.modelgo.ai/v1');
  assert.equal(model.provider, 'modelgo');
  assert.equal(model.contextWindow, 500000, 'the live site wins over the snapshot');
  assert.equal(model.reasoning, true);
  assert.equal(model.compat.thinkingFormat, 'deepseek');
  assert.equal(model.thinkingLevelMap.high, 'high');
});

test('Claude models go to the Anthropic surface at the site root', () => {
  const { model } = resolveModel(site, { id: 'claude-sonnet-5' });
  assert.equal(model.api, 'anthropic-messages');
  assert.equal(model.baseUrl, 'https://api.modelgo.ai');
  assert.equal(model.provider, 'modelgo');
});

test('an unknown model is offered plain: text only, no reasoning', () => {
  const { model, pinnedMaxTokens } = resolveModel(site, { id: 'brand-new-model' });
  assert.deepEqual(model.input, ['text']);
  assert.equal(model.reasoning, false);
  assert.equal('thinkingLevelMap' in model, false);
  assert.equal(model.contextWindow, DEFAULT_CONTEXT_WINDOW);
  assert.equal(model.maxTokens, DEFAULT_MAX_TOKENS);
  assert.equal(pinnedMaxTokens, undefined);
});

test('the user entry wins over both the site and the snapshot', () => {
  const { model, pinnedMaxTokens } = resolveModel(site, { id: 'brand-new-model', contextWindow: 1000, input: ['text'] }, {
    override: { id: 'brand-new-model', name: 'Mine', contextWindow: 64000, maxTokens: 4096, input: ['text', 'image'], reasoningLevels: ['off', 'high'], api: 'openai-responses' },
  });
  assert.deepEqual([model.name, model.contextWindow, model.maxTokens, model.api], ['Mine', 64000, 4096, 'openai-responses']);
  assert.deepEqual(model.input, ['text', 'image']);
  assert.equal(model.reasoning, true);
  assert.deepEqual(model.thinkingLevelMap, { off: null, minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: null });
  assert.equal(pinnedMaxTokens, 4096);
});

test('an `off` the user lists is offered as the profile has it, and left out with the reason where the model cannot or nothing says how', () => {
  const listed = (id, override = {}) => {
    const { model, offLeftOut } = resolveModel(site, { id }, { override: { id, reasoningLevels: ['off', 'low', 'high'], ...override } });
    if (model.reasoning) assert.ok(model.thinkingLevelMap.low !== null && model.thinkingLevelMap.high !== null, `${id}: the others are offered`);
    return [offLeftOut, model.reasoning ? model.thinkingLevelMap.off : 'no levels'];
  };
  for (const id of ['deepseek-flash', 'qwen4-max', 'glm-5.2', 'minimax-m3', 'claude-opus-5']) assert.deepEqual(listed(id), [undefined, undefined], `${id}: its own switch`);
  for (const api of [undefined, 'openai-responses']) assert.deepEqual(listed('gpt-6-sol', { api }), [undefined, 'none']);
  for (const id of ['gpt-6.3-astra', 'claude-opus-5.6', 'glm-5.3-flash', 'kimi-k3', 'step-5']) assert.deepEqual(listed(id), ['never', null], id);
  for (const id of ['gemini-3.7-flash', 'grok-4.7', 'gpt-4o', 'brand-new-model', 'claude-brand-new']) assert.deepEqual(listed(id), ['unknown', null], id);
  // A profile speaks for its own protocol.
  assert.deepEqual(listed('deepseek-flash', { api: 'openai-responses' }), ['unknown', null]);
  assert.deepEqual(listed('deepseek-flash', { api: 'anthropic-messages' }), ['unknown', null]);
  assert.deepEqual(listed('claude-opus-5', { api: 'openai-completions' }), ['unknown', null]);
  assert.deepEqual(listed('gpt-6-sol', { api: 'anthropic-messages' }), ['unknown', null]);
  assert.deepEqual(listed('deepseek-flash', { reasoningLevels: ['off'] }), ['alone', 'no levels']);
  assert.deepEqual(listed('gpt-6.3-astra', { reasoningLevels: ['off'] }), ['never', 'no levels']);
  assert.deepEqual(listed('brand-new-model', { reasoningLevels: ['low', 'high'] }), [undefined, null], 'not listed: nothing to tell');
  assert.deepEqual(listed('deepseek-flash', { reasoningLevels: ['low', 'high'] }), [undefined, null], 'not listed: not offered either, though the model has it');
  assert.equal(resolveModel(site, { id: 'gpt-6.3-astra' }).offLeftOut, undefined, 'nobody listed anything');
});

test('a level the user lists keeps the profile\'s entry, and goes by its own name only where the model does not offer it', () => {
  const map = (id, reasoningLevels) => resolveModel(site, { id }, { override: { id, reasoningLevels } }).model.thinkingLevelMap;
  const none = { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null };
  const { minimal, low, ...rest } = none;
  assert.deepEqual(map('claude-opus-5', ['minimal', 'low', 'max']), { ...rest, max: 'max' }, 'no entry for minimal and low: pi-ai has its own value');
  assert.deepEqual(map('claude-opus-4.6', ['xhigh']), { ...none, xhigh: 'xhigh' }, 'offered only when named');
  assert.deepEqual(map('gpt-6.3-astra', ['minimal']), { ...none, minimal: 'minimal' }, 'the profile hides it');
  for (const id of ['brand-new-model', 'gpt-4o']) assert.deepEqual(map(id, ['minimal', 'low']), { ...none, minimal: 'minimal', low: 'low' }, id);
});

test('a model the site offers on no chat protocol is dropped', () => {
  assert.equal(resolveModel(site, { id: 'gpt-5' }, { protocols: ['openai_embeddings'] }), undefined);
});

test('every shipped profile names a supported wire API', () => {
  const profiles = shippedProfiles();
  assert.ok(Object.keys(profiles).length >= 70);
  for (const [id, p] of Object.entries(profiles)) assert.match(p.api, /^(openai-completions|anthropic-messages|openai-responses)$/, id);
});

// Observed live in November: the site refused max_tokens=128000 for this model and accepted 64000. On 2026-12-26 it took 128000;
// the default stays, and a user may set as much (`outputLimits`).
test('a limit the site sets lower than the vendor is applied', () => {
  assert.equal(resolveModel(site, { id: 'claude-sonnet-4.6' }).model.maxTokens, 64000);
  assert.equal(resolveModel(site, { id: 'claude-sonnet-5' }).model.maxTokens, 128000);
});

test('an unsized model on a small context gets an output cap that fits it', () => {
  assert.equal(resolveModel(site, { id: 'tiny-model', contextWindow: 8192 }).model.maxTokens, 4096);
});

// What a model can read is the site's statement about that model; the plugin does not second-guess it.
test('input types the site lists are passed through as listed', () => {
  assert.deepEqual(resolveModel(site, { id: 'glm-5.3-flash', input: ['text', 'image'] }).model.input, ['text', 'image']);
});

// Observed live: qwen3.6-flash refuses reasoning_effort=medium and accepts high.
test('a level the model does not have is not offered', () => {
  const { model } = resolveModel(site, { id: 'qwen3.6-flash' });
  assert.equal(model.thinkingLevelMap.medium, null);
  assert.notEqual(model.thinkingLevelMap.high, null);
});

// DeepSeek documents low, high and max for deepseek-flash, and thinking can be turned off:
// https://api-docs.deepseek.com/guides/thinking_mode
test('deepseek-flash offers low, high and max, can turn thinking off, and is sized by the site', () => {
  const listed = { id: 'deepseek-flash', contextWindow: 1000000, input: ['text', 'image'], protocols: ['openai_chat_completions', 'openai_responses', 'anthropic_messages'] };
  const { model } = resolveModel(site, listed);
  assert.equal(model.api, 'openai-completions');
  assert.equal(model.reasoning, true);
  // `off` is absent, which pi-ai reads as "can be turned off"; `null` would hide it.
  assert.deepEqual(model.thinkingLevelMap, { minimal: null, low: 'low', medium: null, high: 'high', max: 'max' });
  assert.deepEqual(model.input, ['text', 'image']);
  // The sizes are the site's to state: the snapshot holds none that could disagree with it.
  const shipped = shippedProfiles()['deepseek-flash'];
  assert.deepEqual(['contextWindow', 'maxTokens', 'input'].filter((field) => field in shipped), []);
  assert.equal(model.contextWindow, 1000000);
  assert.equal(resolveModel(site, { ...listed, maxTokens: 393216 }).model.maxTokens, 128000);
});

test('every DeepSeek model carries the switches its multi-turn tool calls need', () => {
  const ids = Object.keys(shippedProfiles()).filter((id) => id.startsWith('deepseek-'));
  assert.ok(ids.includes('deepseek-flash'));
  for (const id of ids) {
    const { compat } = resolveModel(site, { id }).model;
    assert.equal(compat?.thinkingFormat, 'deepseek', id);
    assert.equal(compat?.requiresReasoningContentOnAssistantMessages, true, id);
  }
});

// As pi-ai reads a level map: null hides a level, and xhigh and max are offered only when named.
const levels = ({ reasoning, thinkingLevelMap: map = {} }) => (reasoning ? LEVELS.filter((level) => map[level] !== null && (map[level] !== undefined || !['xhigh', 'max'].includes(level))) : []);

// Read on 2026-12-24, each level then taken by the site:
//   https://developers.openai.com/api/docs/models/gpt-6.3-astra.md                      low to max; "none" is refused
//   https://platform.claude.com/docs/en/models/opus-5-6/migration-guide.md (sonnet too) low to max; thinking cannot be disabled, sampling parameters are refused
//   https://platform.stepfun.ai/docs/en/guides/models/step-5.md                         low to max; no way to turn thinking off is documented
//   https://platform.minimax.io/docs/api-reference/text-openai-api.md                   low to max; "disabled" and "none" are refused
//   https://docs.z.ai/guides/capabilities/thinking.md                                   GLM-5.4: low, high and max only; "disabled" is refused
//   https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-chat-completions.md
//     qwen4-35b-a3b: thinking can be turned off; three real levels, low, high and xhigh, the other names map to them
//   https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html
//     Ergo always reasons at a fixed effort: low to max are accepted and change nothing, so none is offered
test('models added on 2026-12-24 offer the levels their vendors document, sized by the site', () => {
  const five = ['low', 'medium', 'high', 'xhigh', 'max'];
  const offered = {
    'gpt-6.3-astra': five, 'claude-opus-5.6': five, 'claude-sonnet-5.6': five, 'step-5': five, 'minimax-m4': five,
    'glm-5.4': ['low', 'high', 'max'], 'qwen4-35b-a3b': ['off', 'low', 'high', 'xhigh'], 'amazon.ergo-1.0': [],
  };
  for (const [id, expected] of Object.entries(offered)) {
    const { model, vendorDefault } = resolveModel(site, { id, contextWindow: 1000000, input: ['text', 'image'] });
    assert.deepEqual(levels(model), expected, id);
    assert.equal(vendorDefault, false, id);
    assert.deepEqual([model.contextWindow, model.input], [1000000, ['text', 'image']], id);
    assert.deepEqual(['contextWindow', 'maxTokens', 'input'].filter((field) => field in shippedProfiles()[id]), [], id);
  }
});

// Read on 2026-12-25, not tried on the site:
//   https://platform.kimi.ai/docs/guide/kimi-k3-2-flash-quickstart.md  always thinks; top-level reasoning_effort, low to max, default max; return assistant messages whole
//   https://platform.kimi.ai/docs/api/models-overview.md               the K3 models before it have low, high and max only; `thinking` is not supported
//   https://platform.kimi.ai/docs/api/messages.md                      output_config.effort: low, high or max; written for the K3 models before it, kimi-k3.2-flash is not named
test('the Kimi K3 series offers the levels its vendor documents, by name on every protocol, and no Off', () => {
  const three = ['low', 'high', 'max'];
  const offered = { 'kimi-k3': three, 'kimi-k3.1-pro': three, 'kimi-k3.1-pro-highspeed': three, 'kimi-k3.2-flash': ['low', 'medium', 'high', 'xhigh', 'max'] };
  for (const [id, expected] of Object.entries(offered)) {
    const { model } = resolveModel(site, { id, contextWindow: 1048576, maxTokens: 128000, input: ['text', 'image', 'video'] });
    assert.deepEqual(levels(model), expected, id);
    for (const level of expected) assert.equal(model.thinkingLevelMap[level], level, id);
    assert.deepEqual([model.api, model.contextWindow, model.maxTokens, model.input], ['openai-completions', 1048576, 128000, ['text', 'image']], id);
    assert.deepEqual(model.compat, {
      supportsDeveloperRole: false,
      supportsReasoningEffort: true,
      supportsStore: false,
      maxTokensField: 'max_tokens',
      supportsStrictMode: false,
      thinkingFormat: 'openai',
      requiresReasoningContentOnAssistantMessages: true,
      deferredToolsMode: 'kimi',
      forceAdaptiveThinking: true,
    }, id);
  }
  assert.deepEqual(['contextWindow', 'maxTokens', 'input'].filter((field) => field in shippedProfiles()['kimi-k3.2-flash']), [], 'sized by the site');
});

// Read on 2026-12-26, not tried on the site: https://platform.kimi.ai/docs/api/models-overview.md
//   K3 series: all five "Fixed", "passing any other value returns an error, so do not pass it explicitly"
//   K2.6, K2.7-code: the same five "Fixed" (K2.6's temperature is 1.0 with thinking on, 0.6 with it off); what another value does is not said
test('Kimi models declare the parameters their vendor fixes, whichever protocol serves them; no other model does', () => {
  const fixed = ['kimi-k2.6', 'kimi-k2.7-code', 'kimi-k2.7-code-highspeed', 'kimi-k3', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3.2-flash'];
  assert.deepEqual(Object.keys(shippedProfiles()).filter((id) => shippedProfiles()[id].fixedParams).sort(), fixed);
  for (const id of fixed) {
    for (const code of ['openai_chat_completions', 'openai_responses', 'anthropic_messages']) {
      assert.deepEqual(resolveModel(site, { id }, { protocols: [code] }).model.fixedParams, ['temperature', 'top_p', 'n', 'presence_penalty', 'frequency_penalty'], `${id} ${code}`);
    }
  }
  assert.equal('fixedParams' in resolveModel(site, { id: 'gpt-5' }).model, false);
});

test('a manual entry adds a model, or corrects single fields of an imported one', () => {
  const merged = mergeProfiles({
    models: { a: { api: 'openai-completions', reasoning: true }, b: { api: 'openai-completions' } },
    manual: { a: { thinkingLevelMap: { medium: null } }, c: { api: 'anthropic-messages' } },
  });
  assert.deepEqual(merged, { a: { api: 'openai-completions', reasoning: true, thinkingLevelMap: { medium: null } }, b: { api: 'openai-completions' }, c: { api: 'anthropic-messages' } });
  assert.deepEqual(mergeProfiles({}), {});
});

test('a field given in both is the manual one, whole: nested keys are not merged', () => {
  const merged = mergeProfiles({
    models: { a: { reasoning: false, thinkingLevelMap: { off: null, high: 'high' }, compat: { supportsStore: false, thinkingFormat: 'zai' } } },
    manual: { a: { reasoning: true, thinkingLevelMap: { medium: null, high: 'max' } } },
  });
  assert.deepEqual(merged.a, { reasoning: true, thinkingLevelMap: { medium: null, high: 'max' }, compat: { supportsStore: false, thinkingFormat: 'zai' } });
});

test('a model id that names an Object.prototype member is an unknown model, not a NaN cap', () => {
  for (const id of ['constructor', 'toString', '__proto__']) {
    const { model, ceiling } = resolveModel(site, { id });
    assert.equal(model.contextWindow, DEFAULT_CONTEXT_WINDOW, id);
    assert.equal(model.maxTokens, DEFAULT_MAX_TOKENS, id);
    assert.equal(ceiling, 128000, id);
  }
  assert.equal(pickApi('some-model', ['toString']), undefined);
});
