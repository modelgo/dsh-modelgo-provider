/** What the daily compat workflow runs and reports: scripts/compat-matrix.mjs and scripts/compat-issues.mjs. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOT, decide, rangeBody, reports, settled, titles } from '../scripts/compat-issues.mjs';
import { compatMatrix } from '../scripts/compat-matrix.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const MAIN = 'refs/heads/main';
const VERSION = '0.4.0-rc.1';
const RANGE = {
  dsh: VERSION,
  declared: { '@deepseek-ai/dsh-llm': '>=0.2.1', 'engines.dsh': '>=0.2.1', '@deepseek-ai/schemastery': '^3.18.1' },
  dependency: { name: '@deepseek-ai/schemastery', version: '3.21.0', source: 'installed' },
  exitCode: 1,
};

test('the matrix has one entry per version, and placeholders are left out', () => {
  const pinned = ['0.3.0-rc.2', '0.4.0-alpha.3'];
  assert.deepEqual(compatMatrix({ latest: VERSION, alpha: '0.4.0-alpha.3', next: VERSION, stage: '0.0.0-stage.1' }, pinned), {
    include: [{ dsh: VERSION, tags: 'latest, next' }, { dsh: '0.4.0-alpha.3', tags: 'alpha' }, { dsh: '0.3.0-rc.2', tags: 'pinned' }],
    skipped: [{ tag: 'stage', version: '0.0.0-stage.1' }],
  });
  assert.deepEqual(compatMatrix({ a: '0.0.0-x', b: '0.0.0-x', c: '0.0.0-1' }, []), {
    include: [],
    skipped: [{ tag: 'a', version: '0.0.0-x' }, { tag: 'b', version: '0.0.0-x' }, { tag: 'c', version: '0.0.0-1' }],
  });
  // Only 0.0.0-*: an odd or unsupported version is still checked, and reported.
  for (const version of ['0.0.1-rc.1', '0.0.0', '10.0.0-stage.1', '0.5.0-stage.1']) {
    assert.deepEqual(compatMatrix({ stage: version }, []), { include: [{ dsh: version, tags: 'stage' }], skipped: [] }, version);
  }
});

test('only scheduled and manual runs on main report', () => {
  for (const event of ['schedule', 'workflow_dispatch']) assert.equal(reports({ ref: MAIN, event }), true, event);
  for (const event of ['push', 'pull_request', '', undefined]) assert.equal(reports({ ref: MAIN, event }), false, String(event));
  const elsewhere = ['refs/heads/fix/x', 'refs/heads/fix/main', 'refs/heads/main2', 'refs/tags/main', 'refs/pull/1/merge', 'main', '', undefined];
  for (const ref of elsewhere) {
    for (const event of ['schedule', 'workflow_dispatch']) {
      assert.equal(reports({ ref, event }), false, `${event} ${ref}`);
      for (const jobStatus of ['success', 'failure', 'cancelled']) {
        for (const rangeCode of ['0', '1', '2', '3', '']) assert.deepEqual(decide({ ref, event, jobStatus, rangeCode }), { open: [], close: false });
      }
    }
  }
});

test('on main, the results decide what is opened and closed', () => {
  // [job status before the range verdict is enforced, range exit code, opened, closed]
  const cases = [
    ['success', '0', [], true],
    ['success', '1', ['outside'], false],
    ['success', '2', ['failed'], false],
    ['success', '3', ['unchecked'], false],
    ['success', '', [], false],
    ['failure', '0', ['failed'], false],
    ['failure', '1', ['outside'], false],
    ['failure', '2', ['failed'], false],
    ['failure', '3', ['unchecked', 'failed'], false],
    ['failure', '', ['failed'], false],
    ['cancelled', '0', [], false],
    ['cancelled', '1', ['outside'], false],
    ['cancelled', '2', ['failed'], false],
    ['cancelled', '3', ['unchecked'], false],
    ['cancelled', '', [], false],
  ];
  for (const event of ['schedule', 'workflow_dispatch']) {
    for (const [jobStatus, rangeCode, open, close] of cases) {
      assert.deepEqual(decide({ ref: MAIN, event, jobStatus, rangeCode }), { open, close }, `${event} ${jobStatus} ${rangeCode}`);
    }
  }
});

const issue = (number, title, fields = {}) => ({ number, title, state: 'open', pull_request: null, user: { login: BOT }, ...fields });
const failed = titles.failed(VERSION);
const LISTED = [
  issue(1, failed),
  issue(2, `${failed}0`),
  issue(3, titles.failed('0.4.0-rc')),
  issue(4, `Re: ${failed}`),
  issue(5, failed.toLowerCase()),
  issue(6, titles.outside(VERSION)),
  issue(7, titles.unchecked(VERSION)),
  issue(8, failed, { user: { login: 'someone' } }),
  issue(9, failed, { user: { login: 'github-actions' } }),
  issue(10, failed, { user: null }),
  issue(11, failed, { state: 'closed' }),
  issue(12, failed, { pull_request: { url: 'x' } }),
  issue(13, failed),
];

test('a passing run closes only open failure issues of that exact version, opened by the workflow', () => {
  assert.deepEqual(settled(LISTED, VERSION), [1, 13]);
  assert.deepEqual(settled(LISTED, '0.3.0-rc.2'), []);
});

test('the range issue names every declared range once', () => {
  assert.equal(rangeBody(RANGE, 'RUN'), [
    `- DSH 版本：\`${VERSION}\``,
    '- 插件声明的范围：',
    '  - `@deepseek-ai/dsh-llm`、`engines.dsh`：`>=0.2.1`',
    '  - `@deepseek-ai/schemastery`：`^3.18.1`',
    '- 依赖：`@deepseek-ai/schemastery`，查到的版本 `3.21.0`',
    '- 查询来源：installed',
    '- 退出码：1',
    '- 运行记录：RUN',
  ].join('\n'));
  assert.match(rangeBody({ ...RANGE, dependency: { ...RANGE.dependency, version: null } }, 'RUN'), /，没查到版本\n/);
});

const posix = { skip: process.platform === 'win32' && 'the stand-ins are shebang scripts' };

/** Run a script with stand-ins for gh, npm and dsh; no real one can be reached. Returns the gh calls too. */
function runScript(t, name, env, { issues = [], tags = {} } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'modelgo-compat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (base) => path.join(dir, base);
  const put = (command, body) => writeFileSync(file(command), `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  put('gh', `const args = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(file('calls'))}, JSON.stringify(args) + '\\n');
