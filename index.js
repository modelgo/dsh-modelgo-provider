/**
 * ModelGo provider for DeepSeek Harness.
 *
 * Registers the `modelgo` provider route (api.modelgo.ai), shown as the ModelGo
 * group in the model picker. Models come from the site's `/v1/models`, filtered
 * to what the key may use.
 *
 * Keys are credential references resolved per request through the DSH
 * credential service; this plugin never stores or logs a key value.
 *
 * Three optional parts sit beside the route, each mounted only while the DSH
 * service it needs is present, so a host without one loses that part alone:
 * the settings page's calls (`connection`), the choice of models shown in the
 * picker, and an image tool the user can switch on (`tools`).
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import z from '@deepseek-ai/schemastery';
import {
  LlmError, RetryPolicySchema, attributionHeaders, createUserMessage, resolveImageAttachmentAccess, resolveRetryPolicy,
} from '@deepseek-ai/dsh-llm';
import { credentialRef } from '@deepseek-ai/dsh-credentials';
import { ModelGoAdapter } from './lib/adapter.js';
import { AnswerRuns, DEFAULT_CAP, LONGEST_PROMPT, PURPOSE as COMPARE, preselect, quoteOf } from './lib/answer-compare.js';
import { continueWith } from './lib/answer-session.js';
import { Announcements, announcementsUrlFor, visibleAnnouncements } from './lib/announcements.js';
import { badgesFor, badgesSupported } from './lib/badges.js';
import { assertUsableApiKey } from './lib/api-key.js';
import { clientHeaders } from './lib/client-id.js';
import { Catalog, DEFAULT_TTL_MS, isChatModel } from './lib/catalog.js';
import { IMAGE_TOOL, explainImageError, imageTool } from './lib/image-tool.js';
import { GEMINI_IMAGE, generateImages, imageProtocol, imageRequest, mayBeImageModel, saveImages } from './lib/images.js';
import { providerAddresses, providerKinds } from './lib/insight-provider.js';
import { InsightStore, LISTS_MS } from './lib/insight-store.js';
import { PriceHistory } from './lib/insight-price.js';
import { TEAM_CHARS, TEAM_MAX, TEAM_MS, sessionInsight, summarizeInsight, teamMember, topOf } from './lib/insight-summary.js';
import { KeyInfo } from './lib/key-info.js';
import { Refusals } from './lib/refusal.js';
import { SeenModels } from './lib/new-models.js';
import { createPanel, panelRoutes } from './lib/panel.js';
import { isDefaultPicker, isShown, normalizePicker, presentModels } from './lib/picker.js';
import { pickerLogoStyle } from './lib/picker-logos.js';
import { loadOfficial, officialAtCall, officialOnly, officialsOf } from './lib/official.js';
import { PRICES_TTL_MS, Pricing, catalogUrlFor, estimateCall, priceRow, ratesFor } from './lib/pricing.js';
import { APIS, LEVELS, resolveModel } from './lib/profiles.js';
import { loadRecommendations } from './lib/recommend.js';
import { SITES, resolveSites, consoleLink } from './lib/sites.js';
import { SESSION_CALLS, UsageLog, callOf, summarize, usageRow } from './lib/usage.js';
import { Activity, DEFAULT_AUTO, PACKAGE, QUIET_MS, UpdateStore, Updater, commandFor, profileKeyOf, profileOf } from './lib/updates.js';
import { redact, siteRoot } from './lib/util.js';
import { startBar } from './lib/voice-bar.js';
import { IDLE_SECONDS, Voice } from './lib/voice.js';
import { VoiceGate, isVoiceTask } from './lib/voice-gate.js';
import { noteFor } from './lib/voice-words.js';

/** The account's home directory, whatever HOME says here: a new terminal starts from this one. */
const userHome = () => { try { return os.userInfo().homedir; } catch { return undefined; } };

/** Read in turn for the update hint on a host without a version list; the second answers where the first is slow to reach. */
const REGISTRIES = ['https://registry.npmjs.org', 'https://registry.npmmirror.com'];
/** A model the marketplace does not show stays in the picker while it was called within this time. */
const RECENT_USE_MS = 30 * 24 * 60 * 60 * 1000;
/** A finished call's record waits this long at most for the first price read, retries included. */
const PRICE_WAIT_MS = 15 * 1000;
/** The longest a comparison waits for prices that are due to be read again. */
const FRESH_WAIT_MS = 5000;
/** How often the price catalog is looked at for the Insight page's price history; it is read again only once it is due (lib/pricing.js PRICES_TTL_MS). */
const PRICE_LOOK_MS = 60 * 60 * 1000;
const OFFICIAL_PRICES = new URL('./data/official-prices.json', import.meta.url);
const RECOMMENDATIONS = new URL('./data/recommendations.json', import.meta.url);

/** The currency most of a table's prices are in: the site's (undefined for an empty table). */
function siteCurrencyOf(prices) {
  const votes = new Map();
  for (const price of Object.values(prices ?? {})) {
    const currency = typeof price?.currency === 'string' ? price.currency : 'USD';
    votes.set(currency, (votes.get(currency) ?? 0) + 1);
  }
  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0];
}
const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

/** `X-ModelGo-Client` for one site: set on requests to a ModelGo gateway only (see lib/client-id.js). */
const clientHeadersFor = (site) => clientHeaders(site, manifest.version, attributionHeaders()['user-agent']);

export const name = 'modelgo';
export const inject = ['llm'];

const Model = z.object({
  id: z.string().required().description('Model id as the site lists it.'),
  name: z.string().description('Display name in the model picker.'),
  contextWindow: z.number().step(1).min(1).description('Context window in tokens; overrides what the site publishes.'),
  maxTokens: z.number().step(1).min(1).description('Maximum output tokens, sent as the per-request cap.'),
  input: z.array(z.union(['text', 'image'])).default(undefined).description('Input types the model accepts.'),
  reasoningLevels: z.array(z.union([...LEVELS])).default(undefined).description('Reasoning levels to offer. Only list levels the model accepts; off is offered only where it is known how to turn thinking off.'),
  api: z.union([...APIS]).description('Force the wire protocol for this model.'),
});

// Presentation only, written by the plugin's settings page. The defaults show every model.
const Picker = z.object({
  showNew: z.boolean().default(true).description('Show a model the site adds later. When off, only the models in `shown` appear.'),
  hidden: z.array(z.string()).default([]).description('Model ids left out of the picker while `showNew` is on.'),
  shown: z.array(z.string()).default([]).description('Model ids in the picker while `showNew` is off.'),
  names: z.dict(z.string()).description('Display names by model id.'),
  turnedOn: z.array(z.string()).default(undefined).description('Model ids turned on by hand. They stay on when the site\'s model marketplace does not show them; any other such model is off unless in use here.'),
});

// A factory, not a shared instance: each site carries its own description and key reference.
const siteSchema = (site) => z.object({
  enabled: z.boolean().default(true).description('Show this site in the model picker.'),
  displayName: z.string().description('Group heading in the model picker.'),
  baseURL: z.string().description('Site address, with or without /v1.'),
  // Defaulted here, not only in code, so Settings → Models can show whether this site's key is set.
  apiKeyEnv: z.string().role('credential-ref').default(site.apiKeyEnv).description('Credential reference holding this site\'s key.'),
  headers: z.dict(z.string()).description('Extra HTTP headers for this site only.'),
  models: z.array(Model).default([]).description('Empty serves every chat model the site lists for your key. A non-empty list serves exactly these.'),
  picker: Picker.description('Which of the served models the model picker shows. Does not affect conversations already using a model.'),
});

