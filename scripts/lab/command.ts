// `frontier-fly crash-test`: the crash test from a terminal or a CI job (docs/CRASH_TEST.md).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { BASELINES } from '../../src/bench/baselines';
import { DEFAULT_DRONE, type DroneConfig } from '../../src/drone';
import {
  CONDITIONS, DEPTHS, DIALS, asLabUnits, breakingPoint, buildLabReport, dialById, landUnit, nextFlights, buildingSeconds, labUnits, parseLabReport, reportDocument, reportMarkdown, reportText, unitKey, verdictExitCode, LabReportError,
  type BreakingPoint, type Depth, type Dial, type LabBuilding, type LabFlight, type LabReport, type LabSubject,
} from '../../src/lab';
import { checkBuilding, type ImportedBuilding } from '../../src/plans/import';
import { type OptionKind, type ParsedArgs, UsageError } from '../cli/args';
import { CliError, EXIT } from '../cli/errors';
import { PilotError } from '../bench/sandbox';
import { flyUnits, LabRunError, type LabRun } from './run';

export const CRASH_TEST_OPTIONS: Record<string, OptionKind> = {
  pilot: 'value', drone: 'value', depth: 'value', compare: 'value', out: 'value', jobs: 'int', replays: 'int', breaking: 'value', 'breaking-flights': 'int', require: 'value', check: 'value', format: 'value', resolution: 'value', 'door-width': 'value',
};
export const REQUIRE = ['limits', 'passed', 'none'] as const;

export const CRASH_TEST_HELP = `  crash-test  Fly a pilot through ${CONDITIONS.length} conditions (dark, draught, people, faults...) and report where and why
            it fails, with replays and a verdict (docs/CRASH_TEST.md). Exits 1 when it is not ready.
            frontier-fly crash-test [building file] [options]: any file import reads; without one, 3, 10
            or 30 generated buildings, the same ones in every condition
            --pilot <pilot>   your pilot.ts, pilot.js or pilot.py, or a built-in: ${Object.keys(BASELINES).join(', ')}
            --drone <drone>   a built-in id or a drone file (default ${DEFAULT_DRONE.id})
            --depth <depth>   ${Object.entries(DEPTHS).map(([d, n]) => `${d} (${n * CONDITIONS.length} flights)`).join(', ')}; default standard
            --compare <pilot> fly this pilot on the same flights too, and show both
            --breaking <ids>  also turn these conditions up until it crashes, and report how much it takes:
                              all, or some of ${DIALS.map((d) => d.id).join(',')}
                              (up to 800 flights each; docs/BREAKING_POINTS.md)
            --breaking-flights <n>  flights at each strength, 30 to 899 (default 100)
            --out <dir>       write report.html, report.json and summary.md here (default crash-test-report)
            --require <v>     what exits 0: limits (default: anything but not ready), passed, or none (always)
            --replays <n>     failed flights to keep replays of (default 24)
            --jobs <n>        flights at once (default: one per core)
            --check <report>  fly a report's flights again (its .json or .html) and say whether they match`;

export interface CommandHost {
  version: string;
  out(text: string): void;
  progress(text: string): void;
  write(path: string, data: string): void;
  mkdir(dir: string): void;
  loadDrone(arg: string): DroneConfig;
  importFiles(args: ParsedArgs): Promise<ImportedBuilding>;
}

/** Quoted for a shell when it has to be. */
const shellWord = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);

function pilotSubject(pilot: string, name: string): LabSubject {
  if (Object.hasOwn(BASELINES, pilot)) return { kind: 'built-in', id: pilot, name };
  return { kind: 'file', id: basename(pilot).slice(0, 120), name: name.slice(0, 160), sha256: createHash('sha256').update(readFileSync(pilot)).digest('hex') };
}

function knownPilot(pilot: string): string {
  if (Object.hasOwn(BASELINES, pilot)) return pilot;
  if (existsSync(pilot) && statSync(pilot).isFile()) return pilot;
  throw new UsageError(`no built-in pilot or pilot file "${pilot}"; built-in: ${Object.keys(BASELINES).join(', ')}`);
}

async function flying(run: Promise<LabRun>): Promise<LabRun> {
  try {
    return await run;
  } catch (e) {
    if (!(e instanceof LabRunError)) throw e;
    if (e.setup) throw new PilotError(e.message, true);
    throw new CliError('failure', `the test stopped: ${e.message.trimEnd()}${e.unit ? ` (${e.unit.condition}, seed ${e.unit.seed})` : ''}.`.replace(/\.\.$/, '.'), 'Fix the pilot and run it again; docs/PILOTS.md has the contract.');
  }
}