if (args[0] === 'api') console.log(${JSON.stringify(issues.map((item) => JSON.stringify(item)).join('\n'))});`);
  put('npm', `console.log(${JSON.stringify(JSON.stringify(tags))});`);
  put('dsh', "console.log('9.9.9');");
  writeFileSync(file('range.json'), JSON.stringify(RANGE));
  const run = spawnSync(process.execPath, [path.join(root, 'scripts', name)], {
    encoding: 'utf8',
    env: { PATH: dir, GITHUB_OUTPUT: file('output'), GITHUB_STEP_SUMMARY: file('summary'), RANGE_JSON: file('range.json'), ...env },
  });
  const read = (base) => (existsSync(file(base)) ? readFileSync(file(base), 'utf8') : '');
  return { ...run, output: read('output'), summary: read('summary'), calls: read('calls').split('\n').filter(Boolean).map((line) => JSON.parse(line)) };
}

const ENV = {
  DSH: VERSION,
  TAGS: 'latest, next',
  GITHUB_REF: MAIN,
  GITHUB_EVENT_NAME: 'schedule',
  GITHUB_REPOSITORY: 'o/r',
  GITHUB_SERVER_URL: 'https://github.test',
  GITHUB_RUN_ID: '42',
  JOB_STATUS: 'success',
  RANGE_CODE: '0',
};
const RUN_URL = 'https://github.test/o/r/actions/runs/42';
const writes = ({ status, stderr, calls }) => {
  assert.equal(status, 0, stderr);
  return calls.filter(([command]) => command !== 'api');
};

test('off main the script never calls GitHub, pass or fail', posix, (t) => {
  for (const env of [{ JOB_STATUS: 'failure', RANGE_CODE: '' }, { RANGE_CODE: '1' }, {}]) {
    const run = runScript(t, 'compat-issues.mjs', { ...ENV, GITHUB_REF: 'refs/heads/fix/x', GITHUB_EVENT_NAME: 'workflow_dispatch', ...env }, { issues: LISTED });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.calls, []);
    assert.match(run.stdout, /No issue is opened or closed/);
  }
});

test('on main the script opens a missing issue, and closes the settled ones with a link to the run', posix, (t) => {
  const failure = { ...ENV, JOB_STATUS: 'failure' };
  const [[command, verb, ...args], ...more] = writes(runScript(t, 'compat-issues.mjs', failure));
  assert.deepEqual([command, verb, more.length], ['issue', 'create', 0]);
  assert.deepEqual(args.slice(0, 5), ['--repo', 'o/r', '--title', failed, '--body']);
  assert.ok(args[5].includes('`9.9.9`') && args[5].includes('latest, next') && args[5].endsWith(RUN_URL), args[5]);
  assert.deepEqual(writes(runScript(t, 'compat-issues.mjs', failure, { issues: LISTED })), [], 'already open');

  const [outside] = writes(runScript(t, 'compat-issues.mjs', { ...ENV, RANGE_CODE: '1' }));
  assert.deepEqual(outside, ['issue', 'create', '--repo', 'o/r', '--title', titles.outside(VERSION), '--body', rangeBody(RANGE, RUN_URL)]);

  const closed = writes(runScript(t, 'compat-issues.mjs', ENV, { issues: LISTED }));
  assert.deepEqual(closed.map((call) => call.slice(0, 6)), [1, 13].map((n) => ['issue', 'close', String(n), '--repo', 'o/r', '--comment']));
  assert.ok(closed.every((call) => call[6].endsWith(RUN_URL)));
});

test('the matrix script writes the matrix, and names what it skipped in the summary', posix, (t) => {
  const run = runScript(t, 'compat-matrix.mjs', { PINNED: '0.3.0-rc.2' }, { tags: { latest: VERSION, stage: '0.0.0-stage.1' } });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.output.replace(/^matrix=/, '')), { include: [{ dsh: VERSION, tags: 'latest' }, { dsh: '0.3.0-rc.2', tags: 'pinned' }] });
  assert.match(run.summary, /^- Skipped dist-tag `stage` \(DSH `0\.0\.0-stage\.1`\): .*placeholder.*\n$/);
  assert.equal(runScript(t, 'compat-matrix.mjs', {}, { tags: { latest: VERSION } }).summary, '');
});

test('the workflow leaves the matrix and the issues to the scripts', () => {
  const yml = readFileSync(path.join(root, '.github/workflows/compat.yml'), 'utf8');
  assert.doesNotMatch(yml, /\bgh (issue|api)\b|npm view/);
  assert.match(yml, /run: node scripts\/compat-matrix\.mjs/);
  const step = yml.split(/\n(?= {6}- )/).find((text) => /run: .*node scripts\/compat-issues\.mjs/.test(text));
  for (const line of ['if: always()', 'JOB_STATUS: ${{ job.status }}', 'RANGE_CODE: ${{ steps.range.outputs.code }}', 'GH_TOKEN: ${{ github.token }}']) assert.ok(step.includes(line), line);
  assert.ok(yml.indexOf(step) < yml.indexOf('Fail when the range check did not pass'), 'job.status is read before the range verdict is enforced');
});
