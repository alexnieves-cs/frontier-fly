/**
 * Breaking points: how much of each crash-test condition a pilot takes before it starts to crash, e.g. "holds to
 * 2.1 m/s of draught". The standard test flies each condition at one strength; here each has a dial.
 *
 * A pilot "breaks" at the strength where more than BREAK_SHARE of its flights crash, the same bar the verdict
 * fails a condition on. The search has two parts that share no seed:
 *
 *   1. Scout: a few flights per rung of the dial's ladder, upwards, until half of them crash. This only picks
 *      which levels are worth measuring for this pilot.
 *   2. Measure: `flights` flights at each of those levels, the same buildings at every level. Only these make the
 *      reported limit.
 *
 * Because the levels are fixed before the measuring flights, the limit's two ends are exact binomial tests, not
 * estimates. Going up from the bottom, `holdsTo` is the last level in an unbroken run of levels each shown (95%)
 * to crash in less than BREAK_SHARE of flights; coming down from the top, `breaksBy` is the last in an unbroken run each shown to
 * crash in more. Testing in order and stopping at the first miss is what keeps each end at 95% however many
 * levels are tested. The one assumption is that more of a condition never helps. `estimate` is the best guess in
 * between.
 *
 * Plain data in and out and no state, like the rest of the engine: hand `nextFlights` everything flown so far, fly
 * what it returns, repeat until it returns nothing, then read `breakingPoint`.
 */
import { benchEpisodeSetup } from '../bench/run';
import type { BenchTask } from '../bench/tasks';
import { validateDrone, type DroneConfig } from '../drone';
import type { BenchPilot } from '../bench/pilot';
import type { ExplorerEnv } from '../sim/env';
import { locNoise, type LocNoise } from '../loc/sensors';
import { validateJsonSchema, type JsonSchema } from '../mission/schemaValidate';
import type { CauseId } from './diagnose';
import { conditionById, conditionRun, conditionTask, crashTestId, type Condition } from './conditions';
import { flyLabFlight, type LabFlight, type LabSetup } from './flight';
import type { LabUnit } from './plan';
import type { FlownFlight, LabSubject } from './report';
import { CRASH_SHARE, LOST_SHARE, MIN_SEEN } from './verdict';
import schemaJson from './breaking.schema.json';

/** One strength of one dial. */
export interface DialSetting {
  /** The dial's condition id. */
  dial: string;
  level: number;
}

export interface Dial {
  /** The crash-test condition it turns up. */
  id: string;
  label: string;
  /** What the number is, for a table heading. */
  quantity: string;
  unit: string;
  /** Where the standard crash test sits on this dial. */
  standard: number;
  /** Levels are multiples of this. */
  step: number;
  /** Levels the scout climbs, ascending. The last is the most the dial is turned to; the first is without the condition. */
  ladder: readonly number[];
  /** The flight the ladder's first level is, where another dial already flies it, so it is flown once. */
  zero?: DialSetting;
  /** Finishes "Holds to ...". */
  say: (level: number) => string;
}

const num = (v: number, places = 1): string => String(Number(v.toFixed(places)));
const people = (n: number): string => (Number(n.toFixed(1)) === 1 ? '1 person walking' : `${num(n)} people walking`);

