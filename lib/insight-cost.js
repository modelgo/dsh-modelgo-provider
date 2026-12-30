/**
 * Which record of the usage file belongs to which call in a session's log: the log has no money in it, and the
 * file knows nothing of what the log counts.
 *
 * A record is a call's own when both are of the same session and model, hold the same four token counts (one
 * report of the gateway, noted in two places), and the record's time, the request's start, lies in the time the
 * log gives the call. So a failed attempt, a title or another hour's call never stands in for one, whatever else
 * was called then; and as all calls and all records are paired before any range is looked at, a call has the
 * same cost in every range. What fits nothing is said to be left over, not put somewhere near.
 */
import { nameOf } from './insight-fold.js';

/** The log's clock and the record's are the same computer's, read a moment apart; one set right in between may put a record this far outside its call. */
const NEAR_MS = 5000;
const COMPACTION = 'compaction';

const group = (map, key) => map.get(key) ?? map.set(key, { calls: [], rows: [] }).get(key);
const keyOf = (id, squeezed, model, i, o, cr, cw) => JSON.stringify([id, squeezed, model, i ?? 0, o ?? 0, cr ?? 0, cw ?? 0]);

/** Pair one group's records with its calls, each used once: with the call it lies in, then with the nearest. */
function pair({ calls, rows }) {
  calls.sort((a, b) => a.from - b.from || a.to - b.to);
  rows.sort((a, b) => a.t - b.t);
  const found = new Map();
  const used = new Set();
  for (const near of [0, NEAR_MS]) {
    let first = 0;
    for (const row of rows) {
      if (found.has(row)) continue;
      // Records come in order of time: a call that ended before this one is behind all that follow.
      while (first < calls.length && (used.has(calls[first]) || calls[first].to + near < row.t)) first += 1;
      let best, least = Infinity;
      for (let k = first; k < calls.length && calls[k].from - near <= row.t; k += 1) {
        const call = calls[k];
        const off = Math.max(call.from - row.t, row.t - call.to, 0);
        if (!used.has(call) && off <= near && (off < least || (off === least && call.to < best.to))) { best = call; least = off; }
      }
      if (best) { used.add(best); found.set(row, best); }
    }
  }
  return found;
}

/**
 * Put each of a session's own calls in an hour its tokens are counted in, so that whatever range has the one has the other.
 * The hour kept with a call is that one. Without it (or with one that is not among the hours: a damaged file) the call was
 * counted by 0.15.0 or before, by the minutes on the clock: the second of an hour that comes twice is under the first. The
 * clock is the present one; counted in a zone half an hour away, that hour is not there, and it is the last begun before the
 * call. An hour takes as many calls as it counted; a call that no hour has counted gets none.
 */
function placeCalls(calls, hours) {
  const models = new Map();
  for (const [key, b] of Object.entries(hours)) {
    const [hour, , model] = JSON.parse(key);
    // Of another provider's calls each is under `none` or `money` (lib/insight-fold.js); what remains are ModelGo's own.
    let room = b.n;
    for (const why in b.none) room -= b.none[why];
    for (const currency in b.money) room -= b.money[currency].n;
    if (!(room > 0)) continue;
    const byHour = models.get(model) ?? models.set(model, new Map()).get(model);
    const slot = byHour.get(hour) ?? byHour.set(hour, { hour, room: 0 }).get(hour);
    slot.room += room;
  }
  const put = (call, slot) => { if (!(slot?.room > 0)) return false; slot.room -= 1; call.hour = slot.hour; return true; };
  const rest = new Map();
  for (const call of calls) if (!put(call, models.get(call.model)?.get(call.kept))) (rest.get(call.model) ?? rest.set(call.model, []).get(call.model)).push(call);
  for (const [model, list] of rest) {
    const byHour = models.get(model);
    if (!byHour) continue;
    const slots = [...byHour.values()].sort((a, b) => a.hour - b.hour);
    // Those begun by the time of the call, the latest on top; both lists are gone through once.
    const begun = [];
    let next = 0;
    for (const call of list.sort((a, b) => a.at - b.at)) {
      while (next < slots.length && slots[next].hour <= call.at) begun.push(slots[next++]);
      if (put(call, byHour.get(new Date(call.at).setMinutes(0, 0, 0)))) continue;
      while (begun.length && !begun.at(-1).room) begun.pop();
      while (next < slots.length && !slots[next].room) next += 1;
      put(call, begun.at(-1) ?? slots[next]);
    }
  }
}

/**
 * @param sessions - `[{ id, sum }]`; `sum.calls`: ModelGo's own calls (lib/insight-fold.js).
 * @param usage - rows of the usage record.
 * @returns `{ calls, left }`: every own call as `{ id, hour, row? }` (`hour`, the one its tokens are counted in; undefined when
 *   they are in none, and its row is then left over), and the rows that cost something in one of these sessions but are no call
 *   counted from its log (a title, an attempt cut off). Rows of other sessions are in neither.
 */
export function pairCosts(sessions, usage) {
  const groups = new Map();
  const calls = [];
  const known = new Set();
  for (const { id, sum } of sessions) {
    known.add(id);
    const mine = [];
    for (const [model, from, to, i, o, cr, cw, squeezed, kept] of sum.calls ?? []) {
      // A compaction is counted when its summary is there.
      const call = { id, hour: undefined, model, kept, at: squeezed ? to : from, from, to };
      mine.push(call);
      group(groups, keyOf(id, squeezed ? 1 : 0, model, i, o, cr, cw)).calls.push(call);
    }
    placeCalls(mine, sum.hours ?? {});
    for (const call of mine) calls.push(call);
  }
  const left = [];
  for (const row of usage) {
    if (!known.has(row.s)) continue;
    // An attempt that failed before anything was reported cost nothing and is in no log.
    if (row.x && !(row.i || row.o || row.cr || row.cw)) continue;
    const mine = row.p === undefined || row.p === COMPACTION ? groups.get(keyOf(row.s, row.p === COMPACTION ? 1 : 0, nameOf(row.m) ?? 'other', row.i, row.o, row.cr, row.cw)) : undefined;
    if (mine) mine.rows.push(row); else if (row.c > 0) left.push(row);
  }
  for (const one of groups.values()) {
    if (!one.rows.length) continue;
    const found = pair(one);
    for (const row of one.rows) { const call = found.get(row); if (call) call.row = row; if (call?.hour === undefined && row.c > 0) left.push(row); }
  }
  return { calls, left };
}
