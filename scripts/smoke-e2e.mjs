#!/usr/bin/env node
/**
 * End-to-end smoke test on the real engine, against a local mock of the
 * ModelGo gateway.
 *
 * Packs this repo, installs it into an isolated headless profile, points the
 * site at the mock, and runs one real `dsh` task per wire protocol:
 *
 *   gpt-5            → POST /v1/chat/completions
 *   claude-sonnet-5  → POST /v1/messages
 *
 * then the optional parts, each from a fresh config:
 *
 *   defaults            → no image tool in any request
 *   a hidden model      → still answers a conversation that uses it
 *   a broken pickerMarks → the plugin loads all the same
 *   a huge maxTokens    → held to the ceiling on both protocols, one cap in each request
 *   refused for money   → asked once, and recorded under the same code on both protocols
 *   image tool on       → the tool is offered, by itself or to `run_code` programs (DSH's Agent mode), runs, and saves the picture
 *   pictures for models that cannot see → read_image works for one, the picture goes to the seeing model only, once
 *   a fixed temperature → another plugin's call with temperature 0.2 reaches kimi-k3.2-flash without it, gpt-5 with it
 *   list prices         → read from the mock catalog without the key, kept on disk
 *   session logs        → the Insight reader, inside the host and from the files, agrees with the usage records
 *
 * This proves what unit tests cannot: the plugin loads inside the host, the
 * route registers, each request leaves on the protocol the site advertises for
 * that model, and the key is sent and never printed.
 * No real key is used and nothing reaches the network.
 *
 *   node scripts/smoke-e2e.mjs
 *   DSH_BIN="npx -y @deepseek-ai/dsh@0.2.2-rc.1" node scripts/smoke-e2e.mjs
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { summarizeInsight } from '../lib/insight-summary.js';
import { MOCK_KEY, imageToolIn, samplePng, startMockGateway } from './mock-gateway.mjs';
import { pack } from './pack.mjs';

const exec = promisify(execFile);
const [dshBin, ...dshArgs] = (process.env.DSH_BIN ?? 'dsh').split(' ');
let refuse;
let chat;
const BLIND = 'deepseek-v4-pro';
const mock = await startMockGateway({ refuse: () => refuse, chat: (body) => chat?.(body), models: ['gpt-5', 'claude-sonnet-5', 'kimi-k3.2-flash', BLIND], listing: { [BLIND]: { input_modalities: ['text'] } }, thinkMs: 60, usage: { input: 5, cached: 7, written: 40, output: 9, reasoning: 2 } });
const { origin, seen } = mock;

const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-modelgo-e2e-'));
const work = path.join(root, 'work');
await mkdir(work);
const env = { ...process.env, DSH_HOME: path.join(root, 'dsh-home'), NO_COLOR: '1', MODELGO_API_KEY: MOCK_KEY };
const dsh = (args) => exec(dshBin, [...dshArgs, ...args], { env, cwd: work, maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });
const patchFile = path.join(env.DSH_HOME, 'profiles', 'headless', 'cordis.patch.yml');
const configure = (model, { picker, imageTool, models, pickerMarks, vision } = {}) => writeFile(patchFile, [
  '- id: modelgo',
  '  config:',
  '    sites:',
  `      modelgo: ${JSON.stringify({ baseURL: origin, ...(picker ? { picker } : {}), ...(models ? { models } : {}) })}`,
  ...(pickerMarks !== undefined ? [`    pickerMarks: ${JSON.stringify(pickerMarks)}`] : []),
  ...(imageTool ? [`    imageTool: ${JSON.stringify(imageTool)}`] : []),
  ...(vision ? [`    vision: ${JSON.stringify(vision)}`] : []),
  '- id: agent-default-model',
  `  config: { provider: modelgo, model: ${model} }`,
  '',
].join('\n'));

/** One real task; checks what must hold for every one of them. */
const task = async (label, prompt) => {
  seen.length = 0;
  const run = await dsh(['--profile', 'headless', prompt]).catch((error) => error);
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  // A plugin that fails to link (e.g. a named import the host dropped) shows up here first.
  assert.doesNotMatch(output, /did not activate|failed to import/, `${label}: the plugin did not load.\n${output.slice(-2000)}`);
  assert.doesNotMatch(output, /mgk_smoke/, `${label}: the key value leaked into the output`);
  assert.ok(seen.every((s) => (s.download || s.catalog ? !s.authorization : s.key === MOCK_KEY)), `${label}: a request went out without the key, or a download or the price catalog got it`);
  return { stdout: run.stdout ?? '', output, calls: seen.filter((s) => s.method === 'POST') };
};

