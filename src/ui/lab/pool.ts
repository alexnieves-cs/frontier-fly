/** Flies a list of flights on as many workers as the machine has cores for, and stops them when one is stuck. */
import { unitKey, type FlownFlight, type LabUnit } from '../../lab';
import type { FlySetup, FromWorker, ToWorker } from './messages';

/** A flight takes one to a few seconds; one that takes this long is a pilot in an endless loop. */
export const FLIGHT_LIMIT_MS = 120_000;
const LOAD_LIMIT_MS = 60_000;

export class FlightError extends Error {
  constructor(
    message: string,
    readonly unit?: LabUnit,
  ) {
    super(message);
    this.name = 'FlightError';
  }
}

export interface RunHandle {
  /** Resolves with every flight flown, all of them unless `stop` was called. Rejects with a FlightError. */
  done: Promise<{ flown: Required<FlownFlight>[]; pilotName: string; seconds: number }>;
  stop(): void;
}

export function poolSize(units: number): number {
  const cores = navigator.hardwareConcurrency || 2;
  // Leave a core for the page; phones overheat and have little memory, so fewer there.
  const most = matchMedia('(pointer: coarse)').matches ? 3 : 8;
  return Math.max(1, Math.min(most, cores - 1, units));
}

const makeWorker = (): Worker => new Worker(new URL('./fly.worker.ts', import.meta.url), { type: 'module' });

/** `more` is asked for further flights whenever every one so far has landed; the run ends when it has none. */
export function flyAll(setup: FlySetup, units: readonly LabUnit[], onFlight: (f: Required<FlownFlight>, landed: number, unit: LabUnit) => void = () => {}, size = poolSize(units.length), spawn: () => Worker = makeWorker, more: () => readonly LabUnit[] = () => []): RunHandle {
  const queue = [...units];
  const idle: Worker[] = [];
  let landed = 0;
  const flown: Required<FlownFlight>[] = [];
  const workers: Worker[] = [];
  const timers = new Map<Worker, ReturnType<typeof setTimeout>>();
  let next = 0;
  let pilotName = '';
  let seconds = setup.seconds ?? 120;
  let over = false;
  let finish!: (v: { flown: Required<FlownFlight>[]; pilotName: string; seconds: number }) => void;
  let fail!: (e: Error) => void;
  const done = new Promise<{ flown: Required<FlownFlight>[]; pilotName: string; seconds: number }>((res, rej) => {
    finish = res;
    fail = rej;
  });
  const close = (error?: Error) => {
    if (over) return;
    over = true;
    for (const t of timers.values()) clearTimeout(t);
    for (const w of workers) w.terminate();
    if (error) fail(error);
    else finish({ flown, pilotName, seconds });
  };
  const watch = (w: Worker, ms: number, message: string, unit?: LabUnit) => {
    clearTimeout(timers.get(w));
    timers.set(w, setTimeout(() => close(new FlightError(message, unit)), ms));
  };
  const dispatch = (w: Worker) => {
    clearTimeout(timers.get(w));
    const unit = queue[next];
    if (!unit) return void idle.push(w);
    next++;
    watch(w, FLIGHT_LIMIT_MS, `One flight took longer than ${FLIGHT_LIMIT_MS / 1000} s, so the test was stopped. The pilot is probably in an endless loop.`, unit);
    w.postMessage({ type: 'fly', unit } satisfies ToWorker);
  };
  for (let i = 0; i < size; i++) {
    const w = spawn();
    workers.push(w);
    watch(w, LOAD_LIMIT_MS, 'The pilot did not load within a minute, so the test was stopped.');
    w.onmessage = (event: MessageEvent<FromWorker>) => {
      if (over) return;
      const m = event.data;
      if (m.type === 'error') return close(new FlightError(m.message, m.unit));
      if (m.type === 'ready') {
        pilotName = m.pilotName;
        seconds = m.seconds;
      } else {
        landed++;
        // Breaking points fly hundreds of flights and keep only their counts, so their replays are not held on to.
        if (m.unit.level === undefined) flown.push(m.flown);
        onFlight(m.flown, landed, m.unit);
        if (over) return; // onFlight may stop the run
        if (landed === queue.length) {
          queue.push(...more());
          if (landed === queue.length) return close();
          for (const waiting of idle.splice(0)) dispatch(waiting);
        }
      }
      dispatch(w);
    };
    w.onerror = (e) => close(new FlightError(e.message || 'The simulator could not start in this browser.'));
    w.postMessage({ type: 'setup', setup } satisfies ToWorker);
  }
  return { done, stop: () => close() };
}

export { unitKey };
