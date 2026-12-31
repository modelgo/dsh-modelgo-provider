/**
 * LLM adapter for the ModelGo route.
 *
 * Wire protocols are served by the pi-ai SDK that DeepSeek Harness itself
 * ships, and the harness ↔ pi-ai conversion is delegated to the official
 * `PiAiAdapter`, so streaming, tool calls, reasoning replay, image budgets and
 * error classification stay identical to the built-in providers and follow DSH
 * upgrades.
 *
 * This module only turns one site's catalog into one pi-ai provider profile.
 * Each operation captures its site and settings before its first await and
 * works on one immutable snapshot, so a settings change reaches the next
 * request and never the one in flight.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm';
import { fingerprint } from './util.js';
import { watched } from './refusal.js';
import { requestOf } from './first-chat.js';
import { imageProfileFields } from './image-limits.js';
import { inputBreakdown } from './breakdown.js';
import { PURPOSE as COMPARE, reasonOf } from './answer-compare.js';
import { FREE_CODES, hasTokens } from './usage.js';
import { MAX_TOKENS, PURPOSE, hasPicture, whyOf } from './vision.js';
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai';
import { createProvider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';

export { imageBytesBudget } from './image-limits.js';

// Set while a call that named no reasoning level is on its way out: { conversation }, whether it is a turn of a conversation.
const providerDefault = new AsyncLocalStorage();

/**
 * Whether a call is a turn of a conversation, and not one DSH makes on its own.
 *
 * Told by what the turn itself carries (the same in DSH 0.2.1-rc.2, 0.2.3-alpha.4, 0.3.0-rc.4 and
 * 0.4.0-alpha.1): the session's id and no `purpose`. DSH's own calls (compaction, auto-review,
 * Timeline reports, titles, translation) name a purpose, except auto-review in 0.2.1, which carries neither.
 *
 * An answer of the plugin's own comparison (lib/answer-compare.js) counts as one: the user picks a model by it, so the
 * model answers as it would in a conversation, thinking as its vendor has it.
 */
const isConversation = (options) => (options.purpose === undefined && options.sessionId !== undefined) || options.purpose === COMPARE;

/**
 * A request without the field that turns thinking off, whichever wire format it is in.
 *
 * With no level named, the SDK writes "off" in the model's own terms: `thinking: { type: 'disabled' }`
 * (Anthropic Messages, and GLM, DeepSeek, Kimi, MiniMax and Doubao on Chat Completions),
 * `enable_thinking: false` (Qwen), `reasoning_effort` (OpenAI on Chat Completions) or `reasoning.effort`
 * (Responses) at the model's own word for off. Only a field that says off is taken out.
 *
 * DSH's own calls keep what they sent before conversations ran on the vendor's default: only the two
 * switches of the Chat Completions dialects are taken out of them.
 */
function withoutThinkingOff(payload, model, { conversation }) {
  if (!conversation && model?.api !== 'openai-completions') return payload;
  const off = model?.thinkingLevelMap?.off ?? 'none';
  const out = { ...payload };
  if (out.thinking?.type === 'disabled') delete out.thinking;
  if (out.enable_thinking === false) delete out.enable_thinking;
  if (!conversation) return out;
  if (out.reasoning_effort === off) delete out.reasoning_effort;
  if (out.reasoning?.effort === off) delete out.reasoning;
  return out;
}

/**
 * A request without the parameters its model takes at one value only (`fixedParams`, lib/profiles.js). For the Kimi K3
 * series the vendor documents an error for any other value and asks for them to be left out; for K2.6 and K2.7-code it only
 * says they are fixed. DSH and other plugins set `temperature` on calls of their own.
 */
const withoutFixed = (payload, fixed) => Object.fromEntries(Object.entries(payload).filter(([name]) => !fixed.includes(name)));

/**
 * Leave a model's own default alone when the user picked no reasoning level.
 *
 * The SDK takes "no level" to mean "off" and says so in the request. That
 * overrides the vendor's default (thinking is on by default for most of these
 * models). With no level chosen, that field is taken out of the serialized
 * request, so the model behaves as its vendor documents. A level the user did
 * pick, "off" included, is sent as chosen.
 *
 * Parameters the model fixes are taken out here too, on every call, whichever level it names.
 *
 * On 2026-12-24 every model of this kind that the site served took a request
 * with no such field and with tools, second round included, so none is excepted.
 */
