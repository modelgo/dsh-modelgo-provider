/**
 * Why ModelGo refused a call: for want of money, or because it did not take the key (`keyRefusedIn`).
 *
 * Want of money is read from the gateway's own structured error and nothing else:
 * `error.metadata.error_code`, `error_class` or the number that goes with it (`app_error_id`), which must not contradict
 * each other, and `reason` for what it is about the balance. A sentence is never read, and what is not known here
 * stays unknown: nobody is sent to top up on a guess.
 *
 * The gateway sets money aside for the whole output cap before a call runs, and holds budgets to that sum too. So a
 * refusal does not say whether nothing is left, or only too little for this request.
 */
import { createHmac, randomBytes } from 'node:crypto';

/** The refusals that are the user's own money or limits, each with its `app_error_id`. All come with HTTP 402. */
const IDS = Object.freeze({
  billing_insufficient: 4021,
  api_key_limit_reached: 4022,
  workspace_budget_limit_reached: 4023,
  member_budget_limit_reached: 4024,
  key_budget_limit_reached: 4025,
});
/** `error_code`, by the class it stands for. A key's own limit has none. */
const CODES = Object.freeze({
  TENANT_BALANCE_INSUFFICIENT: 'billing_insufficient',
  WORKSPACE_BUDGET_LIMIT_REACHED: 'workspace_budget_limit_reached',
  MEMBER_BUDGET_LIMIT_REACHED: 'member_budget_limit_reached',
  KEY_BUDGET_LIMIT_REACHED: 'key_budget_limit_reached',
});
const SHORT = 'reservation_exceeds_funds';
const HELD = 'temporary_hold';
/**
 * What a refusal is told as: the classes, with the balance told apart. Whether an empty balance comes with
 * `reservation_exceeds_funds` or with no reason differs between releases of the gateway: neither says for sure that
 * something is left, or that nothing is. Only `temporary_hold` is certain: calls under way hold the money.
 */
export const REASONS = Object.freeze([...Object.keys(IDS), SHORT, HELD]);
/** Not about money: ModelGo did not take the key (HTTP 401). */
export const KEY_REFUSED = 'key_refused';
const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : undefined);

/** The class an answer names, or undefined: another failure, or one whose code, class and number do not agree. */
function classOf({ error_code: code, error_class: cls, app_error_id: id, reason }) {
  const coded = typeof code === 'string' && Object.hasOwn(CODES, code) ? CODES[code] : undefined;
  // An integer, or the same written in digits. Anything else (a list, an object, true) is no number.
  const number = Number.isInteger(id) ? id : typeof id === 'string' && /^\d{1,9}$/.test(id) ? Number(id) : undefined;
  const numbered = number === undefined ? undefined : Object.keys(IDS).find((name) => IDS[name] === number) ?? 'unknown';
  const named = cls === null ? undefined : cls;
  const [first, ...others] = [coded, named, numbered].filter((one) => one !== undefined);
  if (first === undefined) return reason === SHORT ? 'billing_insufficient' : undefined;
  return typeof first === 'string' && Object.hasOwn(IDS, first) && others.every((one) => one === first) ? first : undefined;
}

/**
 * @param status - the HTTP status of the answer.
 * @param error - the `error` object of the gateway's answer.
 * @returns one of {@link REASONS}, or undefined: another failure, or one that does not say.
 */
export function refusalOf(status, error) {
  const metadata = object(object(error)?.metadata);
  if (status !== 402 || !metadata) return undefined;
  const found = classOf(metadata);
  if (found !== 'billing_insufficient') return found;
  if (metadata.shortfall_cause === HELD) return HELD;
  return metadata.reason === SHORT ? SHORT : found;
}

/**
 * The same, from a failed chat call as the SDK renders it: `402: {…}`, `402 {…}` or `modelgo API error (402): {…}`,
 * the JSON being the answer's body or its `error` object. Anything else, a body cut short included, is not read.
 * @param failure - `{ message, status? }`; where DSH gives the status, it is the one that counts.
 */
