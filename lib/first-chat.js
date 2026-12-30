/**
 * The model a first conversation starts with, for someone who has a key and has never chosen a model.
 *
 * DSH starts out pointing at DeepSeek's own API. Without a key for that, a new conversation has no model that works, and
 * its first message fails. So where nobody ever chose a default model and nothing else works here, one of the recommended
 * models (data/recommendations.json) becomes the default: once per profile at most, only when a page asks for it (a key
 * was saved there, or DSH's chat page was opened), and only when all of that is certain (index.js `setFirst`).
 *
 * Which one is a cautious rule, kept in `data/first-chat.json`: the gateway sets money aside for the whole output cap
 * before a call runs, so a small balance refuses a model whose cap is dear, however short the answer would be.
 *   { "maxCost": what a first question may set aside, "currency": "USD", "inputTokens": a usual first question with DSH's own instructions }
 */
import fs, { readFileSync } from 'node:fs';
import path from 'node:path';
import { ratesFor } from './pricing.js';
import { refusal } from './recommend.js';

/** DSH's entry that keeps the default model, and what it names before anyone chose. A DSH that ships another is left as it is. */
export const DEFAULT_MODEL_NS = 'agent-default-model';
const UNCHOSEN = { provider: 'deepseek-official', model: 'deepseek-flash' };
const same = (a, b) => a?.provider === b?.provider && a?.model === b?.model;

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
 * the one it sets aside least for. A model withdrawn, hidden, not this key's or not in the picker is passed over, and so
 * is one that takes no text or whose context cannot hold a first question and its answer.
 * @param options.list - the recommendations (lib/recommend.js `loadRecommendations`). Its age does not matter here: every model is checked live.
 * @param options.models - the chat models offered here, resolved (`id`, `name`, `maxTokens`, `contextWindow`, `input`).
 * @param options.served - the ids of the chat models the gateway listed for this key.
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
      if (!model || !shown(id) || !model.input?.includes('text') || model.contextWindow < rule.inputTokens + model.maxTokens) continue;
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
 * Whether a provider can answer here: `yes` when it has a key or lists a model; `no` when DSH names it but nobody turned
 * it on, or it can be set up here and was not; `unsure` when it cannot be asked just now, or is there and lists nothing
 * (it may still be starting).
 */
async function works({ id, settings, credentials, llm, ref }) {
  const entry = llm.listConfigurableProviders?.().find((one) => one.provider === id);
  const rows = entry ? settings.describe({ redactSecrets: true }) : [];
  let profile = rows.find((row) => row.ns === entry?.settingsNs)?.value;
  for (const key of entry?.settingsPath ?? []) profile = profile?.[key];
  const name = profile?.apiKeyEnv;
  if (typeof name === 'string' && name && (await credentials?.describe?.(ref(name)))?.configured) return 'yes';
  // DSH also names providers nobody turned on: those have no adapter.
  try { return (await llm.listModels(id)).length > 0 ? 'yes' : entry ? 'no' : 'unsure'; } catch (error) { return error?.code === 'NO_ADAPTER' ? 'no' : 'unsure'; }
}

/**
 * The default model as it stands.
 * @param host - DSH's services: `settings`, `credentials`, `llm`, `ref(name)` (a credential reference), and `own`, this plugin's routes.
 * @returns `{ selection, chosen, revision }`: `chosen` when it is anything but what DSH ships with, whoever set it. Undefined where it cannot be told.
 */
export function defaultNow({ settings }) {
  const row = settings?.describe?.({ redactSecrets: true })?.find((one) => one.ns === DEFAULT_MODEL_NS);
  if (!row || typeof row.value?.provider !== 'string') return undefined;
  const chosen = !row.user || Object.keys(row.user).length > 0 || !same(row.base, UNCHOSEN) || !same(row.value, UNCHOSEN);
  return { selection: { provider: row.value.provider, model: row.value.model }, chosen, revision: row.revision };
}

/** Whether another plugin's default model can be used here now: its provider lists that very model. One that cannot be asked does not count. */
export async function defaultListed({ llm }, { selection }) {
  try { return (await llm.listModels(selection.provider)).some((model) => model?.id === selection.model); } catch { return false; }
}

/** Whether any provider but this plugin's can answer here: `yes`, `no`, or `unsure` ({@link works}). */
export async function othersWork(host) {
  const ids = new Set([...host.llm.listProviders().map((one) => one.id), ...(host.llm.listConfigurableProviders?.() ?? []).map((one) => one.provider)]);
  let unsure = false;
  for (const id of ids) {
    if (host.own.includes(id)) continue;
    const answer = await works({ ...host, id });
    if (answer === 'yes') return answer;
    unsure ||= answer === 'unsure';
  }
  return unsure ? 'unsure' : 'no';
}

/** Makes `model` the default for new conversations: DSH refuses the write when the default changed since `now` was read. */
export async function setDefault({ settings }, now, { provider, model }) {
  await settings.mutate(DEFAULT_MODEL_NS, [{ op: 'set', path: ['provider'], value: provider }, { op: 'set', path: ['model'], value: model }], now.revision);
}

/**
 * The note that a profile's default model was set, by this plugin or by someone: it is not set here again, whatever becomes
 * of it. A file in the plugin's own data; its being there is what counts, so one that cannot be read counts too.
 */
export class FirstNote {
  constructor(file) { this.file = file; }

  get made() { try { fs.lstatSync(this.file); return true; } catch (error) { return error?.code !== 'ENOENT'; } }

  /** @returns whether this call made it: of several asking at once, in other processes too, one does. False as well where it cannot be written. */
  make(by) {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, `${JSON.stringify({ by })}\n`, { flag: 'wx', mode: 0o600 });
      return true;
    } catch { return false; }
  }

  /** Taken back: nothing was set after all. */
  drop() { try { fs.rmSync(this.file, { force: true }); } catch { /* it stays: nothing is set again then */ } }
}
