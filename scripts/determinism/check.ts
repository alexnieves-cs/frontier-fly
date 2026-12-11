// Same seed, same flight, on every platform: re-fly a fixed sample of the committed scoreboard flights and a few
// whole missions, and check they come out bit for bit as committed. CI runs this on Linux, macOS and Windows,
// x64 and ARM, Node 22, 24 and 26 (.github/workflows/ci.yml, job cross-platform). docs/DETERMINISM.md says what this
// proves and what it does not.
//
//   npm run determinism                 # check; exits 1 on any difference
//   npm run determinism -- --write      # re-record tests/fixtures/platform-fingerprints.json (after an intended change)
//   npm run determinism -- --quick      # first two groups only, for a fast local look
//
// Four kinds of check:
// - flights: the first test flight of every task, for the pilots below, re-flown and compared field by field with
//   its record in bench/results (the files the scoreboard is built from). Nothing here is re-recorded: a flight that
//   moves means the scoreboard moved.
// - missions and env traces: hashes of whole mission runs (scripts/mission-fingerprint.ts) and of raw env step
//   streams (tests/support/envTrace.ts), compared with tests/fixtures/platform-fingerprints.json.
// - fdlibm: hashes of the portable math the simulator calls (src/shared/fdlibm.ts) over fixed inputs. A gate.
// - math: the same for the engine's own Math. Not a gate: Math differs between processors (Linux and macOS on ARM
//   round a few last bits differently), which is why the simulator does not call it; these rows show where.
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { HARD_TRACKS, trackRuns, trackTasks, type HardTrack } from '../../src/bench/hard';
import { runBenchEpisode } from '../../src/bench/run';
import { BENCH_TASKS, benchRuns, type BenchRun, type BenchTask } from '../../src/bench/tasks';
import { MISSION_MODES, missionModeOptions, type MissionMode } from '../../src/eval/missions';
import { policyFromFile } from '../../src/mission/autonomy/policy';
import { createPerceptionSource } from '../../src/mission/autonomy/perception';
import { runMission } from '../../src/mission/autonomy/runner';
import { SCENARIOS } from '../../src/mission/autonomy/scenarios';
import { buildMissionWorld, missionForWorld } from '../../src/mission/autonomy/world';
import { SHIPPED_CHECKPOINT_PATH } from '../../src/rl/checkpoint';
import { createEnv, type ExplorerEnv } from '../../src/sim/env';
import { runTrace, TRACE_CASES } from '../../tests/support/envTrace';
import { loadPilot, loadPlanSet } from '../bench/lib';
import { mathHashes, mathValues } from './math';

export const FINGERPRINTS_PATH = 'tests/fixtures/platform-fingerprints.json';

/** Which committed flights to re-fly: a results file, its pilot, and the tasks and runs it was scored on. */
interface FlightGroup {
  name: string;
  file: string;
  pilot: string;
  tasks: readonly BenchTask[];
  runs: (taskIndex: number) => BenchRun[];
}

function flightGroups(): FlightGroup[] {
  const plans = loadPlanSet();
  const main = (pilot: string): FlightGroup => ({ name: `bench/${pilot}`, file: `bench/results/${pilot}.json`, pilot, tasks: BENCH_TASKS, runs: (ti) => benchRuns('test', ti, plans) });
  const hard = (track: HardTrack, pilot: string): FlightGroup => {
    const dir = track === 'hard' ? 'bench/results/hard' : `bench/results/hard-${track}`;
    return { name: `${track}/${pilot}`, file: `${dir}/${pilot}.json`, pilot, tasks: trackTasks(track), runs: (ti) => trackRuns(track, 'test', ti) };
  };
  return [
    // The headline planner on every task of every board, so each sensor model, airframe and hazard is flown.
    main('planner-view'),
    ...HARD_TRACKS.map((t) => hard(t, 'planner-view')),
    // The shipped network (SIMD WASM inference), the learned goal picker, and two published baselines.
    main('policy'),
    hard('hard', 'learned-view'),
    hard('hard', 'nbvp'),
    hard('hard', 'info-gain'),
  ];
}

