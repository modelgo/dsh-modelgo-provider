/**
 * The one place in this repo that starts Chrome (test/chrome-launch.test.js
 * holds every other file to that). Each Chrome is headless, on a home and a
 * profile of its own in a temporary folder, and never asks the system keychain
 * for anything: on macOS a Chrome on a home without a keychain otherwise puts a
 * dialog on the screen of whoever sits there.
 *
 * It is gone, helper processes and folder included, once `close()` or
 * `runChrome()` is done, and also when this process exits, throws, or gets
 * SIGINT, SIGTERM, SIGHUP or SIGQUIT before that. Any other end leaves it
 * running: SIGKILL, SIGABRT (node out of memory too), SIGUSR2, a crash of node.
 * On Windows only Chrome's main process is ended.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** What every Chrome started here gets, besides its own `--user-data-dir`. Not exported: flags alone do not end a Chrome. */
const CHROME_FLAGS = Object.freeze([
  '--headless=new', '--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update',
  // On macOS a Chrome that is killed otherwise leaves a copy of its code signature's files in the system's temporary area.
  '--disable-features=MacAppCodeSignClone',
]);

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
/** Every Chrome not closed yet: `{ kill, remove }`. */
const open = new Set();
const stopAll = () => {
  for (const { kill } of open) kill();
  for (const { remove } of open) try { remove(); } catch { /* nothing more to do here; the system clears its temporary folder */ }
};
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Whether a process of this group may still do anything. One that ended, but that its parent has not asked about yet, may not. */
const groupRuns = (group) => {
  // Everywhere but on Linux a group of ended processes only cannot be signalled.
  try { process.kill(-group, 0); } catch { return false; }
  if (process.platform !== 'linux') return true;
  return fs.readdirSync('/proc').some((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    let stat;
    try { stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); } catch { return false; } // gone meanwhile
    // After the name, in brackets: state, parent, group, ... and as the 18th the number of threads. The first thread may end (Z) before the others.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return Number(fields[2]) === group && (!/[ZX]/.test(fields[0]) || Number(fields[17]) > 1);
  });
};
/**
 * Wait until a killed group has really ended, for up to 3 seconds: a kill returns before that, and on a busy machine
 * long before. Without the event loop, which an exiting process no longer has.
 */
const groupEnded = (group) => {
  for (const until = performance.now() + 3000; groupRuns(group); pause(5)) if (performance.now() > until) return false;
  return true;
};
const onSignal = (signal) => {
  stopAll();
  // Someone else listening (the test runner, a script's own clean-up) decides how this process ends; alone, it ends as it would have.
  // A listener added with `once` is already off the list here, so its asynchronous work would be cut short: use `on`.
  if (process.listenerCount(signal) > 1) return;
  process.off(signal, onSignal);
  process.kill(process.pid, signal);
};
const watch = (on) => {
  process[on ? 'on' : 'off']('exit', stopAll);
  for (const signal of SIGNALS) process[on ? 'on' : 'off'](signal, onSignal);
};

/**
 * Start a Chrome with these arguments besides {@link CHROME_FLAGS}: `{ child, profile, close }`.
 * Always `await close()` in a `finally`; it may be called twice.
 */
export function startChrome(chrome, args, { stdio = 'ignore' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mgo-chrome-'));
  const profile = path.join(dir, 'profile');
  // A process group of its own (not on Windows), so that its helper processes can be ended with it.
  const grouped = process.platform !== 'win32';
  let child;
  /** Only once nothing is left that could write to it: a folder removed earlier may come back at any time. */
  const remove = () => {
    const ended = !grouped || !child?.pid || groupEnded(child.pid);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (!ended) throw new Error(`Chrome (process group ${child.pid}) is still running after it was killed; ${dir} may come back`);
  };
  try {
    child = spawn(chrome, [...CHROME_FLAGS, `--user-data-dir=${profile}`, ...args], { env: { ...process.env, HOME: dir }, stdio, detached: grouped });
  } catch (error) { remove(); throw error; }
  const gone = new Promise((done) => { child.once('exit', done); child.once('error', done); });
  const kill = () => {
    if (!child.pid) return; // it never started
    try { if (grouped) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { /* already gone */ }
  };
  const entry = { kill, remove };
  if (!open.size) watch(true);
  open.add(entry);
  let closing;
  const close = () => (closing ??= (async () => {
    kill();
    await gone;
    try { remove(); } finally { open.delete(entry); if (!open.size) watch(false); }
  })());
  return { child, profile, close };
}

/** Run a Chrome that ends by itself (`--dump-dom`, `--screenshot`), or is ended after `timeout` ms: `{ code, stdout, stderr, error }`. */
export async function runChrome(chrome, args, { timeout = 60_000 } = {}) {
  const { child, close } = startChrome(chrome, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let timer;
  try {
    const out = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (text) => { out[name] += text; });
    const end = await new Promise((done) => {
      child.once('error', (error) => done({ code: null, error }));
      child.once('close', (code, signal) => done({ code, error: code === 0 ? undefined : new Error(`Chrome ended with ${signal ?? code}`) }));
      timer = setTimeout(() => done({ code: null, error: new Error(`Chrome did not finish in ${timeout} ms`) }), timeout);
    });
    return { ...end, ...out };
  } finally {
    clearTimeout(timer);
    await close();
  }
}
