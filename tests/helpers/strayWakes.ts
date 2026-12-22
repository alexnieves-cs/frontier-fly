import { Worker } from 'node:worker_threads';
import { vi } from 'vitest';

/**
 * Wakes both sides of a pilot sandbox (scripts/bench/sandbox.ts) all the time from a third thread, the way a
 * late notify does now and then on a busy machine. `firstCall` makes one call, which shows where the counters are.
 */
export async function strayWakes(firstCall: () => void): Promise<{ stop(): Promise<unknown> }> {
  const notify = vi.spyOn(Atomics, 'notify');
  firstCall();
  const ctrl = notify.mock.calls[0]![0] as unknown as Int32Array;
  notify.mockRestore();
  const worker = new Worker(
    `const { workerData: c, parentPort } = require('node:worker_threads');
     parentPort.postMessage('on');
     for (;;) { Atomics.notify(c, 0); Atomics.notify(c, 1); }`,
    { eval: true, workerData: ctrl },
  );
  await new Promise((on) => worker.once('message', on));
  return { stop: () => worker.terminate() };
}