export const Config = z.object({
  sites: z.object(Object.fromEntries(SITES.map((site) => [site.id, siteSchema(site).description(`${site.displayName} — ${site.baseURL}`)])))
    .description('The ModelGo site.'),
  imageTool: z.object({
    enabled: z.boolean().default(false).description('Offer the model a tool that generates images. Each call is charged at ModelGo prices.'),
    model: z.string().description('Image model id. The tool is offered only once one is set.'),
  }).description('Image generation from a conversation.'),
  pricing: z.object({
    enabled: z.boolean().default(true).description('Read ModelGo\'s published prices from the site\'s public catalog (no key is sent) to estimate what each call costs. Estimated at ModelGo\'s published prices, not your actual bill. Your ModelGo bill is what counts.'),
    catalogURL: z.string().description('Catalog address; empty picks the one that matches the site address.'),
  }).description('Cost estimates at ModelGo\'s published prices.'),
  peakHint: z.object({
    enabled: z.boolean().default(true).description('Above the message box, say when the conversation\'s model is in its peak hours: how many times the base price, when they end, and which of your shown models cost less now. Needs cost estimates on.'),
  }).description('Peak-hour hint.'),
  newModelNotice: z.object({
    enabled: z.boolean().default(true).description('Beside the plugin\'s sidebar entry, count the models ModelGo has launched since you last opened the Models tab. The "New" tags and filter stay either way. Read from the site\'s public catalog; needs cost estimates on.'),
  }).description('New-model count in the sidebar.'),
  // `loose`: a value that is not true or false counts as the default, instead of keeping the whole plugin from loading.
  pickerMarks: z.object({
    enabled: z.boolean().default(true).loose().description('In the chat model picker and on the model button: a logo before each ModelGo model, and the "New" and discount labels beside it. Off, both look as DSH draws them; the Models tab keeps its own.'),
  }).default({}).loose().description('Logos and labels in the model picker.'),
  insight: z.object({
    enabled: z.boolean().default(true).description('The Insight tab: read this computer\'s session logs, once you open the tab, to show where tokens and time go across every provider. Read and worked out on this computer only; counts and names are kept, never message text. From then on the public price catalog is read again from time to time, to compare with. Off, nothing is read and what was kept is deleted.'),
  }).description('Insight across all sessions.'),
  autoUpdate: z.object({
    enabled: z.boolean().default(DEFAULT_AUTO).description(`Install a new version of this plugin by itself, through DSH's plugin manager, once nothing is running: no ModelGo call for ${QUIET_MS / 60_000} minutes and no session busy. Off, the plugin page only offers the update.`),
  }).description('Plugin updates.'),
  answerCompare: z.object({
    enabled: z.boolean().default(false).description('A tab where one question is answered by two or three models side by side, as text only. Started only by your click; each model is charged by use. The last 20 comparisons are kept on this computer.'),
  }).description('Answer comparison.'),
  voice: z.object({
    enabled: z.boolean().default(false).description('Voice calls in the DSH window: talk, interrupt, and hand tasks to the conversation\'s main model. While a call is open your voice goes to ModelGo\'s realtime voice model, charged by use.'),
    quick: z.boolean().default(true).description('During a call, open applications and websites, search the web and change the volume at once when you ask for it, without the main model and without a click. Only on a Mac, with DSH and its window on the same computer.'),
    bar: z.boolean().default(true).description('During a call, while another application is in front, show a small floating bar with what the call is doing and a stop button. Only on a Mac, with DSH and its window on the same computer.'),
    idleSeconds: z.number().step(1).min(IDLE_SECONDS.min).max(IDLE_SECONDS.max).default(IDLE_SECONDS.default).description('Silence after which the microphone and the connection are turned off, in seconds.'),
  }).description('Voice calls.'),
  catalogTtlMs: z.number().min(10_000).default(DEFAULT_TTL_MS).description('How long a fetched model list is reused before the site is asked again.'),
  streamIdleTimeoutMs: z.number().min(1000).max(2147483647).default(300_000).description('Abort a model stream that stays silent this long.'),
  retryPolicy: RetryPolicySchema,
}).volatile();

