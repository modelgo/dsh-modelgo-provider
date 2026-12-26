#!/usr/bin/env node
/**
 * What the ceiling on the output cap (lib/profiles.js) takes from the chat models on sale, as a Markdown table: how much
 * was sent before there was one, and how much is sent now, when the configuration names no `maxTokens`, when DSH compacts
 * the context (65,536) and when DSH or a subagent asks for 128,000.
 *
 *   node scripts/output-caps.mjs [--catalog <file|url>]
 *
 * Only what is over 128,000 or over the model's known limit may shrink: exit status 1 when anything else does.
 * No key is used. pi-ai still takes from a cap what the input leaves no room for, before as now. Not in the package.
 */
import { fileURLToPath } from 'node:url';
import { isChatModel } from '../lib/catalog.js';
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS, OUTPUT_CEILING, resolveModel, shippedOutputLimits, shippedProfiles, shippedSiteProfiles } from '../lib/profiles.js';
import { resolveSites } from '../lib/sites.js';
import { readItems } from './read-items.mjs';

const CATALOG = 'https://modelgo-web-api.modelgo.ai/api/v1/catalog/models';
const [site] = resolveSites({});
export const CASES = { default: undefined, compaction: 65_536, 'DSH asks 128,000': 128_000 };

/**
 * @param models - `{ id, context, protocols? }`, as the site lists them: a context, no output limit.
 * @param override - the user's entry, applied to every model.
 * @returns one row per model and case: `{ id, case, context, limit, before, after }`.
 */
export function compareCaps(models, override = {}) {
  return models.flatMap(({ id, context, protocols }) => {
    const found = resolveModel(site, { id, contextWindow: context, protocols }, { override });
    if (!found) return [];
    const known = { ...shippedProfiles()[id], ...shippedSiteProfiles(site.id)[id] };
    const window = override.contextWindow ?? context ?? known.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
    const was = known.maxTokens ?? Math.min(DEFAULT_MAX_TOKENS, Math.floor(window / 2));
    const limit = shippedOutputLimits()[id] ?? known.maxTokens;
    return Object.entries(CASES).map(([name, asked]) => ({ id, case: name, context, limit, before: asked ?? was, after: asked === undefined ? found.model.maxTokens : Math.min(asked, found.ceiling) }));
  });
}

/** Whether a row that shrank had a reason to: it was over the ceiling, or over the model's known limit, and went no lower than that. */
export const justified = ({ before, after, limit = Infinity }) => before > Math.min(OUTPUT_CEILING, limit) && after === Math.min(OUTPUT_CEILING, limit);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--catalog');
  const items = await readItems(at > 0 ? process.argv[at + 1] : CATALOG);
  const models = items.filter((m) => m.status === 'available' && isChatModel({ id: m.model_id, output: m.output_modalities, protocols: m.protocols })).map((m) => ({ id: m.model_id, context: m.context_length || undefined, protocols: m.protocols }));
  const rows = compareCaps(models);
  const smaller = rows.filter((row) => row.after < row.before);
  const n = (value) => (value === undefined ? 'unknown' : value.toLocaleString('en-US'));
  console.log(`${models.length} chat models on sale; smaller than before, of ${rows.length} cases: ${smaller.length}\n`);
  console.log('| Model | Case | Known limit | Before | After |\n| --- | --- | --- | --- | --- |');
  for (const row of smaller) console.log(`| ${row.id} | ${row.case} | ${n(row.limit)} | ${n(row.before)} | ${n(row.after)} |`);
  const wrong = rows.filter((row) => row.after > row.before || (row.after < row.before && !justified(row)));
  if (wrong.length) { console.error(`\nnot within the rule: ${JSON.stringify(wrong)}`); process.exitCode = 1; }
}