/** Paths where two JSON values differ. Numbers must be the same double, not merely close. */
export function exactDiff(got: unknown, want: unknown, path = ''): string[] {
  if (typeof got === 'number' || typeof want === 'number') return Object.is(got, want) ? [] : [`${path}: ${String(got)} vs ${String(want)}`];
  if (got === null || want === null || typeof got !== 'object' || typeof want !== 'object') return got === want ? [] : [`${path}: ${JSON.stringify(got)} vs ${JSON.stringify(want)}`];
  if (Array.isArray(got) !== Array.isArray(want)) return [`${path}: array vs object`];
  const keys = new Set([...Object.keys(got), ...Object.keys(want)]);
  return [...keys].flatMap((k) => exactDiff((got as Record<string, unknown>)[k], (want as Record<string, unknown>)[k], path ? `${path}.${k}` : k));
}

/** A run as it is written to bench/results: through JSON, so undefined fields drop out the same way. */
const asCommitted = <T>(v: T): unknown => JSON.parse(JSON.stringify(v));

const sha = (v: unknown) => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex').slice(0, 16);

/** Missions: every scenario with an indoor explorer of each kind (policy, planner, planner on the quad on its own pose). */
const MISSION_SEED = 9101; // a dev seed (scripts/mission-fingerprint.ts); the bench seeds stay untouched
const MISSION_SAMPLE: readonly MissionMode[] = ['policy', 'sensor', 'sensorQuadLoc'];

async function missionHashes(): Promise<Record<string, string>> {
  const policy = policyFromFile(readFileSync(SHIPPED_CHECKPOINT_PATH));
  const rows: Record<string, string> = {};
  for (const scenario of SCENARIOS) {
    for (const mode of MISSION_MODES.filter((m) => MISSION_SAMPLE.includes(m))) {
      const world = buildMissionWorld({ ...scenario.world, seed: MISSION_SEED });
      const mission = missionForWorld(world, scenario.mission);
      const run = await runMission(mission, world, createPerceptionSource(world), {
        ...scenario.runner,
        operator: () => 'approve' as const,
        ...missionModeOptions(mode, policy),
      });
      rows[`${scenario.id}/${MISSION_SEED}/${mode}`] = `${run.outcome} ${run.tSec.toFixed(2)}s ${sha(run)}`;
    }
  }
  return rows;
}

async function traceHashes(): Promise<Record<string, string>> {
  const rows: Record<string, string> = {};
  for (const c of TRACE_CASES) {
    const env = await createEnv();
    rows[c.name] = runTrace(env, c).hash;
    env.dispose();
  }
  return rows;
}

interface Fingerprints {
  note: string;
  missions: Record<string, string>;
  traces: Record<string, string>;
  fdlibm: Record<string, string>;
  math: Record<string, string>;
}

interface Row {
  check: string;
  ok: boolean;
  gate: boolean;
  detail: string;
}

async function flyGroup(env: ExplorerEnv, g: FlightGroup, rows: Row[]): Promise<void> {
  const committed = (JSON.parse(readFileSync(g.file, 'utf8')) as { episodes: { task: string; seed: number }[] }).episodes;
  const { make } = await loadPilot(g.pilot);
  const pilot = await make();
  for (let ti = 0; ti < g.tasks.length; ti++) {
    const task = g.tasks[ti]!;
    const run = g.runs(ti)[0]!;
    const want = committed.find((e) => e.task === task.id && e.seed === run.seed);
    const check = `flight ${g.name} ${task.id} seed ${run.seed}`;
    if (!want) {
      rows.push({ check, ok: false, gate: true, detail: `no committed flight in ${g.file}` });
      continue;
    }
    const diff = exactDiff(asCommitted(runBenchEpisode(env, task, run, pilot)), want);
    rows.push({ check, ok: diff.length === 0, gate: true, detail: diff.length ? diff.slice(0, 4).join('; ') : 'identical to bench/results' });
  }
  await pilot.close?.();
}