function withProviderDefault(api) {
  const wrap = (method) => (model, context, options) => {
    const call = providerDefault.getStore();
    const fixed = model?.fixedParams;
    if (!call && !fixed) return api[method](model, context, options);
    return api[method](model, context, {
      ...options,
      onPayload: async (payload, nativeModel) => {
        const next = (await options?.onPayload?.(payload, nativeModel)) ?? payload;
        if (!next || typeof next !== 'object') return next;
        const sent = call ? withoutThinkingOff(next, nativeModel, call) : next;
        return fixed ? withoutFixed(sent, fixed) : sent;
      },
    });
  };
  return { ...api, stream: wrap('stream'), streamSimple: wrap('streamSimple') };
}

/**
 * Drive a stream with a marker set on every step. An async generator resumes
 * in its consumer's context, so setting the marker once around the call would
 * not reach the request the SDK sends later.
 */
async function* inContext(storage, value, source) {
  const iterator = source[Symbol.asyncIterator]();
  try {
    for (;;) {
      const step = await storage.run(value, () => iterator.next());
      if (step.done) return;
      yield step.value;
    }
  } finally {
    await iterator.return?.();
  }
}
const asProviderDefault = (source, call) => inContext(providerDefault, call, source);

// Set for every call: { cacheWrite, reasoning }, the counts of its answer that are lost before DSH reports them.
const lostCounts = new AsyncLocalStorage();

/**
 * What each wire format's own usage says that does not reach DSH, read from one event of the answer.
 *
 * The site reports cache writes on Chat Completions as `cached_creation_tokens`, part of `prompt_tokens`. pi-ai knows
 * only `cache_write_tokens` there and leaves them in the input. Thinking tokens pi-ai does read, on every format, but
 * DSH's `mapUsage` drops them (0.2.1 to 0.4.0). As in pi-ai, the last usage of an answer counts.
 */
const LOST_COUNTS = {
  'openai-completions': (event) => {
    const usage = event?.usage || event?.choices?.[0]?.usage;
    return usage && { cacheWrite: usage.prompt_tokens_details?.cached_creation_tokens, reasoning: usage.completion_tokens_details?.reasoning_tokens ?? usage.reasoning_tokens };
  },
  'openai-responses': (event) => event?.response?.usage && { reasoning: event.response.usage.output_tokens_details?.reasoning_tokens },
  'anthropic-messages': (event) => event?.usage?.output_tokens_details && { reasoning: event.usage.output_tokens_details.thinking_tokens },
};

/** A wire API that notes those counts for the call under way. pi-ai's events are only read: they are its own. */
function withLostCounts(name, api) {
  const wrap = (method) => (model, context, options) => {
    const counts = lostCounts.getStore();
    if (!counts) return api[method](model, context, options);
    // A request sent again starts from nothing.
    Object.assign(counts, { cacheWrite: undefined, reasoning: undefined });
    return api[method](model, context, {
      ...options,
      onProviderStreamEvent: (event, nativeModel) => {
        try { Object.assign(counts, LOST_COUNTS[name](event)); } catch { /* counting never stops an answer */ }
        return options?.onProviderStreamEvent?.(event, nativeModel);
      },
    });
  };
  return { ...api, stream: wrap('stream'), streamSimple: wrap('streamSimple') };
}

// Set for a call that may be called off until it leaves: `{ halted, why }`.
const lastLook = new AsyncLocalStorage();

/**
 * A wire API that asks one last time, with the request written out and about to go, whether it still may. Before that DSH
 * reads the key and loads and shrinks the pictures, which takes long enough for the user to change their mind. `why` is
 * kept where the caller finds it, as the error reaches it in the SDK's words.
 */
