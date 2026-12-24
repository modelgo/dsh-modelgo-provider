/**
 * Stopping the reading thread without taking DSH down with it.
 *
 * Node 22 and 24 abort the whole process ("close before init") when a thread is
 * ended between the making and the setting up of a Zstandard object, and every
 * frame of a log makes one. So the thread says when it is at a frame, and is
 * only ended when it is not; once asked to stop, it starts no other. The same
 * when DSH itself ends: Node then ends the thread, whatever it is doing.
 */
const STOP = 0;
const BUSY = 1;
/** Ending DSH waits at most this long for the frame being decompressed: well under a millisecond as a rule. */
const EXIT_MS = 1000;

/** The memory both threads look at. */
export const newGate = () => new Int32Array(new SharedArrayBuffer(8));

/** In the reading thread: `work` as it is, refused once a stop has been asked for. */
export const gated = (gate, work) => (...args) => {
  // In this order, and the other way round in askStop: whichever is later sees the other.
  Atomics.store(gate, BUSY, 1);
  try {
    if (Atomics.load(gate, STOP)) throw Object.assign(new Error('stopped'), { code: 'STOPPED' });
    return work(...args);
  } finally {
    Atomics.store(gate, BUSY, 0);
    Atomics.notify(gate, BUSY);
  }
};

/** Ask the thread to stop. Resolves when it may be ended. */
export async function askStop(gate) {
  Atomics.store(gate, STOP, 1);
  while (Atomics.load(gate, BUSY)) await new Promise((done) => { setTimeout(done, 1); });
}

const open = new Set();
const atExit = () => {
  for (const gate of open) Atomics.store(gate, STOP, 1);
  for (const gate of open) Atomics.wait(gate, BUSY, 1, EXIT_MS);
};

/** Hold DSH's end for this thread's frame, until the returned function is called (the thread is gone). */
export function guardExit(gate) {
  if (!open.size) process.on('exit', atExit);
  open.add(gate);
  return () => { if (open.delete(gate) && !open.size) process.off('exit', atExit); };
}
