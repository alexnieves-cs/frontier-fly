/**
 * Simulator throughput gate: fails when the simulator's steps per second drop.
 *
 *   npm run perf:throughput                check against tests/perf/budgets/throughput.json
 *   npm run perf:throughput -- --update    measure and rewrite the baseline (review the diff)
 *
 * Three single-thread workloads, each the median of REPS timed blocks after a warm-up:
 *   kinematic   stage-2 building, kinematic drone, a fixed action (the env step alone)
 *   heuristic   stage-3 building, lidar heuristic pilot (what training and the bench fly most)
 *   quad        stage-5 building, rigid-body quadrotor with motor substeps, lidar heuristic
 *
 * CI machines differ in speed, so the gate compares speed relative to the machine: each rate is
 * divided by the rate of a fixed pure-JavaScript loop timed in the same process (CALIBRATION).
 * A workload fails when that relative rate falls more than TOLERANCE below the baseline.
 */
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { generateBuilding } from '../../src/gen/building';
import { Curriculum } from '../../src/rl/curriculum';
import { RNG } from '../../src/shared/rng';
import { createEnv, defaultEpisodeConfig, type ExplorerEnv } from '../../src/sim/env';
import { heuristicAction } from '../../src/sim/heuristic';

const FILE = 'tests/perf/budgets/throughput.json';
/** A workload may run this much slower, relative to the machine, before the gate fails. */
const TOLERANCE = 0.25;
const REPS = 15;
/** Calibration loops per timed block (about as long as a workload block). */
const CALIB_STEPS = 300;
const update = process.argv.includes('--update');

interface Workload {
  name: string;
  what: string;
  setup: () => Promise<() => void>;
  stepsPerBlock: number;
}

/** A fixed floating-point workload (a small matrix product) whose speed stands for the machine's. */
function calibration(): () => void {
  const n = 48;
  const a = new Float64Array(n * n).map((_, i) => ((i * 7) % 13) / 13);
  const b = new Float64Array(n * n).map((_, i) => ((i * 5) % 11) / 11);
  const c = new Float64Array(n * n);
  return () => {
    for (let i = 0; i < n; i++)
      for (let k = 0; k < n; k++) {
        const aik = a[i * n + k]!;
        for (let j = 0; j < n; j++) c[i * n + j]! += aik * b[k * n + j]!;
      }
    if (!Number.isFinite(c[0]!)) throw new Error('calibration overflow');
  };
}

function flyer(env: ExplorerEnv, reset: () => Float32Array, pilot: (obs: Float32Array) => Float32Array): () => void {
  let obs = reset();
  return () => {
    const step = env.step(pilot(obs));
    obs = step.done ? reset() : step.obs;
  };
}

const WORKLOADS: Workload[] = [
  {
    name: 'kinematic',
    what: 'env step, stage-2 building, kinematic drone, fixed action',
    stepsPerBlock: 400,
    setup: async () => {
      const env = await createEnv();
      const spec = generateBuilding({ seed: 8, floors: 1, w: 16, d: 16, stage: 2 });
      const action = new Float32Array([0.4, 0, 0, 0.1]);
      let k = 0;
      return flyer(env, () => env.reset(spec, 8 + k++), () => action);
    },
  },
  {
    name: 'heuristic',
    what: 'env step, stage-3 building, lidar heuristic pilot',
    stepsPerBlock: 400,
    setup: async () => {
      const env = await createEnv();
      const params = new Curriculum().genParams(3, new RNG(4242, 'eval-3'));
      const spec = generateBuilding(params);
      let k = 0;
      return flyer(env, () => env.reset(spec, params.seed + k++), heuristicAction);
    },
  },
  {
    name: 'quad',
    what: 'env step, stage-5 building, rigid-body quadrotor with motor substeps, lidar heuristic pilot',
    stepsPerBlock: 200,
    setup: async () => {
      const env = await createEnv();
      const params = new Curriculum().genParams(5, new RNG(5150, 'eval-5'));
      const spec = generateBuilding(params);
      const nRooms = spec.floors.reduce((n, f) => n + f.rooms.length, 0);
      let k = 0;
      return flyer(env, () => env.reset(spec, params.seed + k++, defaultEpisodeConfig(5, nRooms)), heuristicAction);
    },
  },
];

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1]!;
}