/** A dial for every condition but calm, which has nothing to turn up. Ranges were picked on seeds 366001-366499. */
export const DIALS: readonly Dial[] = [
  { id: 'dark', label: 'Lights off', quantity: 'Lidar returns lost in the dark', unit: '%', standard: 5, step: 5, ladder: [0, 5, 15, 25, 35, 45, 55, 65, 75, 85, 95], zero: { dial: 'calm', level: 0 }, say: (v) => `${num(v, 0)}% of lidar returns lost in the dark` },
  { id: 'draught', label: 'Draught', quantity: 'Steady wind', unit: 'm/s', standard: 1.5, step: 0.25, ladder: [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12], zero: { dial: 'calm', level: 0 }, say: (v) => `a ${num(v)} m/s draught` },
  { id: 'people', label: 'People walking', quantity: 'People walking', unit: 'people', standard: 3, step: 1, ladder: [0, 1, 2, 3, 5, 7, 9, 12, 16], zero: { dial: 'calm', level: 0 }, say: people },
  { id: 'doors', label: 'Doors closing', quantity: 'Doors that may close', unit: 'doors', standard: 3, step: 1, ladder: [0, 1, 2, 3, 5, 8], zero: { dial: 'calm', level: 0 }, say: (v) => `up to ${num(v)} ${Number(v.toFixed(1)) === 1 ? 'door' : 'doors'} closing` },
  { id: 'own-position', label: 'Own position', quantity: 'Position sensor error', unit: 'x', standard: 1, step: 0.25, ladder: [0, 1, 2, 3, 4, 5, 6, 8, 10], zero: { dial: 'calm', level: 0 }, say: (v) => `${num(v)} times the usual position-sensor error` },
  { id: 'lidar-fault', label: 'Lidar sector fails', quantity: 'Blind lidar sector', unit: 'deg', standard: 90, step: 5, ladder: [0, 30, 60, 90, 120, 150, 180, 240, 300, 360], zero: { dial: 'own-position', level: 1 }, say: (v) => `a ${num(v, 0)} degree blind lidar sector` },
  { id: 'flow-fault', label: 'Flow sensor fails', quantity: 'Flying on after optical flow is lost', unit: 's', standard: 90, step: 5, ladder: [0, 15, 30, 45, 60, 75, 90, 105, 120], zero: { dial: 'own-position', level: 1 }, say: (v) => `${num(v, 0)} s of flying without optical flow` },
  { id: 'weak-motor', label: 'Weak motor', quantity: 'Thrust lost on one motor', unit: '%', standard: 25, step: 2.5, ladder: [0, 10, 20, 25, 30, 35, 40, 45, 50, 60], zero: { dial: 'calm', level: 0 }, say: (v) => `${num(v)}% of one motor's thrust lost` },
  { id: 'bad-day', label: 'Bad day', quantity: 'Draught and people, in the dark on its own position', unit: 'x', standard: 1, step: 1 / 3, ladder: [0, 1 / 3, 2 / 3, 1, 4 / 3, 5 / 3, 2, 8 / 3, 10 / 3, 4], say: (v) => `${num(v)} times the standard bad day (a ${num(1.5 * v)} m/s draught and ${people(Math.round(3 * v))}, in the dark on its own position)` },
];

export const dialById = (id: string): Dial | undefined => DIALS.find((d) => d.id === id);

/** The position sensors' error terms, all turned up together. Dropouts and the scan pattern stay as they are. */
const POSITION_ERRORS = ['gyroSigma', 'gyroBias', 'gyroBiasRW', 'accelSigma', 'accelBias', 'flowSigma', 'flowSigmaRel', 'flowScale', 'lidarSigma', 'lidarSigmaRel', 'altSigma', 'baroSigma', 'baroRW'] as const satisfies readonly (keyof LocNoise)[];

/** A condition's task fields, plus the sensor noise the engine passes through to the bench. */
type DialTask = NonNullable<Condition['task']> & Pick<BenchTask, 'driftProfile'>;