function withLastLook(api) {
  const wrap = (method) => (model, context, options) => {
    const call = lastLook.getStore();
    if (!call) return api[method](model, context, options);
    return api[method](model, context, {
      ...options,
      onPayload: async (payload, nativeModel) => {
        const next = (await options?.onPayload?.(payload, nativeModel)) ?? payload;
        call.why = call.halted();
        if (call.why) throw new Error('called off before it was sent');
        return next;
      },
    });
  };
  return { ...api, stream: wrap('stream'), streamSimple: wrap('streamSimple') };
}

const whole = (value) => (Number.isInteger(value) && value > 0 ? value : 0);

/** DSH's usage with the lost counts in place. Cache writes come out of the input they were counted in; ones already told apart stay as they are. */
function completeUsage(usage, counts) {
  const written = usage.cacheWriteTokens > 0 ? 0 : Math.min(whole(counts.cacheWrite), whole(usage.inputTokens));
  const reasoning = usage.reasoningTokens === undefined ? whole(counts.reasoning) : 0;
  if (!written && !reasoning) return usage;
  return {
    ...usage,
    ...(written ? { inputTokens: usage.inputTokens - written, cacheWriteTokens: written } : {}),
    ...(reasoning ? { reasoningTokens: reasoning } : {}),
  };
}

/**
 * A call's stream with its usage completed. DSH gets the same figures the plugin records: the Insight tab finds a
 * call's record by the four token counts in DSH's log (lib/insight-cost.js).
 */
async function* withFullUsage(source) {
  const counts = {};
  for await (const chunk of inContext(lostCounts, counts, source)) {
    yield chunk?.type === 'usage' && chunk.usage ? { ...chunk, usage: completeUsage(chunk.usage, counts) } : chunk;
  }
}

/**
 * What DSH is told about a model. DSH 0.2.3-alpha.4 and later name "off" as the
 * default of any model that can turn thinking off, show it as chosen, and send
 * it for a user who chose nothing, which cannot be told apart from a user who
 * chose it. That default is left out, so the menu shows Default and nothing is
 * sent. Earlier versions name no default; what they say is passed on as it is.
 */
function describe(info) {
  if (info?.reasoning?.defaultEffort !== 'off') return info;
  const { defaultEffort, ...reasoning } = info.reasoning;
  return { ...info, reasoning };
}

/**
 * A call as the inner adapter gets it. DSH fills in the default level it was told for every call that names none, its own
 * included. With "off" no longer told (`describe`), it is filled in here for DSH's own calls, which would otherwise start
 * to think: they cannot be given a level in most versions, and some have a small output cap. `keepsNone` is a model
 * marked `vendorDefault` (lib/profiles.js): DSH was never told "off" for it, so its own calls stay without.
 */
const withOwnDefault = (options, info, keepsNone) => (options.reasoningEffort === undefined && !isConversation(options) && info?.reasoning?.defaultEffort === 'off' && !keepsNone
  ? { ...options, reasoningEffort: 'off' } : options);

/** A call's stream, with the provider default respected when it names no reasoning level, its usage completed, and a refusal for want of money told to `onRefusal` and coded alike on every wire format, the rest of the stream unchanged. */
const streamOf = (source, options, onRefusal, rev) => watched(withFullUsage(options.reasoningEffort === undefined ? asProviderDefault(source, { conversation: isConversation(options) }) : source), (message, refusal) => onRefusal?.({ sessionId: options.sessionId, rev, message, refusal, request: isConversation(options) ? requestOf(options) : undefined }));

// Chunks that are the model's output (the first one ends the wait for the reply), by the phase of the response they belong to.
// A Map, read with a string only: a chunk type like `constructor` or one that is not text is no output.
const PHASE = new Map([['reasoning-delta', 'reasoning'], ['text-delta', 'text'], ['tool-call-delta', 'toolArgs']]);
const ABORT = new Set(['ABORTED', 'AbortError', 'ABORT_ERR']);

/** A field read that may throw: its value, or undefined. */
const tryRead = (read) => { try { return read(); } catch { return undefined; } };

/** Whether a failure says that nothing was charged: refused outright, or not sent at all. One that cannot be read does not. */
const refused = (failure) => tryRead(() => FREE_CODES.test(failure?.code ?? '') || !reasonOf(failure).charged) === true;

