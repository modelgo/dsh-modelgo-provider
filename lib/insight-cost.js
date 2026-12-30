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

/** A call is counted in an hour begun less than this before it: one hour, and two that clocks go back at most (Troll; one elsewhere). */
const HOUR_SPAN_MS = 3 * 60 * 60_000;

/**
 * Put each of a session's own calls in an hour its tokens are counted in, so that whatever range has the one has the other.
 * An hour takes as many calls as it counted. First those that name theirs: by the hour kept with them, then (0.15.0 and before
 * kept none) by the present clock. Only then the rest, counted in a zone half an hour away, say: in order of time, each in
 * the first such hour with room. One that fits none stays without: another call's hour would give it another call's place.
 */
function placeCalls(calls, hours) {
  const rooms = new Map();
  for (const [key, b] of Object.entries(hours)) {
    const [hour, , model] = JSON.parse(key);
    // Of another provider's calls each is under `none` or `money` (lib/insight-fold.js); what remains are ModelGo's own.
    let own = b.n;
    for (const why in b.none) own -= b.none[why];
    for (const currency in b.money) own -= b.money[currency].n;
    const room = rooms.get(model) ?? rooms.set(model, new Map()).get(model);
    if (own > 0) room.set(hour, (room.get(hour) ?? 0) + own);
  }
  const take = (call, hour) => {
    const room = rooms.get(call.model);
    if (!(room?.get(hour) > 0)) return;
    room.set(hour, room.get(hour) - 1);
    call.hour = hour;
  };
  const unplaced = () => calls.filter((call) => call.hour === undefined).sort((a, b) => a.at - b.at);
  for (const call of calls) if (call.kept <= call.at && call.at - call.kept < HOUR_SPAN_MS) take(call, call.kept);
  // As 0.15.0 counted: by the minutes on the clock, so the second of an hour that comes twice is under the first.
  for (const call of unplaced()) take(call, new Date(call.at).setMinutes(0, 0, 0));
  const rest = unplaced();
  for (const [model, room] of rest.length ? rooms : []) {
    const starts = [...room.keys()].sort((a, b) => a - b);
    let k = 0;
    for (const call of rest) {
      if (call.model !== model) continue;
      while (k < starts.length && (!(room.get(starts[k]) > 0) || call.at - starts[k] >= HOUR_SPAN_MS)) k += 1;
      if (starts[k] <= call.at) take(call, starts[k]);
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
