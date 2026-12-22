/**
 * The crash test for a team that flies PX4, ArduPilot or ROS 2: the same ten conditions, seeds and report as
 * every other pilot (src/lab). docs/CRASH_TEST_AUTOPILOTS.md is the guide.
 *
 *   npm run crash-test:autopilot -- px4 --build ~/PX4-Autopilot/build/px4_sitl_default
 *   npm run crash-test:autopilot -- ardupilot --build ~/ardupilot/build/sitl --params my.parm --pilot pilot.py
 *   npm run crash-test:autopilot -- ros2 --name "my stack" --lockstep
 *
 * Simulation only: it starts SITL builds and talks to rosbridge, never to a vehicle.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pkg from '../../../package.json';
import { BASELINES } from '../../../src/bench/baselines';
import { DEFAULT_DRONE, DRONES, validateDrone, type DroneConfig } from '../../../src/drone';
import { buildingSeconds, buildLabReport, conditionById, conditionRun, CONDITIONS, conditionTask, CRASH_TEST_SEED, DEPTHS, labUnits, reportDocument, reportMarkdown, unitKey, verdictExitCode, type LabSubject, type LabUnit } from '../../../src/lab';
import { benchEpisodeSetup } from '../../../src/bench/run';
import { ParamFileError, readTeamParams } from '../../../src/lab/autopilot/params';
import { MAX_SCAN_BEAMS } from '../../../src/lab/autopilot/rosProtocol';
import { LIDAR_H } from '../../../src/shared/constants';
import { checkBuilding, importBuilding, ImportError, type BuildingFile } from '../../../src/plans/import';
import { parseMapYaml } from '../../../src/plans/import/occupancy';
import type { PlanRecord } from '../../../src/plans/types';
import { type OptionKind, parseArgs, UsageError } from '../../cli/args';
import { classify, CliError, EXIT, formatError, wantsJsonErrors, writeError } from '../../cli/errors';
import type { AutopilotTest, FromFlyer, LandedFlight } from './flight';
import { checkBuild, claimInstances, FIRMWARE_NAME, SitlError } from './build';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const SYSTEMS = ['px4', 'ardupilot', 'ros2'] as const;

export const OPTIONS: Readonly<Record<string, OptionKind>> = {
  build: 'value', params: 'value', pilot: 'value', speed: 'int',
  url: 'value', namespace: 'value', rate: 'value', lockstep: 'flag', node: 'value', map: 'value', 'scan-beams': 'int',
  name: 'value', drone: 'value', building: 'value', depth: 'value', only: 'value', seed: 'int', jobs: 'int', out: 'value', fresh: 'flag', 'json-errors': 'flag', help: 'flag',
};

const USAGE = `usage: npm run crash-test:autopilot -- <px4 | ardupilot | ros2> [options]

PX4 and ArduPilot: your build flies the drone, a pilot picks the way
  --build <dir>      the SITL build: PX4's build/px4_sitl_default, ArduPilot's build/sitl
                     (or set PX4_BUILD or ARDUPILOT_BUILD)
  --params <file>    your parameters (.params or .parm); the controller tuning in it is used
  --pilot <pilot>    a built-in pilot or your pilot.py or pilot.ts (default planner-view)
  --speed <n>        times real time PX4 runs at (default 1); ArduPilot always runs as fast as it can

ROS 2: your node is the pilot, over rosbridge
  --url <ws url>     where rosbridge listens (default ws://127.0.0.1:9090)
  --namespace <ns>   prefix of /odom, /scan and /cmd_vel
  --lockstep         wait for one /cmd_vel after every /scan (for nodes that answer every scan)
  --rate <x>         simulated seconds per second (default 1; ignored with --lockstep)
  --map built        also publish /map, drawn from what the lidar has seen so far, for a node that needs a map;
                     never the floor plan. The report says it was used (default none)
  --scan-beams <n>   beams in /scan, ${LIDAR_H} to ${MAX_SCAN_BEAMS} (default ${LIDAR_H}, the lidar's own rays). For a node that expects
                     360: each beam repeats the nearest real ray, so it sees no more. The report says so
  --node <command>   start your node with this command before each flight and stop it after

Every system
  --name <text>      what the report calls it
  --drone <drone>    a built-in drone or a drone file (default ${DEFAULT_DRONE.id})
  --building <file>  your floor plan: GeoJSON, DXF, a ROS map .yaml or a plan .json (default: generated ones)
  --depth <depth>    quick (${10 * DEPTHS.quick} flights), standard (${10 * DEPTHS.standard}) or thorough (${10 * DEPTHS.thorough}); default standard
  --only <ids>       some conditions, comma separated: ${CONDITIONS.map((c) => c.id).join(', ')}
  --seed <n>         the first building's seed (default ${CRASH_TEST_SEED}, the standard test's)
  --jobs <n>         autopilots flying at once (default: half the processor cores; always 1 for ros2)
  --out <dir>        write report.html, report.json and summary.md here (default crash-test-<system>); a stopped
                     test carries on from there
  --fresh            fly everything again instead of carrying on
  --json-errors      print an error as one JSON line

Exit status: 0, or 1 when the verdict is Not ready; 2 for a wrong option, 3 when this computer cannot run it.`;

const say = (line = '') => process.stdout.write(`${line}\n`);
const note = (line: string) => process.stderr.write(`${line}\n`);

function readText(path: string, what: string): string {
  if (!existsSync(path)) throw new CliError('usage', `no such ${what}: ${path}.`, 'Check the path.');
  return readFileSync(path, 'utf8');
}

function loadDrone(arg: string | undefined): DroneConfig {
  if (arg === undefined) return DEFAULT_DRONE;
  if (Object.hasOwn(DRONES, arg)) return DRONES[arg]!;
  const text = readText(arg, 'built-in drone or drone file');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new CliError('usage', `${arg} is not a JSON drone file: ${(e as Error).message}.`, 'docs/DRONES.md shows one.');
  }
  const v = validateDrone(data);
  if (!v.ok) throw new CliError('usage', `${arg} is not a valid drone file:\n${v.issues.map((i) => `  ${i.path || '(file)'}: ${i.message}`).join('\n')}`, 'docs/DRONES.md explains every field.');
  return v.drone;
}

async function loadPlan(path: string): Promise<{ plan: PlanRecord; name: string }> {
  const read = (p: string): BuildingFile => {
    if (!existsSync(p)) throw new CliError('usage', `no such file: ${p}.`, 'Check the path.');
    return { name: basename(p), bytes: new Uint8Array(readFileSync(p)) };
  };
  try {
    const files = [read(path)];
    if (/\.ya?ml$/iu.test(path)) files.push(read(join(dirname(path), basename(parseMapYaml(new TextDecoder().decode(files[0]!.bytes)).image))));
    const { plan } = await importBuilding(files);
    const check = checkBuilding(plan);
    if (!check.ok) throw new CliError('usage', `${path} cannot be flown: ${check.problems.join('; ')}.`, 'frontier-fly import <file> shows what was read; docs/BUILDINGS.md says how to fix a plan.');
    return { plan, name: basename(path) };
  } catch (e) {
    if (e instanceof ImportError) throw new CliError('usage', `${path}: ${e.issues.join('; ') || e.message}.`, 'docs/BUILDINGS.md shows each format.');
    throw e;
  }
}

export interface RunPlan {
  test: AutopilotTest;
  units: LabUnit[];
  base: number;
  count: number;
  jobs: number;
  out: string;
  fresh: boolean;
  name?: string;
  pilotName?: string;
  sha256?: string;
  paramsName?: string;
  building?: { plan: PlanRecord; name: string };
}

/** Turn the command line into a test, checking everything that can be wrong before anything flies. */
export async function planRun(argv: readonly string[]): Promise<RunPlan> {
  const system = argv[0] as (typeof SYSTEMS)[number] | undefined;
  if (!system || !SYSTEMS.includes(system)) throw new UsageError(`say what to test: ${SYSTEMS.join(', ')}${system ? `; got "${system}"` : ''}`);
  const args = parseArgs(argv.slice(1), OPTIONS);
  const other = system === 'ros2' ? ['build', 'params', 'pilot', 'speed'] : ['url', 'namespace', 'rate', 'node', 'map', 'scan-beams'];
  for (const o of other) if (args.string(o) !== undefined) throw new UsageError(`--${o} does not go with ${system}`);
  if (system !== 'ros2' && args.flag('lockstep')) throw new UsageError(`--lockstep does not go with ${system}, which always flies in lockstep`);
  const depth = args.string('depth') ?? 'standard';
  if (!Object.hasOwn(DEPTHS, depth)) throw new UsageError(`--depth must be ${Object.keys(DEPTHS).join(', ')}, got "${depth}"`);
  const count = DEPTHS[depth as keyof typeof DEPTHS];
  const only = args.string('only')?.split(',').map((s) => s.trim());
  for (const id of only ?? []) if (!conditionById(id)) throw new UsageError(`no condition "${id}"; the test's are ${CONDITIONS.map((c) => c.id).join(', ')}`);
  const conditions = only ? CONDITIONS.filter((c) => only.includes(c.id)) : CONDITIONS;
  const drone = loadDrone(args.string('drone'));
  const file = args.string('building');
  const building = file === undefined ? undefined : await loadPlan(file);
  const seconds = building ? buildingSeconds(benchEpisodeSetup(conditionTask(CONDITIONS[0]!), conditionRun(CONDITIONS[0]!, drone, CRASH_TEST_SEED, building.plan)).spec) : 120;
  const base = args.int('seed') ?? CRASH_TEST_SEED;
  if (base < 1 || base > 0xffffff00) throw new UsageError('--seed must be from 1 to 4294967040');
  const test: AutopilotTest = { system, drone, seconds, ...(building ? { plan: building.plan } : {}) };
  const out: RunPlan = {
    test, base, count, units: labUnits(count, base, conditions), out: resolve(args.string('out') ?? `crash-test-${system}`), fresh: args.flag('fresh'),
    jobs: 1, ...(args.string('name') ? { name: args.string('name')! } : {}), ...(building ? { building } : {}),
  };
  if (system === 'ros2') {
    const url = args.string('url') ?? 'ws://127.0.0.1:9090';
    if (!/^wss?:\/\//u.test(url)) throw new UsageError(`--url must start with ws:// or wss://, got "${url}"`);
    const rate = Number(args.string('rate') ?? 1);
    if (!Number.isFinite(rate) || rate <= 0 || rate > 100) throw new UsageError(`--rate must be a number above 0, at most 100, got "${args.string('rate')}"`);
    if ((args.int('jobs') ?? 1) !== 1) throw new UsageError('--jobs must be 1 for ros2: one node flies one drone');
    const map = args.string('map') ?? 'none';
    if (map !== 'none' && map !== 'built') throw new UsageError(`--map must be built or none, got "${map}": the crash test never publishes the floor plan`);
    const scanBeams = args.int('scan-beams') ?? LIDAR_H;
    if (scanBeams < LIDAR_H || scanBeams > MAX_SCAN_BEAMS) throw new UsageError(`--scan-beams must be from ${LIDAR_H} to ${MAX_SCAN_BEAMS}, got ${scanBeams}`);
    Object.assign(test, { url, ros: { rate: args.flag('lockstep') ? 0 : rate, lockstep: args.flag('lockstep'), namespace: args.string('namespace') ?? '', map, scanBeams }, ...(args.string('node') ? { node: args.string('node')! } : {}) });
    return out;
  }
  try {
    test.build = checkBuild(system, args.string('build') ?? process.env[system === 'px4' ? 'PX4_BUILD' : 'ARDUPILOT_BUILD']);
  } catch (e) {
    if (e instanceof SitlError) throw new CliError('usage', `${e.message.replace(/\.$/u, '')}.`, 'docs/CRASH_TEST_AUTOPILOTS.md shows how to build it.');
    throw e;
  }
  const pilot = args.string('pilot') ?? 'planner-view';
  if (Object.hasOwn(BASELINES, pilot)) out.pilotName = pilot;
  else if (pilot === 'policy' || pilot === 'guarded') out.pilotName = pilot;
  else {
    if (!/\.(py|ts|js|mjs)$/u.test(pilot)) throw new UsageError(`no built-in pilot "${pilot}"; built-in: ${Object.keys(BASELINES).join(', ')}; or give a pilot.py or pilot.ts`);
    out.sha256 = createHash('sha256').update(readText(pilot, 'pilot file')).digest('hex');
    out.pilotName = basename(pilot);
  }
  test.pilot = Object.hasOwn(BASELINES, pilot) || pilot === out.pilotName ? pilot : resolve(pilot);
  const params = args.string('params');
  if (params !== undefined) {
    try {
      test.team = readTeamParams(readText(params, 'parameter file'), system, params);
    } catch (e) {
      if (e instanceof ParamFileError) throw new CliError('usage', `${e.message}.`, 'Save the parameters from your ground station (.params or .parm) and give that file.');
      throw e;
    }
    out.paramsName = basename(params);
  }
  const speed = args.int('speed');
  if (speed !== undefined) {
    if (system !== 'px4') throw new UsageError('--speed is for px4; ArduPilot already flies as fast as this computer allows');
    if (speed < 1 || speed > 20) throw new UsageError('--speed must be from 1 to 20');
    test.speed = speed;
  }
  const jobs = args.int('jobs') ?? Math.min(16, Math.max(1, Math.floor(cpus().length / 2)));
  if (jobs < 1 || jobs > 50) throw new UsageError('--jobs must be from 1 to 50');
  out.jobs = Math.min(jobs, out.units.length);
  return out;
}

/** What the report calls the system under test, and what a reader has to know about how it was flown. */
export function subjectOf(p: RunPlan, landed: readonly LandedFlight[]): LabSubject {
  const { system, team, ros, node } = p.test;
  const again = landed.filter((l) => l.tries > 1).length;
  const late = landed.filter((l) => l.late).length;
  if (system === 'ros2') {
    const steps = landed.reduce((n, l) => n + Math.round(l.flown.flight.seconds * 20), 0);
    const silent = landed.reduce((n, l) => n + (l.silentSteps ?? 0), 0);
    const share = steps ? silent / steps : 0;
    return {
      kind: 'autopilot', id: 'ros2', name: p.name ?? 'ROS 2 node',
      note: `The node flew over rosbridge, ${ros?.lockstep ? 'one command per scan' : `at ${ros?.rate ?? 1} times real time`}, on /scan, /odom and TF${(ros?.scanBeams ?? LIDAR_H) > LIDAR_H ? `, with the lidar's ${LIDAR_H} rays spread over ${ros!.scanBeams} beams` : ''}${ros?.map === 'built' ? ', with a /map drawn from its own scans (other pilots draw their own)' : ''}${node ? ', and was started again for each flight' : ''}. ${share >= 0.005 ? `It sent no fresh command for ${Math.round(100 * share)}% of the flying time, and the drone hovered.` : 'It kept up with every flight.'}`,
    };
  }
  const label = FIRMWARE_NAME[system];
  const version = landed.find((l) => l.version)?.version;
  const drops = landed.filter((l) => (l.drops ?? 0) > 0).length;
  const who = p.pilotName === 'planner-view' ? 'the reference pilot' : p.pilotName!;
  const tuning = team ? `${team.used.length} tuning parameters from ${p.paramsName}` : "the lab's default tuning";
  return {
    kind: 'autopilot', id: system, name: p.name ?? `${label}${version ? ` ${version}` : ''} with ${who}`,
    ...(p.sha256 ? { sha256: p.sha256 } : {}),
    note: [
      `${p.pilotName} picked the way and ${label} flew it in SITL with ${tuning}, on the pilot's own position.`,
      drops ? `${label} left its guided mode or disarmed in ${drops} flight${drops > 1 ? 's' : ''}.` : '',
      late ? `This computer could not keep up in ${late} flight${late > 1 ? 's' : ''}, which makes ${late > 1 ? 'them' : 'it'} less reliable.` : again ? `${again} flight${again > 1 ? 's were' : ' was'} flown again because this computer fell behind.` : '',
    ].filter(Boolean).join(' '),
  };
}

/**
 * Fly `units` on `jobs` processes, handing each flight to `land` as it ends. A flight blocks its process, so a
 * stopped test (Ctrl-C, an error) cannot ask it to clean up: each has a process group of its own, which is
 * killed whole, autopilot included. The same goes for the groups of the nodes it started, and its scratch files.
 */
function flyAll(p: RunPlan, units: readonly LabUnit[], instances: readonly number[], land: (l: LandedFlight) => void): Promise<{ stopped: boolean }> {
  return new Promise((done, fail) => {
    const flyers: ChildProcess[] = [];
    const nodes = new Map<ChildProcess, number>();
    const scratch = mkdtempSync(join(tmpdir(), 'ff-lab-'));
    const gone: Promise<void>[] = [];
    const killAll = () => {
      for (const pid of [...flyers.map((f) => f.pid), ...nodes.values()]) {
        try {
          if (pid) process.kill(-pid, 'SIGKILL');
        } catch {
          /* already gone */
        }
      }
    };
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    let next = 0;
    let open = 0;
    let over = false;
    const end = (error?: Error) => {
      if (over) return;
      over = true;
      const stopped = next < units.length || open > 0;
      if (error || stopped) killAll();
      else for (const f of flyers) if (f.connected) f.disconnect();
      void Promise.all(gone).then(() => {
        for (const s of signals) process.off(s, stop);
        process.off('exit', killAll);
        rmSync(scratch, { recursive: true, force: true });
        if (error) fail(error);
        else done({ stopped });
      });
    };
    const stop = () => end();
    for (const s of signals) process.on(s, stop);
    process.on('exit', killAll);
    for (let i = 0; i < Math.min(p.jobs, units.length); i++) {
      const f = fork(join(HERE, 'flight.ts'), [], { cwd: ROOT, execPath: process.execPath, execArgv: [join(ROOT, 'node_modules/vite-node/dist/cli.mjs')], env: { ...process.env, FF_LAB_FLYER: '1', TMPDIR: scratch }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], detached: true });
      flyers.push(f);
      gone.push(new Promise((r) => (f.once('exit', () => r()), f.once('error', () => r()))));
      const give = () => {
        if (next < units.length) {
          open++;
          f.send({ type: 'fly', unit: units[next++] });
        } else if (open === 0) end();
      };
      f.on('message', (m: FromFlyer) => {
        if (over) return;
        if (m.type === 'node') nodes.set(f, m.pid);
        else if (m.type === 'log') note(`  ${m.line}`);
        else if (m.type === 'error') end(new CliError('failure', `${m.message.replace(/\.$/u, '')}.`, 'The flights that ended are saved; the same command carries on from there. docs/CRASH_TEST_AUTOPILOTS.md lists common causes.'));
        else {
          if (m.type === 'landed') {
            open--;
            land(m.landed);
          }
          give();
        }
      });
      f.on('error', (e) => end(e));
      f.on('exit', (code) => end(new CliError('failure', `a flight process stopped (exit code ${code}).`, 'The flights that ended are saved; the same command carries on from there.')));
      f.send({ type: 'test', test: p.test, instance: instances[i] ?? 0 });
    }
  });
}

