// frontier-fly, headless: crash-test a pilot, score FrontierBench, fly the built-in autopilot's
// search mission, or export a QGroundControl plan from a terminal, a CI job or a container. No browser, no GPU.
//
//   npm run cli -- crash-test --pilot my-pilot.ts
//   npm run cli -- mission --scenario cabin-day
//   npm run cli -- bench --pilot guarded --split dev --tasks room,hard
//   npm run cli -- bench --track hard --pilot planner-view --limit 3
//   npm run cli -- bench --track hard --pilot planner-view --drone drones/micro-whoop.json
//   npm run cli -- drone --check my-drone.json
//   npm run cli -- plan --seed 4242 --out woods.plan
//   npm run cli -- autopilot --firmware ardupilot --seed 4242
//   docker run --rm ghcr.io/alexnieves-cs/frontier-fly mission --scenario backpack-night
//
// `npm run build:cli` bundles this file and the two data files it reads into dist-cli/, which is
// what the Docker image ships. Run from the repository, it reads the same files from public/.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASELINES, policyPilot } from '../../src/bench/baselines';
import { buildingRuns, buildingTask } from '../../src/bench/building';
import { HARD_TRACKS, HARD_VERSION, trackRuns, trackTasks, type HardTrack } from '../../src/bench/hard';
import type { BenchPilot } from '../../src/bench/pilot';
import { benchContext, benchEpisodeSetup, runBenchEpisode, type BenchEpisode } from '../../src/bench/run';
import { BENCH_SEEDS, BENCH_TASKS, BENCH_VERSION, benchRuns, SAFE_COLLISIONS, type BenchSplit } from '../../src/bench/tasks';
import { BENCH_SCENARIOS, isMissionMode, MISSION_MODE_SPECS, MISSION_MODES, missionModeOptions, type MissionMode } from '../../src/eval/missions';
import { createPerceptionSource } from '../../src/mission/autonomy/perception';
import { policyFromCheckpoint, type NormalizedPolicy } from '../../src/mission/autonomy/policy';
import { buildReport, reportMarkdown } from '../../src/mission/autonomy/report';
import { runMission } from '../../src/mission/autonomy/runner';
import { buildMissionWorld, missionForWorld } from '../../src/mission/autonomy/world';
import { buildFlightPlan, type Finish, type Firmware } from '../../src/mission/export/flightPlan';
import { qgcPlanJson } from '../../src/mission/export/formats';
import { GEO_ORIGINS, type GeoOriginId } from '../../src/mission/export/geo';
import { routeFromCoverage } from '../../src/mission/export/route';
import { woodsSampleMission } from '../../src/mission/outdoorWorld';
import { parsePlanSet, type PlanSet } from '../../src/plans';
import { BUILDING_FORMATS, checkBuilding, importBuilding, ImportError, MAX_BUILDING_FILE_BYTES, planToGeoJson, type BuildingFile, type BuildingFormat, type ImportedBuilding } from '../../src/plans/import';
import { parseMapYaml } from '../../src/plans/import/occupancy';
import { parseCheckpoint, SHIPPED_POLICY_URL } from '../../src/rl/checkpoint';
import { actingWeights, InferPolicy } from '../../src/rl/infer';
import { COVERAGE_SUCCESS, MAX_HARD_COLLISIONS } from '../../src/shared/constants';
import { RNG } from '../../src/shared/rng';
import { createEnv, policyEpisodeLimits } from '../../src/sim/env';
import { DEFAULT_DRONE, DRONES, describeDrone, validateDrone, type DroneConfig } from '../../src/drone';
import { flightRecords, flightsToCsv, flightsToJsonl, type FlightRecord, type FlightSource } from '../../src/formats/flights';
import { recordBenchFlight, missionFlightLog } from '../../src/formats/flightLogs';
import { flightFailures, flightsToJunit } from '../../src/formats/junit';
import { writeFlightLog } from '../../src/formats/mcap';
import { AUTOPILOTS, AUTOPILOT_PORTS, type Autopilot } from '../../src/autopilot';
import { DEFAULT_HOME, resolveWorld, serveAutopilot } from '../autopilot/serve';
import { LIGHTING_PRESETS, type LightingPreset } from '../../src/sim/lighting';
import { RosbridgeClient } from '../../src/ros/rosbridge';
import { RosSimBridge, type BridgeStatus } from '../../src/ros/bridge';
import { summarize } from '../bench/lib';
import { sandboxedPilot } from '../bench/sandbox';
import { type OptionKind, parseArgs, type ParsedArgs, UsageError } from './args';
import { CRASH_TEST_HELP, CRASH_TEST_OPTIONS, REQUIRE, crashTest } from '../lab/command';
import { DEPTHS } from '../../src/lab';
import { doctorText, PLAN_SET_FILE, runDoctor } from './doctor';
import { CliError, classify, EXIT, formatError, nodeVersionError, wantsJsonErrors, writeError } from './errors';

declare const __FF_VERSION__: string | undefined;
const VERSION = typeof __FF_VERSION__ === 'string' ? __FF_VERSION__ : 'dev';

/** v3 tasks the ros command can fly by seed (the real-plan task needs a file: pass one instead). */
const ROS_TASKS = BENCH_TASKS.filter((t) => !t.plans).map((t) => t.id);