async function check(args: ParsedArgs, host: CommandHost, path: string): Promise<number> {
  if (!existsSync(path)) throw new UsageError(`no such report: ${path}`);
  let r: LabReport;
  try {
    r = parseLabReport(reportText(readFileSync(path, 'utf8')));
  } catch (e) {
    if (!(e instanceof LabReportError)) throw e;
    throw new CliError('usage', e.message, 'Give the report.json or report.html a crash test wrote.');
  }
  const given = args.string('pilot');
  const pilot = given !== undefined ? knownPilot(given) : r.subject.id;
  if (given === undefined && r.subject.kind !== 'built-in') throw new UsageError(`the report is about ${r.subject.name}; name its file with --pilot to fly it again`);
  if (given !== undefined && r.subject.sha256 && existsSync(pilot) && pilotSubject(pilot, '').sha256 !== r.subject.sha256) host.progress(`Note: ${pilot} is not the file the report was made with (its SHA-256 differs).`);
  host.progress(`Flying ${r.flights.length} flights of ${path} again.`);
  const run = await flying(flyUnits({ pilot, drone: r.drone, seconds: r.seconds, ...(r.seeds.key ? { key: r.seeds.key } : {}), ...(r.building.kind === 'brought' ? { plan: r.building.plan } : {}) }, r.flights.map((f) => ({ condition: f.condition, seed: f.seed })), { jobs: args.int('jobs'), log: host.progress }));
  const want = new Map(r.flights.map((f) => [unitKey(f), JSON.stringify(f)]));
  const wrong = run.flown.filter((f) => want.get(unitKey(f.flight)) !== JSON.stringify(f.flight));
  if (run.stopped) return EXIT.failure;
  if (!wrong.length) {
    host.out(`All ${r.flights.length} flights match the report. Verdict: ${r.verdict.title}.${r.breaking?.length ? ' Its breaking points were not flown again.' : ''}`);
    return EXIT.ok;
  }
  host.out(`${wrong.length} of ${r.flights.length} flights do not match the report, first ${unitKey(wrong[0]!.flight)}.${r.frontierFly === host.version ? '' : ` It was made with frontier-fly ${r.frontierFly}; this is ${host.version}.`}`);
  return EXIT.failure;
}

function dialsNamed(list: string): readonly Dial[] {
  if (list === 'all') return DIALS;
  return [...new Set(list.split(',').map((id) => id.trim()))].map((id) => {
    const dial = dialById(id);
    if (!dial) throw new UsageError(`--breaking has no condition "${id}"; known: all, ${DIALS.map((d) => d.id).join(', ')}`);
    return dial;
  });
}

/** Turn conditions up until the pilot crashes. A search stopped early gives the limits that were finished. */
async function limits(dials: readonly Dial[], flights: number, setup: Parameters<typeof flyUnits>[0], jobs: number | undefined, host: CommandHost): Promise<BreakingPoint[]> {
  const log = new Map<string, LabFlight>();
  const next = () => asLabUnits(nextFlights(dials, log, { flights }));
  host.progress(`Finding how much it takes before it crashes: ${dials.map((d) => d.label.toLowerCase()).join(', ')}.`);
  await flying(flyUnits(setup, next(), { jobs, log: host.progress, onFlight: (unit, flight) => landUnit(log, unit, flight), more: next }));
  return dials.flatMap((d) => breakingPoint(d, log, { flights }) ?? []);
}