/**
 * How a finish chunk ended the call: { outcome, code, free } or undefined when normal; `free`, nothing was charged.
 * A reason that cannot be read is an error; a failure code that cannot be read is none.
 */
function endOf(chunk) {
  let reason, kind;
  try { reason = chunk.reason; kind = typeof reason === 'string' ? reason : reason?.kind; } catch { return { outcome: 'error' }; }
  if (kind === 'error' || kind === 'aborted') return { outcome: kind, code: tryRead(() => reason?.failure?.code), free: kind === 'error' && refused(tryRead(() => reason?.failure)) };
  return undefined;
}

/** How a thrown value ended the call, read field by field: nothing it holds may replace the error itself. */
function thrownEnd(error, signal) {
  const code = tryRead(() => (typeof error?.code === 'string' ? error.code : undefined));
  const aborted = tryRead(() => signal?.aborted) || ABORT.has(code) || tryRead(() => error?.name) === 'AbortError';
  return aborted ? { outcome: 'aborted', code: code === 'ABORTED' ? code : undefined } : { outcome: 'error', code, free: refused(error) };
}

/**
 * Pass a stream through, telling `onUsage` once the call is over: the token
 * counts it reported, how long it took to its first output and to its end,
 * how much of the time between outputs went to thinking, text and tool
 * arguments (each gap is put down to the kind of output that ends it), and
 * whether it failed or was cut off (the failure's code only). Every call is
 * told, also one that reported nothing (DSH then reports zeros): `charge` says
 * what is known of its price then, `none` when it was refused before any output,
 * else `unknown`. A failing listener never touches the stream.
 *
 * `input()` tells how the request's input splits by class (lib/breakdown.js),
 * worked out only when asked, after the call: the request goes out as it came,
 * no sooner or later, and a count that fails leaves the call without one.
 */
async function* metered(source, options, onUsage, begin) {
  // Counted as running to its end: an update waits for it (lib/updates.js). `begin` is the count a
  // caller already opened, from the call's first step; a bare function opens one here.
  const done = typeof begin === 'function' ? begin() : begin?.end;
  const time = Date.now();
  let first;
  let last;
  const phases = { reasoning: 0, text: 0, toolArgs: 0 };
  let usage;
  let end;
  let finished = false;
  try {
    for await (const chunk of source) {
      // Watching only: whatever a chunk holds, reading it never stops the chunk from going on.
      try {
        const type = chunk?.type;
        const phase = typeof type === 'string' ? PHASE.get(type) : undefined;
        if (phase) {
          const now = Date.now();
          if (first === undefined) first = now; else phases[phase] += now - last;
          last = now;
        }
        if (type === 'usage' && chunk.usage) usage = chunk.usage;
        if (type === 'finish') { finished = true; end = endOf(chunk); }
      } catch { /* an unreadable chunk is passed on as it is, and not counted */ }
      yield chunk;
    }
  } catch (error) {
    finished = true;
    end = thrownEnd(error, tryRead(() => options.signal));
    throw error;
  } finally {
    done?.();
    // The consumer stopped reading before the call finished.
    if (!finished) end = { outcome: 'aborted' };
    if (onUsage) {
      const now = Date.now();
      const timing = { firstMs: first === undefined ? undefined : first - time, totalMs: now - time, ...(first === undefined ? {} : { phases }), ...(end ?? {}) };
      const input = () => inputBreakdown(options);
      const charge = hasTokens(usage) ? undefined : end?.free && first === undefined ? 'none' : 'unknown';
      try { onUsage({ provider: options.provider, model: options.model, sessionId: options.sessionId, purpose: options.purpose, usage: usage ?? {}, time, timing, input, ...(charge ? { charge } : {}) }); } catch { /* counting is best effort */ }
    }
  }
}

/**
 * A wire API that holds a cap DSH names itself (65,536 for a compaction, an agent's own `maxTokens`) to the model's ceiling
 * (lib/profiles.js). A call that names none goes by the model's `maxTokens`, held to it already, and so does what pi-ai adds
 * for thinking: a thinking budget stays under the cap.
 */