const HELP = `frontier-fly ${VERSION}: a crash test for indoor drone autopilots, and the simulator behind it, headless.

Usage: frontier-fly <command> [options]

Commands
${CRASH_TEST_HELP}
  mission   Fly the woods-to-building mission and print the after-action report.
            --scenario <id>   ${BENCH_SCENARIOS.map((s) => s.id).join(', ')} (default cabin-day)
            --seed <n>        world seed (default: the scenario's own)
            --pilot <mode>    indoor explorer: ${MISSION_MODES.join(', ')} (default policy)
            --json <file>     write the report and flight summary as JSON
            --report <file>   write the report as Markdown
            --track <file>    write the flown track as CSV (t, x, y, z, phase)
            --mcap <file>     write the flight log as MCAP (opens in Foxglove)
            --log             print the mission log as it was recorded
  bench     Score a pilot on FrontierBench: a scoreboard track, or the legacy v${BENCH_VERSION} tasks.
            --track <id>      ${HARD_TRACKS.join(', ')}; leave out for v${BENCH_VERSION}
            --pilot <id>      ${[...Object.keys(BASELINES), 'policy', 'guarded'].join(', ')} (default planner)
                              or a pilot file of yours: pilot.py, .ts or .js (guide docs/PILOTS.md)
            --split <split>   dev or test (default dev)
            --tasks <a,b>     only these tasks (frontier-fly list names them)
            --limit <n>       only the first n flights of each task (a smoke run, not a score)
            --drone <drone>   fly this drone: a built-in id (${Object.keys(DRONES).join(', ')}) or a drone file;
                              anything but the default is not a leaderboard score
            --out <file>      write the result JSON (same shape as npm run bench:score)
            --csv <file>      write one row per flight as CSV
            --jsonl <file>    write one line per flight as JSON Lines
            --junit <file>    write a JUnit XML test report: a test case per flight, failed on a crash
                              or a missed return
            --fail-below <x>  in the JUnit report, also fail a flight that scores under x (0 to 1)
            --mcap <dir>      write each flight's log as MCAP into this folder (opens in Foxglove)
  convert   Turn result JSON files (bench/results/, bench --out) into CSV, JSON Lines or JUnit XML.
            --in <a,b>        result files, comma-separated; their flights go in one table
            --csv <file>      (default when no output is named: CSV on stdout)
            --jsonl <file>
            --junit <file>
            --fail-below <x>  as for bench
  drone     List the built-in drones, or check a drone file and print what it flies like.
            --check <drone>   a built-in id or a drone file (schema drones/drone.schema.json, guide docs/DRONES.md)
  plan      Export the woods coverage sweep as a QGroundControl .plan (PX4 or ArduPilot).
            --seed <n>        woods seed (default 4242)
            --home <id>       ${Object.keys(GEO_ORIGINS).join(', ')} (default px4-sitl)
            --firmware <id>   px4 or ardupilot (default: from --home)
            --finish <how>    rtl or land (default rtl)
            --out <file>      write the plan here (default: print it)
  autopilot Be the simulator for a PX4 or ArduPilot autopilot running in software (SITL); guide docs/AUTOPILOTS.md.
            The autopilot's own estimator and controllers fly frontier-fly's motor-level quadrotor. Simulation
            only. Exits when the autopilot goes away (or after --duration), with a summary.
            --firmware <id>   px4: PX4 SITL connects on TCP ${AUTOPILOT_PORTS.px4} (airframe 10016)
                              ardupilot: ArduPilot SITL started with --model JSON sends to UDP ${AUTOPILOT_PORTS.ardupilot}
                              (default px4)
            --seed <n>        the woods under the route: terrain and trees from this seed (default 4242)
            --home <id>       where the pad is: ${Object.keys(GEO_ORIGINS).join(', ')} (default: the firmware's SITL home)
            --plan <file>     take the home, and the woods from <file>.meta.json if present, from a .plan
            --port <n>        listen here instead
            --speed <x>       PX4: times real time, 0 = as fast as PX4 answers (default 1). ArduPilot sets
                              its own pace (its --speedup)
            --duration <s>    stop after this many simulated seconds
            --truth <file>    write the true track (1 Hz) and the closest approach to any tree as JSON
            --json <file>     write the session summary as JSON
  import    Read your own floor plan, check every room can be reached, and save it (docs/BUILDINGS.md).
            frontier-fly import <file> [options]: GeoJSON, ASCII DXF, a ROS map (.yaml; its image is read
            from beside it, or name the .pgm/.png too) or a plan .json
            --format <f>      ${BUILDING_FORMATS.join(', ')} (default: from the file)
            --resolution <m>  metres per pixel of a map image given without its .yaml (default 0.05)
            --door-width <m>  narrowest gap read as a corridor, not a doorway, when rooms are found (default 0.9)
            --out <file>      write the plan as JSON (fly reads it back exactly)
            --geojson <file>  write the plan as GeoJSON, to edit and import again
            --json            print the summary as JSON
  fly       Fly a pilot through your floor plan and print what it covered (the apartments task's rules).
            frontier-fly fly <file> [options]: any file import reads
            --pilot <pilot>   a built-in id or a pilot file of yours, as for bench (default planner)
            --flights <n>     flights, one per seed (default 3)
            --seed <n>        first seed (default 1); with --quad it draws the sensor noise and dynamics,
                              without it every seed flies the same flight
            --lighting <id>   ${LIGHTING_PRESETS.join(', ')} (default day)
            --quad            fly the quadrotor model with randomized dynamics, not the kinematic drone
            --drone <drone>   fly this drone, as for bench
            --out <file>      write the flights as JSON
  ros       Fly one drone through ROS 2 (simulation only): lidar, odometry, TF, camera and the floor plan
            out, /cmd_vel and a reset service in, on the sim clock (/clock). Needs a rosbridge server
            (ros2 launch rosbridge_server rosbridge_websocket_launch.xml); guide docs/ROS2.md.
            frontier-fly ros [building file] [options]: a file import reads, or a FrontierBench task
            --url <ws://...>  the rosbridge server (default ws://localhost:9090)
            --task <id>       ${ROS_TASKS.join(', ')} (default room; ignored with a building file)
            --seed <n>        the building and noise seed (default: the task's first dev seed; 1 for a file)
            --pilot <pilot>   fly this pilot whenever /cmd_vel is quiet (default: hover); as for bench
            --drone <drone>   fly this drone, as for bench
            --lighting <id>   with a building file, as for fly
            --quad            with a building file, as for fly
            --rate <x>        simulated seconds per wall second (default 1; 0 runs as fast as it can)
            --duration <s>    stop after this many simulated seconds (default: run until stopped)
            --namespace <ns>  put the drone's topics under this name, e.g. /drone1 (/clock and TF stay global)
            --map <which>     what /map carries: true, the whole floor plan (default), or built, only what the
                              scan has seen so far (unknown elsewhere), which a frontier explorer needs
            --scan-beams <n>  beams in /scan, 8 to 1440 (default 32, the simulator's own ring; 360 with --map built)
            --no-camera       publish no camera topics
  list      Scenarios, mission pilots, bench pilots, tasks and built-in drones.
  doctor    Check this machine can run every command: Node, WebAssembly, data files, physics, and one
            published flight flown again and compared. Exits 3 if a check fails.
            --json            print the checks as JSON

Global options
  --assets <dir>   where checkpoints/ and plans/ live (default: next to this file, else public/)
  --json-errors    print an error as one JSON line on stderr (or set FRONTIER_FLY_ERRORS=json)
  --version, --help

Exit codes: 0 done, 1 a bug or a failed run, 2 a usage error (nothing ran), 3 this machine cannot run
it (frontier-fly doctor says why). Every error message ends with a next step.

Everything is deterministic: the same command and seed fly the same flight.`;

function assetsDir(args: ParsedArgs): string {
  const given = args.string('assets') ?? process.env.FRONTIER_FLY_ASSETS;
  if (given) return given;
  const beside = join(dirname(fileURLToPath(import.meta.url)), 'assets');
  return existsSync(join(beside, SHIPPED_POLICY_URL)) ? beside : 'public';
}

const REINSTALL = 'Pull the Docker image again, or in a checkout run npm ci && npm run build:cli; frontier-fly doctor checks every data file.';

function readAsset(args: ParsedArgs, file: string): Buffer {
  const path = join(assetsDir(args), file);
  if (!existsSync(path)) throw new CliError('environment', `missing data file ${path}.`, `Pass --assets <dir> pointing at the folder that holds ${file}, or reinstall. ${REINSTALL}`);
  return readFileSync(path);
}

/** Parse a data file, or stop with an environment error naming the file (a damaged install, not a bug). */
function parseAsset<T>(args: ParsedArgs, file: string, parse: (bytes: Buffer) => T): T {
  const bytes = readAsset(args, file);
  try {
    return parse(bytes);
  } catch (e) {
    throw new CliError('environment', `${join(assetsDir(args), file)} is damaged: ${(e as Error).message}.`, REINSTALL);
  }
}

const shippedCheckpoint = (args: ParsedArgs) => parseAsset(args, SHIPPED_POLICY_URL, (b) => parseCheckpoint(b));

/** Write an output file, turning a missing folder, a permission error or a full disk into a message with a fix. */
function writeOutput(path: string, data: string | Uint8Array): void {
  try {
    writeFileSync(path, data);
  } catch (e) {
    throw writeError(path, e) ?? e;
  }
}