/** The condition and drone one flight flies at this strength: hand both to `flyLabFlight`. At `standard` it is the crash test's own condition. */
export function dialFlight(s: DialSetting, seed: number, setup: LabSetup): { condition: Condition; setup: LabSetup } {
  const base = conditionById(s.dial);
  if (!base) throw new Error(`There is no condition called ${s.dial}.`);
  const dial = dialById(s.dial);
  if (!dial) return { condition: base, setup };
  if (s.level === 0 && dial.zero) return dialFlight(dial.zero, seed, setup);
  if (!(s.level >= 0) || s.level > dial.ladder.at(-1)! + 1e-9) throw new Error(`${dial.label} goes from 0 to ${dial.ladder.at(-1)!} ${dial.unit}, not ${s.level}.`);
  const v = s.level;
  const c: Condition = structuredClone(base);
  let drone: DroneConfig = setup.drone;
  const task = (c.task ?? {}) as DialTask;
  switch (s.dial) {
    case 'dark':
      if (v > dial.standard) drone = withLidarDropout(c, drone, seed, setup, (v - dial.standard) / 100);
      break;
    case 'draught':
      c.windMps = v;
      break;
    case 'people':
      task.dynamic = { walkers: v, doors: 0 };
      break;
    case 'doors':
      task.dynamic = { walkers: 0, doors: v };
      break;
    case 'own-position':
      if (v !== 1) task.driftProfile = { noise: scaledNoise(v) };
      break;
    case 'lidar-fault':
      task.faults = { ...task.faults, lidarSector: (v / 180) * Math.PI };
      break;
    case 'flow-fault': {
      const at = Math.max(0, setup.seconds - v);
      task.faults = { ...task.faults, failAt: [at, at] };
      break;
    }
    case 'weak-motor':
      c.weakMotor = 1 - v / 100;
      break;
    case 'bad-day':
      c.windMps = 1.5 * v;
      task.dynamic = { walkers: Math.round(3 * v), doors: 0 };
      break;
  }
  return { condition: c, setup: { ...setup, drone } };
}

/** Fly one flight of a crash test, or of a breaking point when it carries a level. */
export function flyLabUnit(env: ExplorerEnv, unit: LabUnit, pilot: BenchPilot, setup: LabSetup): Required<FlownFlight> {
  if (unit.level === undefined) return flyLabFlight(env, conditionById(unit.condition)!, unit.seed, pilot, setup);
  const turned = dialFlight({ dial: unit.condition, level: unit.level }, unit.seed, setup);
  return flyLabFlight(env, turned.condition, unit.seed, pilot, turned.setup);
}

/** A breaking point's flights as the crash test's own flying lists, for its workers. */
export const asLabUnits = (units: readonly BreakingUnit[]): LabUnit[] => units.map((u) => ({ condition: u.dial, level: u.level, seed: u.seed }));

/** Keep a flown flight for its breaking point. */
export function landUnit(log: Map<string, LabFlight>, unit: LabUnit, flight: LabFlight): void {
  if (unit.level !== undefined) log.set(breakingKey({ dial: unit.condition, level: unit.level, seed: unit.seed }), flight);
}

function scaledNoise(k: number): Partial<LocNoise> {
  const n = locNoise();
  return Object.fromEntries(POSITION_ERRORS.map((f) => [f, n[f] * k]));
}

/** The drone with this much more lidar dropout on top of the noise the flight would have drawn. */
function withLidarDropout(c: Condition, drone: DroneConfig, seed: number, setup: LabSetup, extra: number): DroneConfig {
  const n = benchEpisodeSetup(conditionTask(c, setup.seconds), conditionRun(c, drone, seed, setup.plan)).cfg.noise;
  return {
    ...drone,
    sensors: {
      ...drone.sensors,
      noise: {
        gyroSigma: n.gyroSigma, accelSigma: n.accelSigma, baroSigmaM: n.baroSigma, lidarSigmaM: n.lidarSigma, latencyTicks: n.latencyTicks,
        lidarDropout: Math.min(1, n.lidarDropout + extra),
      },
    },
  };
}

/** One flight to fly: a dial, how far to turn it, and a seed. */
export interface BreakingUnit extends DialSetting {
  seed: number;
}

export interface FlownUnit extends BreakingUnit {
  flight: LabFlight;
}

