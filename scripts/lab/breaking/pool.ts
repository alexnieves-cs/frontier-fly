// A pool of worker threads that fly breaking-point units for one pilot. Results come back in the order asked for.
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { BreakingUnit, FlownUnit } from '../../../src/lab/breaking';
import type { LabFlight, LabSetup } from '../../../src/lab/flight';
import type { BreakingWorkerSetup } from './fly';

type Reply = { type: 'ready' } | { type: 'flight'; unit: BreakingUnit; flight: LabFlight } | { type: 'error'; unit?: BreakingUnit; message: string };

export class FlightPool {
  private readonly workers: Worker[];
  private readonly ready: Promise<void>[];

  constructor(pilot: string, setup: LabSetup, jobs: number) {
    const workerData: BreakingWorkerSetup = { fly: fileURLToPath(new URL('./fly.ts', import.meta.url)), pilot, setup };
    this.workers = Array.from({ length: jobs }, () => new Worker(new URL('../../sweep/worker.mjs', import.meta.url), { workerData, env: { ...process.env, NODE_ENV: 'production' } }));
    this.ready = this.workers.map((w) => new Promise((ok, fail) => {
      w.once('message', (m: Reply) => (m.type === 'ready' ? ok() : fail(new Error(m.type === 'error' ? m.message : 'the worker did not start'))));
      w.once('error', fail);
    }));
    for (const r of this.ready) r.catch(() => {});
  }

  /** Fly every unit; `onFlight` sees each as it lands. */
  async fly(units: readonly BreakingUnit[], onFlight?: (f: FlownUnit) => void): Promise<FlownUnit[]> {
    await Promise.all(this.ready);
    const out: FlownUnit[] = new Array(units.length);
    let next = 0;
    await Promise.all(this.workers.map((w) => new Promise<void>((ok, fail) => {
      let at = -1;
      const settle = (e?: Error) => {
        w.off('message', onMessage).off('error', settle).off('exit', onExit);
        if (e) fail(e);
        else ok();
      };
      const send = () => {
        at = next++;
        if (at >= units.length) settle();
        else w.postMessage({ type: 'fly', unit: units[at] });
      };
      const onExit = () => settle(new Error('a flight worker stopped'));
      const onMessage = (m: Reply) => {
        if (m.type === 'error') {
          next = units.length;
          settle(new Error(m.message));
        } else if (m.type === 'flight') {
          out[at] = { ...m.unit, flight: m.flight };
          onFlight?.(out[at]!);
          send();
        }
      };
      w.on('message', onMessage).on('error', settle).on('exit', onExit);
      send();
    })));
    return out;
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((w) => new Promise<void>((ok) => {
      w.once('exit', () => ok());
      w.postMessage({ type: 'quit' });
      setTimeout(() => void w.terminate(), 3000).unref();
    })));
  }
}
