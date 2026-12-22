// The flying half of a crash-test worker: one simulator, one pilot, and a loop that flies whatever flight the
// runner (run.ts) sends next. The same file serves a checkout (worker.mjs) and the bundled command line (bin.ts).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { MessagePort } from 'node:worker_threads';
import { BASELINES } from '../../src/bench/baselines';
import type { DroneConfig } from '../../src/drone';
import { conditionById, flyLabFlight, type FlownFlight, type LabUnit } from '../../src/lab';
import { loadPilotFile, type LoadedPilot } from '../../src/lab/pilotFile';
import type { PlanRecord } from '../../src/plans/types';
import { createEnv } from '../../src/sim/env';
import { PilotError, sandboxedPilot } from '../bench/sandbox';

export interface LabWorkerData {
  labWorker: true;
  /** A built-in pilot's id, or the path of a pilot file. */
  pilot: string;
  drone: DroneConfig;
  plan?: PlanRecord;
  seconds: number;
  /** The blind test's key, when the flights were drawn from one (src/lab/flight.ts LabSetup). */
  key?: string;
  fly?: string;
  root?: string;
}

export type LabWorkerMessage = { type: 'ready'; name: string } | { type: 'flown'; flown: Required<FlownFlight> } | { type: 'error'; message: string; unit?: LabUnit; setup?: boolean };

/** A file a pilot imports by relative path, with the endings TypeScript lets it leave out. */
function relative(path: string, from: string): { name: string; code: string } | null {
  const base = resolve(dirname(from), path);
  for (const name of [base, `${base}.ts`, `${base}.js`, `${base}.mjs`, `${base}.json`, resolve(base, 'index.ts'), resolve(base, 'index.js'), base.replace(/\.js$/, '.ts')]) {
    if (existsSync(name) && statSync(name).isFile()) return { name, code: readFileSync(name, 'utf8') };
  }
  return null;
}

export async function openPilot(pilot: string): Promise<LoadedPilot & { close(): Promise<void> }> {
  const builtIn = Object.hasOwn(BASELINES, pilot) ? BASELINES[pilot] : undefined;
  if (builtIn) return { name: builtIn().name, make: async () => builtIn(), close: async () => {} };
  if (/\.py$/i.test(pilot)) {
    // Loading Python takes seconds, so one process flies every flight of this worker; reset() starts each.
    const p = await sandboxedPilot(pilot);
    return { name: p.name, make: async () => p, close: () => p.close() };
  }
  return { ...(await loadPilotFile(readFileSync(pilot, 'utf8'), resolve(pilot), { relative })), close: async () => {} };
}

export async function serve(port: MessagePort, setup: LabWorkerData): Promise<void> {
  const post = (m: LabWorkerMessage) => port.postMessage(m);
  try {
    const env = await createEnv();
    const pilot = await openPilot(setup.pilot);
    port.on('message', async (unit: LabUnit) => {
      try {
        post({ type: 'flown', flown: flyLabFlight(env, conditionById(unit.condition)!, unit.seed, await pilot.make(), setup) });
      } catch (e) {
        post({ type: 'error', message: e instanceof Error ? e.message : String(e), unit });
      }
    });
    post({ type: 'ready', name: pilot.name });
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e), ...(e instanceof PilotError && e.setup ? { setup: true } : {}) });
  }
}