export function apply(ctx, config) {
  const settingsNs = ctx.fiber.entry?.options.id ?? name;
  const current = () => (typeof config?.get === 'function' ? config.get() : config) ?? {};
  // One log line per distinct failure per site, not one per picker refresh.
  const lastError = new Map();
  const reportError = (scope, error) => {
    const line = `${error?.code ?? 'ERROR'}: ${redact(error?.message ?? error)}`;
    if (lastError.get(scope) === line) return;
    lastError.set(scope, line);
    ctx.logger.warn(`modelgo: ${scope}: ${line}`);
  };

  let sitesMemo;
  const sites = () => {
    const raw = current();
    if (sitesMemo?.raw !== raw) sitesMemo = { raw, value: resolveSites(raw) };
    return sitesMemo.value;
  };
  const siteFor = (provider) => {
    const site = sites().find((s) => s.id === provider);
    if (!site) throw new LlmError(`modelgo: no site owns the provider route "${provider}"`, 'UNKNOWN_PROVIDER');
    return site;
  };

  const pickerFor = (siteId) => normalizePicker(current().sites?.[siteId]?.picker);
  // Whether the choice was stored by 0.10.0 or before, which kept no `turnedOn`. The configuration as written is
  // asked too: a model turned off and on again there left a choice that reads like the defaults.
  const storedEarlier = (siteId) => {
    const picker = pickerFor(siteId);
    if (picker.turnedOn) return false;
    const written = ctx.fiber.entry?.options?.config?.sites?.[siteId]?.picker;
    return !isDefaultPicker(picker) || (Boolean(written) && typeof written === 'object' && Object.keys(written).length > 0);
  };

  const readKey = async (site) => {
    const stored = (await ctx.get('credentials')?.resolve(credentialRef(site.apiKeyEnv)))?.value;
    // Headless and bare compositions may mount no credential service; the launching environment still answers.
    return { value: stored ?? process.env[site.apiKeyEnv], source: stored ? 'dsh' : 'environment' };
  };
  const keyFor = async (site) => {
    const ref = credentialRef(site.apiKeyEnv);
    const { value } = await readKey(site);
    if (!value) {
      throw new LlmError(
        `modelgo: no key set. Open Settings → Models, find ModelGo and paste a key (create one at ${consoleLink(site, 'settingsKey', 'en')}).`,
        'MISSING_CREDENTIAL',
      );
    }
    return assertUsableApiKey(value, 'modelgo', ref);
  };

  // The same home the launcher uses; plugin-owned data lives beside the profiles.
  const dshHome = process.env.DSH_HOME && path.isAbsolute(process.env.DSH_HOME) ? process.env.DSH_HOME : path.join(os.homedir(), '.dsh');
  const dataDir = path.join(dshHome, 'plugin-data', 'dsh-modelgo-provider');
  const imagesDir = path.join(dataDir, 'images');
  const catalog = new Catalog({
    cacheDir: dataDir,
    ttlMs: current().catalogTtlMs ?? DEFAULT_TTL_MS,
    headers: (site) => ({ ...attributionHeaders(), ...clientHeadersFor(site) }),
    onChange: (siteId) => { try { ctx.emit('llm/models-updated', siteId); } catch (error) { ctx.logger.warn(error); } },
    onError: (siteId, error) => reportError(siteId, error),
  });

  // What the key in use may still spend, asked with that key; in memory only, one key at a time (lib/key-info.js).
  // Which failures of this plugin's own calls were ModelGo refusing for want of money: the page asks (lib/refusal.js).
  const refusals = new Refusals();
  const keyInfo = new KeyInfo({ request: (site, apiKey) => catalog.request(site, apiKey) });

  // Public reads (the price catalog, the website's offers) go without the key and say
  // nothing about who uses the plugin: DSH's User-Agent without its `dsh-profile/<name>`
  // part, a name the user may have chosen. Calls with the key keep DSH's headers as they are.
  const publicHeaders = () => Object.fromEntries(Object.entries(attributionHeaders() ?? {}).map(([name, value]) => [
    name, name.toLowerCase() === 'user-agent' ? String(value).replace(/\s*dsh-profile\/\S*$/, '') : value,
  ]));
  // The price catalog is public and read without the key: no client header, as it
  // is not a gateway call and says nothing about who uses the plugin.
  const pricing = new Pricing({
    cacheDir: dataDir,
    headers: () => publicHeaders(),
    onError: (siteId, error) => reportError(`${siteId} prices`, error),
    onUpdate: (siteId) => {
      keepPrices(siteId);
      return onPrices(siteId).catch((error) => ctx.logger.warn(error));
    },
    // DSH keeps the picker's list until told to list again: a discount must not outlive the price it came from.
    // The catalog is asked first; whatever comes of it, the labels are then compared with those the picker has.
    onExpire: async (siteId, url) => {
      try {
        const site = sites().find((s) => s.id === siteId);
        if (!site || pricesUrl(site) !== url) return;
        pricing.peek(siteId, url);
        await pricing.rest(siteId, url, lifetime.signal);
        await onPrices(siteId);
      } catch (error) { if (!lifetime.signal.aborted) ctx.logger.warn(error); }
    },
  });
  /** The price table for a site as held now (never waits), or undefined when estimates are off or not read yet. */
  const pricingConfig = () => ({ enabled: current().pricing?.enabled !== false, catalogURL: current().pricing?.catalogURL || undefined });
  const pricesUrl = (site) => (pricingConfig().enabled ? catalogUrlFor(site.baseURL, pricingConfig().catalogURL) : undefined);
  // Prices are an extra: whatever goes wrong reading them is "no prices", never a failed model list, chat or record.
  const pricesFor = (site) => {
    const url = pricesUrl(site);
    if (!url) return undefined;
    try {
      const table = pricing.peek(site.id, url);
      return table && typeof table.prices === 'object' && table.prices ? table : undefined;
    } catch (error) {
      ctx.logger.warn(`modelgo: prices not used: ${error?.message ?? error}`);
      return undefined;
    }
  };
  /** The models a host object (an agent, or the default-model service's answer) names as in use, for one site. */
  const selected = (selection, siteId) => (selection?.provider === siteId && typeof selection.model === 'string' ? [selection.model] : []);
  /** Models DSH points at now: the default for new conversations, and each open conversation's. Closed ones are not known here. */
  const selectedNow = (siteId) => {
    const found = [];
    try { found.push(...selected(ctx.get('agentDefaultModel')?.currentSelection?.(), siteId)); } catch { /* no default to ask for */ }
    let agents = [];
    try { agents = ctx.get('agents')?.list?.() ?? []; } catch { /* none to ask */ }
    for (const agent of agents) {
      // DSH 0.2.1 has no `agent.model`; the model the agent was started with is what it can say.
      try { found.push(...selected(agent.model?.current?.() ?? agent.options, siteId)); } catch { /* one that cannot say */ }
    }
    return found;
  };
  /**
   * What decides whether a model the marketplace does not show is off by default (lib/picker.js). Nothing is fetched:
   * the list last read is used, with prices turned off too, and with none ever read no model is unlisted.
   */
  const standing = async (site) => {
    let ids;
    try { ids = pricing.unlisted(site.id, catalogUrlFor(site.baseURL, pricingConfig().catalogURL)); } catch (error) { ctx.logger.warn(`modelgo: ${error?.message ?? error}`); }
    const unlisted = new Set(ids);
    const kept = new Set();
    if (unlisted.size) {
      const rows = await usageLog.rows();
      // Calls are recorded only while prices are on: with them off the 30 days end at the last record, so nothing goes just because recording stopped.
      const until = pricingConfig().enabled ? Date.now() : rows.at(-1)?.t ?? 0;
      const inUse = new Set([
        ...site.models.map((model) => model.id),
        ...selectedNow(site.id),
        ...rows.filter((row) => row.t >= until - RECENT_USE_MS).map((row) => row.m),
      ]);
      // Records that cannot be read say nothing about use: every one stays.
      for (const id of unlisted) if (usageLog.unread || inUse.has(id)) kept.add(id);
    }
    return { known: ids !== undefined, unlisted, kept, earlier: storedEarlier(site.id) };
  };
  // The checked models' prices over time, so a call made elsewhere can be compared at the prices of its own time (lib/insight-price.js).
  const insightOn = () => current().insight?.enabled !== false;
  const priceHistory = new PriceHistory({ file: path.join(dataDir, 'insight-prices.json'), onError: (error) => ctx.logger.warn(`modelgo: price history: ${error?.code ?? 'FAILED'}`) });
  const keepPrices = (siteId) => {
    const site = sites().find((s) => s.id === siteId);
    if (!site || !insightOn()) return;
    try { priceHistory.note(pricesFor(site), officialPrices()); } catch (error) { ctx.logger.warn(`modelgo: price history: ${error?.message ?? error}`); }
  };
  // Every session on this computer, whatever its provider: read from DSH's own logs once the Insight tab asks (lib/insight-store.js).
  const ownRoutes = () => sites().map((site) => site.id);
  /** Whose calls a provider's are, by its name and the address it is configured with now (lib/insight-provider.js). */
  const kindsNow = () => providerKinds({ own: ownRoutes(), gateways: sites().map((site) => site.baseURL), addresses: providerAddresses(ctx.llm, ctx.get('settings')) });
  const insight = new InsightStore({
    dir: path.join(dataDir, 'insight'),
    on: insightOn,
    persistence: () => { try { return ctx.get('sessionPersistence'); } catch { return undefined; } },
    readings: () => priceHistory.load(),
    own: ownRoutes(),
    onError: (error) => reportError('insight', error),
  });
  // Prices are looked at from time to time only once the tab has been opened: someone who never does has no request more than without it.
  // Until then the history gets what is read anyway (`keepPrices`).
  let priceTimer;
  const stopPrices = () => { clearInterval(priceTimer); priceTimer = undefined; };
  const watchPrices = () => {
    if (priceTimer) return;
    // Turned off from another window or in the configuration since: no more.
    priceTimer = setInterval(() => { if (insightOn() && insight.opened()) lookAtPrices(); else stopPrices(); }, PRICE_LOOK_MS);
    priceTimer.unref?.();
  };
  const lookAtPrices = () => { for (const site of sites()) pricesFor(site); };
  /** The user is looking at Insight: read the logs, and see to the prices. */
  const openInsight = async (options) => {
    await insight.refresh(options);
    if (priceTimer || !insightOn() || !insight.opened()) return;
    watchPrices();
    lookAtPrices();
  };
  /** Turned off: everything it kept goes, the prices too. */
  const insightOff = async () => {
    stopPrices();
    const cleared = insight.clear({ off: true });
    try { priceHistory.clear(); } finally { await cleared; }
  };
  // Switched off in the configuration while DSH runs: what was kept goes, as when the page's button does it, and a reading under way stops.
  // Off from the start deletes nothing: the files are shared by every profile, and another one may have Insight on.
  let insightWas = insightOn();
  const obeyInsight = async () => {
    const was = insightWas;
    insightWas = insightOn();
    if (was && !insightWas) await insightOff().catch((error) => ctx.logger.warn(`modelgo: insight: ${error?.code ?? 'FAILED'}`));
  };
  ctx.effect(() => {
    if (insightOn() && insight.opened()) watchPrices();
    return () => { stopPrices(); insight.close(); };
  });

  /** One model's price in a table, or none when the table cannot give it. */
  const priceIn = (table, model) => {
    try { return table?.prices[model]; } catch { return undefined; }
  };

  // The website's offers and launches, for the banner on the plugin page: public,
  // read without the key, only when the page asks, kept on disk (lib/announcements.js).
  const announcements = new Announcements({
    cacheDir: dataDir,
    headers: () => publicHeaders(),
    onError: (siteId, error) => reportError(`${siteId} announcements`, error),
  });
  // Unloaded: reads in flight stop rather than finish for nobody (the banner's, and those the page's calls wait on).
  const lifetime = new AbortController();
  ctx.effect(() => () => { lifetime.abort(new Error('unloaded')); announcements.close(); catalog.close(); pricing.close(); });

  // One line per finished ModelGo call, for the "ModelGo usage" page. Only while
  // cost estimates are on; nothing of the conversation is kept, only counts.
  const usageLog = new UsageLog({
    file: path.join(dataDir, 'usage-modelgo.jsonl'),
    onError: (error) => ctx.logger.warn(`modelgo: usage record: ${error?.message ?? error}`),
  });
  /**
   * The call's estimate, and what it would have cost at the official price, both decided now
   * (lib/official.js officialAtCall) and kept with the call. A price that cannot be used is no estimate.
   */
  const estimateFor = (site, model, usage, time) => {
    try {
      const table = pricesFor(site);
      const price = priceIn(table, model);
      if (!price) return {};
      const estimate = estimateCall(price, usage, time);
      if (!Number.isFinite(estimate.cost)) return {};
      const official = officialAtCall(price, officialOnly(officialsOf(table, officialPrices())(model, price)), usage, time);
      return { estimate, official };
    } catch (error) {
      ctx.logger.warn(`modelgo: call recorded without an estimate: ${error?.message ?? error}`);
      return {};
    }
  };
  /** Finished calls whose record waits for a price read. */
  const unpriced = new Set();
  /** Record them now, with the prices there are: the records are about to be read or cleared, or the plugin is unloaded. */
  const recordWaiting = () => {
    for (const waiting of [...unpriced]) { unpriced.delete(waiting); waiting.record(); }
  };
  // DSH exits as soon as what this returns is settled: the records are on disk by then.
  ctx.effect(() => () => { recordWaiting(); return usageLog.settled(); });
  const onUsage = ({ provider, model, sessionId, purpose, usage, time, timing, input }) => {
    // The comparison counts its own calls: also one that ended without its usage (lib/answer-compare.js).
    if (!pricingConfig().enabled || purpose === COMPARE) return;
    let site;
    try { site = siteFor(provider); } catch { return; }
    // How the input split by class: estimated token counts only (lib/breakdown.js). A count that fails leaves the row without it.
    let parts;
    try { parts = input?.(); } catch { parts = undefined; }
    const record = () => usageLog.record(usageRow({ time, sessionId, model, purpose, usage, timing, input: parts, ...estimateFor(site, model, usage, time) }));
    // The first calls of a new install end before the first price read does. The estimate is only ever made with the
    // record, so the record (never the call) waits for that read, for a while.
    const url = pricesUrl(site);
    if (!url || priceIn(pricesFor(site), model) || !pricing.reading(site.id, url)) {
      record();
      recheck(site.id, model);
      return;
    }
    const waiting = { record };
    unpriced.add(waiting);
    const done = () => { if (unpriced.delete(waiting)) { record(); recheck(site.id, model); } };
    const timer = setTimeout(done, PRICE_WAIT_MS);
    timer.unref?.();
    // The public list first; only a model it does not have waits for the hidden models' list too.
    pricing.get(site.id, url).catch(() => undefined)
      .then(() => (priceIn(pricesFor(site), model) ? undefined : pricing.rest(site.id, url)))
      .then(done, done).finally(() => clearTimeout(timer));
  };

  const listFor = async (site, apiKey, opts) => {
    try {
      const listed = await catalog.get(site, apiKey, opts);
      lastError.delete(site.id);
      return listed;
    } catch (error) {
      // The caller gave up; that is not a site failure.
      if (opts?.signal?.aborted) throw error;
      throw new LlmError(redact(`modelgo: cannot read the model list from ${site.baseURL}: ${error.message}`, apiKey), error.code === 'AUTH' ? 'AUTH' : 'TRANSPORT', { cause: error });
    }
  };

  /** The models one site serves for this key, resolved to pi-ai models. */
  const modelsFor = async (site, apiKey, { signal } = {}) => {
    const explicit = site.models;
    let listed;
    try { listed = await listFor(site, apiKey, { signal }); } catch (error) { if (!explicit.length || signal?.aborted) throw error; }
    const byId = new Map((listed?.entries ?? []).map((entry) => [entry.id, entry]));
    const wanted = explicit.length
      ? explicit.map((override) => ({ entry: byId.get(override.id) ?? { id: override.id }, override }))
      : [...byId.values()].filter(isChatModel).map((entry) => ({ entry, override: undefined }));
    const table = pricesFor(site);
    // A price that breaks the model's cost is dropped: the model is listed without it.
    const resolve = (entry, override) => {
      const price = priceIn(table, entry.id);
      if (price) { try { return resolveModel(site, entry, { override, price }); } catch { /* listed without its price below */ } }
      return resolveModel(site, entry, { override });
    };
    const items = wanted.map(({ entry, override }) => resolve(entry, override)).filter(Boolean);
    const caps = (listed?.entries ?? []).map((e) => e.maxRequestBytes).filter(Boolean);
    // `served`: the ids the gateway's own list gave, or undefined when it could not be read (the
    // configured models above are then a fallback for chat, not proof that the key may use them).
    return { items, stamp: `${listed?.fetchedAt ?? 0}|${table?.fetchedAt ?? 0}`, maxRequestBytes: caps.length ? Math.min(...caps) : undefined, prices: table, served: listed ? [...byId.keys()] : undefined };
  };

  // Capture site, address, headers, overrides and credential reference before any await.
  const capture = (provider) => {
    const site = structuredClone(siteFor(provider));
    let key;
    const requireApiKey = () => key ??= keyFor(site);
    return {
      site,
      apiKeyRef: credentialRef(site.apiKeyEnv),
      requireApiKey,
      models: async (opts) => modelsFor(site, await requireApiKey(), opts),
    };
  };

  // The release every DSH package carries, as DSH names itself to providers.
  const dshVersion = () => /deepseek-harness\/([\w.+-]+)/.exec(attributionHeaders()['user-agent'] ?? '')?.[1];
  // Vendors' own list prices, shipped with the plugin; read once. No list, no discounts.
  let officialList;
  const officialPrices = () => (officialList ??= loadOfficial(OFFICIAL_PRICES));
  // Models by use, shipped with the plugin; read once. No list, nothing recommended.
  let recommendationList;
  const recommendations = () => (recommendationList ??= { list: loadRecommendations(RECOMMENDATIONS) }).list;
  // The models already seen on the Models tab, one list per site, beside the price cache (lib/new-models.js).
  const seenModels = new SeenModels(path.join(dataDir, `seen-models-${sites()[0].id}.json`));
  // The picker's "New" and discount labels: the Models tab's own rules, on hosts that show them.
  const badgeMap = async (ids, table) => {
    if (!table) return undefined;
    // A seen list this version cannot read announces nothing, here as on the Models tab: no "New" labels then.
    let seen;
    let announce = true;
    try { seen = await seenModels.read(); } catch { announce = false; }
    return badgesFor({ ids, table, list: officialPrices(), seen, now: Date.now(), announce });
  };
  // Logos and labels in the model picker, all of them or none.
  const marksOn = () => current().pickerMarks?.enabled !== false;
  const badgesOn = () => marksOn() && badgesSupported(dshVersion());
  const labelsOf = (map) => JSON.stringify(map ? [...map] : null);
  // What the picker was last given, per site: its models, whether prices were in, its labels, and which rows it shows.
  const pickerShown = new Map();
  const badges = async (provider, resolved) => {
    const ids = resolved.items.map(({ model }) => model.id);
    const map = badgesOn() ? await badgeMap(ids, resolved.prices) : undefined;
    pickerShown.set(provider, { ids, priced: Boolean(resolved.prices), labels: labelsOf(map) });
    return map;
  };
  /** The rows the picker shows, by the user's choice and by what is off by default. A failure there leaves the choice alone. */
  const present = async (provider, rows) => {
    const site = sites().find((s) => s.id === provider);
    let known;
    try { known = site && await standing(site); } catch (error) { ctx.logger.warn(`modelgo: ${error?.message ?? error}`); }
    const shown = presentModels(pickerFor(provider), rows, known);
    const last = pickerShown.get(provider);
    if (last) pickerShown.set(provider, { ...last, rows, shown: JSON.stringify(shown.map((row) => row.id)) });
    return shown;
  };
  // Prices read after the picker was listed (a cold start), or labels or rows that would now differ: the host
  // is told to list again. Once per change: listing again records the same, so nothing loops.
  const onPrices = async (siteId) => {
    const last = pickerShown.get(siteId);
    const site = sites().find((s) => s.id === siteId);
    if (!last || !site) return;
    const table = pricesFor(site);
    const labels = badgesOn() ? labelsOf(await badgeMap(last.ids, table)) : last.labels;
    const shown = last.rows ? JSON.stringify(presentModels(pickerFor(siteId), last.rows, await standing(site)).map((row) => row.id)) : last.shown;
    // Listed again meanwhile: compared with that listing instead.
    if (pickerShown.get(siteId) !== last) { await onPrices(siteId); return; }
    if ((table && !last.priced) || labels !== last.labels || shown !== last.shown) {
      pickerShown.set(siteId, { ...last, priced: Boolean(table), labels, shown });
      try { ctx.emit('llm/models-updated', siteId); } catch (error) { ctx.logger.warn(error); }
    }
  };

  // A model the picker leaves out was just called, or a conversation using one was opened: it is in use again.
  const recheck = (siteId, model) => {
    const last = pickerShown.get(siteId);
    if (!last?.rows?.some((row) => row.id === model) || JSON.parse(last.shown).includes(model)) return;
    onPrices(siteId).catch((error) => ctx.logger.warn(error));
  };
  ctx.on('agent/created', () => { for (const { id } of sites()) for (const model of selectedNow(id)) recheck(id, model); });

  // ModelGo calls in flight: an automatic update waits until there are none (lib/updates.js).
  // Counts from the load: what ran before a reload is not known here (see Activity).
  const activity = new Activity(undefined, { since: Date.now() });
  const adapter = new ModelGoAdapter({
    beginCall: () => activity.begin(),
    site: siteFor,
    capture,
    present,
    clientHeaders: clientHeadersFor,
    reportError,
    logger: ctx.logger,
    retryPolicy: () => resolveRetryPolicy(current().retryPolicy, 'modelgo retryPolicy'),
    streamIdleTimeoutMs: () => current().streamIdleTimeoutMs ?? 300_000,
    onUsage,
    beforeSend: ({ purpose, signal }) => {
      if (purpose !== COMPARE) return;
      signal?.throwIfAborted();
      if (!compareOn()) throw new LlmError('modelgo: answer comparison is off', 'OFF');
    },
    onRefusal: ({ sessionId, message, refusal }) => refusals.note({ sessionId }, message, refusal),
    badges: (provider, resolved) => (provider === sites()[0].id ? badges(provider, resolved) : undefined),
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, (hostPath) => ctx.get('fs')?.processPathFromHostPath(hostPath), ref),
  });

  // ------------------------------------------------------------ provider routes
  // One route per enabled site. Both registrations are kept and replaced in
  // place, so enabling or disabling a site never remounts the plugin.
  let registration;
  let registeredRoutes = [];
  let directory;
  let directoryKey;
  // Registering publishes `llm/adapters-updated` synchronously, which lands back here.
  let registering = false;
  const ensureRegistration = () => {
    if (registering) return;
    registering = true;
    try { syncRegistration(); } finally { registering = false; }
  };
  const syncRegistration = () => {
    const enabled = sites().filter((site) => site.enabled);
    const routes = enabled.map((site) => site.id);
    const entries = enabled.map((site) => ({
      provider: site.id,
      displayName: site.displayName,
      settingsNs,
      settingsPath: ['sites', site.id],
      declared: false,
      defaultBaseURL: site.baseURL,
    }));
    const key = JSON.stringify(entries);
    try {
      if (directoryKey !== key) {
        if (!entries.length) { directory?.(); directory = undefined; }
        else if (directory) directory.replace(entries);
        else directory = ctx.llm.registerConfigurableProviders(entries);
        directoryKey = key;
      }
    } catch (error) {
      ctx.logger.warn(`modelgo: provider directory not updated: ${error.message}`);
    }
    if (registeredRoutes.length === routes.length && registeredRoutes.every((r, i) => r === routes[i])) return;
    try {
      if (!routes.length) { registration?.(); registration = undefined; }
      else if (registration) registration.replace(routes);
      else registration = ctx.llm.registerAdapter(routes, adapter);
      registeredRoutes = routes;
    } catch (error) {
      // Another adapter holds a route; `llm/adapters-updated` retries once it is released.
      ctx.logger.warn(`modelgo: provider routes are not all available yet (${error.code ?? error.message})`);
    }
  };
  ensureRegistration();
  ctx.effect(() => () => {
    registration?.(); registration = undefined; registeredRoutes = [];
    directory?.(); directory = undefined; directoryKey = undefined;
  });
  ctx.on('llm/adapters-updated', () => {
    const routes = sites().filter((site) => site.enabled).map((site) => site.id);
    if (routes.length !== registeredRoutes.length || routes.some((r, i) => r !== registeredRoutes[i])) ensureRegistration();
  });
  // A key saved or removed in Settings changes what a site offers: tell the picker.
  ctx.on('credentials/reference-updated', (ref) => {
    for (const site of sites()) {
      if (site.apiKeyEnv !== String(ref)) continue;
      lastError.delete(site.id);
      try { ctx.emit('llm/models-updated', site.id); } catch (error) { ctx.logger.warn(error); }
    }
  });
  const pickers = () => JSON.stringify([marksOn(), ...sites().map((site) => pickerFor(site.id))]);
  let shownPickers = pickers();
  ctx.on('loader/volatile-update', () => {
    sitesMemo = undefined;
    catalog.ttlMs = current().catalogTtlMs ?? DEFAULT_TTL_MS;
    catalog.invalidate();
    try { ensureRegistration(); } catch (error) { ctx.logger.error(error); }
    syncImageTool();
    void obeyInsight();
    if (voiceConfig().enabled) void voice.showBar(); else voice.close();
    // Switched off in the configuration file: as with the switch on the page, nothing goes on.
    if (!compareOn()) answers.stopAll();
    if (shownPickers !== (shownPickers = pickers())) {
      for (const site of sites()) { try { ctx.emit('llm/models-updated', site.id); } catch (error) { ctx.logger.warn(error); } }
    }
  });

  // --------------------------------------------------------------- image tool
  // Registered only while the user has it switched on with a model chosen; a
  // tool that is off adds nothing to any request.
  const imageConfig = () => {
    const { enabled, model } = current().imageTool ?? {};
    return { enabled: enabled === true, model: model || undefined };
  };
  const runImage = async (model, args, signal, callId) => {
    const done = activity.begin();
    try { return await drawImage(model, args, signal, callId); } finally { done(); }
  };
  const drawImage = async (model, args, signal, callId) => {
    const site = structuredClone(sites()[0]);
    const apiKey = await keyFor(site);
    const known = (await listFor(site, apiKey, { signal })).entries.find((entry) => entry.id === model);
    // A model that is not in the list (set by hand in the configuration) is asked about like any other.
    const protocol = imageProtocol(known?.protocols ?? await catalog.protocolsFor(site, apiKey, model, { signal }));
    // Gemini's `generateContent` is one address for text and pictures alike, unlike the image-only ones: a text model
    // would be sent, and might bill, a request for a picture it cannot make. One the list does not name is judged by its name.
    if (protocol === GEMINI_IMAGE && !mayBeImageModel(known ?? { id: model })) {
      const why = known ? 'the site does not list it as an image model' : 'it is not in the site\'s model list and its name does not say that it makes images';
      throw new Error(`"${model}" was not asked for an image: ${why}, and Gemini's text models take the same request and could charge for it without drawing. The user can pick one of the image models listed on the Images tab under Plugins → ModelGo. Nothing was sent.`);
    }
    if (!protocol) throw new Error(`The site does not currently offer "${model}" for image generation with this key. The user can pick another image model under Plugins → ModelGo. Nothing was sent.`);
    const body = imageRequest(protocol, model, args);
    let result;
    try {
      result = await generateImages({ site, apiKey, headers: { ...attributionHeaders(), ...clientHeadersFor(site) }, protocol, model, body, signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      const text = redact(explainImageError(error, { model, protocol }), apiKey);
      if (error?.refusal) refusals.note({ callId }, text, error.refusal);
      throw new Error(text);
    }
    return { model, images: await saveImages(imagesDir, result.images), ...(result.problems.length ? { problems: result.problems } : {}) };
  };
  let tools;
  let offered;
  const syncImageTool = () => {
    const { enabled, model } = imageConfig();
    const wanted = tools && enabled && sites()[0].enabled ? model : undefined;
    if (offered?.model === wanted) return;
    offered?.dispose();
    offered = undefined;
    if (!wanted) return;
    try {
      offered = { model: wanted, dispose: tools.register(imageTool({ model: wanted, run: (args, signal, callId) => runImage(wanted, args, signal, callId) })) };
    } catch (error) {
      ctx.logger.warn(`modelgo: ${IMAGE_TOOL} is not available: ${error.message}`);
    }
  };
  ctx.inject(['tools'], (scope) => {
    tools = scope.tools;
    syncImageTool();
    scope.effect(() => () => { offered?.dispose(); offered = undefined; tools = undefined; });
  });

  // ------------------------------------------------- one question, several models
  // Only the page's own calls start one (lib/answer-compare.js); there is no tool.
  const compareOn = () => current().answerCompare?.enabled === true;
  /** Prices read within the time after which they are read again (lib/pricing.js): older ones are not compared with. */
  const recent = (at) => Date.now() - (at ?? -Infinity) < PRICES_TTL_MS;
  /**
   * Prices due to be read again are, before anyone decides or pays by them: `pricing` hands out the old ones meanwhile.
   * Waited for up to FRESH_WAIT_MS. @returns whether the prices held are recent.
   */
  const freshPrices = async (site, signal) => {
    const url = pricesUrl(site);
    if (!url) return false;
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(new Error('prices took too long')), FRESH_WAIT_MS);
    const either = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
    try {
      // After a failed read the next one would wait a minute; a click asks again at once.
      await pricing.get(site.id, url, { signal: either, force: !recent(pricing.peek(site.id, url)?.fetchedAt) });
      await pricing.rest(site.id, url, either);
    } catch { signal?.throwIfAborted(); } finally { clearTimeout(timer); }
    return recent(pricesFor(site)?.fetchedAt);
  };
  /** What a model charges per million tokens now, for a prompt of this size, peak hours included; none when the price is not recent. */
  const compareRates = (model, prompt = 1) => {
    try {
      const table = pricesFor(sites()[0]);
      const price = priceIn(table, model);
      if (!price || !recent(table.hidden?.includes(model) ? table.hiddenAt : table.fetchedAt)) return undefined;
      const { input, output } = ratesFor(price, { prompt, time: Date.now() });
      return Number.isFinite(input) && Number.isFinite(output) ? { currency: price.currency, input, output } : undefined;
    } catch { return undefined; }
  };
  /** Whether it may cost more than those rates say: the site lists several service tiers, or a long question is in a dearer band. */
  const mayCostMore = (model, rates) => {
    const price = priceIn(pricesFor(sites()[0]), model);
    const long = compareRates(model, LONGEST_PROMPT);
    return Boolean(price?.lowestTier || price?.serviceTiers || (long && (long.input > rates.input || long.output > rates.output)));
  };
  const compareModels = async (signal) => {
    const site = sites()[0];
    if (!await freshPrices(site, signal)) throw Object.assign(new Error('the latest prices could not be read'), { code: 'NO_PRICE' });
    return (await modelsFor(site, await keyFor(site), { signal })).items.map(({ model }) => model.id);
  };
  const answers = new AnswerRuns({
    // Straight to this plugin's own adapter: nothing of DSH's or another plugin's adds to the request or sends it again.
    ask: ({ model, question, cap, signal }) => adapter.stream({
      provider: sites()[0].id, model, maxTokens: cap, purpose: COMPARE, signal,
      messages: [createUserMessage({ content: [{ type: 'text', text: question }], source: { kind: 'user' } })],
    }),
    enabled: compareOn,
    rates: compareRates,
    models: compareModels,
    record: ({ model, time, usage, timing }) => {
      const site = sites()[0];
      // As for any other call: with cost estimates off nothing is recorded.
      if (!pricingConfig().enabled) return undefined;
      const priced = estimateFor(site, model, usage, time);
      usageLog.record(usageRow({ time, model, purpose: COMPARE, usage, timing, ...priced }));
      recheck(site.id, model);
      return priced.estimate && { cost: priced.estimate.cost, currency: priced.estimate.currency };
    },
    dir: path.join(dataDir, 'answers'),
    onError: (error) => ctx.logger.warn(`modelgo: answer comparison: ${error?.code ?? 'FAILED'}`),
  });
  ctx.effect(() => () => { answers.close(); return usageLog.settled(); });
  /** What the page offers: the models with what they charge, and the ones chosen at first. */
  const compareOffer = async (signal) => {
    const ids = await compareModels(signal);
    const site = sites()[0];
    const aside = await standing(site);
    const picker = pickerFor(site.id);
    const models = ids.filter((id) => isShown(picker, id, aside)).flatMap((id) => { const rates = compareRates(id); return rates ? [{ id, ...(picker.names[id] ? { name: picker.names[id] } : {}), rates, ...(mayCostMore(id, rates) ? { more: true } : {}) }] : []; });
    // What this user calls most, then the models recommended for everyday questions.
    const calls = new Map();
    const since = Date.now() - RECENT_USE_MS;
    for (const row of await usageLog.rows()) if (row.t >= since && !row.p) calls.set(row.m, (calls.get(row.m) ?? 0) + 1);
    const [favourite] = [...calls].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const scenes = recommendations()?.scenes ?? [];
    const everyday = [favourite, ...['chat', 'bulk'].flatMap((use) => scenes.find((scene) => scene.id === use)?.models.map((one) => one.id) ?? [])].filter(Boolean);
    // Asked with the key, at most once a minute (lib/key-info.js). Not known is no reason to say anything.
    const { info } = await keyInfo.get(site, await keyFor(site), { signal }).catch(() => ({}));
    const balance = info?.balance?.available ?? undefined;
    const priced = models.map(({ id, rates }) => ({ id, high: quoteOf(rates, '', DEFAULT_CAP).high }));
    return { models, picked: preselect({ models: priced, everyday, balance }), ...(balance === undefined ? {} : { balance: { amount: balance, currency: info.balance.currency } }) };
  };

  // ----------------------------------------------------------- plugin updates
  // The host's plugin manager does the installing; this only decides when (lib/updates.js).
  // Each profile installs its own copy from its own registry, so each keeps its own update record.
  // DSH's launcher names the profile in its User-Agent (`dsh-profile/<name>`, percent-encoded), DSH 0.2.1
  // only by where the plugin is installed under this DSH home (see profileOf). A name that is not a plain
  // file name is hashed, an unknown one gets a record of its own (profileKeyOf); it never leaves this computer.
  const realHome = (() => { try { return realpathSync(dshHome); } catch { return dshHome; } })();
  const profileName = profileOf({ userAgent: attributionHeaders()['user-agent'], file: fileURLToPath(import.meta.url), home: realHome });
  const profileKey = profileKeyOf(profileName);
  // Where the host has no version list: whether this profile depends on the plugin by an npm version,
  // not a folder, a tarball or a Git address (`file:`, `link:`, a URL), which "uninstall and install again" does not fit.
  const installedFromNpm = () => {
    if (!profileName || profileName.includes('/') || profileName.includes('\\') || profileName.startsWith('.')) return false;
    try {
      const spec = JSON.parse(readFileSync(path.join(dshHome, 'profiles', profileName, 'package.json'), 'utf8'))?.dependencies?.[PACKAGE];
      // A version, a range or a tag; anything with a protocol or a path is not from the registry.
      return typeof spec === 'string' && spec.trim() !== '' && !/[:/\\]/.test(spec);
    } catch { return false; }
  };
  // DSH Desktop's profile is managed only by the `dsh` inside the app; every other one by the `dsh` on PATH.
  const updateCommand = (version, registry) => {
    const inApp = path.resolve(path.dirname(process.execPath), '../Resources/runtime/cli/bin/dsh');
    return commandFor({
      version, registry, profile: profileName, dshHome, userHome: userHome(), platform: process.platform,
      ...(existsSync(inApp) ? { inApp } : {}),
    });
  };
  // DSH's answer to an update this plugin asked for itself. Shared by every copy (and version) of the
  // plugin this process loads: a new copy must know that a call of the one before it is still open.
  const openUpdates = (globalThis[Symbol.for(`${PACKAGE}/open-updates`)] ??= new Map());
  const updater = new Updater({
    open: openUpdates.get(profileKey) ?? openUpdates.set(profileKey, new Map()).get(profileKey),
    command: updateCommand,
    store: new UpdateStore(path.join(dataDir, `updates-${profileKey}.json`)),
    npm: installedFromNpm,
    installed: manifest.version,
    manager: () => ctx.get('pluginManager'),
    agents: () => ctx.get('agents'),
    hmr: () => ctx.get('hmr') !== undefined,
    // DSH's live reload marks the work it runs with an AsyncLocalStorage (`executing`), and leaves it
    // with `exit` for its own config watcher; timers started inside would make an update look nested.
    // Without live reload there is no transaction to leave. If the field is not what this expects,
    // the answer is false: the updater still looks for versions but installs nothing by itself.
    detach: (fn) => {
      const hmr = ctx.get('hmr');
      if (hmr === undefined) { fn(); return true; }
      const executing = hmr.executing;
      if (typeof executing?.exit !== 'function' || typeof executing?.getStore !== 'function') return false;
      executing.exit(fn);
      return true;
    },
    startedAt: performance.timeOrigin,
    activity,
    auto: () => current().autoUpdate?.enabled ?? DEFAULT_AUTO,
    dsh: dshVersion,
    // Only where the host has no version list (DSH 0.2.1): the public registry document, for the hint alone.
    registry: async (signal) => {
      let last;
      for (const base of REGISTRIES) {
        try {
          const response = await fetch(`${base}/${PACKAGE.replace('/', '%2f')}`, {
            headers: { accept: 'application/json' }, signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return await response.json();
        } catch (error) { last = error; if (signal?.aborted) break; }
      }
      throw last;
    },
    log: (line) => ctx.logger.warn(`modelgo: ${line}`),
  });
  ctx.effect(() => updater.schedule());

  // ------------------------------------------------------------- voice calls
  // Off until the user turns them on; off, nothing here connects anywhere (lib/voice.js).
  const voiceConfig = () => {
    const { enabled, idleSeconds, quick, bar } = current().voice ?? {};
    const seconds = Number.isFinite(idleSeconds) ? idleSeconds : IDLE_SECONDS.default;
    return { enabled: enabled === true, quick: quick !== false, bar: bar !== false, idleSeconds: Math.min(IDLE_SECONDS.max, Math.max(IDLE_SECONDS.min, seconds)) };
  };
  const service = (id) => { try { return ctx.get(id); } catch { return undefined; } };
  const voice = new Voice({
    config: voiceConfig,
    site: () => structuredClone(sites()[0]),
    requireKey: keyFor,
    headers: (site) => ({ ...attributionHeaders(), ...clientHeadersFor(site) }),
    agent: (sessionId) => { try { return ctx.get('agents')?.get?.(sessionId); } catch { return undefined; } },
    begin: () => activity.begin(),
    // DSH's own way to tell that its window can only be on this computer.
    here: () => ({ server: service('webServer'), remote: service('connection')?.allowsRemoteAuthorities }),
    background: (sessionId, since = 0) => {
      const agents = service('agents');
      const all = agents?.list?.() ?? [];
      const family = new Set([sessionId]);
      // Agents an agent started, and those these started.
      for (let size = 0; size !== family.size;) { size = family.size; for (const { session } of all) if (session?.header?.origin === 'subagent' && family.has(session.header.parentSession)) family.add(session.id); }
      const jobs = service('jobs');
      const running = [...family].flatMap((id) => (jobs?.list?.(id) ?? []).filter(({ owner, status, startedAt }) => owner === id && startedAt >= since && (status === 'running' || status === 'stopping')));
      return running.length + all.filter(({ session, status }) => session?.id !== sessionId && family.has(session?.id) && status === 'running').length;
    },
    file: path.join(dataDir, 'voice-spend.json'),
    log: (line) => ctx.logger.warn(`modelgo: ${redact(line)}`),
    linesFile: path.join(dataDir, 'voice-connections.log'),
    bar: startBar,
  });
  ctx.effect(() => () => voice.close());
  // Nothing with consequences is done for a voice task before the user clicked (lib/voice-gate.js).
  const gate = new VoiceGate({
    agent: (sessionId) => service('agents')?.get?.(sessionId),
    isRoot: (agent) => { const agents = service('agents'); return agent.session?.header?.origin !== 'subagent' && (typeof agents?.roots !== 'function' || agents.roots().includes(agent)); },
    get ask() { const questions = service('userQuestions'); return typeof questions?.ask === 'function' ? (request) => questions.ask(request) : undefined; },
    lang: () => voice.lang,
    cwd: (agent) => { try { return service('workingDirectory')?.get?.(agent.session) ?? agent.session?.header?.cwd; } catch { return agent.session?.header?.cwd; } },
    suspect: () => voice.used,
    callId: () => voice.call?.id,
  });
  // The task's state is what DSH writes down about the session, nothing else (lib/voice-task.js).
  ctx.on('session/event', (session, event) => { gate.sessionEvent(session, event); voice.sessionEvent(session, event); });
  ctx.on('tools/pre-execute', (exec, next) => gate.preExecute(exec, next));
  ctx.on('tools/result', (exec, result) => { gate.result(exec, result); });
  // What the main model should know about a task given by voice goes in behind it, folded away like DSH's own context.
  ctx.on('agent/pre-step', async (_step, next) => {
    const decision = await next();
    if (decision?.kind === 'reject' || !decision?.messages?.some?.(isVoiceTask)) return decision;
    return { ...decision, messages: [...decision.messages, createUserMessage(noteFor(voice.lang))] };
  }, { prepend: true });
  // Questions only a click answers are looked at on their way and passed on as they are.
  ctx.on('user-questions/request', (request, next) => {
    const answered = voice.question(request?.agent?.id ?? request?.agent?.session?.id);
    const answer = next();
    if (answered) Promise.resolve(answer).then(answered, answered);
    return answer;
  }, { prepend: true });

  // ------------------------------------------------------------ logos in the model picker
  // A host without a web page never asks; the page asks for its rows each time it loads. A page already open when the
  // logos are switched on or off is seen to by the page itself (client.js `loadMarks`).
  let logoText;
  const logoStyle = () => (logoText ??= SITES.map((site) => pickerLogoStyle(site.id)).join('\n'));
  ctx.on('webserver/index-inject', (table) => { if (Array.isArray(table) && marksOn()) table.push({ kind: 'style', text: logoStyle() }); });

  // ------------------------------------------------------------ settings page
  const panel = createPanel({
    site: () => structuredClone(sites()[0]),
    picker: () => pickerFor(sites()[0].id),
    standing,
    imageTool: imageConfig,
    toolsAvailable: () => tools !== undefined,
    findKey: async (site) => {
      const { value, source } = await readKey(site);
      if (!value) return { code: 'MISSING_CREDENTIAL' };
      try { return { value: assertUsableApiKey(value, 'modelgo', site.apiKeyEnv), source }; } catch { return { code: 'INVALID_CREDENTIAL' }; }
    },
    requireKey: keyFor,
    keyInfo: (site, apiKey, opts) => keyInfo.get(site, apiKey, opts),
    keyRev: (site, apiKey) => keyInfo.rev(site, apiKey),
    refusalOf: (where, text) => refusals.of(where, text),
    catalog,
    modelsFor,
    usableCount: async (site, apiKey, opts) => (await listFor(site, apiKey, opts)).entries.filter(isChatModel).length,
    catalogReading: (site) => { const url = pricesUrl(site); return Boolean(url) && pricing.reading(site.id, url); },
    catalogRest: async (site, signal) => { const url = pricesUrl(site); if (url) await pricing.rest(site.id, url, signal); },
    pricing: async (site, { signal, force } = {}) => {
      const url = pricesUrl(site);
      if (!url) return { enabled: false };
      try {
        return { enabled: true, url, table: await pricing.get(site.id, url, { signal, force }) };
      } catch (error) {
        // For the panel to say which catalog failed; it sends the page the host only, never this address.
        throw Object.assign(error ?? new Error('FAILED'), { catalogUrl: url });
      }
    },
    pickerMarks: { enabled: marksOn, style: logoStyle },
    peakHint: { enabled: () => pricingConfig().enabled && current().peakHint?.enabled !== false, now: () => Date.now() },
    official: officialPrices,
    recommendations,
    announcements: async (site) => {
      const url = announcementsUrlFor(site.baseURL, current().pricing?.catalogURL);
      if (!url) return undefined;
      return { items: visibleAnnouncements((await announcements.get(site.id, url)).items, Date.now()) };
    },
    // The models already announced, one list per site, beside the price cache.
    newModels: {
      enabled: () => current().newModelNotice?.enabled !== false,
      seen: seenModels,
      // Only the picker's "New" labels follow that list.
      onSeen: () => { if (!marksOn()) return; try { ctx.emit('llm/models-updated', sites()[0].id); } catch (error) { ctx.logger.warn(error); } },
      now: () => Date.now(),
    },
    usage: {
      enabled: () => pricingConfig().enabled,
      summary: async (options) => {
        const site = sites()[0];
        // Rows recorded before the first price read are priced now.
        const url = pricesUrl(site);
        if (url) await pricing.get(site.id, url).catch(() => undefined);
        recordWaiting();
        const kept = await usageLog.rows();
        // One session's rows, for that session's tab.
        const rows = options?.sessionId ? kept.filter((row) => row.s === options.sessionId) : kept;
        const table = pricesFor(site);
        // Calls priced now (made before prices were read) are priced at today's list; a price that fails is none.
        const price = (row) => {
          const listed = priceIn(table, row.m);
          if (!listed) return undefined;
          try { return priceRow(listed, row); } catch { return undefined; }
        };
        // The page's currency: the site's prices now, else the latest call's, else USD. Rows in another are not added.
        const currency = (table && siteCurrencyOf(table.prices)) ?? [...kept].reverse().find((row) => typeof row.cur === 'string')?.cur ?? 'USD';
        // Whether prices could be read at all: a model without one is then told apart from a catalog out of reach.
        const catalog = table ? 'ok' : 'unavailable';
        // Against official prices: each call as it was compared when made (its `oc`), nothing worked out again here.
        const summary = summarize(rows, { ...options, price, currency });
        // One session's calls one by one, for its tab to match against the conversation's events.
        // Calls this process could not write to the usage file yet: the page says how many.
        const unwritten = usageLog.unwritten();
        if (options?.sessionId) return { ...summary, catalog, unwritten, calls: rows.slice(-SESSION_CALLS).map((row) => callOf(row, price(row), currency)) };
        return { ...summary, catalog, unwritten };
      },
      // A model kept only because it was called lately goes with the records: the picker is told (after a failed clear too, which may have deleted some).
      clear: async () => {
        recordWaiting();
        try { await usageLog.clear(); } finally { for (const { id } of sites()) await onPrices(id).catch((error) => ctx.logger.warn(error)); }
      },
      file: usageLog.file,
    },
    insight: {
      enabled: insightOn,
      summary: async ({ range, from, to, filter, force, poll }) => {
        await openInsight({ force, poll });
        recordWaiting();
        // Before the sessions are taken: they and `progress` must be of the same moment, or the last one read in between is missing from an answer that says it is complete.
        const usage = await usageLog.rows();
        return { ...summarizeInsight(insight.sessions(), { range, from, to, filter, kindOf: kindsNow(), usage }), progress: insight.progress(), ...(insight.halted ? { cleared: true } : {}), pricesSince: priceHistory.load()[0]?.from, pricing: pricingConfig().enabled };
      },
      // The user opened a session: that is a look at Insight. Its team and its words are asked for from there and look at nothing new,
      // so none of them starts the reading again after a clear.
      session: async (id, { signal } = {}) => {
        await openInsight();
        return insight.whole(async () => {
          const read = await insight.session(id, { signal });
          return read && sessionInsight(id, insight.sessions(), read, { kindOf: kindsNow(), usage: await usageLog.rows() });
        }, { signal });
      },
      // The words of a session, read from its log for this one answer and never written down (lib/insight-text.js).
      texts: (id, want, { signal } = {}) => insight.whole(() => insight.texts(id, want, { signal }), { signal }),
      lastSaid: (ids, { signal } = {}) => insight.whole(() => insight.lastSaid(ids, { signal }), { signal }),
      // Read until the time is up or the answer is large enough; the agents left then have their totals only (`skipped`).
      team: (id, { signal } = {}) => insight.whole(async () => {
        const until = performance.now() + TEAM_MS;
        const sessions = insight.sessions();
        const top = topOf(id, sessions);
        const first = await insight.session(top, { signal });
        if (!first) return undefined;
        const { agents, ...root } = sessionInsight(top, sessions, first, { kindOf: kindsNow(), usage: await usageLog.rows() });
        const members = [{ id: top, depth: 0, tokens: root.total.tokens, calls: root.total.calls, steps: root.total.steps, toolCalls: root.total.toolCalls, ms: root.time.total, cost: root.total.cost, cwd: root.cwd, ...teamMember(first) }];
        let size = JSON.stringify(members).length;
        let more = false;
        for (const agent of agents.slice(0, TEAM_MAX - 1)) {
          const rest = until - performance.now();
          if (more || rest <= 0) { more = true; members.push({ ...agent, skipped: true }); continue; }
          let read;
          try { read = await insight.session(agent.id, { signal, ms: Math.min(rest, LISTS_MS) }); } catch (error) { if (signal?.aborted || error?.code === 'STOPPED') throw error; }
          const member = read ? { ...agent, ...teamMember(read) } : { ...agent, unread: true };
          size += JSON.stringify(member).length;
          if (size > TEAM_CHARS) more = true;
          members.push(more ? { ...agent, skipped: true } : member);
        }
        return { ...(more ? { more } : {}), top, members, left: Math.max(0, agents.length - (TEAM_MAX - 1)) };
      }, { signal }),
      clear: () => insight.clear(),
      off: insightOff,
      obey: obeyInsight,
    },
    settings: () => ctx.get('settings'),
    settingsNs,
    updater,
    versions: () => ({
      plugin: manifest.version,
      // The release every DSH package carries, as DSH names itself to providers.
      dsh: dshVersion(),
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
    }),
    range: manifest.engines.dsh,
    imagesDir,
    voice,
    answers: {
      enabled: compareOn, runs: answers, offer: compareOffer,
      carry: async ({ run, entry, near }) => continueWith({ service, onError: (error) => ctx.logger.warn(`modelgo: the answer was not carried over: ${redact(error?.message ?? error)}`) }, {
        question: run.question, answer: entry.text, provider: sites()[0].id, model: entry.model, near, askedAt: run.startedAt, answeredAt: run.startedAt + (entry.ms ?? 0),
      }),
    },
  });
  ctx.inject(['connection'], (scope) => {
    // Absent on hosts whose connection service takes no extra routes; the page then shows the key field alone.
    if (typeof scope.connection?.fetch?.register !== 'function') return;
    for (const route of panelRoutes(panel, imagesDir, lifetime.signal, voice)) scope.effect(() => scope.connection.fetch.register(route));
  });

  // ------------------------------------------------------------ model discovery
  // Answers the settings surface's "fetch available models" for either site.
  if (typeof ctx.llm.registerModelDiscovery === 'function') {
    ctx.effect(() => ctx.llm.registerModelDiscovery(settingsNs, async (request, signal) => {
      const root = request.baseURL ? siteRoot(request.baseURL) : undefined;
      const known = sites().find((s) => s.id === request.provider) ?? sites().find((s) => s.baseURL === root);
      if (!known) throw new LlmError('modelgo: model discovery only answers for the ModelGo site', 'UNKNOWN_PROVIDER');
      const site = { ...structuredClone(known), ...(root ? { baseURL: root } : {}) };
      const apiKey = request.apiKey ? assertUsableApiKey(request.apiKey, 'modelgo', site.apiKeyEnv) : await keyFor(site);
      const listed = await listFor(site, apiKey, { signal, force: true });
      // A model the marketplace does not show is offered when the picker has it: turned on, in use, or in a choice from before.
      const aside = await standing(site);
      const picker = pickerFor(site.id);
      return listed.entries.filter((entry) => isChatModel(entry) && (!aside.unlisted.has(entry.id) || isShown(picker, entry.id, aside))).map((entry) => {
        const { model } = resolveModel(site, entry) ?? {};
        return model && { id: model.id, name: model.name, contextWindow: model.contextWindow, maxTokens: model.maxTokens, inputModalities: model.input };
      }).filter(Boolean);
    }));
  }
}