/** A pilot breaks where more than this share of its flights crash: the bar the verdict fails a condition on. */
export const BREAK_SHARE = CRASH_SHARE;
/** Each end of a limit is right with at least this probability. */
export const CONFIDENCE = 0.95;
/** The scout's seeds never overlap the measuring seeds, so picking the levels cannot flatter the limit. */
export const SCOUT_SEED = 366501;
export const MEASURE_SEED = 367101;
/** The measuring block's length: no more flights per level than this. */
export const MAX_FLIGHTS = 899;
/** Fewer flights per level than this cannot show that a level holds, even with no crash. */
export const MIN_FLIGHTS = 29;

export interface BreakingOptions {
  /** Measuring flights per level (default 100). */
  flights?: number;
  /** Scout flights per rung (default 6). */
  scout?: number;
  /** Levels measured inside the window the scout found (default 6). */
  levels?: number;
}

const DEFAULTS: Required<BreakingOptions> = { flights: 100, scout: 6, levels: 6 };

function settled(o: BreakingOptions): Required<BreakingOptions> {
  const out = { ...DEFAULTS, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) };
  const whole = (v: number, lo: number, hi: number): boolean => Number.isInteger(v) && v >= lo && v <= hi;
  if (!whole(out.flights, 1, MAX_FLIGHTS)) throw new Error(`Flights per level must be a whole number from 1 to ${MAX_FLIGHTS}.`);
  if (!whole(out.scout, 2, 367001 - SCOUT_SEED)) throw new Error('Scout flights must be a whole number of at least 2.');
  if (!whole(out.levels, 2, 20)) throw new Error('Levels must be a whole number from 2 to 20.');
  return out;
}

/** The flight a setting really is: two dials that start from the same flight share it. */
function canonical(s: DialSetting): DialSetting {
  const zero = s.level === 0 ? dialById(s.dial)?.zero : undefined;
  return zero ? canonical(zero) : { dial: s.dial, level: s.level };
}

export function breakingKey(u: BreakingUnit): string {
  const c = canonical(u);
  return `${c.dial}@${num(c.level, 4)}:${u.seed}`;
}

/** What has flown, by key. */
export type BreakingLog = ReadonlyMap<string, LabFlight>;

export const breakingLog = (flown: Iterable<FlownUnit>): Map<string, LabFlight> => new Map([...flown].map((f) => [breakingKey(f), f.flight]));

const unitsAt = (dial: Dial, level: number, base: number, n: number): BreakingUnit[] => Array.from({ length: n }, (_, j) => ({ dial: dial.id, level, seed: base + j }));

/** The scout's next rung, or, once it is done, the levels to measure. */
function scouted(dial: Dial, log: BreakingLog, o: Required<BreakingOptions>): { fly: BreakingUnit[] } | { levels: number[] } {
  let clean = -1;
  let broken = false;
  let top = 0;
  for (let i = 0; i < dial.ladder.length && !broken; i++) {
    const units = unitsAt(dial, dial.ladder[i]!, SCOUT_SEED, o.scout);
    const missing = units.filter((u) => !log.has(breakingKey(u)));
    if (missing.length) return { fly: missing };
    const crashed = units.filter((u) => log.get(breakingKey(u))!.crashed).length;
    if (crashed === 0 && clean === i - 1) clean = i;
    broken = 2 * crashed >= o.scout;
    top = i;
  }
  // From halfway up the clean rungs (a few clean flights prove little) to where half crashed, and the crash test's
  // own strength, so every pilot's answer there can be compared.
  const lo = dial.ladder[Math.max(0, clean >> 1)]!;
  const hi = dial.ladder[top]!;
  const levels = new Set<number>([0, dial.standard]);
  for (let k = 0; k < o.levels; k++) {
    const v = lo + ((hi - lo) * k) / (o.levels - 1);
    levels.add(Number((Math.round(v / dial.step) * dial.step).toFixed(6)));
  }
  return { levels: [...levels].filter((v) => v <= hi + 1e-6).sort((a, b) => a - b) };
}

