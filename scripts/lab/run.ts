// Flies a list of crash-test flights on worker threads and hands them back in the order they land.
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { FlownFlight, LabFlight, LabUnit } from '../../src/lab';
import type { LabWorkerData, LabWorkerMessage } from './fly';

declare const __FF_VERSION__: string | undefined;

/** Wall time after which a flight counts as hung: a slow Python pilot may need minutes, never this. */
const FLIGHT_LIMIT_MS = 15 * 60_000;

/** The pilot stopped the test. `setup` when this machine could not start it, so the pilot is not to blame. */
export class LabRunError extends Error {
  constructor(message: string, readonly unit?: LabUnit, readonly setup = false) {
    super(message);
    this.name = 'LabRunError';
  }
}

export interface LabRun {
  flown: Required<FlownFlight>[];
  pilotName: string;
  /** True when Ctrl-C ended it early. */
  stopped: boolean;
}

function spawn(setup: Omit<LabWorkerData, 'labWorker'>): Worker {
  const data: LabWorkerData = { labWorker: true, ...setup };
  if (typeof __FF_VERSION__ === 'string') return new Worker(new URL(import.meta.url), { workerData: data });
  return new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { ...data, fly: fileURLToPath(new URL('./fly.ts', import.meta.url)), root: fileURLToPath(new URL('../..', import.meta.url)) } });
}

export interface FlyOptions {
  jobs?: number;
  log?: (line: string) => void;
  onFlight?: (unit: LabUnit, flight: LabFlight) => void;
  /** Asked for further flights whenever every one so far has landed; the run ends when it has none. */
  more?: () => readonly LabUnit[];
}

export function flyUnits(setup: Omit<LabWorkerData, 'labWorker'>, units: readonly LabUnit[], opts: FlyOptions = {}): Promise<LabRun> {
  const jobs = Math.max(1, Math.min(opts.jobs ?? availableParallelism(), opts.more ? Infinity : units.length));
  const queue = [...units];
  const idle: Worker[] = [];
  let landed = 0;
  const log = opts.log ?? (() => {});
  return new Promise((done, fail) => {
    const flown: Required<FlownFlight>[] = [];
    const workers: Worker[] = [];
    const timers = new Map<Worker, NodeJS.Timeout>();
    let next = 0;
    let pilotName = '';
    let over = false;
    const t0 = performance.now();
    let logged = t0;
    let crashed = 0;
    const close = async (error?: Error, stopped = false) => {
      if (over) return;
      over = true;
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      for (const t of timers.values()) clearTimeout(t);
      await Promise.all(workers.map((w) => w.terminate()));
      if (error) fail(error);
      else done({ flown, pilotName, stopped });
    };
    const onSignal = () => {
      log('Stopping. The report covers the flights that finished.');
      void close(undefined, true);
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    const dispatch = (w: Worker) => {
      clearTimeout(timers.get(w));
      const unit = queue[next];
      if (!unit) return void idle.push(w);
      next++;
      timers.set(w, setTimeout(() => void close(new LabRunError(`one flight took longer than ${FLIGHT_LIMIT_MS / 60_000} minutes; the pilot is probably in an endless loop`, unit)), FLIGHT_LIMIT_MS));
      w.postMessage(unit);
    };
    const start = () => {
      const w = spawn(setup);
      workers.push(w);
      w.on('error', (e) => void close(e instanceof Error ? e : new Error(String(e))));
      w.on('exit', (code) => {
        if (!over) void close(new LabRunError(`a worker stopped with code ${code}; the pilot may have ended the process`));
      });
      w.on('message', (m: LabWorkerMessage) => {
        if (over) return;
        if (m.type === 'error') return void close(new LabRunError(m.message, m.unit, m.setup));
        if (m.type === 'ready') {
          pilotName = m.name;
          while (workers.length < jobs) start();
        }
        else {
          landed++;
          // Breaking points fly hundreds of flights and keep only their counts, so their replays are not held on to.
          if (m.unit.level === undefined) flown.push(m.flown);
          if (m.flown.flight.crashed) crashed++;
          opts.onFlight?.(m.unit, m.flown.flight);
          const now = performance.now();
          if (now - logged > 5000 || landed === queue.length) {
            logged = now;
            const left = ((now - t0) / 1000 / landed) * (queue.length - landed);
            log(`  ${landed}/${queue.length} flights, ${crashed} crashed${left > 0 ? `, about ${left < 90 ? `${Math.ceil(left)} s` : `${Math.ceil(left / 60)} min`} left` : ''}`);
          }
          if (landed === queue.length) {
            queue.push(...(opts.more?.() ?? []));
            if (landed === queue.length) return void close();
            for (const waiting of idle.splice(0)) dispatch(waiting);
          }
        }
        dispatch(w);
      });
    };
    // The first worker loads the pilot alone, so a pilot that cannot load says so once and not once a worker.
    start();
  });
}
