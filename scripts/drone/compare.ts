// Fly the same flights on several drones and print one row per drone: how a pilot copes with an airframe
// that is not the one it was tuned on. The TypeScript way to fly a drone file (docs/DRONES.md):
//
//   npm run drone:compare -- --track hard --pilot planner-view --limit 10
//   npm run drone:compare -- --drones frontier-ducted,my-drone.json --track return
//
// Dev split only: a comparison, not a score (scores are flown on the default airframe, docs/LEADERBOARD.md).
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { BASELINES } from '../../src/bench/baselines';
import { HARD_TRACKS, trackRuns, trackTasks, type HardTrack } from '../../src/bench/hard';
import { runBenchEpisode, type BenchEpisode } from '../../src/bench/run';
import { DRONES, describeDrone, parseDrone, type DroneConfig } from '../../src/drone';
import { createEnv } from '../../src/sim/env';

const { values } = parseArgs({
  options: {
    drones: { type: 'string', default: Object.keys(DRONES).join(',') },
    track: { type: 'string', default: 'hard' },
    pilot: { type: 'string', default: 'planner-view' },
    limit: { type: 'string', default: '10' },
    json: { type: 'string' },
  },
});

const track = values.track as HardTrack;
if (!HARD_TRACKS.includes(track)) throw new Error(`unknown track ${track}; known: ${HARD_TRACKS.join(', ')}`);
const make = BASELINES[values.pilot];
if (!make) throw new Error(`unknown pilot ${values.pilot}; known: ${Object.keys(BASELINES).join(', ')}`);
const limit = Number(values.limit);
const drones: DroneConfig[] = values.drones.split(',').map((d) => (Object.hasOwn(DRONES, d) ? DRONES[d]! : parseDrone(readFileSync(d, 'utf8'), d)));

const score = (e: BenchEpisode) => (track === 'overwatch' ? e.watch!.score : track === 'integrity' ? e.integrity!.score : e.camera!.footprint);
const env = await createEnv();
const rows: { drone: string; flights: number; score: number; crashes: number; energyWh: number }[] = [];
try {
  for (const drone of drones) {
    const eps: BenchEpisode[] = [];
    trackTasks(track).forEach((task, ti) => {
      for (const run of trackRuns(track, 'dev', ti).slice(0, limit)) eps.push(runBenchEpisode(env, task, { ...run, drone }, make()));
    });
    const mean = (f: (e: BenchEpisode) => number) => eps.reduce((a, e) => a + f(e), 0) / eps.length;
    rows.push({ drone: drone.id, flights: eps.length, score: mean(score), crashes: eps.filter((e) => e.crashed).length, energyWh: mean((e) => e.energyWh) });
    process.stderr.write(`${describeDrone(drone)}: done\n`);
  }
} finally {
  env.dispose();
}
process.stdout.write(`${values.pilot} on the ${track} track, dev split, first ${limit} flights of each task\n\n| Drone | Flights | Score | Crashes | Energy per flight |\n| --- | --- | --- | --- | --- |\n`);
for (const r of rows) process.stdout.write(`| ${r.drone} | ${r.flights} | ${(r.score * 100).toFixed(1)}% | ${r.crashes} | ${r.energyWh.toFixed(2)} Wh |\n`);
if (values.json) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(values.json, `${JSON.stringify({ track, pilot: values.pilot, split: 'dev', limit, rows }, null, 2)}\n`);
}
