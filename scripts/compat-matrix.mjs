#!/usr/bin/env node
/**
 * Which DSH versions the compat workflow runs: every version a dist-tag of
 * `@deepseek-ai/dsh` points at, plus the pinned releases, one entry per version.
 *
 * A dist-tag on `0.0.0-*` is left out. That is a placeholder, not a release:
 * `stage` = 0.0.0-stage.1 holds nothing but a package.json, published to set up
 * trusted publishing, so there is no `dsh` in it to test. Each one left out gets
 * a line in the job summary. `latest` and `next` are what people install, so a
 * placeholder there is not left out quietly: the script says so and exits 1.
 *
 *   PINNED='0.3.0-rc.2 …' node scripts/compat-matrix.mjs
 *
 * Reads the dist-tags with `npm view`; writes `matrix` to $GITHUB_OUTPUT and the
 * skipped tags to $GITHUB_STEP_SUMMARY when those are set.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const isPlaceholder = (version) => version.startsWith('0.0.0-');

/**
 * @param distTags - `{ tag: version }`, as npm prints them.
 * @param pinned - versions to run whether or not a tag points at them.
 * @returns `include` for the job matrix, and the placeholders left out as `{ tag, version }`.
 */
export function compatMatrix(distTags, pinned) {
  const byVersion = new Map();
  const skipped = [];
  for (const [tag, version] of Object.entries(distTags)) {
    if (isPlaceholder(version)) skipped.push({ tag, version });
    else byVersion.set(version, [...(byVersion.get(version) ?? []), tag]);
  }
  for (const version of pinned) if (!byVersion.has(version)) byVersion.set(version, ['pinned']);
  return { include: [...byVersion].map(([dsh, tags]) => ({ dsh, tags: tags.join(', ') })), skipped };
}

export const skippedLine = ({ tag, version }) =>
  `- Skipped dist-tag \`${tag}\` (DSH \`${version}\`): \`0.0.0-*\` is a placeholder, not a release, so there is nothing to test.`;

/** The skipped tags that must never be placeholders. */
export const misplaced = (skipped) => skipped.filter(({ tag }) => tag === 'latest' || tag === 'next');

export const misplacedLine = ({ tag, version }) =>
  `- Failed: dist-tag \`${tag}\` points at DSH \`${version}\`. \`0.0.0-*\` is a placeholder, not a release, and \`${tag}\` is a tag people install from.`;

function main() {
  const tags = JSON.parse(execFileSync('npm', ['view', '@deepseek-ai/dsh', 'dist-tags', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
  console.log('dist-tags:', JSON.stringify(tags));
  const { include, skipped } = compatMatrix(tags, (process.env.PINNED ?? '').split(/\s+/).filter(Boolean));
  const matrix = JSON.stringify({ include });
  console.log(`matrix=${matrix}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${matrix}\n`);
  const wrong = misplaced(skipped);
  const lines = skipped.map((item) => `${wrong.includes(item) ? misplacedLine(item) : skippedLine(item)}\n`).join('');
  if (lines) console.log(lines.trimEnd());
  if (lines && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines);
  for (const { tag, version } of wrong) console.log(`::error::dist-tag ${tag} points at the placeholder DSH ${version}`);
  if (wrong.length) process.exitCode = 1;
}

/** Whether this file is what `node` was started with, also through a symlink. */
function startedDirectly() {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (startedDirectly()) main();
