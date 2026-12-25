/**
 * Chrome is started in one place, scripts/chrome.mjs, which keeps it away from
 * the system keychain and ends it however the caller ends. A stand-in for
 * Chrome is enough here: it notes how it was started, starts a helper process
 * as Chrome does, and stays.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME_FLAGS, runChrome, startChrome } from '../scripts/chrome.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const KEYCHAIN_OFF = ['--use-mock-keychain', '--password-store=basic'];

/** What in this text starts a Chrome without scripts/chrome.mjs. */
const bypasses = (text) => [
  // Every use of a headless Chrome needs one of these two; startChrome gives both.
  /--headless\b(?!-)/, /--user-data-dir\b/,
  /\b(?:spawn|exec|execFile)(?:Sync)?\(\s*[^,)]*chrom(?:e|ium)/i,
  /\b(?:puppeteer|playwright)\b/i,
].flatMap((pattern) => text.match(pattern)?.[0] ?? []);

const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const file = path.join(dir, entry.name);
  if (entry.isDirectory()) return ['node_modules', '.git'].includes(entry.name) ? [] : files(file);
  return entry.isFile() && /\.(?:[cm]?[jt]s|sh|ya?ml)$|^package\.json$/.test(entry.name) ? [path.relative(ROOT, file).split(path.sep).join('/')] : [];
});

test('Chrome is started by scripts/chrome.mjs only, with the system keychain switched off', () => {
  for (const flag of KEYCHAIN_OFF) assert.ok(CHROME_FLAGS.includes(flag), flag);
  const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
  const others = files(ROOT).filter((file) => !['scripts/chrome.mjs', 'test/chrome-launch.test.js'].includes(file));
  const found = others.flatMap((file) => bypasses(read(file)).map((what) => `${file}: ${what}`));
  assert.deepEqual(found, [], 'start Chrome with startChrome or runChrome of scripts/chrome.mjs instead');
  // The scan does read the files that draw with Chrome.
  const users = others.filter((file) => /\b(?:startChrome|runChrome)\(/.test(read(file)));
  for (const file of ['scripts/render-banner.mjs', 'scripts/render-promo.mjs', 'test/support/render.js']) assert.ok(users.includes(file), file);
});

test('the scan notices the ways around scripts/chrome.mjs, and nothing else', () => {
  for (const text of ["spawn(chrome, ['about:blank'])", "spawnSync(\n  chromePath(), args)", "execFile('/usr/bin/chromium', args)", 'execSync(`"${CHROME}" --version`)', "const args = ['--headless=new'];", "'--headless'", '`--user-data-dir=${dir}`', "import puppeteer from 'puppeteer-core';"]) assert.notDeepEqual(bypasses(text), [], text);
  for (const text of ["dsh(['--profile', 'headless', 'hi'])", "startChrome(chrome, ['about:blank'])", 'await runChrome(chrome, [])', "spawn('cwebp', args)", "// real Chrome"]) assert.deepEqual(bypasses(text), [], text);
});

const posix = { skip: process.platform === 'win32' ? 'the stand-in is a script with a #! line' : false };
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-launch-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const fake = path.join(scratch, 'chrome');
// SIGTERM is ignored, as by a Chrome that hangs. `--fake-end` ends it by itself.
fs.writeFileSync(fake, `#!${process.execPath}
const args = process.argv.slice(2);
process.on('SIGTERM', () => {});
const helper = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
const profile = args.find((arg) => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
require('node:fs').mkdirSync(profile, { recursive: true });
process.stdout.write(JSON.stringify({ args, home: process.env.HOME, profile, pids: [process.pid, helper.pid] }) + '\\n');
if (args.includes('--fake-end')) process.exit(0);
setInterval(() => {}, 1000);
`, { mode: 0o755 });

const runs = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
/** The stand-in, its helper and its folder are gone (a killed process stays listed for a moment). */
const assertGone = async ({ pids, home }) => {
  for (let i = 0; i < 500 && (pids.some(runs) || fs.existsSync(home)); i += 1) await new Promise((done) => setTimeout(done, 10));
  assert.deepEqual(pids.filter(runs), [], 'processes left');
  assert.equal(fs.existsSync(home), false, 'folder left');
};
const firstLine = async (stream) => { let text = ''; for await (const chunk of stream) { text += chunk; if (text.includes('\n')) break; } return JSON.parse(text); };

test('Chrome gets the flags, a home and a profile of its own, and is gone with its helpers when it ends or runs out of time', posix, async () => {
  const ended = await runChrome(fake, ['--fake-end', 'about:blank']);
  assert.equal(ended.error, undefined);
  const seen = JSON.parse(ended.stdout);
  for (const flag of [...KEYCHAIN_OFF, 'about:blank']) assert.ok(seen.args.includes(flag), flag);
  assert.notEqual(seen.home, process.env.HOME);
  assert.equal(path.dirname(seen.profile), seen.home);
  await assertGone(seen);

  // Long enough for the stand-in to have said who it is.
  const late = await runChrome(fake, [], { timeout: 3000 });
  assert.match(late.error.message, /did not finish in 3000 ms/);
  await assertGone(JSON.parse(late.stdout));

  const missing = await runChrome(path.join(scratch, 'no-such-chrome'), []);
  assert.equal(missing.error.code, 'ENOENT');
});

test('close() ends Chrome when the caller throws, and leaves no listener behind', posix, async () => {
  const listeners = () => ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP'].map((name) => process.listenerCount(name));
  const before = listeners();
  let seen;
  await assert.rejects(async () => {
    const browser = startChrome(fake, [], { stdio: ['ignore', 'pipe', 'ignore'] });
    try { seen = await firstLine(browser.child.stdout); assert.fail('a failed assertion'); } finally { await browser.close(); await browser.close(); }
  }, /a failed assertion/);
  await assertGone(seen);
  assert.deepEqual(listeners(), before);
});

test('Chrome does not outlive a process that exits, throws or is stopped before closing it', posix, async () => {
  const script = path.join(scratch, 'caller.mjs');
  fs.writeFileSync(script, `import { startChrome } from ${JSON.stringify(new URL('../scripts/chrome.mjs', import.meta.url).href)};
const { child } = startChrome(${JSON.stringify(fake)}, [], { stdio: ['ignore', 'pipe', 'ignore'] });
child.stdout.once('data', (line) => process.stdout.write(line, () => {
  if (process.argv[2] === 'exit') process.exit(3);
  if (process.argv[2] === 'throw') throw new Error('not caught');
}));
`);
  for (const [how, code, signal] of [['exit', 3, null], ['throw', 1, null], ['SIGINT', null, 'SIGINT'], ['SIGTERM', null, 'SIGTERM'], ['SIGHUP', null, 'SIGHUP']]) {
    const caller = spawn(process.execPath, [script, how], { stdio: ['ignore', 'pipe', 'ignore'] });
    const end = once(caller, 'exit');
    const seen = await firstLine(caller.stdout);
    if (how.startsWith('SIG')) caller.kill(how);
    assert.deepEqual(await end, [code, signal], how);
    await assertGone(seen);
  }
});
