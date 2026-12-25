/** The check publish.yml runs on a version tag (scripts/release-check.mjs): changes marked unreleased do not go out under that name. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHANGELOGS, unreleasedSections } from '../scripts/release-check.mjs';

const root = new URL('../', import.meta.url);
const files = Object.values(CHANGELOGS).map(({ file }) => file);
const released = '# Changelog\n\n## 1.1.0\n\n- 🐞 A fix that was unreleased (未发布) before.\n\n## 1.0.0\n';

test('an unreleased section is found in each language, above or below the newest version', () => {
  assert.deepEqual(unreleasedSections(() => released), []);
  for (const { file, unreleased } of Object.values(CHANGELOGS)) {
    for (const heading of [`## ${unreleased}`, `## [${unreleased}]`, `### ${unreleased.toUpperCase()} `]) {
      const above = unreleasedSections((name) => (name === file ? released.replace('## 1.1.0', `${heading}\n\n- 🐞 x\n\n## 1.1.0`) : released));
      assert.equal(above.length, 1, `${file}: ${heading}`);
      assert.ok(above[0].startsWith(`${file}:3: `), above[0]);
      // The version's own section was added over it, and it was forgotten.
      assert.equal(unreleasedSections((name) => (name === file ? released.replace('## 1.0.0', `${heading}\n\n## 1.0.0`) : released)).length, 1, `${file}: ${heading}, below`);
    }
  }
});

test('run as the release step runs it: it fails and says why while a section is left, and passes without', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-release-'));
  try {
    for (const sub of ['scripts', 'docs']) fs.mkdirSync(path.join(dir, sub));
    fs.copyFileSync(new URL('scripts/release-check.mjs', root), path.join(dir, 'scripts', 'release-check.mjs'));
    const run = () => spawnSync(process.execPath, [path.join(dir, 'scripts', 'release-check.mjs')], { encoding: 'utf8' });
    for (const file of files) fs.writeFileSync(path.join(dir, file), released);
    assert.equal(run().status, 0);
    fs.writeFileSync(path.join(dir, files[2]), released.replace('## 1.1.0', `## ${CHANGELOGS.ja.unreleased}\n\n## 1.1.0`));
    const failed = run();
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /not ready to release:\n {2}docs\/CHANGELOG\.ja\.md:3: /);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('publishing runs the check before anything is staged', () => {
  const steps = fs.readFileSync(new URL('.github/workflows/publish.yml', root), 'utf8');
  const at = steps.indexOf('npm run release:check');
  assert.ok(at > steps.indexOf('Tag must match package.json') && at < steps.indexOf('npm stage publish .'), 'the step is missing or too late');
  assert.equal(JSON.parse(fs.readFileSync(new URL('package.json', root), 'utf8')).scripts['release:check'], 'node scripts/release-check.mjs');
});
