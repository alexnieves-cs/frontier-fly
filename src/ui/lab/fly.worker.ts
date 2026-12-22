/// <reference lib="webworker" />
// Flies crash-test flights for the page, off its thread. One of these runs per core; each has its own simulator
// and its own copy of the pilot.
import { BASELINES } from '../../bench/baselines';
import { buildingSeconds, conditionById, flyLabFlight, type LabSetup } from '../../lab';
import { loadPilotFile, type LoadedPilot } from '../../lab/pilotFile';
import { planToBuilding } from '../../plans';
import { createEnv, type ExplorerEnv } from '../../sim/env';
import type { FlySetup, FromWorker, ToWorker } from './messages';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: FromWorker) => scope.postMessage(m);
let env: ExplorerEnv | null = null;
let pilot: LoadedPilot | null = null;
let setup: LabSetup | null = null;

/** A pilot needs no network and no storage, so its file is not handed any. */
function unplug(): void {
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'importScripts', 'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker']) {
    try {
      Object.defineProperty(scope, name, { value: undefined, configurable: false, writable: false });
    } catch {
      /* a browser that keeps it fixed */
    }
  }
}

async function prepare(s: FlySetup): Promise<void> {
  env ??= await createEnv();
  if (s.pilot.kind === 'built-in') {
    const make = BASELINES[s.pilot.id];
    if (!make) throw new Error(`There is no built-in pilot called ${s.pilot.id}.`);
    pilot = { name: make().name, make: async () => make() };
  } else pilot = await loadPilotFile(s.pilot.code, s.pilot.name, { beforeRun: unplug });
  let seconds = s.seconds ?? 120;
  if (s.plan && s.seconds === undefined) {
    const converted = planToBuilding(s.plan);
    if (!converted) throw new Error('That building cannot be flown.');
    seconds = buildingSeconds(converted.spec);
  }
  setup = { drone: s.drone, seconds, ...(s.key ? { key: s.key } : {}), ...(s.plan ? { plan: s.plan } : {}) };
  post({ type: 'ready', pilotName: pilot.name, seconds });
}

scope.onmessage = async (event: MessageEvent<ToWorker>) => {
  const m = event.data;
  try {
    if (m.type === 'setup') await prepare(m.setup);
    else post({ type: 'flown', unit: m.unit, flown: flyLabFlight(env!, conditionById(m.unit.condition)!, m.unit.seed, await pilot!.make(), setup!) });
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e), ...(m.type === 'fly' ? { unit: m.unit } : {}) });
  }
};
