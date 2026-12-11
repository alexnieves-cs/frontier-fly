// Fly one FrontierBench flight from Node with the frontier-fly SDK, check a mission file and draw the flight.
//
//   npm install <frontier-fly-sdk tarball or its release URL>
//   npm start                   ->  prints the flight's score and writes flight.svg
//
// The lib is ES2022 plus Node's types, with no DOM: the SDK's types need neither DOM nor bundler types. CI (scripts/sdk/smoke.mjs)
// runs this against the packed tarball and checks the flight against the committed scoreboard result.
import { writeFileSync } from 'node:fs';
import { BENCH_VERSION, OBS_DIM, sampleMission, validateMission, type BenchPilot } from 'frontier-fly';
import { BASELINES, BENCH_TASKS, benchRuns, createEnv } from 'frontier-fly/experimental';
import { flightSvg, recordFlight } from 'frontier-fly/viewer';

// The mission file format: build one, validate it, and catch a broken one.
const mission = sampleMission(1);
const ok = validateMission(mission);
const broken = validateMission({ ...mission, schemaVersion: 99 });
console.log(`mission "${mission.name}": ${ok.ok ? 'valid' : 'invalid'}; a schemaVersion 99 copy is ${broken.ok ? 'valid' : `rejected: ${broken.issues[0]?.message ?? 'no reason given'}`}`);

// The simulator and the benchmark: the first test flight of the one-room task, flown by the planner baseline.
const env = await createEnv();
try {
  const taskIndex = BENCH_TASKS.findIndex((t) => t.id === 'room');
  const task = BENCH_TASKS[taskIndex]!;
  const run = benchRuns('test', taskIndex)[0]!;
  const pilot: BenchPilot = BASELINES.planner!();
  const flight = recordFlight(env, task, run, pilot);
  const e = flight.episode;
  console.log(`FrontierBench v${BENCH_VERSION}, ${OBS_DIM} observation floats; ${pilot.name} on "${task.label}" seed ${run.seed}: coverage ${(e.coverage * 100).toFixed(1)}%, ${e.collisions} contacts, ${e.steps} steps`);
  // The viewer: a top-down SVG of the flight.
  writeFileSync('flight.svg', flightSvg(flight.building, flight.trail));
  console.log(`flight.svg: ${flight.trail.length / 3} positions`);
  console.log(`EPISODE ${JSON.stringify(e)}`);
} finally {
  env.dispose();
}
