/** The thread session logs are read in: one job at a time (lib/insight-job.js), asked for by lib/insight-store.js. */
import { parentPort } from 'node:worker_threads';
import { foldFile } from './insight-job.js';

parentPort?.on('message', async ({ n, job }) => {
  try { parentPort.postMessage({ n, done: await foldFile(job) }); } catch (error) {
    // The code alone: a message can name what was being read.
    parentPort.postMessage({ n, failed: String(error?.code ?? error?.name ?? 'FAILED') });
  }
});
