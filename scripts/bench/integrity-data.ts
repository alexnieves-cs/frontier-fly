// Learned integrity monitor, step 1: fly the house pilot on the integrity track's tasks and log, for
// every step, the true horizontal pose error and what the drone knows (loc/integrity.ts features,
// the estimator's 1σ and state). A protection level never changes the flight, so every monitor can
// be trained, calibrated and scored offline on these logs exactly as it would score online.
//
//   vite-node scripts/bench/integrity-data.ts -- --base 190001 --count 100 --out data.bin [--shard 0 --of 4]
//
// Seed of flight i on task t: base + 100 t + i (as hard.ts trackRuns). Output: a little-endian binary,
// a JSON header line then Float32 rows (see readIntegrityLog in integrity-learn.ts).
import { writeFileSync } from 'node:fs';
import { BASELINES } from '../../src/bench/baselines';
import { DriftFrames } from '../../src/bench/drift';
import { INTEGRITY_TASKS } from '../../src/bench/hard';
import { BenchEpisodeRecorder } from '../../src/bench/run';
import { INTEGRITY_FEATURE_COUNT, INTEGRITY_FEATURES } from '../../src/loc/integrity';
import { createEnv } from '../../src/sim/env';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const base = Number(arg('base', '0'));
const count = Number(arg('count', '0'));
const out = arg('out', '');
const shard = Number(arg('shard', '0'));
const of = Number(arg('of', '1'));
const tasksArg = arg('tasks', '');
if (!base || !count || !out) throw new Error('--base, --count and --out are required');
const pilotId = arg('pilot', 'planner-view');

/** Columns per step: error, 1σ, state (0 tracking, 1 degraded, 2 lost), then the features. */
export const ROW = 3 + INTEGRITY_FEATURE_COUNT;
const env = await createEnv();
const pilot = BASELINES[pilotId]!();
const flights: Array<{ task: string; seed: number; steps: number; budget: number; crashed: boolean }> = [];
const rows: number[] = [];
const t0 = Date.now();
let k = 0;
for (const [ti, task] of INTEGRITY_TASKS.entries()) {
  if (tasksArg && !tasksArg.split(',').includes(task.id)) continue;
  for (let i = 0; i < count; i++, k++) {
    if (k % of !== shard) continue;
    const run = { seed: base + 100 * ti + i };
    const rec = new BenchEpisodeRecorder(env, task, run);
    pilot.reset(rec.ctx);
    const drift = new DriftFrames(env, run.seed, task.lighting !== 'day', task.faults ?? null, task.driftProfile);
    let obs = rec.obs;
    let first = true;
    let steps = 0;
    for (;;) {
      const frame = drift.frame(obs, first);
      const action = pilot.act(obs, rec.decorate(frame));
      const h = frame.health!;
      rows.push(drift.error(), h.sigmaM, h.state === 'tracking' ? 0 : h.state === 'degraded' ? 1 : 2, ...h.features!);
      steps += 1;
      const s = env.step(action);
      first = false;
      obs = s.obs;
      if (rec.record(s)) break;
    }
    const ep = rec.finish();
    flights.push({ task: task.id, seed: run.seed, steps, budget: rec.ctx.maxSteps, crashed: !!ep.crashed });
    console.log(`${task.id} ${run.seed}: ${steps} steps, max err ${Math.max(...rows.slice(rows.length - steps * ROW).filter((_, j) => j % ROW === 0)).toFixed(2)} m (${Math.round((Date.now() - t0) / 1000)} s)`);
  }
}
env.dispose();
const header = Buffer.from(`${JSON.stringify({ format: 'integrity-log/1', pilot: pilotId, base, count, row: ROW, features: INTEGRITY_FEATURES, flights })}\n`);
writeFileSync(out, Buffer.concat([header, Buffer.from(new Float32Array(rows).buffer)]));
