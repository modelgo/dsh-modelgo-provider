/**
 * The one place in this repo that starts Chrome (test/chrome-launch.test.js
 * holds every other file to that). Each Chrome is headless, on a home and a
 * profile of its own in a temporary folder, and never asks the system keychain
 * for anything: on macOS a Chrome on a home without a keychain otherwise puts a
 * dialog on the screen of whoever sits there.
 *
 * It is gone, helper processes and folder included, once `close()` or
 * `runChrome()` is done, and also when this process exits, throws or is stopped
 * by a signal before that. Only a SIGKILL of this process cannot be seen from here.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** What every Chrome started here gets, besides its own `--user-data-dir`. */
export const CHROME_FLAGS = Object.freeze([
  '--headless=new', '--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update',
]);

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
/** Every Chrome not closed yet: its `stop`, which kills it and removes its folder without waiting. */
const open = new Set();
const stopAll = () => { for (const stop of open) stop(); };
const onSignal = (signal) => {
  stopAll();
  // Someone else listening (the test runner, a script's own clean-up) decides how this process ends; alone, it ends as it would have.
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
  const remove = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const profile = path.join(dir, 'profile');
  // A process group of its own (not on Windows), so that its helper processes can be ended with it.
  const grouped = process.platform !== 'win32';
  let child;
  try {
    child = spawn(chrome, [...CHROME_FLAGS, `--user-data-dir=${profile}`, ...args], { env: { ...process.env, HOME: dir }, stdio, detached: grouped });
  } catch (error) { remove(); throw error; }
  const gone = new Promise((done) => { child.once('exit', done); child.once('error', done); });
  const kill = () => {
    if (!child.pid) return; // it never started
    try { if (grouped) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { /* already gone */ }
  };
  const stop = () => { kill(); try { remove(); } catch { /* close() tries again, or the system clears its temporary folder */ } };
  if (!open.size) watch(true);
  open.add(stop);
  let closing;
  const close = () => (closing ??= (async () => {
    kill();
    await gone;
    try { remove(); } finally { open.delete(stop); if (!open.size) watch(false); }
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