try {
  const { tarball } = await pack(root);
  await dsh(['plugin', '--profile', 'headless', 'add', '--workspace-root', tarball]);

  const cases = [
    { model: 'gpt-5', route: '/v1/chat/completions', reply: 'pong-chat' },
    { model: 'claude-sonnet-5', route: '/v1/messages', reply: 'pong-messages' },
  ];
  for (const c of cases) {
    await configure(c.model);
    const { stdout, output, calls } = await task(c.model, 'Reply with the single word ping.');
    assert.match(stdout, new RegExp(c.reply), `${c.model}: expected the mock reply.\n${output.slice(-2000)}`);
    assert.ok(calls.length > 0 && calls.every((s) => s.route === c.route && s.model === c.model),
      `${c.model}: unexpected model requests ${JSON.stringify(calls.map(({ route, model }) => ({ route, model })))}`);
    assert.ok(calls.every((s) => !imageToolIn(s.body)), `${c.model}: the image tool was offered without being switched on`);
    console.log(`ok: modelgo/${c.model} → ${c.route} (${seen.length} requests, no image tool)`);
  }

  // The price list is read inside the real host, without the key, and kept for the next start.
  const prices = JSON.parse(await readFile(path.join(env.DSH_HOME, 'plugin-data', 'dsh-modelgo-provider', 'prices-modelgo.json'), 'utf8'));
  assert.equal(prices.prices['gpt-5']?.output, 10, 'the catalog prices were not read');
  console.log(`ok: list prices read from the catalog (${Object.keys(prices.prices).length} priced models), without the key`);

  // Each finished call is recorded for the usage page: counts and estimate, no conversation.
  const usageText = await readFile(path.join(env.DSH_HOME, 'plugin-data', 'dsh-modelgo-provider', 'usage-modelgo.jsonl'), 'utf8');
  const usage = usageText.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
  for (const c of cases) assert.ok(usage.some((row) => row.m === c.model && row.i > 0 && row.o > 0), `${c.model}: no usage record`);
  // Cache writes and thinking tokens on both protocols, which this DSH and its pi-ai do not all pass on (lib/adapter.js).
  assert.ok(usage.every((row) => row.i === 5 && row.cr === 7 && row.cw === 40 && row.o === 9), `the token counts are not the ones reported: ${usageText}`);
  assert.ok(usage.every((row) => row.rk === 2), `thinking tokens are missing: ${usageText}`);
  assert.ok(usage.every((row) => typeof row.s === 'string' && row.s), 'a usage record has no session id');
  assert.doesNotMatch(usageText, /pong|ping|mgk_/, 'a usage record holds conversation text or the key');
  // Timing (0.7.0): measured around the real host's stream; a normal end records no failure kind.
  assert.ok(usage.every((row) => Number.isInteger(row.d) && row.d >= 0 && (row.ft === undefined || row.ft <= row.d)), `a usage record has no timing: ${usageText}`);
  assert.ok(usage.some((row) => Number.isInteger(row.ft)), 'no record has a first-output time');
  assert.ok(usage.every((row) => row.x === undefined), 'a call that ended normally is recorded as failed');
  // Input breakdown and response phases: counts only, from the request the real host built.
  assert.ok(usage.every((row) => row.b && Object.values(row.b).every((n) => Number.isInteger(n) && n > 0)), `a usage record has no input breakdown: ${usageText}`);
  // A helper call (a session title) carries the conversation as its producer's injected context, not as the user's message.
  assert.ok(usage.every((row) => row.b.sp > 0 && (row.p || row.b.um > 0)), `the system prompt or the user's message is missing from a breakdown: ${usageText}`);
  assert.ok(usage.some((row) => row.b.td > 0), `no breakdown has tool definitions: ${usageText}`);
  assert.ok(usage.every((row) => Array.isArray(row.sg) && row.sg.length === 3 && row.sg.every(Number.isInteger)), `a usage record has no response phases: ${usageText}`);
  assert.doesNotMatch(usageText, /user wants/, 'a usage record holds the model\'s thinking');
  // The Messages reply thinks, pauses, then writes, pauses: both phases are measured inside the real host.
  assert.ok(usage.some((row) => row.m === 'claude-sonnet-5' && !row.p && row.sg[0] >= 40 && row.sg[1] >= 40), `thinking and text were not told apart: ${usageText}`);
  console.log(`ok: ${usage.length} calls recorded for the usage page (models, tokens, session ids, timing, input breakdown ${JSON.stringify(usage[0].b)}, phases ${JSON.stringify(usage.map((row) => row.sg))}; no text)`);

  await configure('gpt-5', { picker: { showNew: true, hidden: ['gpt-5'] } });
  const hidden = await task('hidden model', 'Reply with the single word ping.');
  assert.match(hidden.stdout, /pong-chat/, `a hidden model must keep answering.\n${hidden.output.slice(-2000)}`);
  console.log('ok: a model hidden from the picker still answers');

  // A logo and label setting written wrong counts as the default; DSH would otherwise not load the plugin at all.
  for (const pickerMarks of [{ enabled: 'nope' }, 'off']) {
    await configure('gpt-5', { pickerMarks });
    const broken = await task('broken pickerMarks', 'Reply with the single word ping.');
    assert.match(broken.stdout, /pong-chat/, `pickerMarks ${JSON.stringify(pickerMarks)} must not stop the plugin.\n${broken.output.slice(-2000)}`);
  }
  console.log('ok: a broken pickerMarks setting does not stop the plugin');

  // However large a number the user writes, no request asks for more than 128,000. The mock does not list the new model: 128,000 of context
  // is assumed, and pi-ai leaves room for the input in that.
  const CAPS = ['max_tokens', 'max_completion_tokens', 'max_output_tokens'];
  for (const [model, field, most] of [['brand-new-model', 'max_completion_tokens', undefined], ['claude-sonnet-5', 'max_tokens', 128_000]]) {
    await configure(model, { models: [{ id: model, maxTokens: 1_000_000 }] });
    const { output, calls } = await task(`${model} with a huge maxTokens`, 'Reply with the single word ping.');
    const caps = calls.map(({ body }) => Object.fromEntries(CAPS.filter((name) => name in body).map((name) => [name, body[name]])));
    assert.ok(caps.every((cap) => Object.keys(cap).length === 1 && cap[field] <= 128_000) && caps.some((cap) => (most ? cap[field] === most : cap[field] > 32_768)), `${model}: ${JSON.stringify(caps)}\n${output.slice(-2000)}`);
    console.log(`ok: ${model} with maxTokens 1,000,000 → ${field} ${Math.max(...caps.map((cap) => cap[field]))}`);
  }

  // Refused for want of money: DSH asks once, and the plugin gives it the same code whichever protocol said so.
  const recorded = async () => (await readFile(path.join(env.DSH_HOME, 'plugin-data', 'dsh-modelgo-provider', 'usage-modelgo.jsonl'), 'utf8')).split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
  for (const c of cases) for (const why of ['reservation_exceeds_funds', 'member_budget_limit_reached']) {
    await configure(c.model);
    const before = (await recorded()).length;
    refuse = why;
    const { calls } = await task(`${c.model} refused`, 'Reply with the single word ping.');
    refuse = undefined;
    assert.equal(calls.filter((s) => s.route === c.route && s.tools.length).length, 1, `${c.model}: a refused turn was sent again`);
    const rows = (await recorded()).slice(before).filter((row) => !row.p);
    assert.deepEqual(rows.map((row) => [row.m, row.x, row.xc]), [[c.model, 'error', 'QUOTA']], `${c.model} ${why}: ${JSON.stringify(rows)}`);
    console.log(`ok: ${c.model} refused (${why}) → asked once, QUOTA`);
  }

  const imagesDir = path.join(env.DSH_HOME, 'plugin-data', 'dsh-modelgo-provider', 'images');
  for (const { model, route, files } of [
    { model: 'gpt-image-2', route: '/v1/images/generations', files: 1 },
    { model: 'doubao-seedream-5.0-pro', route: '/v1/images/generations', files: 2 },
    { model: 'unified-image-demo', route: '/v1/modelgo/images', files: 3 },
  ]) {
    await configure('gpt-5', { imageTool: { enabled: true, model } });
    const { stdout, output, calls } = await task(model, 'draw a sunset');
    const offer = calls.map((s) => imageToolIn(s.body)).find(Boolean);
    assert.ok(offer, `${model}: the image tool was not offered`);
    const images = calls.filter((s) => s.route === route);
    assert.deepEqual(images.map((s) => s.model), [model], `${model}: expected exactly one image request.\n${output.slice(-2000)}`);
    assert.match(stdout, /image-done/, `${model}: the turn did not finish.\n${output.slice(-2000)}`);
    const told = calls.at(-1).body.messages.at(-1);
    assert.match(JSON.stringify(told), /modelgo-\d{8}-\d{6}-[0-9a-f]{6}-1\.png/, `${model}: the model was not told where the picture is`);
    const saved = await readdir(imagesDir);
    assert.equal(saved.length, files, `${model}: expected ${files} saved pictures, found ${saved}`);
    assert.ok((await stat(path.join(imagesDir, saved[0]))).size > 1000);
    console.log(`ok: image tool with ${model} → ${route}, called ${offer === 'tool' ? 'directly' : 'by a program'}, picture saved`);
  }

  await configure('gpt-5', { imageTool: { enabled: false, model: 'gpt-image-2' } });
  const off = await task('image tool off', 'draw a sunset');
  assert.ok(off.calls.every((s) => !imageToolIn(s.body) && s.route === '/v1/chat/completions'), 'switched off again, the tool must be gone');
  console.log('ok: switched off again, the tool is gone');

  // A model that takes no pictures reads one from disk: DSH's own check lets it, and only the seeing model gets the picture.
  await writeFile(path.join(work, 'shot.png'), samplePng(320, 200));
  chat = (body) => {
    if (!body.tools?.length) return { text: body.model === 'gpt-5' ? 'notes: a green hill' : 'title' };
    if (body.messages.some((m) => m.role === 'tool')) return { text: 'vision-done' };
    const args = { file_path: path.join(work, 'shot.png') };
    return { call: body.tools.some((tool) => tool.function.name === 'read_image') ? { name: 'read_image', args } : { name: 'run_code', args: { code: `inspect(await tools.read_image(${JSON.stringify(args)}));`, description: 'Look at the picture' } } };
  };
  for (const enabled of [true, false]) {
    await configure(BLIND, { vision: { enabled, model: 'gpt-5' } });
    const { stdout, output, calls } = await task(`pictures ${enabled ? 'on' : 'off'}`, 'What is in shot.png?');
    assert.match(stdout, /vision-done/, `the turn did not finish.\n${output.slice(-2000)}`);
    const withPicture = calls.filter(({ body }) => /data:image|"type":"image/.test(JSON.stringify(body))).map(({ model }) => model);
    assert.deepEqual(withPicture, enabled ? ['gpt-5'] : [], `who got the picture.\n${output.slice(-2000)}`);
    const told = JSON.stringify(calls.filter(({ model, tools }) => model === BLIND && tools.length).at(-1).body.messages);
    assert.equal(told.includes('notes: a green hill'), enabled, told.slice(-1500));
    if (enabled) assert.deepEqual((await recorded()).filter((row) => row.p === 'modelgo-vision').map((row) => row.m), ['gpt-5'], 'the reading is in the usage records');
    console.log(enabled ? `ok: ${BLIND} reads a picture through gpt-5: one call, recorded` : 'ok: switched off again, no picture goes anywhere');
  }
  chat = undefined;

  // Another plugin's calls through DSH's model service, as an extension makes them. The mock refuses kimi-k3 models any temperature but 1.
  await configure('kimi-k3.2-flash');
  const answers = path.join(root, 'sampling.json');
  const caller = path.join(root, 'caller.mjs');
  await writeFile(caller, `
import { writeFile } from 'node:fs/promises';
export const name = 'sampling-caller';
export const inject = ['llm'];
export async function apply(ctx) {
  const ask = async (model, extra) => {
    let last;
    // The ModelGo route may register after this plugin starts.
    for (const until = Date.now() + 20000; Date.now() < until; await new Promise((done) => setTimeout(done, 100))) {
      try {
        for await (const chunk of ctx.llm.stream({ provider: 'modelgo', model, messages: [{ role: 'user', content: [{ type: 'text', text: 'sampling' }] }], maxTokens: 1024, purpose: 'extension', ...extra })) if (chunk.type === 'finish') last = chunk.reason;
        if (last?.failure?.code !== 'NO_ADAPTER') return last;
      } catch (error) { last = { kind: 'thrown', message: String(error) }; }
    }
    return last;
  };
  const out = [];
  for (const model of ['kimi-k3.2-flash', 'gpt-5']) for (const extra of [{ temperature: 0.2 }, { temperature: 0, reasoningEffort: 'low' }]) out.push([model, extra.temperature, await ask(model, extra)]);
  await writeFile(${JSON.stringify(answers)}, JSON.stringify(out));
}
`);
  await writeFile(patchFile, `${(await readFile(patchFile, 'utf8')).replace(JSON.stringify({ baseURL: origin }), JSON.stringify({ baseURL: origin, models: [{ id: 'kimi-k3.2-flash' }, { id: 'gpt-5' }] }))}- insert:\n    - id: sampling-caller\n      name: ${JSON.stringify(caller)}\n`);
  const kimi = await task('kimi-k3.2-flash', 'Reply with the single word ping.');
  assert.match(kimi.stdout, /pong-chat/, `kimi-k3.2-flash did not answer.\n${kimi.output.slice(-2000)}`);
  const ended = JSON.parse(await readFile(answers, 'utf8'));
  assert.deepEqual(ended.map(([model, temperature, reason]) => [model, temperature, reason?.kind]), [['kimi-k3.2-flash', 0.2, 'stop'], ['kimi-k3.2-flash', 0, 'stop'], ['gpt-5', 0.2, 'stop'], ['gpt-5', 0, 'stop']], JSON.stringify(ended));
  const sampled = (model) => kimi.calls.filter((s) => s.model === model);
  assert.ok(sampled('kimi-k3.2-flash').length >= 3 && sampled('kimi-k3.2-flash').every(({ body }) => !('temperature' in body)), 'a temperature was sent to a model that fixes it');
  assert.deepEqual(sampled('gpt-5').map(({ body }) => body.temperature), [0.2, 0], 'the temperature another model was asked for did not reach it');
  console.log('ok: temperature 0.2 and 0 left out for kimi-k3.2-flash, passed on for gpt-5');

  // The Insight tab's reader inside the real host, over the logs this DSH wrote: through the host's storage service as this version offers it.
  const found = path.join(root, 'insight.json');
  const probe = path.join(root, 'probe.mjs');
  await writeFile(probe, `
import { writeFile } from 'node:fs/promises';
import { InsightStore } from ${JSON.stringify(new URL('../lib/insight-store.js', import.meta.url).href)};
export const name = 'insight-probe';
export const inject = ['sessionPersistence'];
export async function apply(ctx) {
  const errors = [];
  const read = async (persistence, dir) => {
    const store = new InsightStore({ dir, persistence: () => persistence, onError: (error) => errors.push(String(error?.stack ?? error)) });
    await store.refresh(); await store.settled(); store.close();
    return { sessions: store.sessions(), progress: store.progress(), files: [...store.listed.values()].filter((s) => s.file).length };
  };
  const service = ctx.sessionPersistence;
  // The same storage with its files unnamed, as DSH 0.2.1 lists it: read through the host.
  const unnamed = { list: async () => (await service.list()).map(({ location, ...snap }) => snap), open: (...args) => service.open(...args) };
  const out = { given: await read(service, ${JSON.stringify(path.join(root, 'insight-a'))}), host: await read(unnamed, ${JSON.stringify(path.join(root, 'insight-b'))}), errors };
  await writeFile(${JSON.stringify(found)}, JSON.stringify(out));
}
`);
  await writeFile(patchFile, `${await readFile(patchFile, 'utf8')}- insert:\n    - id: insight-probe\n      name: ${JSON.stringify(probe)}\n`);
  const rows = (await recorded()).filter((row) => row.xc !== 'QUOTA');
  await task('insight', 'Reply with the single word ping.');
  const insight = JSON.parse(await readFile(found, 'utf8'));
  assert.deepEqual(insight.errors, []);
  // Of the calls a session made itself: a helper's (its title) is not in its log, nor is one that was refused.
  const own = rows.filter((row) => !row.p);
  const tokens = (list) => list.reduce((sum, row) => sum + row.i + row.o + row.cr + row.cw, 0);
  for (const [way, { sessions, progress }] of Object.entries({ given: insight.given, host: insight.host })) {
    const ids = new Set(own.map((row) => row.s));
    const read = summarizeInsight(sessions.filter(({ id }) => ids.has(id)), { range: 'all', usage: rows.map((row) => ({ ...row, c: 1, cur: 'USD' })) });
    assert.equal(progress.failed + progress.large + progress.bad, 0, `${way}: ${JSON.stringify(progress)}`);
    assert.equal(read.total.calls, own.length, `${way}: calls`);
    assert.equal(read.total.tokens, tokens(own), `${way}: tokens`);
    assert.equal(read.parts.reduce((sum, part) => sum + part.tokens, 0), read.total.tokens, `${way}: parts`);
    // Every call finds its own record (lib/insight-cost.js): this DSH writes down the tokens and times that takes.
    assert.deepEqual([read.modelgo.unpriced, read.unmatched ?? 0], [0, rows.filter((row) => row.p && ids.has(row.s)).length], `${way}: a call without its record`);
  }
  assert.doesNotMatch(JSON.stringify(insight), /pong|sunset|single word|mgk_/, 'the Insight summary holds conversation text or the key');
  console.log(`ok: ${insight.given.sessions.length} session logs read inside the host (${insight.given.files} from their files, the rest through the host), same calls and tokens as the usage record, each call with its own record`);
} finally {
  mock.close();
  if (!process.env.KEEP_SMOKE_DIR) await rm(root, { recursive: true, force: true });
  else console.log(`kept ${root}`);
}
