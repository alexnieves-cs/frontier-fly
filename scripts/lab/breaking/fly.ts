// The flying half of a breaking-point worker (scripts/sweep/worker.mjs loads it): one env, one pilot, and a loop
// that flies whatever unit the runner sends and sends back its flight.
import type { MessagePort } from 'node:worker_threads';
import { dialFlight, type BreakingUnit } from '../../../src/lab/breaking';
import { flyLabFlight, type LabSetup } from '../../../src/lab/flight';
import { createEnv } from '../../../src/sim/env';
import { loadPilot } from '../../bench/lib';

export interface BreakingWorkerSetup {
  fly: string;
  pilot: string;
  setup: LabSetup;
}

export async function serve(port: MessagePort, data: BreakingWorkerSetup, done: () => Promise<void>): Promise<void> {
  const env = await createEnv();
  const pilot = await (await loadPilot(data.pilot)).make();
  port.on('message', async (msg: { type: 'fly'; unit: BreakingUnit } | { type: 'quit' }) => {
    if (msg.type === 'quit') {
      await pilot.close?.();
      env.dispose();
      port.close();
      await done();
      return;
    }
    try {
      const { condition, setup } = dialFlight(msg.unit, msg.unit.seed, data.setup);
      port.postMessage({ type: 'flight', unit: msg.unit, flight: flyLabFlight(env, condition, msg.unit.seed, pilot, setup).flight });
    } catch (e) {
      port.postMessage({ type: 'error', unit: msg.unit, message: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    }
  });
  port.postMessage({ type: 'ready' });
}