function withCeiling(api, ceilings) {
  const wrap = (method) => (model, context, options) => {
    const ceiling = ceilings.get(model.id);
    return api[method](model, context, options?.maxTokens > ceiling ? { ...options, maxTokens: ceiling } : options);
  };
  return { ...api, stream: wrap('stream'), streamSimple: wrap('streamSimple') };
}

function piProviderFor(site, items) {
  const ceilings = new Map(items.map((r) => [r.model.id, r.ceiling]));
  const wire = (name, api) => withLostCounts(name, withLastLook(withProviderDefault(withCeiling(api, ceilings))));
  return createProvider({
    id: site.id,
    name: site.displayName,
    baseUrl: `${site.baseURL}/v1`,
    auth: {
      apiKey: {
        name: site.displayName,
        resolve: ({ credential }) => Promise.resolve({
          auth: credential?.key === undefined ? {} : { apiKey: credential.key },
          source: site.displayName,
        }),
      },
    },
    models: items.map((r) => r.model),
    api: {
      'openai-completions': wire('openai-completions', openAICompletionsApi()),
      'openai-responses': wire('openai-responses', openAIResponsesApi()),
      'anthropic-messages': wire('anthropic-messages', anthropicMessagesApi()),
    },
  });
}

/**
 * One picture read by a model that can see, for one that cannot (lib/vision.js): a call of its own, metered and recorded
 * like every other. It thinks as little as the model allows: copying a picture needs none, and thinking is charged.
 * Throws `{ why }` (lib/vision-text.js REASONS) when nothing came of it.
 * @param halted - () => why it must not be sent any more, or undefined: asked before the call and as the request leaves.
 */
async function readPicture({ inner, provider, eye, block, text, signal, sessionId, onUsage, beginCall, halted }) {
  const look = { halted, why: undefined };
  let said = '';
  let end;
  let cut = false;
  try {
    const least = (await inner.resolveModel(provider, eye, signal)).reasoning?.efforts ?? [];
    look.why = halted();
    if (look.why) throw new Error('called off');
    const effort = least.find(({ id }) => id === 'off') ?? least[0];
    const options = {
      provider, model: eye, sessionId, purpose: PURPOSE, maxTokens: MAX_TOKENS, signal, ...(effort ? { reasoningEffort: effort.id } : {}),
      messages: [{ id: `modelgo-vision-${block.attachment.attachmentId}`, role: 'user', source: { kind: 'user' }, content: [block, { type: 'text', text }] }],
    };
    for await (const chunk of metered(streamOf(inContext(lastLook, look, inner.stream(options)), options), options, (call) => { if (!look.why) onUsage(call); }, beginCall)) {
      if (chunk.type === 'text-delta') said += chunk.text;
      if (chunk.type === 'finish') { end = endOf(chunk) && { code: endOf(chunk).code, status: chunk.reason.failure?.status }; cut = chunk.reason?.kind === 'max-tokens'; }
    }
  } catch (error) { end = { code: error?.code, status: error?.status }; }
  if (end) throw Object.assign(new Error('the picture was not read'), { why: look.why ?? whyOf(end.code, end.status) });
  return { text: said, cut };
}

/** What a model without picture input is announced as while its pictures are read for it. */
const withPictures = (info, eye) => (eye ? { ...info, inputModalities: [...info.inputModalities ?? ['text'], 'image'] } : info);

export class ModelGoAdapter extends LlmAdapter {
  /** @param host - the plugin's site/credential/catalog services (see index.js). */
  constructor(host) { super(); this.host = host; this.bound = new Map(); }

  /**
   * The request path downsizes images, so the host's accounting must see the
   * same target. Answered from the route's current snapshot; before the first
   * call there is none, and the unscaled default applies.
   */
  imageRequestTarget(provider, model, image) {
    const { inner, resolved } = this.bound.get(provider)?.value ?? {};
    // A model that cannot see gets no picture: what counts is what goes to the one that reads it.
    const eye = resolved && this.eyeFor(resolved, model);
    try { if (inner) return inner.imageRequestTarget(provider, eye ?? model, image); } catch { /* model left the list */ }
    return super.imageRequestTarget(provider, model, image);
  }