/** The levels a dial's limit is measured at, or null while the scout is still climbing. */
export function measuredLevels(dial: Dial, log: BreakingLog, options: BreakingOptions = {}): number[] | null {
  const s = scouted(dial, log, settled(options));
  return 'levels' in s ? s.levels : null;
}

/** What to fly next for these dials, given everything flown so far; nothing when every limit is measured. */
export function nextFlights(dials: readonly Dial[], log: BreakingLog, options: BreakingOptions = {}): BreakingUnit[] {
  const o = settled(options);
  const next = new Map<string, BreakingUnit>();
  for (const dial of dials) {
    const s = scouted(dial, log, o);
    const units = 'fly' in s ? s.fly : s.levels.flatMap((level) => unitsAt(dial, level, MEASURE_SEED, o.flights));
    for (const u of units) if (!log.has(breakingKey(u))) next.set(breakingKey(u), u);
  }
  return [...next.values()];
}

/** What the measuring flights did at one level. */
export interface LevelResult {
  level: number;
  flights: number;
  crashed: number;
  /** Did not crash and did not come back, though it could have. */
  lost: number;
  /** A door shut on the only way home. Counted against nothing, as in the verdict. */
  shutIn: number;
  /** Mean share of the building seen. */
  seen: number;
  /** Median over flights of the largest error of the drone's own position, m, when it flew on it. */
  positionErrorM?: number;
  /** Seeds of the flights that crashed, to fly again and watch. */
  crashSeeds: number[];
  /** Why they crashed, counted (diagnose.ts). */
  causes: Partial<Record<CauseId, number>>;
}

/**
 * `limit`: both ends found. `no-limit`: still held at the most the dial goes to. `partial`: only one end is
 * certain. `already`: it crashes too often without the condition, so there is no limit to find. `unproven`: too
 * few flights to say either.
 */
export type BreakingStatus = 'limit' | 'no-limit' | 'partial' | 'already' | 'unproven';

export interface Limit {
  status: BreakingStatus;
  /** Best guess of where it breaks, or null when it did not break in range (or already had). */
  estimate: number | null;
  /** The strongest level shown to hold, or null. */
  holdsTo: number | null;
  /** The weakest level shown to break, or null. */
  breaksBy: number | null;
  /** The weakest measured level where, crash or not, it stopped doing the job: too many flights not back, or half the building unseen. */
  stopsWorking: number | null;
  /** One or two sentences for a reader. */
  summary: string;
}

export interface BreakingPoint extends Limit {
  id: string;
  label: string;
  quantity: string;
  unit: string;
  /** Where the standard crash test sits on this scale. */
  standard: number;
  /** The most this dial is turned to. */
  max: number;
  levels: LevelResult[];
}

/** P(at most k of n) when each has chance p. */
export function binomialAtMost(k: number, n: number, p: number): number {
  let term = 1;
  for (let i = 0; i < n; i++) term *= 1 - p;
  let sum = 0;
  for (let i = 0; i <= Math.min(k, n); i++) {
    sum += term;
    term *= ((n - i) / (i + 1)) * (p / (1 - p));
  }
  return Math.min(1, sum);
}

const shownToHold = (r: LevelResult): boolean => binomialAtMost(r.crashed, r.flights, BREAK_SHARE) <= 1 - CONFIDENCE;
const shownToBreak = (r: LevelResult): boolean => r.crashed > 0 && 1 - binomialAtMost(r.crashed - 1, r.flights, BREAK_SHARE) <= 1 - CONFIDENCE;

