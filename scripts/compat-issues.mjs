#!/usr/bin/env node
/**
 * The compat workflow's issues for one DSH version: open or reopen one when the
 * check failed, close the failure issue when it passed.
 *
 * Only runs on main count, scheduled or started by hand. A run on any other
 * branch tests that branch, so its failure stays in the run: issues are public.
 *
 * Opened, unless an open issue already has the title:
 *   - range check exit code 1: "DSH <version> 超出插件声明的支持范围". The e2e run is
 *     then expected to fail and gets no issue of its own.
 *   - range check exit code 3: "DSH <version>：没能核对依赖版本"
 *   - anything else failed, or the range check gave no result (code 2):
 *     "Compat check failed on DSH <version>". Passing runs close this one, so when
 *     there is a closed one the latest is reopened: a version that fails now and
 *     then keeps one issue.
 * Closed, with a comment that links the run, when everything passed: open issues
 * titled exactly "Compat check failed on DSH <version>" that this workflow's own
 * account opened. No other issue is ever touched.
 *
 * Reading the issue list is tried three times. Opening and closing is not, since
 * a lost answer could mean it was done; one that fails does not stop the others,
 * and the script then exits 1.
 *
 * Reads the environment the workflow gives it:
 *   DSH, TAGS      the version, and the dist-tags that point at it
 *   JOB_STATUS     job.status so far: success, failure or cancelled
 *   RANGE_CODE     exit code of check-dsh-range.mjs, empty when it did not run
 *   RANGE_JSON     file with its --json output, read for codes 1 and 3
 *   GH_TOKEN and GitHub's own GITHUB_* variables
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The account GITHUB_TOKEN acts as. A person cannot take it: logins have no brackets. */
export const BOT = 'github-actions[bot]';

export const titles = {
  outside: (dsh) => `DSH ${dsh} 超出插件声明的支持范围`,
  unchecked: (dsh) => `DSH ${dsh}：没能核对依赖版本`,
  failed: (dsh) => `Compat check failed on DSH ${dsh}`,
};

/** Whether a run may open and close issues. */
export const reports = ({ ref, event }) => ref === 'refs/heads/main' && (event === 'schedule' || event === 'workflow_dispatch');

/**
 * What to do about one version, before looking at which issues exist.
 * @returns `{ open, close }`: `open` lists keys of `titles`; `close` is whether its failure issue is settled.
 */
export function decide({ ref, event, jobStatus, rangeCode }) {
  if (!reports({ ref, event })) return { open: [], close: false };
  const open = [];
  if (rangeCode === '1') open.push('outside');
  if (rangeCode === '3') open.push('unchecked');
  if ((jobStatus === 'failure' && rangeCode !== '1') || rangeCode === '2') open.push('failed');
  return { open, close: jobStatus === 'success' && rangeCode === '0' };
}

/** A failure issue of exactly this version, opened by this workflow. */
const isOwnFailure = (issue, dsh) => !issue.pull_request && issue.user?.login === BOT && issue.title === titles.failed(dsh);

/** The numbers of the open issues a passing run closes. `issues` as GitHub's REST API lists them, pull requests included. */
export const settled = (issues, dsh) => issues
  .filter((issue) => issue.state === 'open' && isOwnFailure(issue, dsh))
  .map((issue) => issue.number);

/** The number of the closed failure issue a failing run reopens: the one closed last. None: undefined. */
export const reopenable = (issues, dsh) => issues
  .filter((issue) => issue.state === 'closed' && isOwnFailure(issue, dsh))
  .sort((a, b) => Date.parse(b.closed_at) - Date.parse(a.closed_at))[0]?.number;

/** Issues are public, so this is built from the fields of `range`, never from output. */
export function rangeBody(range, runUrl) {
  const byRange = Object.groupBy(Object.entries(range.declared), ([, declared]) => declared);
  return [
    `- DSH 版本：\`${range.dsh}\``,
    '- 插件声明的范围：',
    ...Object.entries(byRange).map(([declared, names]) => `  - ${names.map(([name]) => `\`${name}\``).join('、')}：\`${declared}\``),
    `- 依赖：\`${range.dependency.name}\`，${range.dependency.version ? `查到的版本 \`${range.dependency.version}\`` : '没查到版本'}`,
    `- 查询来源：${range.dependency.source}`,
    `- 退出码：${range.exitCode}`,
    `- 运行记录：${runUrl}`,
  ].join('\n');
}

export const failedBody = ({ dsh, tags, installed, runUrl }) =>
  `The end-to-end run on main failed on DSH \`${dsh}\` (dist-tags: \`${tags}\`; \`dsh --version\`: \`${installed}\`): ${runUrl}`;

