/**
 * Turning a catalog entry into the pi-ai model DSH serves.
 *
 * Every fact is taken from the first source that has it:
 *
 *   1. the user's entry for that model id in `sites.<id>.models`;
 *   2. what the site itself publishes (`/v1/models`, `/v1/models/{id}/endpoints`);
 *   3. the snapshot shipped in `data/model-profiles.json` — the wire quirks no
 *      listing discloses (thinking format, level map, compat switches, output
 *      caps), with corrections for limits the site sets lower than the vendor;
 *   4. a conservative default: text only, no reasoning levels, and an output
 *      cap of 32,768 tokens (less for a small context window).
 *
 * Whatever its source, the output cap has a ceiling: ModelGo sets aside money for
 * all of it before a call runs, so one near the whole context holds up a large
 * sum and gets calls refused (see `OUTPUT_CEILING` and `ownCeiling`). It takes
 * nothing from a value that was within the model's limit and 128,000 before.
 *
 * The capability defaults under-claim on purpose. DSH refuses an effort a model did not
 * advertise and a provider rejects an image it cannot read, so an unknown model
 * is offered plain rather than with capabilities nobody verified.
 */
import { readFileSync } from 'node:fs';
import { PROTOCOL_TO_API } from './catalog.js';
import { piCost } from './pricing.js';
import { baseUrlFor } from './util.js';

export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_TOKENS = 32_768;
/** The most output a request asks for, unless the user set more for a model known to take it. */
export const OUTPUT_CEILING = 128_000;

/**
 * How far the user's own `maxTokens` goes: to the model's limit where that is known, else no further than any other
 * value. A limit that is about the whole context is none of the output's own; half the context is left for the input.
 * @param limit - the model's output limit, if known.
 * @param context - the model's own context, if known: not one the user set smaller, nor an assumed or outdated one.
 * @returns `{ tokens, why }`: `model`, `context` or `unknown`.
 */
function ownCeiling(limit, context) {
  if (!limit) return { tokens: OUTPUT_CEILING, why: 'unknown' };
  if (limit > context * 0.9) return { tokens: Math.floor(context / 2), why: 'context' };
  return { tokens: limit, why: 'model' };
}

export const APIS = Object.freeze(['openai-completions', 'anthropic-messages', 'openai-responses']);
export const LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

/**
 * The snapshot as one table. `models` is written by scripts/import-pi-models.mjs; `manual` holds what
 * is maintained here by hand: models the import has none of, and single fields that correct an imported one.
 * A manual field wins, and replaces the imported one whole: `thinkingLevelMap` and `compat` are not merged
 * key by key, so a manual one must list everything the model needs.
 */
export function mergeProfiles({ models = {}, manual = {} }) {
  const merged = { ...models };
  for (const [id, fields] of Object.entries(manual)) merged[id] = { ...models[id], ...fields };
  return merged;
}

let shipped;
const snapshot = () => {
  if (!shipped) {
    const file = JSON.parse(readFileSync(new URL('../data/model-profiles.json', import.meta.url), 'utf8'));
    shipped = { models: mergeProfiles(file), sites: file.sites, outputLimits: file.outputLimits ?? {} };
  }
  return shipped;
};

/** The shipped snapshot, keyed by model id. */
export function shippedProfiles() { return snapshot().models; }

/**
 * Corrections that hold on one site, keyed by model id: a site may admit a
 * lower limit than the model's vendor documents.
 */
export function shippedSiteProfiles(siteId) {
  const sites = snapshot().sites;
  return sites && Object.hasOwn(sites, siteId) ? sites[siteId] : {};
}

/** Output limits the site was seen to accept, keyed by model id. They bound the user's own value and set no default. */
export function shippedOutputLimits() { return snapshot().outputLimits.models ?? {}; }
/** Those of them that are the model's whole context, for a site that gives no context: the snapshot's own can be out of date. */
const wholeContext = (id) => Boolean(snapshot().outputLimits.wholeContext?.includes(id));

const isClaude = (id) => /(^|\/)claude/i.test(id);
const defaultApi = (id) => (isClaude(id) ? 'anthropic-messages' : 'openai-completions');

/**
 * The wire API for one model.
 * @param id - model id.
 * @param protocols - codes the site advertises for it, when known.
 * @param preferred - the snapshot's (or user's) choice, honoured while the site allows it.
 * @returns a pi-ai API id, or `undefined` when the site advertises no chat protocol.
 */
export function pickApi(id, protocols, preferred) {
  const fallback = preferred ?? defaultApi(id);
  if (!protocols) return fallback;
  const offered = protocols.map((code) => (Object.hasOwn(PROTOCOL_TO_API, code) ? PROTOCOL_TO_API[code] : undefined)).filter(Boolean);
  if (!offered.length) return undefined;
  if (offered.includes(fallback)) return fallback;
  return APIS.find((api) => offered.includes(api));
}

/**
 * How a model is told not to think, for a user who lists `off` in `reasoningLevels`. The word "off" itself is no value any
 * API takes, so what is sent comes from the model's profile, and a profile speaks for the protocol it was written for:
 * a value of its own (`none`), or the switch its dialect or the Messages API has.
 * @param known - the model's profile, `{}` for a model that has none.
 * @param api - the wire API it is served on.
 * @returns `{ off }`, the profile's entry (undefined: the switch is enough), or `{ why }` when Off cannot be offered:
 *   `never`, the model always thinks; `unknown`, nothing says how, and a menu with Off would claim what does not happen.
 */