export async function main(argv: readonly string[]): Promise<number> {
  if (argv.length === 0 || argv.includes('--help')) {
    say(USAGE);
    return argv.length ? EXIT.ok : EXIT.usage;
  }
  const p = await planRun(argv);
  // Flights land in a journal in the report's folder, so a stopped test carries on. Its first line ties it to this test.
  const journal = join(p.out, 'flights.jsonl');
  const id = createHash('sha256').update(JSON.stringify([pkg.version, p.base, p.test, p.sha256 ?? null])).digest('hex');
  const landed = new Map<string, LandedFlight>();
  try {
    mkdirSync(p.out, { recursive: true });
    if (!p.fresh && existsSync(journal)) {
      const [head, ...rest] = readFileSync(journal, 'utf8').split('\n');
      if (head !== JSON.stringify({ test: id })) throw new CliError('usage', `${journal} holds the flights of a different test.`, 'Add --fresh to throw them away, or choose another --out.');
      for (const line of rest) {
        // A test killed while writing leaves half a line.
        try {
          const l = JSON.parse(line) as LandedFlight;
          landed.set(unitKey(l.flown.flight), l);
        } catch {
          continue;
        }
      }
      if (landed.size) note(`carrying on: ${landed.size} flights already flown`);
    }
    writeFileSync(journal, `${[JSON.stringify({ test: id }), ...[...landed.values()].map((l) => JSON.stringify(l))].join('\n')}\n`);
  } catch (e) {
    throw writeError(journal, e) ?? e;
  }
  const todo = p.units.filter((u) => !landed.has(unitKey(u)));
  const t0 = performance.now();
  let flew = 0;
  if (todo.length) {
    note(`${p.units.length} flights of ${p.test.seconds} s, ${p.jobs} at a time`);
    const ports = p.test.system === 'ros2' ? null : await claimInstances(p.test.system, Math.min(p.jobs, todo.length)).catch((e: Error) => {
      throw new CliError('failure', `${e.message}.`, 'The flights that ended are saved; the same command carries on from there.');
    });
    const { stopped } = await flyAll(p, todo, ports?.instances ?? [], (l) => {
      const f = l.flown.flight;
      landed.set(unitKey(f), l);
      appendFileSync(journal, `${JSON.stringify(l)}\n`);
      flew++;
      const left = ((performance.now() - t0) / flew) * (todo.length - flew);
      note(`${landed.size}/${p.units.length} ${f.condition}, building ${f.seed}: ${f.crashed ? `crashed, hit ${f.crash?.hit ?? 'something'}` : f.returned ? 'came back' : 'did not come back'}, saw ${Math.round(100 * f.seen)}%${flew < todo.length ? ` (about ${Math.max(1, Math.round(left / 60000))} min left)` : ''}`);
    }).finally(() => ports?.release());
    if (stopped) {
      note(`stopped with ${landed.size} of ${p.units.length} flights flown; the same command carries on.`);
      return EXIT.failure;
    }
  }
  const flown = p.units.map((u) => landed.get(unitKey(u))!);
  const report = buildLabReport({
    frontierFly: pkg.version, date: new Date().toISOString().slice(0, 10), subject: subjectOf(p, flown), drone: p.test.drone, seconds: p.test.seconds, base: p.base, count: p.count, flown: flown.map((l) => l.flown),
    ...(p.building ? { building: { kind: 'brought', name: p.building.name, plan: p.building.plan } } : {}),
  });
  const files = { 'report.html': reportDocument(report), 'report.json': `${JSON.stringify(report)}\n`, 'summary.md': reportMarkdown(report) };
  for (const [name, data] of Object.entries(files)) {
    try {
      writeFileSync(join(p.out, name), data);
    } catch (e) {
      throw writeError(join(p.out, name), e) ?? e;
    }
  }
  rmSync(journal);
  say(files['summary.md']);
  note(`wrote ${join(p.out, 'report.html')}, with report.json and summary.md beside it`);
  return verdictExitCode(report.verdict.verdict);
}

if (process.env.VITEST === undefined) {
  const argv = process.argv.slice(2).filter((a, i) => !(i === 0 && a === '--'));
  main(argv).then(
    (code) => process.exit(code),
    (e: unknown) => {
      const r = classify(e);
      const report = r.kind === 'usage' ? { ...r, hint: r.hint.startsWith('Run frontier-fly') ? 'npm run crash-test:autopilot -- --help lists the options.' : r.hint } : r;
      process.stderr.write(formatError(report, wantsJsonErrors(argv), pkg.version, process.env.FRONTIER_FLY_DEBUG === '1' && e instanceof Error ? e.stack : undefined));
      process.exit(report.exitCode);
    },
  );
}