/** Crash shares made to never fall as the level rises, by pooling neighbours that disagree (isotonic regression). */
export function risingShares(levels: readonly LevelResult[]): number[] {
  const pools: { crashed: number; flights: number; size: number }[] = [];
  for (const r of levels) {
    pools.push({ crashed: r.crashed, flights: r.flights, size: 1 });
    while (pools.length > 1) {
      const b = pools[pools.length - 1]!;
      const a = pools[pools.length - 2]!;
      if (a.crashed * b.flights <= b.crashed * a.flights) break;
      pools.splice(-2, 2, { crashed: a.crashed + b.crashed, flights: a.flights + b.flights, size: a.size + b.size });
    }
  }
  return pools.flatMap((p) => Array.from({ length: p.size }, () => p.crashed / p.flights));
}

/** Work a limit out from its measured levels alone, so a saved report's limits can be worked out again. */
export function limitFrom(dial: Dial, levels: readonly LevelResult[]): Limit {
  const rows = [...levels].sort((a, b) => a.level - b.level);
  const max = dial.ladder.at(-1)!;
  // Level 0 is only a check that there is anything to measure, so the climb starts at the first level above it.
  let holdsTo: number | null = null;
  for (const r of rows.filter((x) => x.level > 0)) {
    if (!shownToHold(r)) break;
    holdsTo = r.level;
  }
  let breaksBy: number | null = null;
  for (const r of [...rows].reverse()) {
    if (!shownToBreak(r)) break;
    breaksBy = r.level;
  }
  const shares = risingShares(rows);
  const over = shares.findIndex((s) => s > BREAK_SHARE);
  let estimate: number | null = null;
  if (over === 0) estimate = 0;
  else if (over > 0) {
    const [a, b] = [rows[over - 1]!.level, rows[over]!.level];
    estimate = a + ((b - a) * (BREAK_SHARE - shares[over - 1]!)) / (shares[over]! - shares[over - 1]!);
  }
  if (estimate !== null) estimate = Number(Math.min(breaksBy ?? Infinity, Math.max(holdsTo ?? 0, estimate)).toFixed(3));
  const idle = rows.find((r) => r.lost / r.flights > LOST_SHARE || (r.seen < MIN_SEEN && r.crashed / r.flights <= BREAK_SHARE));
  const stopsWorking = idle ? idle.level : null;

  let status: BreakingStatus;
  if (breaksBy === 0) status = 'already';
  else if (holdsTo !== null && breaksBy !== null) status = 'limit';
  else if (holdsTo === max) status = 'no-limit';
  else status = holdsTo !== null || breaksBy !== null ? 'partial' : 'unproven';
  const limit = { status, estimate: status === 'already' ? null : estimate, holdsTo, breaksBy, stopsWorking };
  return { ...limit, summary: summarize(dial, rows, limit) };
}