export function refusalIn(failure) {
  const [, named, leading, json] = /^(?:[\w.-]{1,40} API error \((\d{3})\): ?|(\d{3}):? ?)?(\{[\s\S]*\})\s*$/.exec(typeof failure?.message === 'string' ? failure.message : '') ?? [];
  if (!json) return undefined;
  const said = named ?? leading;
  const status = failure.status ?? Number(said);
  if (said !== undefined && Number(said) !== status) return undefined;
  let body;
  try { body = JSON.parse(json); } catch { return undefined; }
  const error = object(body.error) ?? body;
  // An HTTP status inside that is another one than outside: two that disagree.
  if (Number.isInteger(error.code) && error.code >= 100 && error.code < 600 && error.code !== status) return undefined;
  return refusalOf(status, error);
}

/** Whether a failed chat call was the key not being taken: by the HTTP status, given apart or at the head of the text. A 403 is about something else than the key. */
export function keyRefusedIn(failure) {
  if (failure?.status !== undefined) return failure.status === 401;
  return /^(?:[\w.-]{1,40} API error \(401\)|401\b)/.test(typeof failure?.message === 'string' ? failure.message : '');
}

/**
 * Which failures of this plugin's own calls were such refusals. DSH keeps a failure's text, a code of its own and
 * maybe the status, and nothing that says who refused or why; adding that to the text would show it to people and to
 * the model. So the text goes on exactly as it came, and the page asks here about a failure it sees.
 *
 * Kept in memory only, as a digest of the text and of where it happened (a session, a tool call): never the text.
 * What was not noted, by another provider's failure say, or before DSH started, has no answer.
 */
export class Refusals {
  /** @param options.now - injectable clock, for tests. */
  constructor({ now = Date.now, max = 500, ttlMs = 24 * 60 * 60 * 1000 } = {}) {
    Object.assign(this, { now, max, ttlMs, salt: randomBytes(32), held: new Map() });
  }

  digest(where, text) { return createHmac('sha256', this.salt).update(JSON.stringify([where, text])).digest('base64'); }

  /** @param where - `{ sessionId }` of a chat call, `{ callId }` of a tool call. */
  note(where, text, refusal) {
    const place = placeOf(where);
    if (!place || typeof text !== 'string' || !(REASONS.includes(refusal) || refusal === KEY_REFUSED)) return;
    const id = this.digest(place, text);
    this.held.delete(id);
    this.held.set(id, { refusal, at: this.now() });
    // Oldest first: a Map keeps the order things were noted in.
    for (const [old, { at }] of this.held) {
      if (this.held.size <= this.max && this.now() - at < this.ttlMs) break;
      this.held.delete(old);
    }
  }

  /** @returns the reason noted for that very text at that place, or undefined. */
  of(where, text) {
    const place = placeOf(where);
    const hit = place && typeof text === 'string' ? this.held.get(this.digest(place, text)) : undefined;
    return hit && this.now() - hit.at < this.ttlMs ? hit.refusal : undefined;
  }
}
const placeOf = (where) => ['sessionId', 'callId'].filter((kind) => typeof where?.[kind] === 'string' && where[kind]).map((kind) => `${kind}:${where[kind]}`)[0];

/**
 * A chat stream; `onRefusal(message, refusal)` hears of a failure that was such a refusal, before the failure goes on.
 * DSH tells a used-up quota by the words of an error, and knows OpenAI's but not those the gateway uses on the Messages
 * API: there it would show the whole JSON. Such a refusal therefore always goes on under DSH's own code for it, which DSH
 * shows as one sentence; its text, and every other chunk, goes on as it came.
 */
export async function* watched(source, onRefusal) {
  for await (const chunk of source) {
    let out = chunk;
    try {
      const failure = chunk?.type === 'finish' && chunk.reason?.kind === 'error' ? chunk.reason.failure : undefined;
      const refusal = failure && refusalIn(failure);
      if (refusal) {
        if (failure.code !== 'QUOTA') out = { ...chunk, reason: { ...chunk.reason, failure: { ...failure, code: 'QUOTA' } } };
        onRefusal?.(failure.message, refusal);
      } else if (failure && keyRefusedIn(failure)) onRefusal?.(failure.message, KEY_REFUSED);
    } catch { /* a chunk that cannot be read goes on as it came */ }
    yield out;
  }
}