function oneOf<T extends string>(value: string, known: readonly T[], what: string): T {
  if (!(known as readonly string[]).includes(value)) throw new UsageError(`unknown ${what} "${value}"; known: ${known.join(', ')}`);
  return value as T;
}

const out = (s: string) => process.stdout.write(s.endsWith('\n') ? s : `${s}\n`);
/** Progress goes to stderr, so stdout stays clean for a report or plan piped elsewhere. */
const progress = (s: string) => process.stderr.write(`${s}\n`);

async function mission(args: ParsedArgs): Promise<number> {
  const scenarioId = args.string('scenario') ?? 'cabin-day';
  const scenario = BENCH_SCENARIOS.find((s) => s.id === scenarioId);
  if (!scenario) throw new UsageError(`unknown scenario "${scenarioId}"; known: ${BENCH_SCENARIOS.map((s) => s.id).join(', ')}`);
  const pilot = args.string('pilot') ?? 'policy';
  if (!isMissionMode(pilot)) throw new UsageError(`unknown mission pilot "${pilot}"; known: ${MISSION_MODES.join(', ')}`);
  const seed = args.int('seed') ?? scenario.world.seed;
  if (seed === undefined) throw new UsageError('--seed is required for this scenario');

  const world = buildMissionWorld({ ...scenario.world, seed });
  const plan = missionForWorld(world, scenario.mission);
  const source = createPerceptionSource(world);
  const policy = MISSION_MODE_SPECS[pilot].explorer === 'policy' ? policyFromCheckpoint(shippedCheckpoint(args)) : undefined;
  // A marginal opening asks the operator even under automatic entry. Headless, nobody is there to
  // answer, so the CLI approves, as the mission bench does, and says so in the report notes.
  let asks = 0;
  const options = {
    ...scenario.runner,
    operator: () => {
      asks++;
      return 'approve' as const;
    },
    ...missionModeOptions(pilot as MissionMode, policy satisfies NormalizedPolicy | undefined),
  };
  progress(`Flying "${scenario.title}" on seed ${world.seed} with the ${pilot} indoor explorer...`);
  const t0 = performance.now();
  const run = await runMission(plan, world, source, options);
  const wallSec = (performance.now() - t0) / 1000;
  const report = buildReport(run, source, world);
  if (asks) report.notes.push(`The operator was asked ${asks} time(s) to approve an entry; headless runs approve.`);

  if (args.flag('log')) for (const l of run.log) out(`${l.tSec.toFixed(1).padStart(7)} s  ${l.message}`);
  out(reportMarkdown(report));
  const expected = run.outcome === scenario.expect.outcome;
  out(`Outcome: ${run.outcome} (${expected ? 'as expected' : `expected ${scenario.expect.outcome}`}). ${run.tSec.toFixed(0)} s of flight simulated in ${wallSec.toFixed(1)} s.`);

  const json = args.string('json');
  if (json) {
    const summary = {
      frontierFly: VERSION,
      scenario: scenario.id,
      seed: world.seed,
      pilot,
      expectedOutcome: scenario.expect.outcome,
      asExpected: expected,
      simSec: run.tSec,
      wallSec,
      report,
      phases: run.phases,
      entries: run.entries,
      collisions: run.collisions,
      batteryStartPct: run.batteryStartPct,
      batteryEndPct: run.batteryEndPct,
      landedHome: run.landedHome,
      indoorExplorer: run.indoorExplorer,
      log: run.log,
    };
    writeOutput(json, `${JSON.stringify(summary, null, 2)}\n`);
    progress(`wrote ${json}`);
  }
  const md = args.string('report');
  if (md) {
    writeOutput(md, reportMarkdown(report));
    progress(`wrote ${md}`);
  }
  const track = args.string('track');
  if (track) {
    const rows = run.track.map((p) => `${p.t.toFixed(2)},${p.pos[0].toFixed(3)},${p.pos[1].toFixed(3)},${p.pos[2].toFixed(3)},${p.phase}`);
    writeOutput(track, `t,x,y,z,phase\n${rows.join('\n')}\n`);
    progress(`wrote ${track} (${rows.length} samples)`);
  }
  const mcap = args.string('mcap');
  if (mcap) {
    const bytes = await writeFlightLog(missionFlightLog(run, world, { scenario: scenario.id, pilot, frontierFly: VERSION }), `frontier-fly ${VERSION}`);
    writeOutput(mcap, bytes);
    progress(`wrote ${mcap} (${run.track.length} poses, ${(bytes.length / 1024).toFixed(0)} KiB)`);
  }
  return 0;
}

/** The shipped network, deterministic, from the actor-only policy.bin (as the Python server loads it). */
function shippedActor(args: ParsedArgs): (obs: Float32Array) => Float32Array {
  const ck = shippedCheckpoint(args);
  const net = new InferPolicy(ck.obsDim, ck.actDim, ck.hidden, 1);
  net.setWeights(actingWeights(ck.weights, ck.obsDim, ck.actDim, ck.hidden));
  const rng = new RNG(1);
  return (obs) => net.actWith(obs, 1, rng, true).action.slice();
}

/** A pilot to fly, where results say it came from, and how to stop it (a pilot file runs in its own worker or process). */
interface LoadedPilot {
  pilot: BenchPilot;
  source: string;
  close(): Promise<void>;
}

const PILOT_FILE = /\.(py|ts|js|mjs)$/;

/** `--pilot`: a built-in id, or a pilot file (docs/PILOTS.md), which runs in the sandbox leaderboard entries run in. */
async function openPilot(args: ParsedArgs, id: string): Promise<LoadedPilot> {
  if (!PILOT_FILE.test(id)) return { pilot: builtInPilot(args, id), source: `baseline:${id}`, close: async () => {} };
  if (!existsSync(id)) throw new UsageError(`no pilot file "${id}"`);
  const pilot = await sandboxedPilot(id);
  return { pilot, source: id, close: () => pilot.close() };
}

function builtInPilot(args: ParsedArgs, id: string): BenchPilot {
  if (id === 'policy' || id === 'guarded') {
    const name = id === 'policy' ? 'Shipped policy (DAgger + PPO)' : 'Shipped policy (DAgger + PPO) under the lidar guard';
    return policyPilot(name, shippedActor(args), id === 'guarded');
  }
  const make = BASELINES[id];
  if (!make) throw new UsageError(`unknown bench pilot "${id}"; known: ${[...Object.keys(BASELINES), 'policy', 'guarded'].join(', ')}, or a pilot file (.py, .ts, .js)`);
  return make();
}

/** The number a scoreboard track ranks pilots by (scripts/bench/board.ts): what the camera saw, unless the track scores something else. */
function trackScore(track: HardTrack, r: { cameraScore?: number; watchScore?: number; integrityScore?: number; score: number }): { label: string; value: number } {
  if (track === 'overwatch') return { label: 'overwatch score', value: r.watchScore ?? 0 };
  if (track === 'integrity') return { label: 'integrity score', value: r.integrityScore ?? 0 };
  return { label: 'camera score', value: r.cameraScore ?? 0 };
}