function compareTable(kind: string, got: Record<string, string>, want: Record<string, string> | undefined, gate: boolean, rows: Row[]): void {
  for (const k of new Set([...Object.keys(got), ...Object.keys(want ?? {})])) {
    const ok = want?.[k] === got[k];
    rows.push({ check: `${kind} ${k}`, ok, gate, detail: ok ? got[k]! : `got ${got[k] ?? '(none)'}, committed ${want?.[k] ?? '(none)'}` });
  }
}

async function main(): Promise<number> {
  const write = process.argv.includes('--write');
  const quick = process.argv.includes('--quick');
  const where = `${platform()} ${arch()}, Node ${process.versions.node}, V8 ${process.versions.v8}`;
  const t0 = Date.now();
  console.log(`Cross-platform determinism check on ${where}`);

  const fingerprints: Fingerprints = {
    note: 'Recorded by scripts/determinism/check.ts --write. Must match on every platform in CI (docs/DETERMINISM.md).',
    missions: quick ? {} : await missionHashes(),
    traces: await traceHashes(),
    fdlibm: mathHashes(mathValues('fdlibm')),
    math: mathHashes(mathValues('Math')),
  };
  if (write) {
    writeFileSync(FINGERPRINTS_PATH, `${JSON.stringify(fingerprints, null, 2)}\n`);
    console.log(`wrote ${FINGERPRINTS_PATH}`);
    return 0;
  }

  const rows: Row[] = [];
  const committed = JSON.parse(readFileSync(FINGERPRINTS_PATH, 'utf8')) as Fingerprints;
  if (!quick) compareTable('mission', fingerprints.missions, committed.missions, true, rows);
  compareTable('env trace', fingerprints.traces, committed.traces, true, rows);
  compareTable('fdlibm', fingerprints.fdlibm, committed.fdlibm, true, rows);
  compareTable('math', fingerprints.math, committed.math, false, rows);
  const env = await createEnv();
  for (const g of quick ? flightGroups().slice(0, 2) : flightGroups()) await flyGroup(env, g, rows);
  env.dispose();

  for (const r of rows) console.log(`${r.ok ? 'same' : r.gate ? 'DIFF' : 'diff (info)'}  ${r.check}  ${r.detail}`);
  const failed = rows.filter((r) => r.gate && !r.ok);
  const mathDiffs = rows.filter((r) => !r.gate && !r.ok);
  const flights = rows.filter((r) => r.check.startsWith('flight'));
  const secs = Math.round((Date.now() - t0) / 1000);
  const verdict = failed.length
    ? `${failed.length} of ${rows.filter((r) => r.gate).length} checks differ from the committed results`
    : `${flights.length} scoreboard flights, ${Object.keys(fingerprints.missions).length} missions and ${Object.keys(fingerprints.traces).length} env traces identical to the committed results`;
  console.log(`\n${verdict} on ${where} (${secs} s)${mathDiffs.length ? `; Math differs on ${mathDiffs.map((r) => r.check.slice(5)).join(', ')} (informational)` : ''}`);

  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    const lines = [`### Same seed, same flight: ${platform()} ${arch()}, Node ${process.versions.node}`, '', `${failed.length ? 'Failed' : 'Passed'}: ${verdict} (${secs} s).`, ''];
    const shown = [...failed, ...mathDiffs];
    if (shown.length) lines.push('| check | result |', '|---|---|', ...shown.map((r) => `| ${r.check} | ${r.gate ? 'differs' : 'differs (informational)'}: ${r.detail.replace(/[\\|]/g, '\\$&')} |`), '');
    appendFileSync(summary, `${lines.join('\n')}\n`);
  }
  return failed.length ? 1 : 0;
}

process.exitCode = await main();