  /** What a request's pictures weigh, for DSH's estimate: for a model that cannot see, the text it gets instead. */
  imageRequestPricing(provider, model) {
    const { resolved } = this.bound.get(provider)?.value ?? {};
    if (!resolved || !this.readFor(resolved, model)) return super.imageRequestPricing?.(provider, model);
    return { priceImages: (images) => images.map(({ attachment }) => ({ visualTokens: 0, text: this.host.vision.textFor(attachment.attachmentId) })) };
  }

  /** Whether `model` cannot see. */
  isBlind(resolved, model) {
    const item = resolved.items.find((r) => r.model.id === model);
    return Boolean(item && !item.model.input.includes('image'));
  }

  /** Whether `model` cannot see and gets text for its pictures. */
  readFor(resolved, model) { return this.isBlind(resolved, model) && Boolean(this.host.vision?.on()); }

  /** The model that reads new pictures for `model`; undefined when it sees for itself, or none can be read now. */
  eyeFor(resolved, model) { return this.readFor(resolved, model) ? this.host.vision.eye(resolved.items) : undefined; }

  providerInfo(provider) { return { id: provider, name: this.host.site(provider).displayName }; }
  providerRetryPolicy() { return this.host.retryPolicy(); }

  /**
   * One immutable snapshot: site, key, resolved models, and the inner adapter
   * built from them. Rebuilt only when one of those changes, so the inner
   * adapter keeps its own memoized state across the steps of a turn.
   */
  async bind(provider, signal) {
    const bound = this.host.capture(provider);
    const site = bound.site;
    const retryPolicy = this.host.retryPolicy();
    const streamIdleTimeoutMs = this.host.streamIdleTimeoutMs();
    const apiKey = await bound.requireApiKey();
    const resolved = await bound.models({ signal });
    const stamp = JSON.stringify([site, fingerprint(apiKey), resolved.stamp, streamIdleTimeoutMs, retryPolicy]);
    const cached = this.bound.get(provider);
    if (cached?.stamp === stamp) return cached.value;
    const profile = {
      provider: site.id,
      displayName: site.displayName,
      apiKeyEnv: bound.apiKeyRef,
      // The site's own headers, then the client header, which they cannot replace.
      headers: { ...site.headers, ...this.host.clientHeaders?.(site) },
      streamIdleTimeoutMs,
      ...imageProfileFields(resolved.maxRequestBytes),
      retryPolicy,
      configuredMaxTokens: new Map(resolved.items.filter((r) => r.pinnedMaxTokens).map((r) => [r.model.id, r.pinnedMaxTokens])),
      modelErrors: new Map(),
      piProvider: piProviderFor(site, resolved.items),
    };
    const profiles = new Map([[site.id, profile]]);
    const services = {
      profiles: () => profiles,
      resolveApiKey: async () => apiKey,
      auth: undefined,
      resolveAttachments: this.host.resolveAttachments,
      onReplayDegrade: ({ model: id, reason }) => this.host.logger?.warn?.(`modelgo: replay degraded for ${id}: ${reason}`),
    };
    const inner = new PiAiAdapter({ ...services, resolveImageAccess: this.host.resolveImageAccess });
    // For reading a picture (lib/vision.js): it does not learn where on this computer the picture is.
    const eyes = new PiAiAdapter(services);
    const value = { inner, eyes, resolved, rev: await bound.rev?.() };
    this.bound.set(provider, { stamp, value });
    return value;
  }

  async listModels(provider) {
    const bound = this.host.capture(provider);
    let resolved;
    // No key yet, or the site is unreachable: offer nothing rather than fail the picker.
    try { resolved = await bound.models(); } catch (error) { this.host.reportError(provider, error); return []; }
    // "New" and the discount beside a model, where the host shows them (lib/badges.js); never a reason to fail the list.
    let badges;
    try { badges = await this.host.badges?.(provider, resolved); } catch { badges = undefined; }
    // The user's choice of models narrows this list only; a hidden model still answers where it is in use.
    return this.host.present(provider, resolved.items.map(({ model }) => {
      const badge = badges?.get(model.id);
      return withPictures({ provider, id: model.id, name: model.name, inputModalities: model.input, ...(badge ? { badge } : {}) }, this.eyeFor(resolved, model.id));
    }));
  }

