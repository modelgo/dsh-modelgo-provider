/**
 * "Continue with this one": a new conversation that already holds the question and the answer, written the way DSH's own
 * chat import writes one. Nothing is sent to a model.
 *
 * DSH up to 0.3 takes the history with `agents.create`, 0.4 with `sessionData.create` and `agents.createFromData`. A DSH
 * that has neither, or does not accept the history, gets no conversation from here: the page then opens an empty one
 * with the question in the message box.
 */
import { randomUUID } from 'node:crypto';

/** The format all supported releases of DSH write (0.2.1 to 0.4.1). Another one is taken from an open session, or refused by DSH. */
const FORMAT = 4;
const TITLE_BYTES = 80;

/** The question as a title, within DSH's own limit: without one DSH would ask a model for it. */
export function titleOf(question) {
  const text = question.replace(/\s+/g, ' ').trim();
  if (Buffer.byteLength(text) <= TITLE_BYTES) return text;
  let out = '';
  for (const char of text) { if (Buffer.byteLength(out + char) > TITLE_BYTES - 3) break; out += char; }
  return `${out.trimEnd()}…`;
}

/** The conversation's log: one finished turn. */
export function seedOf({ question, answer, provider, model, askedAt, answeredAt, id = randomUUID }) {
  const events = [];
  const add = (time, type, data, more) => events.push({ type, data, ...more, seq: events.length, time });
  const at = { turn: 1, step: 1 };
  const surface = { surfaceOp: 'append' };
  add(askedAt, 'turn/start', { turn: 1 });
  add(askedAt, 'step/start', at);
  // An empty head, which DSH replaces with its own system prompt at the first message.
  add(askedAt, 'system/message', { ...at, message: { id: id(), role: 'system', content: [], source: { kind: 'system-prompt' } } }, surface);
  add(askedAt, 'user/message', { id: id(), role: 'user', content: [{ type: 'text', text: question }], source: { kind: 'user' } }, surface);
  add(answeredAt, 'assistant/message', { ...at, message: { id: id(), role: 'assistant', content: [{ type: 'text', text: answer }], source: { kind: 'model', provider, model } }, stream: [] }, surface);
  add(answeredAt, 'step/end', at);
  add(answeredAt, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
  add(answeredAt, 'session/title', { title: titleOf(question), messageSeqs: [], source: { kind: 'user' } });
  return events;
}

/**
 * @param host - `service(name)`: DSH's services, each may be missing.
 * @param options.near - the conversation last looked at: the new one goes into the same workspace, else into the first.
 * @returns the new conversation's id, or undefined where DSH cannot do it.
 */
export async function continueWith({ service }, { question, answer, provider, model, askedAt, answeredAt, near }) {
  const agents = service('agents');
  const registry = service('workspaceRegistry');
  const workspaces = registry?.list?.() ?? [];
  const workspace = workspaces.find((one) => near && one.sessionIds?.includes(near)) ?? workspaces[0];
  // From 0.4 the folder belongs to the workspace's environment.
  const cwd = workspace && (workspace.path ?? registry.environments?.mainDirectory?.(workspace.defaultEnvironmentId));
  if (!cwd || typeof workspace.attachSession !== 'function') return undefined;
  const seed = seedOf({ question, answer, provider, model, askedAt, answeredAt });
  const sessionId = `session-${randomUUID()}`;
  const data = service('sessionData');
  let handle;
  if (typeof agents?.createFromData === 'function' && typeof data?.create === 'function') {
    const version = agents.list?.()[0]?.session?.header?.version ?? FORMAT;
    const written = await data.create({ version, id: sessionId, createdAt: askedAt, cwd, isSeeded: false }, { seed });
    handle = await agents.createFromData(written, { mode: 'create' });
  } else if (typeof agents?.create === 'function') {
    handle = await agents.create({ sessionId, meta: { cwd }, seed, agentOptions: { provider, model } });
  } else return undefined;
  // Written: the page opens it as it opens any other.
  await handle.dispose();
  await workspace.attachSession(sessionId);
  return sessionId;
}