export const failedAgainComment = (dsh, runUrl) => `The compat check on main fails on DSH \`${dsh}\` again, so this is reopened automatically: ${runUrl}`;

export const passedComment = (dsh, runUrl) => `The compat check on main passes on DSH \`${dsh}\` again, so this is closed automatically: ${runUrl}`;

/** Pauses before the second and the third try at reading an issue list. */
const RETRY_WAITS = [2000, 5000];

const execute = (command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const pause = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const reason = (error) => String(error.message).split('\n')[0];

/**
 * Do what one run calls for.
 * @param env - see the top of this file.
 * @param options.run - runs a command, returns its output and throws when it fails; for tests.
 * @param options.wait - for tests.
 * @returns how many of the operations failed; throws when the open issues could not be read.
 */
export function report(env, { run = execute, wait = pause } = {}) {
  const { DSH: dsh, GITHUB_REPOSITORY: repo } = env;
  if (!dsh || !repo) throw new Error('DSH and GITHUB_REPOSITORY must be set');
  const where = { ref: env.GITHUB_REF, event: env.GITHUB_EVENT_NAME };
  if (!reports(where)) {
    console.log(`No issue is opened or closed: this is a ${where.event} run on ${where.ref}, not a scheduled or manual run on main.`);
    return 0;
  }
  const { open, close } = decide({ ...where, jobStatus: env.JOB_STATUS, rangeCode: env.RANGE_CODE });
  if (!open.length && !close) {
    console.log('Nothing to open or close.');
    return 0;
  }

  const runUrl = `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`;
  // The list, not the search: the search index lags behind and matches loosely. One issue per line.
  const list = (query, ...flags) => {
    const args = ['api', ...flags, `repos/${repo}/issues?${query}`, '--jq', '.[] | {number, title, state, closed_at, pull_request, user: {login: .user.login}} | tojson'];
    for (let attempt = 0; ; attempt += 1) {
      try {
        return run('gh', args).split('\n').filter(Boolean).map((line) => JSON.parse(line));
      } catch (error) {
        if (attempt >= RETRY_WAITS.length) throw error;
        console.log(`Could not read the issues, trying again: ${reason(error)}`);
        wait(RETRY_WAITS[attempt]);
      }
    }
  };
  const issues = list('state=open&per_page=100', '--paginate');

  const openIssue = (kind) => {
    const title = titles[kind](dsh);
    if (issues.some((issue) => !issue.pull_request && issue.title === title)) {
      console.log(`Already open: ${title}`);
      return;
    }
    let body;
    if (kind === 'failed') {
      // One page of this workflow's own, last changed first: enough, and it does not grow with the repository.
      const number = reopenable(list(`state=closed&creator=${encodeURIComponent(BOT)}&sort=updated&direction=desc&per_page=100`), dsh);
      if (number) {
        run('gh', ['issue', 'reopen', String(number), '--repo', repo, '--comment', failedAgainComment(dsh, runUrl)]);
        console.log(`Reopened #${number}: ${title}`);
        return;
      }
      let installed = 'unknown';
      try { installed = run('dsh', ['--version']) || installed; } catch { /* not installed, or it does not start */ }
      body = failedBody({ dsh, tags: env.TAGS, installed, runUrl });
    } else body = rangeBody(JSON.parse(readFileSync(env.RANGE_JSON, 'utf8')), runUrl);
    console.log(run('gh', ['issue', 'create', '--repo', repo, '--title', title, '--body', body]));
  };
  const closeIssue = (number) => {
    run('gh', ['issue', 'close', String(number), '--repo', repo, '--comment', passedComment(dsh, runUrl)]);
    console.log(`Closed #${number}: ${titles.failed(dsh)}`);
  };

  let failures = 0;
  const operations = [...open.map((kind) => () => openIssue(kind)), ...(close ? settled(issues, dsh) : []).map((number) => () => closeIssue(number))];
  for (const operation of operations) {
    try { operation(); } catch (error) {
      failures += 1;
      console.error(`::error::An issue could not be opened, reopened or closed: ${reason(error)}`);
    }
  }
  return failures;
}

/** Whether this file is what `node` was started with, also through a symlink. */
function startedDirectly() {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (startedDirectly()) process.exitCode = report(process.env) ? 1 : 0;