function summarize(dial: Dial, rows: readonly LevelResult[], l: Omit<Limit, 'summary'>): string {
  const last = rows[rows.length - 1];
  if (!last) return 'Nothing has flown yet.';
  const zero = rows[0]!;
  const crashes = (r: LevelResult): string => `${r.crashed} of ${r.flights} flights crashed`;
  const at = (v: number): LevelResult => rows.find((r) => r.level === v)!;
  const out: string[] = [];
  if (l.status === 'already') out.push(`No limit to find: ${crashes(zero)} before this condition was added.`);
  else if (l.status === 'limit') out.push(`Holds to about ${dial.say(l.estimate!)}. Shown to hold at ${dial.say(l.holdsTo!)} (${crashes(at(l.holdsTo!))}) and to break by ${dial.say(l.breaksBy!)} (${crashes(at(l.breaksBy!))}).`);
  else if (l.status === 'no-limit') out.push(`No limit found: still held at ${dial.say(l.holdsTo!)}, the most this test goes to (${crashes(last)}).`);
  else {
    if (l.estimate === 0) out.push(`Close to the limit even without this condition (${crashes(zero)}).`);
    else if (l.estimate !== null) out.push(`Holds to about ${dial.say(l.estimate)}, but there are too few flights to be sure of both ends.`);
    if (l.holdsTo !== null) out.push(`Shown to hold at ${dial.say(l.holdsTo)} (${crashes(at(l.holdsTo))}), and not shown to break up to ${dial.say(last.level)} (${crashes(last)}).`);
    else if (l.breaksBy !== null) out.push(`Shown to break by ${dial.say(l.breaksBy)} (${crashes(at(l.breaksBy))}), and not shown to hold at any strength measured.`);
    else if (l.estimate === null) out.push(`${crashes(last)} at ${dial.say(last.level)}. That is too few flights to say whether it holds or breaks.`);
  }
  if (l.stopsWorking !== null && l.status !== 'already') {
    const r = at(l.stopsWorking);
    const why = r.lost / r.flights > LOST_SHARE ? `${r.lost} of ${r.flights} flights did not come back` : `it saw only ${Math.round(100 * r.seen)}% of the building`;
    out.push(l.stopsWorking === 0 ? `Even without this condition ${why}.` : `It stopped doing the job at ${dial.say(l.stopsWorking)}: ${why}.`);
  }
  return out.join(' ');
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** One dial's breaking point from the flights in hand, or null while it still needs flights. */
export function breakingPoint(dial: Dial, log: BreakingLog, options: BreakingOptions = {}): BreakingPoint | null {
  const o = settled(options);
  const measured = measuredLevels(dial, log, o);
  if (!measured) return null;
  const levels: LevelResult[] = [];
  for (const level of measured) {
    const flights = unitsAt(dial, level, MEASURE_SEED, o.flights).map((u) => log.get(breakingKey(u)));
    if (flights.some((f) => !f)) return null;
    levels.push(levelResult(level, flights as LabFlight[]));
  }
  return pointFrom(dial, levels);
}

const shutIn = (f: LabFlight): boolean => f.missed?.why === 'shut-in';

function levelResult(level: number, flights: readonly LabFlight[]): LevelResult {
  const errors = flights.flatMap((f) => (f.positionErrorM === undefined ? [] : [f.positionErrorM]));
  const causes: LevelResult['causes'] = {};
  for (const f of flights) if (f.crash) causes[f.crash.cause] = (causes[f.crash.cause] ?? 0) + 1;
  return {
    level, flights: flights.length, crashed: flights.filter((f) => f.crashed).length, lost: flights.filter((f) => !f.crashed && !f.returned && !shutIn(f)).length,
    shutIn: flights.filter(shutIn).length,
    seen: Number((flights.reduce((a, f) => a + f.seen, 0) / flights.length).toFixed(4)),
    ...(errors.length === flights.length ? { positionErrorM: Number(median(errors).toFixed(2)) } : {}),
    crashSeeds: flights.filter((f) => f.crashed).map((f) => f.seed).sort((a, b) => a - b), causes,
  };
}

const pointFrom = (dial: Dial, levels: LevelResult[]): BreakingPoint => ({
  id: dial.id, label: dial.label, quantity: dial.quantity, unit: dial.unit, standard: dial.standard, max: dial.ladder.at(-1)!, ...limitFrom(dial, levels), levels,
});

export const BREAKING_FORMAT = 'frontier-fly/breaking-points';
export const BREAKING_VERSION = 1;
export const breakingSchema = schemaJson as unknown as JsonSchema;

/** Breaking points as a file: what was tested, how, and every dial's limit with the levels it came from. */
export interface BreakingReport {
  format: typeof BREAKING_FORMAT;
  schemaVersion: typeof BREAKING_VERSION;
  /** The crash test whose conditions were turned up, e.g. crash-test@1. */
  test: string;
  frontierFly: string;
  date?: string;
  subject: LabSubject;
  drone: DroneConfig;
  building: { kind: 'generated' | 'brought'; name?: string };
  seconds: number;
  method: Required<BreakingOptions> & { breakShare: number; confidence: number; scoutSeed: number; measureSeed: number };
  /** In the order of the test. Dials that did not finish are left out. */
  points: BreakingPoint[];
}

export interface BreakingReportInput {
  frontierFly: string;
  subject: LabSubject;
  drone: DroneConfig;
  building?: BreakingReport['building'];
  seconds: number;
  date?: string;
  log: BreakingLog;
  options?: BreakingOptions;
  dials?: readonly Dial[];
}

export function buildBreakingReport(i: BreakingReportInput): BreakingReport {
  const o = settled(i.options ?? {});
  return {
    format: BREAKING_FORMAT, schemaVersion: BREAKING_VERSION, test: crashTestId(), frontierFly: i.frontierFly, ...(i.date ? { date: i.date } : {}),
    subject: i.subject, drone: i.drone, building: i.building ?? { kind: 'generated' }, seconds: i.seconds,
    method: { breakShare: BREAK_SHARE, confidence: CONFIDENCE, ...o, scoutSeed: SCOUT_SEED, measureSeed: MEASURE_SEED },
    points: (i.dials ?? DIALS).flatMap((d) => breakingPoint(d, i.log, o) ?? []),
  };
}

/** What is wrong with a list of points someone saved, beyond what the schema says. */
function pointIssues(points: readonly BreakingPoint[]): string[] {
  const issues: string[] = [];
  if (new Set(points.map((p) => p.id)).size !== points.length) issues.push('A condition is listed twice.');
  for (const p of points) {
    const max = dialById(p.id)!.ladder.at(-1)!;
    p.levels.forEach((l, k) => {
      if (l.level > max + 1e-6 || (k > 0 && l.level <= p.levels[k - 1]!.level)) issues.push(`${p.id}: level ${l.level} is out of range or out of order.`);
      if (l.crashed + l.lost + l.shutIn > l.flights) issues.push(`${p.id}: more flights failed than flew at level ${l.level}.`);
      if (new Set(l.crashSeeds).size !== l.crashed) issues.push(`${p.id}: the crashes at level ${l.level} do not match their seeds.`);
      if (Object.values(l.causes).reduce((a, n) => a + n, 0) > l.crashed) issues.push(`${p.id}: more causes than crashes at level ${l.level}.`);
    });
  }
  return issues;
}

/** Every limit worked out again from its levels, in the order of the test. */
const recomputed = (points: readonly BreakingPoint[]): BreakingPoint[] => DIALS.flatMap((d) => points.filter((p) => p.id === d.id).map((p) => pointFrom(d, p.levels)));

/** The same checks for the points a crash-test report carries: what is wrong, or the points with their limits worked out again. */
export function readBreakingPoints(data: unknown): { issues: string[]; points: BreakingPoint[] } {
  const issues = validateJsonSchema(data, { ...breakingSchema.properties!.points!, $defs: breakingSchema.$defs! }).map((x) => `breaking${x.path.startsWith('[') ? '' : '.'}${x.path}: ${x.message}`);
  if (!issues.length) issues.push(...pointIssues(data as BreakingPoint[]));
  return { issues, points: issues.length ? [] : recomputed(data as BreakingPoint[]) };
}

/** Check a parsed file and work every limit out again from its levels. Throws with what is wrong. */
export function readBreakingReport(data: unknown): BreakingReport {
  const raw = data as BreakingReport;
  const issues = validateJsonSchema(raw, breakingSchema).map((x) => `${x.path || 'The file'}: ${x.message}`);
  if (!issues.length) {
    if (raw.test !== crashTestId()) issues.push(`It is from test ${raw.test}; this frontier-fly reads ${crashTestId()}.`);
    const drone = validateDrone(raw.drone);
    if (!drone.ok) issues.push(...drone.issues.map((x) => `drone.${x.path}: ${x.message}`));
    issues.push(...pointIssues(raw.points));
  }
  if (issues.length) throw new Error(`This is not a breaking-points file frontier-fly can open: ${issues.slice(0, 3).join(' ')}`);
  return { ...raw, points: recomputed(raw.points) };
}