export async function crashTest(args: ParsedArgs, host: CommandHost): Promise<number> {
  const jobs = args.int('jobs');
  if (jobs !== undefined && (jobs < 1 || jobs > 256)) throw new UsageError('--jobs must be from 1 to 256');
  const checking = args.string('check');
  if (checking !== undefined) return check(args, host, checking);

  const pilot = args.string('pilot');
  if (pilot === undefined) throw new UsageError('name the pilot to test: --pilot my-pilot.ts, or a built-in such as --pilot yamauchi');
  knownPilot(pilot);
  const compare = args.string('compare');
  if (compare !== undefined) knownPilot(compare);
  const depth = args.string('depth') ?? 'standard';
  if (!Object.hasOwn(DEPTHS, depth)) throw new UsageError(`unknown depth "${depth}"; known: ${Object.keys(DEPTHS).join(', ')}`);
  const require = (args.string('require') ?? 'limits') as (typeof REQUIRE)[number];
  if (!REQUIRE.includes(require)) throw new UsageError(`unknown --require "${require}"; known: ${REQUIRE.join(', ')}`);
  const replays = args.int('replays');
  if (replays !== undefined && (replays < 0 || replays > 100)) throw new UsageError('--replays must be from 0 to 100');
  const drone = args.string('drone') === undefined ? DEFAULT_DRONE : host.loadDrone(args.string('drone')!);

  const dials = args.string('breaking') === undefined ? [] : dialsNamed(args.string('breaking')!);
  const perLevel = args.int('breaking-flights') ?? 100;
  if (perLevel < 30 || perLevel > 899) throw new UsageError('--breaking-flights must be from 30 to 899');
  if (args.int('breaking-flights') !== undefined && !dials.length) throw new UsageError('--breaking-flights goes with --breaking');

  let building: LabBuilding = { kind: 'generated' };
  let seconds = 120;
  if (args.positional.length) {
    const got = await host.importFiles(args);
    const c = checkBuilding(got.plan);
    if (!c.ok || !c.converted) throw new CliError('usage', `${got.plan.id} cannot be flown: ${c.problems.join('; ')}.`, 'frontier-fly import <file> shows what was read; docs/BUILDINGS.md says how to fix a plan.');
    building = { kind: 'brought', name: basename(args.positional[0]!).slice(0, 200), plan: got.plan };
    seconds = buildingSeconds(c.converted.spec);
  }
  const dir = args.string('out') ?? 'crash-test-report';
  host.mkdir(dir);

  const count = DEPTHS[depth as Depth];
  const units = labUnits(count);
  const setup = { drone, seconds, ...(building.kind === 'brought' ? { plan: building.plan } : {}) };
  host.progress(`Crash-testing ${pilot}: ${units.length} flights in ${building.kind === 'brought' ? building.name : `${count} generated buildings`}.`);
  const main = await flying(flyUnits({ ...setup, pilot }, units, { jobs, log: host.progress }));
  let other: LabRun | null = null;
  if (compare !== undefined && !main.stopped) {
    host.progress(`Flying ${compare} on the same flights.`);
    other = await flying(flyUnits({ ...setup, pilot: compare }, units, { jobs, log: host.progress }));
  }
  if (!main.flown.length) throw new CliError('failure', 'stopped before any flight finished.', 'Run it again, or try --depth quick.');
  const breaking = dials.length && !main.stopped && !other?.stopped ? await limits(dials, perLevel, { ...setup, pilot }, jobs, host) : [];
  const report = buildLabReport({
    frontierFly: host.version, subject: pilotSubject(pilot, main.pilotName), drone, building, seconds, count, flown: main.flown, date: new Date().toISOString().slice(0, 10),
    breaking,
    ...(replays !== undefined ? { replays } : {}),
    ...(other?.flown.length ? { reference: { subject: pilotSubject(compare!, other.pilotName), flights: other.flown.map((f) => f.flight) } } : {}),
  });
  const markdown = reportMarkdown(report);
  const given = (name: string) => (args.string(name) === undefined ? [] : [`--${name}`, args.string(name)!]);
  // Everything that changes the flights, so that the command in the report flies the same test again.
  const command = ['frontier-fly crash-test', ...[
    ...args.positional, ...['format', 'resolution', 'door-width'].flatMap(given), '--pilot', pilot, ...given('drone'), '--depth', depth, ...given('compare'), ...given('breaking'),
    ...(args.int('breaking-flights') === undefined ? [] : ['--breaking-flights', String(perLevel)]),
  ].map(shellWord)].join(' ');
  host.write(join(dir, 'report.json'), JSON.stringify(report));
  host.write(join(dir, 'report.html'), reportDocument(report, { command }));
  host.write(join(dir, 'summary.md'), markdown);
  host.out(markdown);
  host.progress(`Wrote ${join(dir, 'report.html')} (open it in a browser), report.json and summary.md.`);
  const v = report.verdict.verdict;
  if (require === 'none') return EXIT.ok;
  if (require === 'passed') return v === 'passed' ? EXIT.ok : EXIT.failure;
  return verdictExitCode(v);
}