  async resolveModel(provider, model, signal) {
    const { inner, resolved } = await this.bind(provider, signal);
    return withPictures(describe(await inner.resolveModel(provider, model, signal)), this.eyeFor(resolved, model));
  }

  /**
   * A request to a model that cannot see: its pictures are read first, then it goes out with the text in their place, also
   * when reading was turned off since the call was prepared: this model never gets the pictures themselves.
   * @param was - the seeing model when the call was prepared. The one chosen now reads, if there is one.
   * @param send - (options) => the call's stream.
   */
  async *seen({ eyes, was, resolved, options }, send) {
    const { provider, sessionId, signal } = options;
    const eye = this.eyeFor(resolved, options.model) ?? was;
    const halted = () => (!this.readFor(resolved, options.model) ? 'off' : this.eyeFor(resolved, options.model) !== eye ? 'moved' : undefined);
    const done = this.opened();
    let messages;
    try {
      messages = await this.host.vision.replace({
        messages: options.messages, sessionId, signal, spend: isConversation(options), eye, halted, where: this.host.pictureFile,
        see: (asked) => readPicture({
          inner: eyes, provider, eye, sessionId, halted, ...asked, beginCall: this.host.beginCall,
          onUsage: (call) => { this.host.vision.called(call); this.host.onUsage?.(call); },
        }),
      });
    } finally { done(); }
    yield* send({ ...options, messages });
  }

  /** A call counts from its first step (reading the key and the models), so an update never starts in between. */
  opened() { return this.host.beginCall?.() ?? (() => {}); }

  async prepareCall(provider, model, signal) {
    // Preparing counts as a call of its own; its end starts the quiet time before an update.
    const done = this.opened();
    try {
      const { inner, eyes, resolved, rev } = await this.bind(provider, signal);
      const prepared = await inner.prepareCall(provider, model, signal);
      const keepsNone = resolved.items.find((r) => r.model.id === model)?.vendorDefault;
      const eye = this.eyeFor(resolved, model);
      const read = this.readFor(resolved, model);
      const send = (options) => metered(streamOf(prepared.stream(options), { model, ...options }, this.host.onRefusal, rev), { provider, model, ...options }, this.host.onUsage, this.host.beginCall);
      const stream = (asked) => {
        const options = withOwnDefault(asked, prepared.model, keepsNone);
        return read && hasPicture(options.messages) ? this.seen({ eyes, was: eye, resolved, options: { provider, model, ...options } }, send) : send(options);
      };
      // Also while no new picture can be read: DSH takes every picture out for a model said not to take any, and the notes on
      // those read before would go with them. Whether a new one is let in, DSH asks above (`resolveModel`).
      return { model: withPictures(describe(prepared.model), read), stream };
    } finally { done(); }
  }

  async *stream(options) {
    const done = this.opened();
    try {
      const { inner, eyes, resolved, rev } = await this.bind(options.provider, options.signal);
      if (!resolved.items.some((r) => r.model.id === options.model)) {
        throw new LlmError(`modelgo: "${options.provider}" offers no chat model "${options.model}"`, 'UNKNOWN_MODEL');
      }
      // Reading the key and the models took time: the last moment to change one's mind before the request goes out.
      this.host.beforeSend?.(options);
      const eye = this.eyeFor(resolved, options.model);
      const send = (ready) => metered(streamOf(inner.stream(ready), ready, this.host.onRefusal, rev), ready, this.host.onUsage, { end: done });
      // With reading turned off a moment ago the pictures DSH let in are still in the request: they are replaced all the same.
      const read = this.readFor(resolved, options.model) || (this.host.vision?.used && this.isBlind(resolved, options.model));
      yield* read && hasPicture(options.messages) ? this.seen({ eyes, was: eye, resolved, options }, send) : send(options);
    } finally {
      // Always: also when the stream could not even be created (`metered` never ran). Ending twice does nothing.
      done();
    }
  }
}
