// Find a pilot's breaking points: how much of each crash-test condition it takes before it starts to crash.
//
//   npm run breaking -- planner-view
//   npm run breaking -- my-pilot.py --only draught,people --drone my-drone.json --flights 100
//
// Writes breaking.json (src/lab/breaking.ts BreakingReport) into --out and prints the limits. Every flight is
// appended to flights.jsonl as it lands, so the same command picks up where a stopped one left off.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { BASELINES } from '../../../src/bench/baselines';
import { DEFAULT_DRONE, DRONES, validateDrone, type DroneConfig } from '../../../src/drone';
import { DIALS, MIN_FLIGHTS, breakingKey, breakingLog, buildBreakingReport, dialById, nextFlights, type BreakingOptions, type FlownUnit } from '../../../src/lab/breaking';
import { flightSeconds } from '../../../src/lab/conditions';
import type { LabSubject } from '../../../src/lab/report';
import { FlightPool } from './pool';

const VERSION = (JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const USAGE = `npm run breaking -- <pilot> [options]

  <pilot>            a built-in pilot (${Object.keys(BASELINES).join(', ')}) or a .ts or .py pilot file
  --only a,b         only these conditions (${DIALS.map((d) => d.id).join(', ')})
  --drone <x>        a built-in drone (${Object.keys(DRONES).join(', ')}) or a drone file
  --flights <n>      measuring flights per level, default 100; under ${MIN_FLIGHTS} cannot show that a level holds
  --jobs <n>         flights at a time, default every core
  --out <folder>     default breaking-out/<pilot>`;

class Usage extends Error {}

function drone(arg: string | undefined): DroneConfig {
  if (arg === undefined) return DEFAULT_DRONE;
  if (DRONES[arg]) return DRONES[arg]!;
  if (!existsSync(arg)) throw new Usage(`there is no drone called ${arg}, and no file there.`);
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(arg, 'utf8'));
  } catch (e) {
    throw new Usage(`${arg} is not JSON (${(e as Error).message}).`);
  }
  const v = validateDrone(data);
  if (!v.ok) throw new Usage(`${arg}: ${v.issues.map((i) => `${i.path}: ${i.message}`).join(' ')}`);
  return data as DroneConfig;
}

function count(name: string, v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Usage(`--${name} needs a whole number of at least 1.`);
  return n;
}

/** Whole lines of a journal; a line cut short by a stop is dropped and its flight flies again. */
function readJournal(path: string): FlownUnit[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').flatMap((line) => {
    try {
      return line ? [JSON.parse(line) as FlownUnit] : [];
    } catch {
      return [];
    }
  });
}

async function main(argv: string[]): Promise<void> {
  let args;
  try {
    args = parseArgs({ args: argv, allowPositionals: true, options: { only: { type: 'string' }, drone: { type: 'string' }, flights: { type: 'string' }, jobs: { type: 'string' }, out: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  } catch (e) {
    throw new Usage((e as Error).message);
  }
  const { values: v, positionals } = args;
  if (v.help) return void process.stdout.write(`${USAGE}\n`);
  const pilot = positionals[0];
  if (!pilot || positionals.length > 1) throw new Usage('name one pilot to test.');
  if (!BASELINES[pilot] && pilot !== 'policy' && pilot !== 'guarded' && !existsSync(pilot)) throw new Usage(`there is no pilot called ${pilot}, and no file there.`);
  const dials = v.only ? v.only.split(',').map((id) => dialById(id.trim()) ?? bad(id)) : DIALS;
  const options: BreakingOptions = { flights: count('flights', v.flights) };
  const setup = { drone: drone(v.drone), seconds: flightSeconds(0) };
  const file = existsSync(pilot) ? createHash('sha256').update(readFileSync(pilot)).digest('hex') : undefined;
  const subject: LabSubject = file ? { kind: 'file', id: basename(pilot), name: basename(pilot), sha256: file } : { kind: 'built-in', id: pilot, name: BASELINES[pilot]?.().name ?? pilot };

  const out = v.out ?? join('breaking-out', basename(pilot));
  mkdirSync(out, { recursive: true });
  // The journal belongs to one pilot file, drone and release; anything else starts its own.
  const tag = createHash('sha256').update(JSON.stringify([VERSION, subject, setup])).digest('hex').slice(0, 12);
  const journal = join(out, `flights-${tag}.jsonl`);
  const flown = readJournal(journal);
  if (flown.length && !readFileSync(journal, 'utf8').endsWith('\n')) appendFileSync(journal, '\n');
  const log = breakingLog(flown);
  if (log.size) process.stderr.write(`Picking up ${log.size} flights from ${journal}\n`);

  const pool = new FlightPool(pilot, setup, count('jobs', v.jobs) ?? availableParallelism());
  try {
    for (let units = nextFlights(dials, log, options); units.length; units = nextFlights(dials, log, options)) {
      let done = 0;
      process.stderr.write(`${units.length} flights\n`);
      await pool.fly(units, (f) => {
        log.set(breakingKey(f), f.flight);
        appendFileSync(journal, `${JSON.stringify(f)}\n`);
        if (++done % 100 === 0) process.stderr.write(`  ${done} of ${units.length}\n`);
      });
    }
  } finally {
    await pool.close();
  }
  const report = buildBreakingReport({ frontierFly: VERSION, subject, ...setup, log, options, dials, date: new Date().toISOString().slice(0, 10) });
  const path = join(out, 'breaking.json');
  writeFileSync(path, `${JSON.stringify(report, null, 1)}\n`);
  process.stdout.write(`${subject.name}, ${setup.drone.name}, in simulation\n\n${report.points.map((p) => `${p.label}: ${p.summary}`).join('\n')}\n\n${path}\n`);
}

function bad(id: string): never {
  throw new Usage(`there is no condition called ${id} to turn up.`);
}

try {
  await main(process.argv.slice(2).filter((a) => a !== '--'));
} catch (e) {
  process.stderr.write(e instanceof Usage ? `breaking: ${e.message}\n\n${USAGE}\n` : `breaking: ${(e as Error).message}\n  The flights that landed are saved; run the same command to go on.\n`);
  process.exitCode = e instanceof Usage ? 2 : 1;
}
