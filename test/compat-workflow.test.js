/** What the daily compat workflow runs and reports: scripts/compat-matrix.mjs and scripts/compat-issues.mjs. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOT, decide, failedAgainComment, failedBody, passedComment, rangeBody, reopenable, report, reports, settled, titles } from '../scripts/compat-issues.mjs';
import { compatMatrix, misplaced } from '../scripts/compat-matrix.mjs';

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

test('a placeholder is only wrong on latest and next', () => {
  const { skipped } = compatMatrix({ latest: '0.0.0-a', next: '0.0.0-b', stage: '0.0.0-c', 'next-1': '0.0.0-d' }, []);
  assert.deepEqual(misplaced(skipped).map(({ tag }) => tag), ['latest', 'next']);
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

const closedIssue = (number, closed_at, fields = {}) => issue(number, failed, { state: 'closed', closed_at, ...fields });
const DAY = (n) => `2026-12-${n}T00:00:00Z`;
const NOT_REOPENED = [
  closedIssue(20, DAY(28), { user: { login: 'someone' } }),
  closedIssue(21, DAY(28), { user: null }),
  closedIssue(22, DAY(28), { pull_request: { url: 'x' } }),
  closedIssue(23, DAY(28), { state: 'open' }),
  closedIssue(24, DAY(28), { title: `${failed}0` }),
  closedIssue(25, DAY(28), { title: titles.failed('0.4.0-rc') }),
  closedIssue(26, DAY(28), { title: `Re: ${failed}` }),
  closedIssue(27, DAY(28), { title: titles.outside(VERSION) }),
];

test('a failing run reopens the failure issue of that exact version closed last, if the workflow opened it', () => {
  assert.equal(reopenable([], VERSION), undefined);
  assert.equal(reopenable(NOT_REOPENED, VERSION), undefined);
  assert.equal(reopenable([...NOT_REOPENED, closedIssue(30, DAY(20))], VERSION), 30);
  // By when it was closed, not by number or by its place in the list.
  assert.equal(reopenable([closedIssue(32, DAY(10)), closedIssue(30, DAY(20)), ...NOT_REOPENED, closedIssue(31, DAY(15))], VERSION), 30);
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
function runScript(t, name, env, { issues = [], tags = {}, failOn } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'modelgo-compat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (base) => path.join(dir, base);
  const put = (command, body) => writeFileSync(file(command), `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  put('gh', `const args = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(file('calls'))}, JSON.stringify(args) + '\\n');
if (args[2] === ${JSON.stringify(failOn)}) process.exit(1);
if (args[0] === 'api' && !args.some((arg) => arg.includes('state=closed'))) console.log(${JSON.stringify(issues.map((item) => JSON.stringify(item)).join('\n'))});`);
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
  assert.ok(args[5].includes('`9.9.9`') && args[5].includes('dist-tags: `latest, next`;') && args[5].endsWith(RUN_URL), args[5]);
  assert.deepEqual(writes(runScript(t, 'compat-issues.mjs', failure, { issues: LISTED })), [], 'already open');

  const [outside] = writes(runScript(t, 'compat-issues.mjs', { ...ENV, RANGE_CODE: '1' }));
  assert.deepEqual(outside, ['issue', 'create', '--repo', 'o/r', '--title', titles.outside(VERSION), '--body', rangeBody(RANGE, RUN_URL)]);

  const closed = writes(runScript(t, 'compat-issues.mjs', ENV, { issues: LISTED }));
  assert.deepEqual(closed.map((call) => call.slice(0, 6)), [1, 13].map((n) => ['issue', 'close', String(n), '--repo', 'o/r', '--comment']));
  assert.ok(closed.every((call) => call[6].endsWith(RUN_URL)));
});

const JQ = '.[] | {number, title, state, closed_at, pull_request, user: {login: .user.login}} | tojson';
const LIST_OPEN = ['api', '--paginate', 'repos/o/r/issues?state=open&per_page=100', '--jq', JQ];
const LIST_CLOSED = ['api', 'repos/o/r/issues?state=closed&creator=github-actions%5Bbot%5D&sort=updated&direction=desc&per_page=100', '--jq', JQ];
const FAILURE = { ...ENV, JOB_STATUS: 'failure' };
const create = (title, body) => ['issue', 'create', '--repo', 'o/r', '--title', title, '--body', body];
const reopen = (number) => ['issue', 'reopen', String(number), '--repo', 'o/r', '--comment', failedAgainComment(VERSION, RUN_URL)];
const close = (number) => ['issue', 'close', String(number), '--repo', 'o/r', '--comment', passedComment(VERSION, RUN_URL)];
const newFailure = create(failed, failedBody({ dsh: VERSION, tags: ENV.TAGS, installed: '9.9.9', runUrl: RUN_URL }));

/** `report` with a stand-in for running commands. `fails(args, nth)`: whether the nth such gh call (from 1) fails. */
function runReport(t, env, { open = [], closed = [], fails = () => false } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'modelgo-compat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'range.json'), JSON.stringify(RANGE));
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const calls = [];
  const waits = [];
  const run = (command, args) => {
    if (command === 'dsh') return '9.9.9';
    assert.equal(command, 'gh');
    calls.push(args);
    if (fails(args, calls.filter((call) => call.join() === args.join()).length)) throw new Error('gh failed');
    if (args[0] !== 'api') return '';
    return (args.some((arg) => arg.includes('state=closed')) ? closed : open).map((item) => JSON.stringify(item)).join('\n');
  };
  let failures;
  let error;
  try { failures = report({ ...env, RANGE_JSON: path.join(dir, 'range.json') }, { run, wait: (ms) => waits.push(ms) }); } catch (caught) { error = caught; }
  return { failures, error, calls, waits };
}

