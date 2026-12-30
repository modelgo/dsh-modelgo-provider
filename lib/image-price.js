/**
 * What a picture costs: a range before it is asked for, and an estimate of the
 * call once it is back. Both from the image prices of the public catalog
 * (lib/pricing.js `shown`), discounts included, peak hours applied.
 *
 * A model billed per image has one price, or one per size (`tiers`). A model
 * billed per token reports its tokens only afterwards, so the range before it
 * rests on how many tokens pictures of that kind take ({@link IMAGE_TOKENS}).
 */
import { ratesFor } from './pricing.js';

/** Shapes the page offers, as pixels and as a ratio. */
export const SHAPES = Object.freeze({
  square: { size: '1024x1024', aspect_ratio: '1:1' },
  landscape: { size: '1536x1024', aspect_ratio: '3:2' },
  portrait: { size: '1024x1536', aspect_ratio: '2:3' },
});

/**
 * Output tokens of one picture, least and most, by the kind of model and the quality or tier asked for; `input`, the
 * tokens a model counts as input whatever the prompt. Checked against real calls on 2026-12-30: gpt-image-2 medium
 * 1024x1536, 1,372; gemini-3.1-flash-lite-image 1K, 1,120; the MiniMax models, 4,056 and 4,096 with 2,514 and 3,469 of input.
 */
export const IMAGE_TOKENS = Object.freeze({
  gpt: { low: [150, 600], medium: [900, 2000], high: [3500, 7000], any: [150, 7000] },
  gemini: { '512px': [500, 1300], '1K': [1100, 1600], '2K': [1100, 3000], '4K': [1900, 5000], any: [1100, 5000] },
  minimax: { any: [3500, 5000], input: [2000, 4500] },
  other: { any: [1000, 7000], input: [0, 4500] },
});

const isGpt = (model) => /^gpt-image/i.test(model);
const isGemini = (model) => /^gemini/i.test(model);
/** Billed by mode and tier: `quality` low is its Fast mode, high its Quality mode. It refuses a size in pixels. */
export const isFlux = (model) => /^flux/i.test(model);
/**
 * What FLUX takes instead, to be read by a conversation's model. Quality and resolution as ModelGo's page of the model
 * lists them, ratios as its vendor's API does; read on 2026-12-30.
 */
export const FLUX_VALUES = Object.freeze({
  aspect_ratio: '21:9, 2:1, 16:9, 3:2, 7:5, 4:3, 5:4, 1:1, 4:5, 3:4, 5:7, 2:3, 9:16, 1:2, 9:21',
  resolution: '1K, 1.5K, 2K, 2.5K, 3.5K, 4K',
  quality: 'low for Fast, high for Quality',
});

/**
 * The parameters one shape becomes for a model. Quality is named where the
 * price depends on it: left to the model, one picture can cost 15 times another.
 */
export function shapeArgs(shape, model) {
  const { size, aspect_ratio } = SHAPES[shape] ?? SHAPES.square;
  if (isGemini(model)) return { aspect_ratio, resolution: '1K' };
  if (isFlux(model)) return { aspect_ratio, resolution: '1K', quality: 'low' };
  return { size, ...(isGpt(model) ? { quality: 'medium' } : {}) };
}

/** Pixels a size stands for: `1536x1024`, or a tier such as `2K` (its square). */
function pixelsOf(text) {
  const exact = /^(\d+)\s*[x×*]\s*(\d+)$/i.exec(text ?? '');
  if (exact) return { width: Number(exact[1]), height: Number(exact[2]) };
  const tier = /^(\d+(?:\.\d+)?)K$/i.exec(text ?? '');
  return tier ? { width: Number(tier[1]) * 1024, height: Number(tier[1]) * 1024 } : undefined;
}

/** The tiers a picture of this size may be billed at: one when the catalog's names settle it, else every one left. */
function tiersFor(tiers, pixels, quality) {
  if (!pixels) return tiers;
  const { width, height } = pixels;
  const split = tiers.filter((tier) => /^image_output_(small|large)$/.test(tier.bucket));
  if (split.length === tiers.length) {
    const limit = Number(/([\d.]+)\s*MP/i.exec(tiers[0].label)?.[1] ?? NaN);
    if (!(limit > 0)) return tiers;
    const kept = tiers.filter((tier) => tier.bucket === (width * height <= limit * 1e6 ? 'image_output_small' : 'image_output_large'));
    return kept.length ? kept : tiers;
  }
  // Two modes under one bucket, told apart by name (`Fast 1K`, `Quality 1K`).
  const mode = { low: /^fast\b/i, high: /^quality\b/i }[quality];
  if (mode && tiers.some((tier) => mode.test(tier.label))) return tiersFor(tiers.filter((tier) => mode.test(tier.label)), pixels);
  const edges = tiers.map((tier) => ({ tier, edge: Number(/([\d.]+)K\b/i.exec(tier.label)?.[1] ?? NaN) * 1024 }));
  if (edges.some(({ edge }) => !(edge > 0))) return tiers;
  // A tier is named after the side of its square: a 3:2 picture of `1K` is 1224x816. The smallest that holds this one, else the largest.
  const side = Math.sqrt(width * height);
  const all = [...new Set(edges.map(({ edge }) => edge))].sort((a, b) => a - b);
  const fits = all.find((edge) => edge >= side) ?? all.at(-1);
  return edges.filter(({ edge }) => edge === fits).map(({ tier }) => tier);
}

