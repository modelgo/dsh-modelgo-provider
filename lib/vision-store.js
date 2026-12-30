/**
 * What picture reading keeps on this computer: the readings, so that a picture is not paid for twice, and which call read
 * what, for the line under a reply. JSON Lines in the plugin's data directory, readable only by the user and shared by every
 * DSH process. A line is one of
 *
 *   { k: 'r', id, a, m, text, cut?, t }     a reading: its key, the attachment, the seeing model, the notes
 *   { k: 'p', at, id | why, t }             a place in a conversation (a picture in a message): its reading, or why it has none
 *   { k: 'c', n, s, u, ...call }            something to say under turn `u` of session `s` (lib/vision.js `note`)
 *
 * A place keeps its reading for good: the text in an old message must stay the same, or the conversation's cached prompt is
 * lost, and a picture that failed or was left out is not tried again by itself. Losing the file costs money, never an answer:
 * whatever goes wrong here is logged and the readings of this process stay in memory.
 */
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Kept this long, and never more than this much; over it, the older half goes. */
export const KEEP_MS = 90 * 24 * 60 * 60 * 1000;
export const KEEP_BYTES = 8 * 1024 * 1024;
/** While DSH runs on, old lines are looked for once a day. */
const TRIM_MS = 24 * 60 * 60 * 1000;
const line = (row) => `\n${JSON.stringify(row)}\n`;

export class VisionStore {
  /** @param options.file - the file; `onError(error)`; `now` - injectable clock. */
  constructor({ file, onError = () => {}, now = Date.now, keepBytes = KEEP_BYTES }) {
    Object.assign(this, { file, onError, now, keepBytes, queue: Promise.resolve(), epoch: 0 });
    this.empty();
  }

  empty() { this.readings = new Map(); this.places = new Map(); this.calls = new Map(); this.latest = new Map(); this.at = 0; this.inode = undefined; }

  take(row) {
    if (!row || typeof row !== 'object') return;
    if (row.k === 'r' && typeof row.id === 'string' && typeof row.text === 'string' && row.text) { this.readings.set(row.id, row); this.latest.set(row.a, row); }
    else if (row.k === 'p' && typeof row.at === 'string') this.places.set(row.at, row);
    else if (row.k === 'c' && typeof row.n === 'string') this.calls.set(row.n, row);
  }

  /** One thing at a time: a read never runs into a write or a clear. */
  next(task) {
    const run = this.queue.then(task).catch((error) => this.onError(error));
    this.queue = run;
    return run;
  }

  /** Read what this process has not seen yet: everything the first time, then what another process added. */
  sync() {
    return this.next(async () => {
      const now = await stat(this.file).catch((error) => { if (error.code === 'ENOENT') return undefined; throw error; });
      // Cleared elsewhere: what was read before is forgotten here too.
      if (!now) { if (this.inode !== undefined) this.empty(); return; }
      if (now.ino !== this.inode || now.size < this.at) { this.empty(); this.inode = now.ino; }
      const first = this.at === 0;
      if (now.size === this.at) { if (this.now() - this.trimmed >= TRIM_MS) await this.trim(now.size); return; }
      const file = await open(this.file, 'r');
      let read;
      try {
        read = Buffer.alloc(now.size - this.at);
        read = read.subarray(0, (await file.read(read, 0, read.length, this.at)).bytesRead);
      } finally { await file.close(); }
      // A line still being written is left for the next look.
      const whole = read.lastIndexOf(10) + 1;
      for (const text of read.subarray(0, whole).toString('utf8').split('\n')) {
        if (!text.trim()) continue;
        try { this.take(JSON.parse(text)); } catch { /* a line cut short */ }
      }
      this.at += whole;
      if (first || now.size > this.keepBytes || this.now() - this.trimmed >= TRIM_MS) await this.trim(now.size);
    });
  }

  rows() { return [...this.readings.values(), ...this.places.values(), ...this.calls.values()].sort((a, b) => (a.t ?? 0) - (b.t ?? 0)); }

  /** Old lines go, and the older half when there is too much. */
  async trim(size) {
    this.trimmed = this.now();
    const since = this.trimmed - KEEP_MS;
    const all = this.rows();
    let kept = all.filter((row) => row.t >= since);
    if (size > this.keepBytes) {
      let room = this.keepBytes / 2;
      const from = kept.findLastIndex((row) => { room -= Buffer.byteLength(line(row)); return room < 0; });
      kept = kept.slice(from + 1);
    }
    if (kept.length === all.length && size <= this.keepBytes) return;
    const next = `${this.file}.${randomUUID()}.tmp`;
    const text = kept.map(line).join('');
    try {
      await writeFile(next, text, { mode: 0o600, flag: 'wx' });
      await rename(next, this.file);
    } catch (error) { await rm(next, { force: true }).catch(() => {}); throw error; }
    this.empty();
    for (const row of kept) this.take(row);
    const now = await stat(this.file);
    this.inode = now.ino;
    this.at = Buffer.byteLength(text);
  }

  /** Remember rows, here at once and on disk soon. `epoch`: only while nothing was cleared since then. */
  add(rows, epoch = this.epoch) {
    if (epoch !== this.epoch || !rows.length) return this.queue;
    const dated = rows.map((row) => ({ t: this.now(), ...row }));
    for (const row of dated) this.take(row);
    return this.next(async () => {
      if (epoch !== this.epoch) return;
      await mkdir(path.dirname(this.file), { recursive: true });
      await appendFile(this.file, dated.map(line).join(''), { mode: 0o600 });
      // Its own lines are read again with the next look, which changes nothing.
      this.inode ??= (await stat(this.file)).ino;
    });
  }

  /** Delete everything kept. Throws when the file could not be deleted. */
  async clear() {
    this.epoch += 1;
    let failed;
    await this.next(async () => {
      try { await rm(this.file, { force: true }); } catch (error) { failed = error; }
      this.empty();
    });
    if (failed) throw failed;
  }
}