function turnedOff(id, known, api) {
  const off = known.thinkingLevelMap?.off;
  if (off === null) return { why: 'never' };
  if (typeof off === 'string') return api === 'anthropic-messages' ? { why: 'unknown' } : { off };
  const dialect = known.compat?.thinkingFormat;
  const hasSwitch = api === 'anthropic-messages' ? known.reasoning : api === 'openai-completions' && dialect && dialect !== 'openai';
  return hasSwitch && api === (known.api ?? defaultApi(id)) ? { off } : { why: 'unknown' };
}

/**
 * A pi-ai `thinkingLevelMap` offering exactly the `levels` the user lists. Listing a level decides whether it is offered, never
 * what it sends: one the model offers anyway keeps its profile's entry, and one it does not is sent by its own name.
 * Off is as {@link turnedOff} has it.
 */
function levelMap(levels, known, { off, why }) {
  const map = {};
  for (const level of LEVELS) {
    const own = level === 'off' ? off : known.thinkingLevelMap?.[level];
    if (!levels.includes(level) || (level === 'off' && why)) map[level] = null;
    else if (own != null) map[level] = own;
    // No entry: pi-ai has a value for it, except that it offers these two only when they are named.
    else if (level !== 'off' && (!known.reasoning || own === null || level === 'xhigh' || level === 'max')) map[level] = level;
  }
  return map;
}

/**
 * Resolve one model.
 * @param site - the resolved site (`id`, `baseURL`).
 * @param entry - the site's catalog entry; `{ id }` alone for a model the user added by hand.
 * @param options.override - the user's entry for this id, if any.
 * @param options.protocols - codes read from the endpoints listing, if it was asked.
 * @param options.price - the model's list price from the site's catalog (lib/pricing.js), if known.
 * @returns the pi-ai model; the output cap the user pinned, as far as it goes, and `cut` (`{ asked, sent, why }`) when that is less
 *   than they wrote; `offLeftOut`, why an `off` in their `reasoningLevels` is not offered (`never`, `unknown` or `alone`);
 *   `ceiling`, the most a call may ask for when DSH names a cap itself; and whether DSH's own calls run on the vendor's default.
 *   `undefined` when the site offers this model on no chat protocol.
 */
export function resolveModel(site, entry, { override = {}, protocols, price, profiles = shippedProfiles(), siteProfiles = shippedSiteProfiles(site.id), outputLimits = shippedOutputLimits() } = {}) {
  // An id is a gateway-supplied string: only an own entry is a profile, never
  // what Object.prototype carries under names like "constructor".
  const own = (table) => (table && Object.hasOwn(table, entry.id) ? table[entry.id] : undefined);
  const known = { ...own(profiles), ...own(siteProfiles) };
  const api = pickApi(entry.id, protocols ?? entry.protocols, override.api ?? known.api);
  if (!api) return undefined;

  const published = entry.input?.filter((m) => m === 'text' || m === 'image');
  const input = override.input?.length ? override.input : published?.length ? published : known.input ?? ['text'];

  const levels = override.reasoningLevels;
  const reasoning = levels ? levels.some((level) => level !== 'off') : Boolean(known.reasoning);
  const howOff = turnedOff(entry.id, known, api);
  const thinkingLevelMap = levels ? levelMap(levels, known, howOff) : known.thinkingLevelMap;
  // A user's `off` that is not offered. Alone it offers no level at all, whichever the model.
  const offLeftOut = levels?.includes('off') ? howOff.why ?? (reasoning ? undefined : 'alone') : undefined;

  const contextWindow = override.contextWindow ?? entry.contextWindow ?? known.contextWindow ?? DEFAULT_CONTEXT_WINDOW;

  const asked = override.maxTokens;
  const limit = entry.maxTokens ?? own(outputLimits) ?? known.maxTokens;
  const own = ownCeiling(limit, entry.contextWindow ?? (wholeContext(entry.id) ? limit : undefined));
  const pinned = asked === undefined ? undefined : Math.min(asked, own.tokens);
  const ceiling = Math.min(OUTPUT_CEILING, limit ?? OUTPUT_CEILING);

  return {
    pinnedMaxTokens: pinned,
    ...(pinned < asked ? { cut: { asked, sent: pinned, why: own.why } } : {}),
    ...(offLeftOut ? { offLeftOut } : {}),
    ceiling: Math.max(ceiling, pinned ?? 0),
    // DSH's own calls (compaction and the like) run as the vendor does too, not at "off" (lib/adapter.js).
    vendorDefault: Boolean(known.vendorDefault),
    model: {
      id: entry.id,
      name: override.name || entry.id,
      api,
      provider: site.id,
      baseUrl: baseUrlFor(site.baseURL, api),
      reasoning,
      input,
      // List price per million tokens, in the site's currency; zero when the catalog has none.
      cost: piCost(price),
      contextWindow,
      // pi-ai sends this as the request's output cap when the caller names none,
      // so an unsized model gets a modest one that still fits its context.
      maxTokens: pinned ?? Math.min(entry.maxTokens ?? known.maxTokens ?? Math.min(DEFAULT_MAX_TOKENS, Math.floor(contextWindow / 2)), ceiling),
      ...(reasoning && thinkingLevelMap ? { thinkingLevelMap } : {}),
      ...(known.compat ? { compat: known.compat } : {}),
      // Request parameters the vendor holds at one value; never sent (lib/adapter.js).
      ...(known.fixedParams ? { fixedParams: known.fixedParams } : {}),
    },
  };
}