test('the issues are read with exactly these calls, the closed ones as one page and only when needed', posix, (t) => {
  assert.deepEqual(runScript(t, 'compat-issues.mjs', ENV).calls, [LIST_OPEN], 'the real script');
  assert.deepEqual(runReport(t, FAILURE).calls, [LIST_OPEN, LIST_CLOSED, newFailure]);
  assert.deepEqual(runReport(t, FAILURE, { open: [issue(1, failed)] }).calls, [LIST_OPEN]);
  // The range issues are never closed automatically, so none is reopened either.
  for (const [RANGE_CODE, title] of [['1', titles.outside(VERSION)], ['3', titles.unchecked(VERSION)]]) {
    const { calls } = runReport(t, { ...ENV, RANGE_CODE }, { closed: [closedIssue(30, DAY(20), { title })] });
    assert.deepEqual(calls, [LIST_OPEN, create(title, rangeBody(RANGE, RUN_URL))]);
  }
});

test('a pull request with the same title does not keep an issue from being opened', (t) => {
  assert.deepEqual(runReport(t, FAILURE, { open: [issue(12, failed, { pull_request: { url: 'x' } })] }).calls.at(-1), newFailure);
});

test('a failing run reopens the last closed issue, and opens one only when there is none', (t) => {
  const last = (closed) => runReport(t, FAILURE, { closed }).calls.slice(2);
  assert.deepEqual(last([]), [newFailure]);
  assert.deepEqual(last(NOT_REOPENED), [newFailure]);
  assert.deepEqual(last([...NOT_REOPENED, closedIssue(30, DAY(20))]), [reopen(30)]);
  assert.deepEqual(last([closedIssue(31, DAY(15)), closedIssue(30, DAY(20))]), [reopen(30)]);
});

test('reading the issues is tried three times, then nothing is opened', (t) => {
  const isList = ([command]) => command === 'api';
  for (const times of [1, 2]) {
    const run = runReport(t, FAILURE, { fails: (args, nth) => isList(args) && nth <= times });
    assert.deepEqual([run.failures, run.calls.at(-1), run.calls.length], [0, newFailure, 2 * (times + 1) + 1]);
    assert.equal(run.waits.length, 2 * times);
    assert.ok(run.waits.every((ms) => ms > 0 && ms <= 10_000));
  }
  const down = runReport(t, FAILURE, { fails: isList });
  assert.match(down.error.message, /gh failed/);
  assert.deepEqual(down.calls, [LIST_OPEN, LIST_OPEN, LIST_OPEN]);
  // Whether there is one to reopen is unknown: better nothing until the next run than a duplicate.
  const half = runReport(t, FAILURE, { fails: (args) => args.join() === LIST_CLOSED.join() });
  assert.deepEqual([half.failures, half.calls], [1, [LIST_OPEN, LIST_CLOSED, LIST_CLOSED, LIST_CLOSED]]);
});

test('an operation that fails is not repeated, does not stop the others, and is counted', (t) => {
  const both = { ...FAILURE, RANGE_CODE: '3' };
  const unchecked = create(titles.unchecked(VERSION), rangeBody(RANGE, RUN_URL));
  const opened = runReport(t, both, { fails: (args) => args.includes(titles.unchecked(VERSION)) });
  assert.deepEqual([opened.failures, opened.calls], [1, [LIST_OPEN, unchecked, LIST_CLOSED, newFailure]]);
  const closing = runReport(t, ENV, { open: LISTED, fails: (args) => args[2] === '1' });
  assert.deepEqual([closing.failures, closing.calls], [1, [LIST_OPEN, close(1), close(13)]]);
  assert.equal(runReport(t, ENV, { open: LISTED, fails: ([command]) => command === 'issue' }).failures, 2);
});

test('the script exits 1 when an operation failed, after trying the rest', posix, (t) => {
  const run = runScript(t, 'compat-issues.mjs', ENV, { issues: LISTED, failOn: '1' });
  assert.equal(run.status, 1);
  assert.deepEqual(run.calls, [LIST_OPEN, close(1), close(13)]);
});

test('a placeholder on latest or next fails the matrix script, with the reason in the summary', posix, (t) => {
  for (const tag of ['latest', 'next']) {
    const run = runScript(t, 'compat-matrix.mjs', { PINNED: '0.3.0-rc.2' }, { tags: { [tag]: '0.0.0-x', stage: '0.0.0-y', alpha: VERSION } });
    assert.equal(run.status, 1, tag);
    const [wrong, skipped] = run.summary.split('\n');
    assert.ok(wrong.startsWith(`- Failed: dist-tag \`${tag}\` points at DSH \`0.0.0-x\`.`), wrong);
    assert.match(skipped, /^- Skipped dist-tag `stage`/);
  }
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
