// Flies a list of blind test flights, several at once, and hands back every one of them or fails.
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { PilotFailure } from '../../src/blind/round';
import { CONDITIONS, type FlownFlight, type LabUnit } from '../../src/lab';
import type { BlindMessage, BlindWorkerData } from './fly';

export interface BlindRun {
  flown: Required<FlownFlight>[];
  failures: PilotFailure[];
}

/**
 * The flights of a round, condition by condition. No two flights in the same building are in the air at once, so
 * a pilot cannot tell its other self about it through how busy the machine is.
 */
export function roundUnits(count: number, base: number): LabUnit[] {
  return CONDITIONS.flatMap((c) => Array.from({ length: count }, (_, j) => ({ condition: c.id, seed: base + j })));
}

export function flyBlind(setup: BlindWorkerData, units: readonly LabUnit[], opts: { jobs?: number; log?: (line: string) => void } = {}): Promise<BlindRun> {
  const jobs = Math.max(1, Math.min(opts.jobs ?? availableParallelism(), units.length));
  return new Promise((done, fail) => {
    const run: BlindRun = { flown: [], failures: [] };
    const workers: Worker[] = [];
    let next = 0;
    let over = false;
    let logged = Date.now();
    const close = (error?: Error): void => {
      if (over) return;
      over = true;
      void Promise.all(workers.map((w) => w.terminate())).then(() => (error ? fail(error) : done(run)));
    };
    for (let i = 0; i < jobs; i++) {
      const w = new Worker(new URL('../lab/worker.mjs', import.meta.url), {
        workerData: { ...setup, fly: fileURLToPath(new URL('./fly.ts', import.meta.url)), root: fileURLToPath(new URL('../..', import.meta.url)) },
      });
      workers.push(w);
      w.on('error', (e) => close(e instanceof Error ? e : new Error(String(e))));
      w.on('exit', (code) => close(new Error(`a worker stopped with code ${code}`)));
      w.on('message', (m: BlindMessage) => {
        if (over) return;
        if (m.type === 'error') return close(new Error(m.message));
        if (m.type === 'flown') {
          run.flown.push(m.flown);
          if (m.failure) run.failures.push(m.failure);
          if (Date.now() - logged > 15_000 || run.flown.length === units.length) {
            logged = Date.now();
            opts.log?.(`  ${run.flown.length}/${units.length} flights`);
          }
          if (run.flown.length === units.length) return close();
        }
        const unit = units[next++];
        if (unit) w.postMessage(unit);
      });
    }
  });
}
