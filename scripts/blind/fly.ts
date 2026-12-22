// The flying half of a blind test worker (loaded by scripts/lab/worker.mjs): the simulator, the building and the
// key are here; the pilot is in a container of its own that lasts one flight.
import type { MessagePort } from 'node:worker_threads';
import type { BenchPilot } from '../../src/bench/pilot';
import type { PilotFailure } from '../../src/blind/round';
import type { DroneConfig } from '../../src/drone';
import { conditionById, flyLabFlight, type FlownFlight, type LabUnit } from '../../src/lab';
import { createEnv } from '../../src/sim/env';
import { sandboxedPilot, type SandboxedPilot, type SandboxOptions } from '../bench/sandbox';
import { openPilot } from '../lab/fly';
import { containerHost, DOCKER_FAILED } from './container';

/** A pilot has this long to start, before it is told anything. */
export const LOAD_MS = 60_000;

export interface BlindWorkerData {
  /** `builtin:<id>`, or a file in `dir`. */
  pilot: string;
  dir: string | null;
  drone: DroneConfig;
  seconds: number;
  key?: string;
  /** `container`: as a round flies. `here`: in this process, for built-in pilots only (checking a published round). */
  where: 'container' | 'here';
  /** Pass on what the pilot prints (its author's own runs). */
  show?: boolean;
  fly?: string;
  root?: string;
}

export type BlindMessage = { type: 'ready'; name: string } | { type: 'flown'; flown: Required<FlownFlight>; failure?: PilotFailure } | { type: 'error'; message: string };

/** One line of ordinary text, safe in a log, a table or a page. */
export const plain = (s: string, max = 200): string => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim().slice(0, max);

/** The last line of a pilot's traceback says what went wrong; Node.js puts it first. */
function reason(e: unknown): string {
  const lines = (e instanceof Error ? e.message : String(e)).replace(/^.*?: (the pilot threw: )?/s, '').split('\n').filter((l) => l.trim());
  const python = lines[0]?.startsWith('Traceback');
  return plain((python ? lines[lines.length - 1] : lines[0]) ?? 'it stopped');
}

export interface ContainedPilot extends BenchPilot {
  failed: string | null;
  close(): Promise<void>;
}

/**
 * One flight's pilot. When it cannot start, throws, answers nonsense or runs out of time, the drone hovers where it
 * is until the flight ends: that is what a flight controller does when the computer above it dies.
 */
export async function containedPilot(pilot: string, dir: string | null, seconds: number, opts: { show?: boolean; host?: SandboxOptions['host'] } = {}): Promise<ContainedPilot> {
  const path = pilot.startsWith('builtin:') ? pilot : `/entry/${pilot}`;
  let inner: SandboxedPilot | null = null;
  const self: ContainedPilot = {
    name: pilot, failed: null,
    reset: (ctx) => guard(() => inner!.reset(ctx), undefined),
    act: (obs, frame) => guard(() => {
      const a = inner!.act(obs, frame);
      if (!a.every(Number.isFinite)) throw new Error(`${path}: act() returned a value that is not a number`);
      return a;
    }, new Float32Array(4)),
    close: async () => inner?.close(),
  };
  const fail = (e: unknown): void => {
    self.failed ??= reason(e);
  };
  function guard<T>(fn: () => T, otherwise: T): T {
    if (self.failed !== null) return otherwise;
    try {
      return fn();
    } catch (e) {
      fail(e);
      return otherwise;
    }
  }
  try {
    // As much thinking as the flight is long: a pilot that cannot keep up could not fly a drone.
    inner = await sandboxedPilot(path, { loadMs: LOAD_MS, stepMs: 10_000, budgetMs: seconds * 1000, host: opts.host ?? containerHost(pilot.startsWith('builtin:') ? null : dir, path, opts.show) });
  } catch (e) {
    // A machine that cannot run containers must stop the round, not fail the pilot. One of ours says which it is.
    if (!opts.host && e instanceof Error && DOCKER_FAILED.test(e.message)) {
      const control = await sandboxedPilot('builtin:heuristic', { loadMs: LOAD_MS, host: containerHost(null, 'builtin:heuristic') }).catch(() => null);
      if (!control) throw new Error(`Docker cannot run containers here: ${plain(e.message)}. Build the image first: npm run blind -- image`, { cause: e });
      await control.close();
    }
    fail(e);
  }
  return self;
}

export async function serve(port: MessagePort, setup: BlindWorkerData): Promise<void> {
  const post = (m: BlindMessage) => port.postMessage(m);
  const lab = { drone: setup.drone, seconds: setup.seconds, ...(setup.key ? { key: setup.key } : {}) };
  try {
    const env = await createEnv();
    if (setup.where === 'here' && !setup.pilot.startsWith('builtin:')) throw new Error('Only built-in pilots may fly outside a container.');
    const here = setup.where === 'here' ? await openPilot(setup.pilot.slice('builtin:'.length)) : null;
    port.on('message', async (unit: LabUnit) => {
      try {
        const c = conditionById(unit.condition)!;
        if (here) return post({ type: 'flown', flown: flyLabFlight(env, c, unit.seed, await here.make(), lab) });
        const pilot = await containedPilot(setup.pilot, setup.dir, setup.seconds, { show: setup.show });
        try {
          const flown = flyLabFlight(env, c, unit.seed, pilot, lab);
          post({ type: 'flown', flown, ...(pilot.failed === null ? {} : { failure: { ...unit, why: pilot.failed } }) });
        } finally {
          await pilot.close();
        }
      } catch (e) {
        post({ type: 'error', message: plain(e instanceof Error ? e.message : String(e), 400) });
      }
    });
    post({ type: 'ready', name: setup.pilot });
  } catch (e) {
    post({ type: 'error', message: plain(e instanceof Error ? e.message : String(e), 400) });
  }
}
