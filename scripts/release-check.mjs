#!/usr/bin/env node
/**
 * What must hold before a version is published, and need not hold day to day:
 * no changelog still has its "unreleased" section. What stands there goes
 * under the version being released first.
 *
 *   npm run release:check        (publish.yml runs it on a version tag)
 *
 * Exit status: 0 ready; 1 not, with each place that has to change. Not in the package.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Each changelog and what its section for changes not released yet is called. */
export const CHANGELOGS = Object.freeze({
  zh: { file: 'CHANGELOG.md', unreleased: '未发布' },
  en: { file: 'docs/CHANGELOG.en.md', unreleased: 'Unreleased' },
  ja: { file: 'docs/CHANGELOG.ja.md', unreleased: '未リリース' },
  ko: { file: 'docs/CHANGELOG.ko.md', unreleased: '미출시' },
});
const NAMES = Object.values(CHANGELOGS).map(({ unreleased }) => unreleased.toLowerCase());

/**
 * @param read - (file) => its text.
 * @returns every unreleased section still there, in any of the four languages, as `<file>:<line>: <why>`.
 */
export function unreleasedSections(read) {
  return Object.values(CHANGELOGS).flatMap(({ file }) => read(file).split('\n').flatMap((line, index) => {
    const heading = /^#{1,6}\s+(.+?)\s*$/.exec(line)?.[1].replace(/[[\]*`]/g, '').toLowerCase();
    return heading && NAMES.some((name) => heading.startsWith(name)) ? [`${file}:${index + 1}: "${line.trim()}" is still there; move its entries under the version being released and remove the heading`] : [];
  }));
}

// Through a link too: a check that takes itself for imported would pass whatever the files hold.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const found = unreleasedSections((file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  if (found.length) {
    console.error(`not ready to release:\n${found.map((line) => `  ${line}`).join('\n')}`);
    process.exitCode = 1;
  } else console.log('ready to release: no changelog has an unreleased section');
}
