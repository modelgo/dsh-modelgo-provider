/**
 * The model a first conversation starts with, for someone who has a key and has never chosen a model.
 *
 * DSH starts out pointing at DeepSeek's own API. Without a key for that, a new conversation has no model that works, and
 * its first message fails. So where nobody chose a default model and nothing else works here, one of the recommended
 * models (data/recommendations.json) becomes the default. A choice someone made is never touched.
 *
 * Which one is a cautious rule, kept in `data/first-chat.json`: the gateway sets money aside for the whole output cap
 * before a call runs, so a small balance refuses a model whose cap is dear, however short the answer would be.
 *   { "maxCost": what a first question may set aside, "currency": "USD", "inputTokens": a usual first question with DSH's own instructions }
 */
import { readFileSync } from 'node:fs';
import { ratesFor } from './pricing.js';
import { refusal } from './recommend.js';

/** DSH's entry that keeps the default model, and the provider it names before anyone chose. */
export const DEFAULT_MODEL_NS = 'agent-default-model';
const UNCHOSEN = 'deepseek-official';

const isMore = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0;
/** The shipped rule, or undefined when it cannot be read or is wrong anywhere. */
export function loadFirstChatRule(file) {
  try {
    const rule = JSON.parse(readFileSync(file, 'utf8'));
    return isMore(rule?.maxCost) && isMore(rule.inputTokens) && typeof rule.currency === 'string' ? rule : undefined;
  } catch { return undefined; }
}

/**
 * What a first question sets aside with a model at a price: the whole output cap and a usual input, at the dearest hour.
 * On the high side on purpose: it only chooses a model, and never stops a call.
 */
export function setAside({ price, maxTokens, inputTokens }) {
  const at = (rates) => (inputTokens * (rates.input + (rates.cacheWrite ?? rates.input)) + maxTokens * rates.output) / 1_000_000;
  const plain = at(ratesFor(price, { prompt: inputTokens }));
  return Math.max(plain, ...(price.peaks ?? []).map((peak) => (peak.rate === undefined ? at(peak) : plain * peak.rate)));
}

/**
 * The recommended model to start with: the best scored one a first question sets aside at most `rule.maxCost` for, else
 * the one it sets aside least for. A model withdrawn, hidden, not this key's or not in the picker is passed over.
 * @param options.list - the recommendations (lib/recommend.js `loadRecommendations`). Its age does not matter here: every model is checked live.
 * @param options.models - the chat models offered here, resolved (`id`, `name`, `maxTokens`).
 * @param options.served - the ids the gateway listed for this key.
 * @param options.table - the price table; without one, the prices of the day the list was checked count.
 * @param options.shown - whether a model is in the picker.
 * @returns `{ id, name }`, or undefined when no recommended model can be used.
 */
export function firstModel({ rule, list, models, served, table, shown = () => true }) {
  if (!rule || !list || !served || rule.currency !== list.currency) return undefined;
  const byId = new Map(models.map((model) => [model.id, model]));
  const found = new Map();
  for (const { models: rows } of list.scenes) {
    for (const { id, basis } of rows) {
      const model = byId.get(id);
      if (!model || !shown(id)) continue;
      if (table?.fresh ? refusal({ list, id, model, served, table }) !== undefined : !served.includes(id)) continue;
      const cost = setAside({ price: table?.fresh ? table.prices[id] : list.prices[id], maxTokens: model.maxTokens, inputTokens: rule.inputTokens });
      if (Number.isFinite(cost)) found.set(id, { id, name: model.name ?? id, cost, score: Math.max(basis.score, found.get(id)?.score ?? 0) });
    }
  }
  const all = [...found.values()];
  const within = all.filter(({ cost }) => cost <= rule.maxCost);
  const [best] = within.length ? within.sort((a, b) => b.score - a.score || a.cost - b.cost) : all.sort((a, b) => a.cost - b.cost || b.score - a.score);
  return best && { id: best.id, name: best.name };
}

/**
 * Whether a provider can answer here, as DSH's own picker decides it: it has a key, or it lists models without one.
 * One that cannot be asked counts as able: nobody's provider is taken for absent because it is down.
 */
async function works({ id, settings, credentials, llm, ref }) {
  const entry = llm.listConfigurableProviders?.().find((one) => one.provider === id);
  const rows = entry ? settings.describe({ redactSecrets: true }) : [];
  let profile = rows.find((row) => row.ns === entry?.settingsNs)?.value;
  for (const key of entry?.settingsPath ?? []) profile = profile?.[key];
  const name = profile?.apiKeyEnv;
  if (typeof name === 'string' && name && (await credentials?.describe?.(ref(name)))?.configured) return true;
  // DSH also names providers nobody turned on: those have no adapter.
  try { return (await llm.listModels(id)).length > 0; } catch (error) { return error?.code !== 'NO_ADAPTER'; }
}

/**
 * The default model as it stands.
 * @param host - DSH's services: `settings`, `credentials`, `llm`, `ref(name)` (a credential reference), and `own`, this plugin's routes.
 * @returns `{ selection, chosen, revision }`: `chosen` when someone set it, or a composition other than DSH's own did. Undefined where it cannot be told.
 */
export function defaultNow({ settings }) {
  const row = settings?.describe?.({ redactSecrets: true })?.find((one) => one.ns === DEFAULT_MODEL_NS);
  if (!row || typeof row.value?.provider !== 'string') return undefined;
  const chosen = !row.user || Object.keys(row.user).length > 0 || row.base?.provider !== UNCHOSEN;
  return { selection: { provider: row.value.provider, model: row.value.model }, chosen, revision: row.revision };
}

/** Whether the default's own provider can answer here. */
export const defaultWorks = (host, { selection }) => works({ ...host, id: selection.provider });

/** Whether any provider but this plugin's can answer here. */
export async function othersWork(host) {
  const ids = new Set([...host.llm.listProviders().map((one) => one.id), ...(host.llm.listConfigurableProviders?.() ?? []).map((one) => one.provider)]);
  for (const id of ids) if (!host.own.includes(id) && await works({ ...host, id })) return true;
  return false;
}

/**
 * Makes `model` the default for new conversations, only while nobody chose one: DSH refuses the write when the default
 * changed since `now` was read.
 */
export async function setDefault({ settings }, now, { provider, model }) {
  if (now.chosen || settings.writable === false) return false;
  await settings.mutate(DEFAULT_MODEL_NS, [{ op: 'set', path: ['provider'], value: provider }, { op: 'set', path: ['model'], value: model }], now.revision);
  return true;
}