async function bench(args: ParsedArgs): Promise<number> {
  const trackArg = args.string('track');
  const track = trackArg === undefined ? null : oneOf(trackArg, HARD_TRACKS, 'track');
  const split = track ? oneOf(args.string('split') ?? 'dev', ['dev', 'test'] as const, 'split') : oneOf(args.string('split') ?? 'dev', Object.keys(BENCH_SEEDS) as BenchSplit[], 'split');
  const taskList = track ? trackTasks(track) : BENCH_TASKS;
  const only = (args.string('tasks') ?? '').split(',').filter(Boolean);
  for (const t of only) oneOf(t, taskList.map((x) => x.id), 'task');
  const limit = args.int('limit');
  if (limit !== undefined && limit < 1) throw new UsageError('--limit must be at least 1');
  failBelow(args); // a bad --fail-below stops here, before any flight
  const pilotId = args.string('pilot') ?? 'planner';
  const droneArg = args.string('drone');
  const drone = droneArg === undefined ? undefined : loadDrone(droneArg);
  const { pilot, source, close } = await openPilot(args, pilotId);
  if (drone) progress(`Drone: ${describeDrone(drone)}${drone.id === DEFAULT_DRONE.id ? '' : ' [not the default airframe: not comparable to the leaderboard]'}`);
  let plans: PlanSet | null = null;
  const env = await createEnv();
  const t0 = performance.now();
  const episodes: BenchEpisode[] = [];
  const mcapDir = args.string('mcap');
  if (mcapDir) mkdirOutput(mcapDir);
  const trackName = track ?? `v${BENCH_VERSION}`;
  try {
    for (const [ti, task] of taskList.entries()) {
      if (only.length && !only.includes(task.id)) continue;
      if (task.plans) plans ??= parseAsset(args, PLAN_SET_FILE, (b) => parsePlanSet(JSON.parse(b.toString('utf8'))));
      const runs = (track ? trackRuns(track, split as 'dev' | 'test', ti) : benchRuns(split as BenchSplit, ti, task.plans ? plans! : undefined)).slice(0, limit).map((r) => (drone ? { ...r, drone } : r));
      const mine: BenchEpisode[] = [];
      for (const run of runs) {
        if (!mcapDir) {
          mine.push(runBenchEpisode(env, task, run, pilot));
          continue;
        }
        // Recording reads the drone's state before each step and changes nothing about the flight.
        const rec = recordBenchFlight(env, task, run, pilot, { metadata: { track: trackName, split, source, frontierFly: VERSION } });
        mine.push(rec.episode);
        writeOutput(join(mcapDir, `${trackName}-${task.id}-${run.seed}${run.plan ? `-${run.plan.record.id}` : ''}.mcap`), await writeFlightLog(rec.log, `frontier-fly ${VERSION}`));
      }
      episodes.push(...mine);
      const mean = (f: (e: BenchEpisode) => number) => mine.reduce((a, e) => a + f(e), 0) / mine.length;
      const value = track ? mean((e) => (track === 'overwatch' ? e.watch!.score : track === 'integrity' ? e.integrity!.score : e.camera!.footprint)) : mean((e) => e.coverage);
      progress(`${task.id.padEnd(12)} ${(value * 100).toFixed(1).padStart(5)}% over ${mine.length} flights, ${mine.filter((e) => e.crashed).length} crashed (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
    }
  } finally {
    env.dispose();
    await close();
  }
  if (mcapDir) progress(`wrote ${episodes.length} flight logs to ${mcapDir}`);
  const partial = limit !== undefined ? ' [partial run: not comparable to the leaderboard]' : drone && drone.id !== DEFAULT_DRONE.id ? ` [drone ${drone.id}: not comparable to the leaderboard]` : '';
  const droneField = drone ? { drone: drone.id } : {};
  const crashes = `${episodes.filter((e) => e.crashed).length}/${episodes.length} crashed`;
  if (track) {
    const tasks = taskList.filter((t) => !only.length || only.includes(t.id));
    const result = { hard: HARD_VERSION, ...(track !== 'hard' ? { track } : {}), name: pilot.name, source, split, partial: limit !== undefined, ...droneField, frontierFly: VERSION, taskDefs: tasks, ...summarize(episodes, tasks), episodes };
    const s = trackScore(track, result);
    out(`${pilot.name}: ${track} track ${s.label} ${(s.value * 100).toFixed(1)}%, ${crashes}${partial}`);
    writeResult(args, result);
    return 0;
  }
  const result = { bench: BENCH_VERSION, name: pilot.name, source, split, partial: limit !== undefined, ...droneField, frontierFly: VERSION, taskDefs: BENCH_TASKS, ...summarize(episodes), episodes };
  out(`${pilot.name}: score ${(result.score * 100).toFixed(1)}%, ${(result.safeShare * 100).toFixed(0)}% of flights touched nothing (${episodes.filter((e) => e.collisions <= SAFE_COLLISIONS).length}/${episodes.length})${partial}`);
  writeResult(args, result);
  return 0;
}

const DRONE_HINT = 'Fix the fields named above (drones/drone.schema.json has every field and its range; docs/DRONES.md explains them), then run frontier-fly drone --check <file> to check it.';

/** A built-in drone by id, or a drone file; a usage error naming every problem otherwise. */
function loadDrone(arg: string): DroneConfig {
  const builtIn = Object.hasOwn(DRONES, arg) ? DRONES[arg] : undefined;
  if (builtIn) return builtIn;
  if (!existsSync(arg)) throw new UsageError(`no built-in drone or drone file "${arg}"; built-in: ${Object.keys(DRONES).join(', ')}`);
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(arg, 'utf8'));
  } catch (e) {
    throw new CliError('usage', `${arg} is not a JSON drone file: ${(e as Error).message}.`, DRONE_HINT);
  }
  const v = validateDrone(data);
  if (!v.ok) throw new CliError('usage', `${arg} is not a valid drone file:\n${v.issues.map((i) => `  ${i.path || '(file)'}: ${i.message}`).join('\n')}`, DRONE_HINT);
  return v.drone;
}

function drone(args: ParsedArgs): number {
  const which = args.string('check');
  if (which === undefined) {
    out('Built-in drones (frontier-fly bench --drone <id>, or a drone file of your own)');
    for (const d of Object.values(DRONES)) out(`  ${describeDrone(d)}${d.id === DEFAULT_DRONE.id ? ' [default]' : ''}`);
    return 0;
  }
  const d = loadDrone(which);
  const a = d.airframe;
  out(`${which} is a valid drone file.`);
  out(describeDrone(d));
  out(`  mass ${a.massKg} kg, thrust-to-weight ${a.thrustToWeight.toFixed(2)}, crash above ${a.crashSpeedMps} m/s`);
  out(`  top speed ${d.limits.maxSpeedH} m/s horizontal, ${d.limits.maxSpeedV} m/s vertical, ${d.limits.maxYawRate.toFixed(2)} rad/s yaw`);
  out(`  pack ${d.battery.cells}S ${d.battery.mAh} mAh, ${d.battery.capacityWh} Wh`);
  const f = d.faults;
  const faults = [f?.motorThrust && f.motorThrust.some((t) => t < 1) ? `motor thrust ${f.motorThrust.join('/')}` : '', f?.deadLidarRays?.length ? `${f.deadLidarRays.length} dead lidar rays` : ''].filter(Boolean);
  if (faults.length) out(`  faults: ${faults.join(', ')}`);
  if (d.world?.windMps !== undefined || d.world?.lighting) out(`  world overrides: ${[d.world.windMps !== undefined ? `wind ${d.world.windMps} m/s` : '', d.world.lighting ? `lighting ${d.world.lighting}` : ''].filter(Boolean).join(', ')}`);
  return 0;
}

function writeResult(args: ParsedArgs, result: FlightSource): void {
  const file = args.string('out');
  if (file) {
    writeOutput(file, `${JSON.stringify(result, null, 2)}\n`);
    progress(`wrote ${file}`);
  }
  writeTables(args, flightRecords(result), false);
}

/** --fail-below, checked: a share from 0 to 1. */
function failBelow(args: ParsedArgs): number | undefined {
  const raw = args.string('fail-below');
  if (raw === undefined) return undefined;
  const x = Number(raw);
  if (!/^\s*[\d.]+\s*$/.test(raw) || !Number.isFinite(x) || x < 0 || x > 1) throw new UsageError(`--fail-below must be a share from 0 to 1 (0.6 for 60%), got "${raw}"`);
  return x;
}

/** Write the flight tables the options name (--csv, --jsonl, --junit); with none and `csvToStdout`, CSV on stdout. */
function writeTables(args: ParsedArgs, records: FlightRecord[], csvToStdout: boolean): void {
  const below = failBelow(args);
  const csv = args.string('csv');
  const jsonl = args.string('jsonl');
  const junit = args.string('junit');
  if (csv) {
    writeOutput(csv, flightsToCsv(records));
    progress(`wrote ${csv} (${records.length} flights)`);
  }
  if (jsonl) {
    writeOutput(jsonl, flightsToJsonl(records));
    progress(`wrote ${jsonl} (${records.length} flights)`);
  }
  if (junit) {
    writeOutput(junit, flightsToJunit(records, { failBelow: below, properties: { frontierFly: VERSION } }));
    const failed = records.filter((r) => flightFailures(r, below).length).length;
    progress(`wrote ${junit} (${records.length} test cases, ${failed} failed)`);
  }
  if (!csv && !jsonl && !junit && csvToStdout) out(flightsToCsv(records));
}

/** Create an output folder (and its parents), or stop with the reason it cannot be made. */
function mkdirOutput(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true });
  } catch (e) {
    throw writeError(dir, e) ?? e;
  }
}

function convert(args: ParsedArgs): number {
  const files = (args.string('in') ?? '').split(',').filter(Boolean);
  if (!files.length) throw new UsageError('convert needs --in <result.json>[,<more.json>]: the result files to read');
  const records: FlightRecord[] = [];
  for (const file of files) {
    if (!existsSync(file)) throw new UsageError(`no result file "${file}"`);
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      throw new CliError('usage', `${file} is not JSON: ${(e as Error).message}.`, 'Pass a result file written by frontier-fly bench --out or one from bench/results/.');
    }
    try {
      records.push(...flightRecords(data as FlightSource));
    } catch (e) {
      throw new CliError('usage', `${file} is not a FrontierBench result: ${(e as Error).message}.`, 'Pass a result file written by frontier-fly bench --out or one from bench/results/ (src/formats/bench-result.schema.json).');
    }
  }
  writeTables(args, records, true);
  return 0;
}

function plan(args: ParsedArgs): number {
  const seed = args.int('seed') ?? 4242;
  const home = oneOf(args.string('home') ?? 'px4-sitl', Object.keys(GEO_ORIGINS) as GeoOriginId[], 'home');
  const firmware = oneOf<Firmware>(args.string('firmware') ?? (home === 'ardupilot-sitl' ? 'ardupilot' : 'px4'), ['px4', 'ardupilot'], 'firmware');
  const finish = oneOf<Finish>(args.string('finish') ?? 'rtl', ['rtl', 'land'], 'finish');
  const world = buildMissionWorld({ seed });
  const m = woodsSampleMission(seed);
  const fp = buildFlightPlan(m, routeFromCoverage(m, world), { home: GEO_ORIGINS[home], firmware, altitudeRef: 'relative', finish, video: false });
  const json = qgcPlanJson(fp);
  const file = args.string('out');
  if (file) {
    writeOutput(file, json);
    out(`wrote ${file}: ${fp.summary.waypoints} waypoints, ${fp.summary.items} items, about ${fp.summary.estimatedSec} s at ${fp.cruiseSpeedMps} m/s`);
  } else out(json);
  for (const w of fp.warnings) progress(`warning: ${w}`);
  return 0;
}

async function autopilot(args: ParsedArgs): Promise<number> {
  const firmware: Autopilot = oneOf(args.string('firmware') ?? 'px4', AUTOPILOTS, 'firmware');
  const home = oneOf(args.string('home') ?? DEFAULT_HOME[firmware], Object.keys(GEO_ORIGINS) as GeoOriginId[], 'home');
  const planPath = args.string('plan');
  if (planPath && !existsSync(planPath)) throw new UsageError(`no plan at ${planPath}`);
  if (planPath && (args.int('seed') !== undefined || args.string('home'))) throw new UsageError('--plan brings its own home and woods; leave out --seed and --home');
  const port = args.int('port') ?? AUTOPILOT_PORTS[firmware];
  if (port < 1 || port > 65535) throw new UsageError(`--port must be 1 to 65535, got ${port}`);
  const number = (name: string): number | undefined => {
    const v = args.string(name);
    if (v === undefined) return undefined;
    const x = Number(v);
    if (!Number.isFinite(x) || x < 0) throw new UsageError(`--${name} must be a number of 0 or more, got "${v}"`);
    return x;
  };
  const speed = number('speed');
  if (speed !== undefined && firmware !== 'px4') progress('note: --speed only paces PX4; start ArduPilot with --speedup instead.');
  const world = resolveWorld({ autopilot: firmware, plan: planPath, seed: args.int('seed'), home });
  const handle = serveAutopilot({
    autopilot: firmware,
    world,
    port,
    speed,
    durationSec: number('duration'),
    truthPath: args.string('truth'),
    log: progress,
  });
  const stop = () => handle.stop();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  let summary;
  try {
    summary = await handle.done;
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === 'EADDRINUSE') throw new CliError('environment', `port ${port} is already in use.`, 'Stop the other simulator (or the other frontier-fly autopilot), or pass --port.');
    throw e;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
  out(
    `${firmware === 'px4' ? 'PX4' : 'ArduPilot'} session ended (${summary.ended}): ${summary.simTimeSec.toFixed(1)} s simulated, ${summary.steps} steps, ` +
      `${summary.timeouts} lockstep timeouts, ${summary.everArmed ? 'armed and flew' : 'never armed'}` +
      (summary.minTreeClearanceM !== null ? `, closest tree ${summary.minTreeClearanceM} m` : '') +
      '.',
  );
  const json = args.string('json');
  if (json) writeOutput(json, `${JSON.stringify({ frontierFly: VERSION, world: { label: world.label, seed: world.seed, home: world.home }, ...summary }, null, 2)}\n`);
  return EXIT.ok;
}

/** Read the files a building import names; a map.yaml brings the image it names from beside it. */
function readBuildingFiles(paths: readonly string[]): BuildingFile[] {
  if (paths.length === 0) throw new UsageError('name the floor plan file: frontier-fly import <file>');
  const read = (path: string): BuildingFile => {
    if (!existsSync(path)) throw new CliError('usage', `no such file: ${path}.`, 'Check the path; frontier-fly import reads GeoJSON, DXF, a ROS map .yaml or a plan .json.');
    if (statSync(path).size > MAX_BUILDING_FILE_BYTES) throw new CliError('usage', `${path} is larger than 64 MB.`, 'Crop the plan to one building.');
    return { name: basename(path), bytes: new Uint8Array(readFileSync(path)) };
  };
  const files = paths.map(read);
  const yamlAt = paths.findIndex((p) => /\.ya?ml$/i.test(p));
  if (yamlAt >= 0 && files.length === 1) {
    let image: string;
    try {
      image = parseMapYaml(new TextDecoder().decode(files[0]!.bytes)).image;
    } catch (e) {
      throw importFailure(e);
    }
    files.push(read(join(dirname(paths[yamlAt]!), basename(image))));
  }
  return files;
}

/** An import that failed: a usage error (nothing ran) whose message and next step come from the importer. */
function importFailure(e: unknown): unknown {
  if (!(e instanceof ImportError)) return e;
  const [first, ...rest] = e.issues;
  return new CliError('usage', `${first ?? e.message}.`, rest.length ? `${rest.join('; ')}.` : 'docs/BUILDINGS.md shows each format; frontier-fly import --help lists the options.');
}

function metres(args: ParsedArgs, name: string, lo: number, hi: number): number | undefined {
  const v = args.string(name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new UsageError(`--${name} must be a number of metres from ${lo} to ${hi}, got "${v}"`);
  return n;
}

async function importFiles(args: ParsedArgs): Promise<ImportedBuilding> {
  const files = readBuildingFiles(args.positional);
  const format = args.string('format');
  try {
    return await importBuilding(files, {
      ...(format !== undefined ? { format: oneOf(format, BUILDING_FORMATS, 'format') as BuildingFormat } : {}),
      ...(metres(args, 'resolution', 0.001, 1) !== undefined ? { resolution: metres(args, 'resolution', 0.001, 1)! } : {}),
      ...(metres(args, 'door-width', 0.5, 3) !== undefined ? { doorWidth: metres(args, 'door-width', 0.5, 3)! } : {}),
    });
  } catch (e) {
    throw importFailure(e);
  }
}

async function importCommand(args: ParsedArgs): Promise<number> {
  const imported = await importFiles(args);
  const check = checkBuilding(imported.plan);
  const s = check.summary;
  if (args.flag('json')) {
    out(JSON.stringify({ frontierFly: VERSION, format: imported.format, id: imported.plan.id, ok: check.ok, problems: check.problems, warnings: imported.warnings, summary: s }, null, 2));
  } else {
    out(`${imported.plan.id} (${imported.format}): ${imported.plan.areas.length} rooms, ${imported.plan.walls.length} walls, ${imported.plan.doors.length} doors in the plan`);
    if (s) {
      out(`  simulator: ${s.planSize[0].toFixed(1)} × ${s.planSize[1].toFixed(1)} m on a ${s.gridSize[0]} × ${s.gridSize[1]} cell grid, ${s.rooms} rooms${s.droppedRooms ? ` (${s.droppedRooms} too small to list)` : ''}, ${s.doors} door cells, ${s.entrance ? 'starts at the entrance' : 'no entrance found: starts in the largest room'}`);
      out(`  reachable: ${check.ok ? 'yes' : 'NO'}, ${s.reachableVoxels} voxels at flight altitude`);
    }
    for (const w of imported.warnings) out(`  note: ${w}`);
    for (const p of check.problems) out(`  problem: ${p}`);
  }
  const file = args.string('out');
  if (file) {
    writeOutput(file, `${JSON.stringify(imported.plan)}\n`);
    progress(`wrote ${file}`);
  }
  const geo = args.string('geojson');
  if (geo) {
    writeOutput(geo, planToGeoJson(imported.plan));
    progress(`wrote ${geo}`);
  }
  return check.ok ? EXIT.ok : EXIT.failure;
}

/** Why a flight ended, for its progress line. */
function flightEnding(e: BenchEpisode, maxSteps: number): string {
  const at = `at ${(e.steps / 20).toFixed(0)} s`;
  if (e.crashed) return `crashed ${at}`;
  if (e.coverage >= COVERAGE_SUCCESS) return `covered the building ${at}`;
  if (e.steps >= maxSteps) return `flew the whole ${(e.steps / 20).toFixed(0)} s`;
  return e.collisions > MAX_HARD_COLLISIONS ? `stopped for too many contacts ${at}` : `cut short ${at} after 25 s without flying through new air`;
}

/** The kinematic drone has no noise to draw, so a pilot that is itself deterministic flies one flight over and over. */
function sameFlights(episodes: readonly BenchEpisode[]): boolean {
  const key = (e: BenchEpisode): string => JSON.stringify({ ...e, seed: 0 });
  return episodes.length > 1 && episodes.every((e) => key(e) === key(episodes[0]!));
}
const SAME_FLIGHTS_NOTE = 'note: every flight was identical, so this is one result and not a rate. Add --quad: each seed then draws its own sensor noise and dynamics.';

async function fly(args: ParsedArgs): Promise<number> {
  const imported = await importFiles(args);
  const check = checkBuilding(imported.plan);
  if (!check.ok) throw new CliError('failure', `${imported.plan.id} cannot be flown: ${check.problems.join('; ')}.`, 'frontier-fly import <file> shows what was read; docs/BUILDINGS.md says how to fix a plan.');
  const flights = args.int('flights') ?? 3;
  if (flights < 1 || flights > 1000) throw new UsageError('--flights must be from 1 to 1000');
  const seed = args.int('seed') ?? 1;
  if (seed < 0 || seed > 0xffffffff) throw new UsageError('--seed must be from 0 to 4294967295');
  const lighting = oneOf<LightingPreset>(args.string('lighting') ?? 'day', LIGHTING_PRESETS, 'lighting');
  const pilotId = args.string('pilot') ?? 'planner';
  const task = buildingTask({ lighting, dynamics: args.flag('quad') ? 'quad' : 'kinematic' });
  const droneArg = args.string('drone');
  const drone = droneArg === undefined ? undefined : loadDrone(droneArg);
  if (drone) progress(`Drone: ${describeDrone(drone)}`);
  const { pilot, source, close } = await openPilot(args, pilotId);
  const env = await createEnv();
  const episodes: BenchEpisode[] = [];
  const t0 = performance.now();
  try {
    for (const plain of buildingRuns(imported.plan, flights, seed)) {
      const run = drone ? { ...plain, drone } : plain;
      const e = runBenchEpisode(env, task, run, pilot);
      episodes.push(e);
      progress(`flight ${episodes.length} (seed ${run.seed}): flew ${(e.coverage * 100).toFixed(1)}%, saw ${(e.footprint * 100).toFixed(1)}%, ${e.collisions} contacts, ${flightEnding(e, policyEpisodeLimits(task.stage).maxSteps)} (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
    }
  } finally {
    env.dispose();
    await close();
  }
  const mean = (f: (e: BenchEpisode) => number) => episodes.reduce((a, e) => a + f(e), 0) / episodes.length;
  out(`${pilot.name} in ${imported.plan.id}: flew ${(mean((e) => e.coverage) * 100).toFixed(1)}% of the reachable air, its sensors swept ${(mean((e) => e.footprint) * 100).toFixed(1)}% of the floor, ${episodes.filter((e) => e.crashed).length}/${episodes.length} crashed`);
  if (sameFlights(episodes)) progress(SAME_FLIGHTS_NOTE);
  // Not a FrontierBench result (no track or split), so no flight tables: the JSON only.
  const file = args.string('out');
  if (file) {
    writeOutput(file, `${JSON.stringify({ frontierFly: VERSION, building: imported.plan.id, format: imported.format, name: pilot.name, source, ...(drone ? { drone: drone.id } : {}), task, summary: check.summary, ...summarize(episodes, [task]), episodes }, null, 2)}\n`);
    progress(`wrote ${file}`);
  }
  return 0;
}

/** The release this is, also from a checkout, where nothing is bundled in. */
function releaseVersion(): string {
  if (VERSION !== 'dev') return VERSION;
  return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
}

async function ros(args: ParsedArgs): Promise<number> {
  const url = args.string('url') ?? 'ws://localhost:9090';
  if (!/^wss?:\/\/[^\s]+$/.test(url)) throw new UsageError(`--url must be a ws:// or wss:// address, got "${url}"`);
  const rateArg = args.string('rate');
  const rate = rateArg === undefined ? 1 : Number(rateArg);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new UsageError(`--rate must be a number from 0 to 100, got "${rateArg}"`);
  const durationArg = args.string('duration');
  const duration = durationArg === undefined ? Infinity : Number(durationArg);
  if (!(duration > 0)) throw new UsageError(`--duration must be a positive number of seconds, got "${durationArg}"`);
  const droneArg = args.string('drone');
  const drone = droneArg === undefined ? undefined : loadDrone(droneArg);
  const map = oneOf(args.string('map') ?? 'true', ['true', 'built'] as const, 'map');
  const scanBeams = args.int('scan-beams');
  if (scanBeams !== undefined && (scanBeams < 8 || scanBeams > 1440)) throw new UsageError('--scan-beams must be from 8 to 1440');
  const pilotId = args.string('pilot');
  const seedArg = args.int('seed');
  if (seedArg !== undefined && (seedArg < 0 || seedArg > 0xffffffff)) throw new UsageError('--seed must be from 0 to 4294967295');
  let task;
  let run;
  let label: string;
  if (args.positional.length) {
    const imported = await importFiles(args);
    const check = checkBuilding(imported.plan);
    if (!check.ok) throw new CliError('failure', `${imported.plan.id} cannot be flown: ${check.problems.join('; ')}.`, 'frontier-fly import <file> shows what was read; docs/BUILDINGS.md says how to fix a plan.');
    const lighting = oneOf<LightingPreset>(args.string('lighting') ?? 'day', LIGHTING_PRESETS, 'lighting');
    task = buildingTask({ lighting, dynamics: args.flag('quad') ? 'quad' : 'kinematic' });
    run = buildingRuns(imported.plan, 1, seedArg ?? 1)[0]!;
    label = `${imported.plan.id} (${imported.format})`;
  } else {
    const id = oneOf(args.string('task') ?? 'room', ROS_TASKS, 'task');
    const index = BENCH_TASKS.findIndex((t) => t.id === id);
    task = BENCH_TASKS[index]!;
    run = { seed: seedArg ?? benchRuns('dev', index)[0]!.seed };
    label = `${task.label} (${task.id}), seed ${run.seed}`;
  }
  if (drone) run = { ...run, drone };
  // The same building, lighting, dynamics and drone a bench or fly flight of this task and seed gets.
  const setup = benchEpisodeSetup(task, run);
  const loaded = pilotId === undefined ? undefined : await openPilot(args, pilotId);
  const pilot = loaded?.pilot;
  let client: RosbridgeClient;
  try {
    client = await RosbridgeClient.connect(url, { timeoutMs: 10000 });
  } catch (e) {
    await loaded?.close();
    throw new CliError('environment', `Could not reach a rosbridge server at ${url}: ${(e as Error).message}.`, 'Start one in ROS 2 (ros2 launch rosbridge_server rosbridge_websocket_launch.xml), or run the image in docs/ROS2.md; then pass its address with --url.');
  }
  const env = await createEnv();
  const bridge = new RosSimBridge(env, client, setup, {
    ...(pilot ? { pilot, pilotContext: benchContext(task, run, setup.cfg as typeof setup.cfg & { maxSteps: number }) } : {}),
    ...(args.string('namespace') !== undefined ? { namespace: args.string('namespace')! } : {}),
    ...(args.flag('no-camera') ? { camera: false as const } : {}),
    map,
    ...(scanBeams !== undefined ? { scanBeams } : {}),
  });
  const T = bridge.topics;
  progress(`Connected to ${url}: flying ${label}${drone ? ` on ${describeDrone(drone)}` : ''}${pilot ? `; ${pilot.name} flies when ${T.cmdVel} is quiet` : `; hovering until ${T.cmdVel}`}.`);
  progress(`Publishing ${[T.clock, T.odom, T.tf, T.tfStatic, T.scan, ...(args.flag('no-camera') ? [] : [T.image, T.depth, T.cameraInfo]), T.map, T.status].join(' ')}; reset with ros2 service call ${T.reset} std_srvs/srv/Trigger.`);
  const stop = new AbortController();
  const onSignal = () => stop.abort();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  let lastReport = 0;
  let closed = false;
  client.onclose = () => {
    closed = true;
  };
  let status: BridgeStatus;
  try {
    status = await bridge.run({
      rate,
      durationS: duration,
      signal: stop.signal,
      onStep: (s) => {
        if (s.t - lastReport >= 10 || s.t < lastReport) {
          lastReport = s.t;
          progress(`t ${s.t.toFixed(0)} s: ${s.control}, at (${s.pos.map((v) => v.toFixed(1)).join(', ')}), flew ${(s.coverage * 100).toFixed(1)}%, saw ${(s.footprint * 100).toFixed(1)}%, ${s.collisions} contacts${s.crashed ? ', crashed (call the reset service)' : ''}`);
        }
      },
    });
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (!closed) client.close();
    env.dispose();
    await loaded?.close();
  }
  out(JSON.stringify(status));
  if (closed && !stop.signal.aborted && status.t < duration - 1e-6) throw new CliError('environment', `The rosbridge server at ${url} closed the connection after ${status.t.toFixed(1)} simulated seconds.`, 'Check the rosbridge server is still running, then start the bridge again.');
  return EXIT.ok;
}

function list(): number {
  out('Mission scenarios (frontier-fly mission --scenario <id>)');
  for (const s of BENCH_SCENARIOS) out(`  ${s.id.padEnd(18)} ${s.title}; expect ${s.expect.outcome}${s.world.seed !== undefined ? `; seed ${s.world.seed}` : ''}`);
  out('\nMission pilots (frontier-fly mission --pilot <mode>)');
  for (const m of MISSION_MODES) {
    const s = MISSION_MODE_SPECS[m];
    out(`  ${m.padEnd(18)} ${s.explorer} explorer, ${s.vehicle} airframe, ${s.localization === 'truth' ? 'true pose' : 'estimated pose'}`);
  }
  out('\nFrontierBench pilots (frontier-fly bench --pilot <id>)');
  out(`  ${[...Object.keys(BASELINES), 'policy', 'guarded'].join(', ')}`);
  out('\nFrontierBench scoreboard tracks and their tasks (frontier-fly bench --track <id> --tasks <a,b>)');
  for (const track of HARD_TRACKS) out(`  ${track.padEnd(18)} ${trackTasks(track).map((t) => t.id).join(', ')}`);
  out(`\nFrontierBench v${BENCH_VERSION} tasks, the legacy board (frontier-fly bench --tasks <a,b>)`);
  for (const t of BENCH_TASKS) out(`  ${t.id.padEnd(18)} ${t.label}`);
  out('\nDrones (frontier-fly bench --drone <id or file>)');
  for (const d of Object.values(DRONES)) out(`  ${d.id.padEnd(18)} ${d.name}${d.id === DEFAULT_DRONE.id ? ' (default)' : ''}`);
  return 0;
}

async function doctor(args: ParsedArgs): Promise<number> {
  const report = await runDoctor({ version: VERSION, assets: assetsDir(args) });
  out(args.flag('json') ? JSON.stringify(report, null, 2) : doctorText(report));
  return report.ok ? EXIT.ok : EXIT.environment;
}

const GLOBAL: Record<string, OptionKind> = { assets: 'value', help: 'flag', 'json-errors': 'flag' };
const COMMANDS: Record<string, { options: Record<string, OptionKind>; positional?: true; run: (args: ParsedArgs) => number | Promise<number> }> = {
  'crash-test': {
    options: CRASH_TEST_OPTIONS,
    positional: true,
    run: (args) => crashTest(args, { version: releaseVersion(), out, progress, write: writeOutput, mkdir: mkdirOutput, loadDrone, importFiles }),
  },
  mission: { options: { scenario: 'value', seed: 'int', pilot: 'value', json: 'value', report: 'value', track: 'value', mcap: 'value', log: 'flag' }, run: mission },
  bench: {
    options: { track: 'value', pilot: 'value', split: 'value', tasks: 'value', limit: 'int', drone: 'value', out: 'value', csv: 'value', jsonl: 'value', junit: 'value', 'fail-below': 'value', mcap: 'value' },
    run: bench,
  },
  convert: { options: { in: 'value', csv: 'value', jsonl: 'value', junit: 'value', 'fail-below': 'value' }, run: convert },
  plan: { options: { seed: 'int', home: 'value', firmware: 'value', finish: 'value', out: 'value' }, run: plan },
  drone: { options: { check: 'value' }, run: drone },
  autopilot: {
    options: { firmware: 'value', seed: 'int', home: 'value', plan: 'value', port: 'int', speed: 'value', duration: 'value', truth: 'value', json: 'value' },
    run: autopilot,
  },
  import: { options: { format: 'value', resolution: 'value', 'door-width': 'value', out: 'value', geojson: 'value', json: 'flag' }, positional: true, run: importCommand },
  fly: { options: { pilot: 'value', flights: 'int', seed: 'int', lighting: 'value', quad: 'flag', drone: 'value', out: 'value' }, positional: true, run: fly },
  ros: {
    options: { url: 'value', task: 'value', seed: 'int', pilot: 'value', drone: 'value', lighting: 'value', quad: 'flag', rate: 'value', duration: 'value', namespace: 'value', map: 'value', 'scan-beams': 'int', 'no-camera': 'flag', format: 'value', resolution: 'value', 'door-width': 'value' },
    positional: true,
    run: ros,
  },
  list: { options: {}, run: list },
  doctor: { options: { json: 'flag' }, run: doctor },
};

/** Environment variables the CLI reads. */
const ENV_VARS = ['FRONTIER_FLY_ASSETS', 'FRONTIER_FLY_DEBUG', 'FRONTIER_FLY_ERRORS'] as const;

/**
 * The command line as the API contract sees it (docs/API.md): each command, its options, and the values an
 * option accepts. scripts/api/report.ts writes it into api/frontier-fly.api.md, so removing a command, an
 * option or an accepted value shows up there as a breaking change.
 */
export function cliSurface(): {
  global: Readonly<Record<string, OptionKind>>;
  commands: Record<string, { options: Readonly<Record<string, OptionKind>>; values: Record<string, readonly string[]> }>;
  exitCodes: typeof EXIT;
  env: readonly string[];
} {
  const values: Record<string, Record<string, readonly string[]>> = {
    'crash-test': { pilot: Object.keys(BASELINES), depth: Object.keys(DEPTHS), require: REQUIRE, format: BUILDING_FORMATS },
    mission: { scenario: BENCH_SCENARIOS.map((s) => s.id), pilot: MISSION_MODES },
    bench: {
      track: HARD_TRACKS,
      pilot: [...Object.keys(BASELINES), 'policy', 'guarded'],
      split: ['dev', 'test'],
      tasks: [...new Set([...HARD_TRACKS.flatMap((t) => trackTasks(t).map((x) => x.id)), ...BENCH_TASKS.map((t) => t.id)])],
    },
    plan: { home: Object.keys(GEO_ORIGINS), firmware: ['px4', 'ardupilot'], finish: ['rtl', 'land'] },
    autopilot: { firmware: AUTOPILOTS, home: Object.keys(GEO_ORIGINS) },
    import: { format: BUILDING_FORMATS },
    fly: { pilot: [...Object.keys(BASELINES), 'policy', 'guarded'], lighting: LIGHTING_PRESETS },
    ros: { map: ['true', 'built'], task: ROS_TASKS, pilot: [...Object.keys(BASELINES), 'policy', 'guarded'], lighting: LIGHTING_PRESETS, format: BUILDING_FORMATS },
  };
  const commands: ReturnType<typeof cliSurface>['commands'] = {};
  for (const [name, spec] of Object.entries(COMMANDS)) commands[name] = { options: spec.options, values: values[name] ?? {} };
  return { global: GLOBAL, commands, exitCodes: EXIT, env: ENV_VARS };
}

/**
 * Runs one command and returns its exit code (errors.ts lists them). Never throws: every error is
 * written to stderr as a message and a next step (one JSON line with --json-errors).
 */
export async function main(argv: readonly string[]): Promise<number> {
  const json = wantsJsonErrors(argv);
  const [command, ...rest] = argv.filter((a) => a !== '--json-errors');
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    out(HELP);
    return command ? EXIT.ok : EXIT.usage;
  }
  if (command === '--version' || command === '-v' || command === 'version') {
    out(VERSION);
    return EXIT.ok;
  }
  const known = Object.hasOwn(COMMANDS, command) ? command : undefined;
  try {
    // doctor reports an old Node itself, with every other check; the rest stop here.
    const tooOld = command === 'doctor' ? null : nodeVersionError();
    if (tooOld) throw tooOld;
    if (!known) throw new UsageError(`unknown command "${command}"; commands: ${Object.keys(COMMANDS).join(', ')}`);
    const spec = COMMANDS[known]!;
    // import and fly take the plan's file names first, before any option.
    const positional: string[] = [];
    while (spec.positional && rest.length && !rest[0]!.startsWith('--')) positional.push(rest.shift()!);
    const args = parseArgs(rest, { ...GLOBAL, ...spec.options }, positional);
    if (args.flag('help')) {
      out(HELP);
      return EXIT.ok;
    }
    return await spec.run(args);
  } catch (e) {
    const report = classify(e, known);
    const stack = report.kind === 'internal' && process.env.FRONTIER_FLY_DEBUG && e instanceof Error ? e.stack : undefined;
    process.stderr.write(formatError(report, json, VERSION, stack));
    return report.exitCode;
  }
}