/** Times one block of a step function, in steps per second. */
function timeBlock(block: () => void, steps: number): number {
  const t0 = performance.now();
  for (let i = 0; i < steps; i++) block();
  return (steps * 1000) / (performance.now() - t0);
}

/**
 * Rates a workload against the calibration loop. Each repetition times a calibration block and a
 * workload block back to back, so a slow spell on a shared machine slows both; the median ratio counts.
 */
async function rate(w: Workload, calib: () => void): Promise<{ sps: number; relative: number; machine: number }> {
  const block = await w.setup();
  timeBlock(block, w.stepsPerBlock);
  timeBlock(calib, CALIB_STEPS);
  const sps: number[] = [];
  const machine: number[] = [];
  const relative: number[] = [];
  for (let r = 0; r < REPS; r++) {
    const m = timeBlock(calib, CALIB_STEPS);
    const x = timeBlock(block, w.stepsPerBlock);
    sps.push(x);
    machine.push(m);
    relative.push(x / m);
  }
  return { sps: median(sps), relative: median(relative), machine: median(machine) };
}

interface Baseline {
  note: string;
  tolerance: number;
  workloads: Record<string, { what: string; relative: number; stepsPerSecond: number }>;
}

const calib = calibration();
const results: Record<string, { sps: number; relative: number; machine: number }> = {};
for (const w of WORKLOADS) results[w.name] = await rate(w, calib);
const machine = Math.max(...Object.values(results).map((r) => r.machine));

let failed = false;
const lines: string[] = [];
const table = ['| workload | steps/s | relative | baseline | change |', '|---|---|---|---|---|'];
const baseline: Baseline | null = update ? null : (JSON.parse(readFileSync(FILE, 'utf8')) as Baseline);
const next: Baseline = {
  note: 'Written by npm run perf:throughput -- --update. relative = steps/s divided by the calibration loop rate on the same machine.',
  tolerance: TOLERANCE,
  workloads: {},
};
lines.push(`calibration ${machine.toFixed(1)} loops/s`);
for (const w of WORKLOADS) {
  const { sps, relative } = results[w.name]!;
  next.workloads[w.name] = { what: w.what, relative: Math.round(relative * 1000) / 1000, stepsPerSecond: Math.round(sps) };
  if (!baseline) {
    lines.push(`${w.name.padEnd(10)} ${sps.toFixed(0).padStart(6)} steps/s  relative ${relative.toFixed(3)}`);
    continue;
  }
  const base = baseline.workloads[w.name];
  if (!base) {
    failed = true;
    lines.push(`FAIL ${w.name}: no baseline in ${FILE}; run npm run perf:throughput -- --update`);
    continue;
  }
  const change = relative / base.relative - 1;
  const ok = change >= -baseline.tolerance;
  failed ||= !ok;
  lines.push(
    `${ok ? 'ok  ' : 'FAIL'} ${w.name.padEnd(10)} ${sps.toFixed(0).padStart(6)} steps/s  relative ${relative.toFixed(3)} vs baseline ${base.relative.toFixed(3)} (${change >= 0 ? '+' : ''}${(change * 100).toFixed(1)}%, floor -${baseline.tolerance * 100}%)`,
  );
  table.push(`| ${w.name} | ${sps.toFixed(0)} | ${relative.toFixed(3)} | ${base.relative.toFixed(3)} | ${(change * 100).toFixed(1)}% |`);
}
for (const l of lines) console.log(l);
if (update) {
  writeFileSync(FILE, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`Baseline written to ${FILE}.`);
} else if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Simulator throughput (fails below -${TOLERANCE * 100}%)\n\n${table.join('\n')}\n`);
}
if (failed) process.exit(1);
