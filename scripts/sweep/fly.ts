// The flying half of a sweep worker (worker.mjs loads it): one env, the pilots and drones the runner names,
// and a loop that flies whatever flight the runner sends next and sends back its flight record.
import type { MessagePort } from 'node:worker_threads';
import { runBenchEpisode } from '../../src/bench/run';
import { HARD_TRACKS, trackTasks, type HardTrack } from '../../src/bench/hard';
import { BENCH_TASKS, type BenchRun } from '../../src/bench/tasks';
import type { BenchPilot } from '../../src/bench/pilot';
import type { DroneConfig } from '../../src/drone';
import { flightRecords } from '../../src/formats/flights';
import { createEnv } from '../../src/sim/env';
import { loadPilot, loadPlanSet } from '../bench/lib';
import type { SweepUnit } from './units';

export interface WorkerSetup {
  fly: string;
  track: string;
  split: string;
  resultTag: { hard: number; track: string } | { bench: number };
  drones: Record<string, DroneConfig | null>;
  pilots: Record<string, string>;
}

type Pilot = BenchPilot & { close?: () => Promise<void> };

/** Pilots kept loaded per worker. Units come pilot by pilot, so two covers the hand-over from one to the next. */
const KEEP = 2;

export async function serve(port: MessagePort, setup: WorkerSetup, done: () => Promise<void>): Promise<void> {
  const env = await createEnv();
  const tasks = setup.track === 'v3' ? BENCH_TASKS : trackTasks(setup.track as HardTrack);
  if (setup.track !== 'v3' && !HARD_TRACKS.includes(setup.track as HardTrack)) throw new Error(`unknown track ${setup.track}`);
  const loaded = new Map<string, Pilot>();
  const pilot = async (id: string): Promise<Pilot> => {
    const have = loaded.get(id);
    if (have) return have;
    while (loaded.size >= KEEP) {
      const [oldest, p] = loaded.entries().next().value as [string, Pilot];
      loaded.delete(oldest);
      await p.close?.();
    }
    const p = await (await loadPilot(setup.pilots[id]!)).make();
    loaded.set(id, p);
    return p;
  };
  const quit = async () => {
    for (const p of loaded.values()) await p.close?.();
    env.dispose();
    port.close();
    await done();
  };
  port.on('message', async (msg: { type: 'fly'; unit: SweepUnit } | { type: 'quit' }) => {
    if (msg.type === 'quit') return quit();
    const u = msg.unit;
    try {
      const task = tasks[u.taskIndex]!;
      const drone = setup.drones[u.config];
      let run: BenchRun = { seed: u.seed };
      if (u.plan !== undefined) {
        const set = loadPlanSet();
        const record = set.plans.find((p) => p.id === u.plan);
        if (!record) throw new Error(`no real plan ${u.plan}`);
        run = { seed: u.seed, plan: { set, record } };
      }
      if (drone) run = { ...run, drone };
      const episode = runBenchEpisode(env, task, run, await pilot(u.pilot));
      const [record] = flightRecords({ ...setup.resultTag, source: u.pilot, split: setup.split, episodes: [{ ...episode, config: u.config }] });
      port.postMessage({ type: 'flight', key: u.key, record });
    } catch (e) {
      port.postMessage({ type: 'error', key: u.key, message: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    }
  });
  port.postMessage({ type: 'ready' });
}