const spread = (tiers) => { const prices = tiers.map((tier) => tier.perCall); return { low: Math.min(...prices), high: Math.max(...prices) }; };
/** How many times the base price applies at `time`. */
const peakRate = (price, time) => (price.peaks?.length ? ratesFor({ input: 1, output: 1, cacheRead: 1, cacheWrite: 1, peaks: price.peaks }, { time }).output : 1);

/**
 * What one picture will cost, before it is asked for.
 * @param price - the model's entry in the table's `shown`.
 * @param args - the request's parameters (`size`, `resolution`, `quality`); the prompt counts as one token a character at most.
 * @returns `{ currency, low, high }`, or undefined when the catalog gives no price to go by. `perChar`, without a prompt
 *   and with a model billed per token: what each character of one adds to `high`.
 */
export function quoteImage(price, model, args = {}, time = Date.now()) {
  if (!price) return undefined;
  const times = peakRate(price, time);
  const give = (low, high) => ({ currency: price.currency, low: low * times, high: high * times });
  if (price.perCall > 0) {
    const { low, high } = price.tiers?.length ? spread(tiersFor(price.tiers, pixelsOf(args.size ?? args.resolution), args.quality)) : { low: price.perCall, high: price.perCall };
    return give(low, high);
  }
  // Without a price of the picture itself there is nothing to go by.
  if (!price.imageOutput || !(price.output > 0)) return undefined;
  const kind = isGpt(model) ? IMAGE_TOKENS.gpt : isGemini(model) ? IMAGE_TOKENS.gemini : /^minimax/i.test(model) ? IMAGE_TOKENS.minimax : IMAGE_TOKENS.other;
  const [least, most] = kind[args.quality ?? args.resolution ?? args.size ?? (isGemini(model) ? '1K' : 'any')] ?? kind.any;
  const [leastIn, mostIn] = kind.input ?? [0, 0];
  const range = give((least * price.output + leastIn * price.input) / 1e6, (most * price.output + (mostIn + String(args.prompt ?? '').length) * price.input) / 1e6);
  return args.prompt === undefined ? { ...range, perChar: (price.input * times) / 1e6 } : range;
}

/** The token counts an answer reports, whichever protocol it came in, or undefined. */
export function imageUsage(answer) {
  const count = (value) => (Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
  const gemini = answer?.usageMetadata;
  if (gemini && typeof gemini === 'object') {
    const usage = { inputTokens: count(gemini.promptTokenCount), imageTokens: count(gemini.candidatesTokenCount), textTokens: count(gemini.thoughtsTokenCount) };
    return usage.imageTokens ? usage : undefined;
  }
  const usage = answer?.usage;
  if (!usage || typeof usage !== 'object' || !count(usage.output_tokens)) return undefined;
  return { inputTokens: count(usage.input_tokens), imageTokens: count(usage.output_tokens), textTokens: 0 };
}

/**
 * What the pictures of one answer cost at the catalog's price: from the tokens
 * it reports, or from the size of each picture that came.
 * @returns `{ currency, low, high }`, `low` and `high` apart only where the catalog's prices cannot be told apart by the picture; undefined without a price.
 */
export function costOfImages(price, model, { images, usage, args = {}, time }) {
  if (!price || !images.length) return undefined;
  const times = peakRate(price, time);
  if (price.perCall > 0) {
    let low = 0;
    let high = 0;
    for (const { width, height } of images) {
      const one = price.tiers?.length ? spread(tiersFor(price.tiers, width && height && !args.resolution ? { width, height } : pixelsOf(args.size ?? args.resolution), args.quality)) : { low: price.perCall, high: price.perCall };
      low += one.low * times;
      high += one.high * times;
    }
    return { currency: price.currency, low, high };
  }
  if (!price.imageOutput || !(price.output > 0)) return undefined;
  if (!usage) return undefined;
  const cost = ((usage.inputTokens * price.input + usage.imageTokens * price.output + usage.textTokens * (price.textOutput ?? price.output)) / 1e6) * times;
  return { currency: price.currency, low: cost, high: cost };
}
