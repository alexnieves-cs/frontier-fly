/**
 * The crash-test report as a file: what was tested, every flight, the replays, and the verdict. The page, the
 * command line, the GitHub Action and the autopilot link all build the same one with `buildLabReport`.
 *
 * Opening a report never runs code, and never trusts its verdict: `readLabReport` checks every field and works
 * the verdict out again from the flights.
 */
import { validateDrone, type DroneConfig } from '../drone';
import { validateJsonSchema, type JsonSchema } from '../mission/schemaValidate';
import type { PlanRecord } from '../plans/types';
import { planRecordIssues } from '../plans/validate';
import { CONDITIONS, CRASH_TEST_SEED, crashTestId } from './conditions';
import { readBreakingPoints, type BreakingPoint } from './breaking';
import type { LabFlight, Trace } from './flight';
import type { LabScene } from './scene';
import { judge, type LabVerdict } from './verdict';
import schemaJson from './report.schema.json';

export const LAB_REPORT_FORMAT = 'frontier-fly/crash-test';
export const LAB_REPORT_VERSION = 1;
export const labReportSchema = schemaJson as unknown as JsonSchema;

/** What was tested. */
export interface LabSubject {
  /** A pilot that ships with frontier-fly, a pilot file, or an autopilot in the loop. */
  kind: 'built-in' | 'file' | 'autopilot';
  /** The built-in pilot's id, the file's name, or the autopilot's (px4, ardupilot, ros2). */
  id: string;
  /** What the report calls it, e.g. "PX4 v1.15.4 with the reference pilot". */
  name: string;
  /** SHA-256 of the pilot file, so a later report can be tied to the same code. */
  sha256?: string;
  /** Anything a reader needs to know to read the results, one or two sentences. */
  note?: string;
}

export type LabBuilding = { kind: 'generated' } | { kind: 'brought'; name: string; plan: PlanRecord; attribution?: string };

export interface LabReplay {
  condition: string;
  seed: number;
  trace: Trace;
}

export interface LabReport {
  format: typeof LAB_REPORT_FORMAT;
  schemaVersion: typeof LAB_REPORT_VERSION;
  /** The test and its version, e.g. crash-test@1. */
  test: string;
  /** The frontier-fly release that flew it. */
  frontierFly: string;
  /** The day it was made, YYYY-MM-DD. */
  date?: string;
  subject: LabSubject;
  drone: DroneConfig;
  building: LabBuilding;
  /** Seconds each flight had. */
  seconds: number;
  /** `key`: the flights were drawn from it as well as from their seeds (a blind test round). */
  seeds: { base: number; count: number; key?: string };
  flights: LabFlight[];
  /** Another pilot on the same flights: is it the pilot, or the building? */
  reference?: { subject: LabSubject; flights: LabFlight[] };
  verdict: LabVerdict;
  /** How much of a condition this pilot takes before it crashes, for the ones measured (breaking.ts). The verdict does not use it. */
  breaking?: BreakingPoint[];
  scenes: LabScene[];
  replays: LabReplay[];
}

/** One flown flight, as flyLabFlight returns it. */
export interface FlownFlight {
  flight: LabFlight;
  trace?: Trace;
  scene?: LabScene;
}

export interface LabReportInput {
  frontierFly: string;
  subject: LabSubject;
  drone: DroneConfig;
  building?: LabBuilding;
  seconds: number;
  /** Seeds planned per condition; flights that did not fly are reported as missing. */
  count: number;
  base?: number;
  key?: string;
  date?: string;
  flown: readonly FlownFlight[];
  reference?: { subject: LabSubject; flights: readonly LabFlight[] };
  breaking?: readonly BreakingPoint[];
  /** Failed flights to keep replays of; each is about 20 kB (default MAX_FAILURE_REPLAYS). */
  replays?: number;
}

/** Failed flights a report keeps replays of. */
export const MAX_FAILURE_REPLAYS = 24;

const order = new Map(CONDITIONS.map((c, i) => [c.id, i]));
const byTest = (a: { condition: string; seed: number }, b: { condition: string; seed: number }): number => a.seed - b.seed || order.get(a.condition)! - order.get(b.condition)!;
const key = (f: { condition: string; seed: number }): string => `${f.condition}:${f.seed}`;

/**
 * Which flights to keep replays of: failures, one per condition in turn so no condition crowds out the rest, each
 * with its calm twin. When nothing failed, the first calm flight and the first bad day.
 */
export function pickReplays(flights: readonly LabFlight[], max = MAX_FAILURE_REPLAYS): { condition: string; seed: number }[] {
  const sorted = [...flights].sort(byTest);
  const failed = CONDITIONS.map((c) => sorted.filter((f) => f.condition === c.id && (f.crashed || (!f.returned && f.missed?.why !== 'shut-in'))));
  const picked: LabFlight[] = [];
  for (let i = 0; picked.length < max && failed.some((q) => i < q.length); i++) for (const q of failed) if (q[i] && picked.length < max) picked.push(q[i]!);
  if (!picked.length) for (const id of ['calm', 'bad-day']) picked.push(...sorted.filter((f) => f.condition === id).slice(0, 1));
  const keys = new Set(picked.map(key));
  for (const p of picked) if (sorted.some((f) => f.condition === 'calm' && f.seed === p.seed)) keys.add(`calm:${p.seed}`);
  return sorted.filter((f) => keys.has(key(f))).map((f) => ({ condition: f.condition, seed: f.seed }));
}

/** Turn a set of flown flights into the report. Flights may come in any order and any number. */
export function buildLabReport(input: LabReportInput): LabReport {
  const flown = new Map(input.flown.map((f) => [key(f.flight), f]));
  const flights = [...flown.values()].map((f) => f.flight).sort(byTest);
  const building: LabBuilding = input.building ?? { kind: 'generated' };
  const replays: LabReplay[] = [];
  const scenes = new Map<number, LabScene>();
  for (const r of pickReplays(flights, input.replays)) {
    const f = flown.get(key(r))!;
    if (!f.trace || !f.scene) continue;
    replays.push({ ...r, trace: f.trace });
    if (building.kind === 'brought') scenes.set(0, f.scene);
    else scenes.set(r.seed, { ...f.scene, seed: r.seed });
  }
  return {
    format: LAB_REPORT_FORMAT, schemaVersion: LAB_REPORT_VERSION, test: crashTestId(), frontierFly: input.frontierFly,
    ...(input.date ? { date: input.date } : {}),
    subject: input.subject, drone: input.drone, building, seconds: input.seconds,
    seeds: { base: input.base ?? CRASH_TEST_SEED, count: input.count, ...(input.key ? { key: input.key } : {}) },
    flights,
    ...(input.reference ? { reference: { subject: input.reference.subject, flights: [...input.reference.flights].sort(byTest) } } : {}),
    verdict: judge(flights), ...(input.breaking?.length ? { breaking: [...input.breaking] } : {}), scenes: [...scenes.values()], replays,
  };
}

/** Flights the test planned and did not fly (it was stopped, or a pilot failed). */
export function missingFlights(r: LabReport): number {
  return Math.max(0, r.seeds.count * CONDITIONS.length - r.flights.length);
}

/** A file that is not a crash-test report: `issues` says what is wrong with it, in plain words. */
export class LabReportError extends Error {
  constructor(readonly issues: string[]) {
    super(`This is not a crash-test report frontier-fly can open: ${issues.slice(0, 3).join(' ')}`);
    this.name = 'LabReportError';
  }
}

/** Contradictions a schema cannot say. */
function ruleIssues(r: LabReport): string[] {
  const out: string[] = [];
  const check = (flights: readonly LabFlight[], where: string) => {
    const seen = new Set<string>();
    for (const f of flights) {
      if (seen.has(key(f))) out.push(`${where} lists ${f.condition} on seed ${f.seed} twice.`);
      seen.add(key(f));
      if (f.seed < r.seeds.base || f.seed >= r.seeds.base + r.seeds.count) out.push(`${where} has seed ${f.seed}, which is not one of the test's.`);
      if (f.crashed && f.returned) out.push(`${where} says ${f.condition} on seed ${f.seed} both crashed and came back.`);
      if (f.missed && (f.crashed || f.returned)) out.push(`${where} says why ${f.condition} on seed ${f.seed} did not come back, and it did not go missing.`);
      if (f.missed?.why === 'shut-in' && !CONDITIONS.find((c) => c.id === f.condition)?.task?.dynamic?.doors) out.push(`${where} says a door shut in ${f.condition} on seed ${f.seed}, where no door shuts.`);
      if (!f.crashed && f.crash) out.push(`${where} gives a cause for a crash that did not happen (${f.condition}, seed ${f.seed}).`);
    }
  };
  check(r.flights, 'The flight list');
  if (r.reference) check(r.reference.flights, 'The comparison');
  const flown = new Set(r.flights.map(key));
  for (const p of r.replays) {
    if (!flown.has(key(p))) out.push(`There is a replay of ${p.condition} on seed ${p.seed}, which is not in the flight list.`);
    const n = p.trace.p.length / 4;
    if (!Number.isInteger(n) || n < 1) out.push(`The replay of ${p.condition} on seed ${p.seed} is damaged.`);
    else if ((p.trace.e && p.trace.e.length !== 2 * n) || (p.trace.w && p.trace.w.length !== 2 * n * (p.trace.walkers ?? 0))) out.push(`The replay of ${p.condition} on seed ${p.seed} is damaged.`);
    if (!r.scenes.some((s) => (r.building.kind === 'brought' ? true : s.seed === p.seed))) out.push(`The building of seed ${p.seed} is missing.`);
  }
  if (r.scenes.some((s) => s.boxes.some((b) => b.length !== 6))) out.push('A building drawing is damaged.');
  return out;
}

/** Check a parsed report and work its verdict out again. Throws LabReportError with every problem found. */
export function readLabReport(data: unknown): LabReport {
  const raw = data as Partial<LabReport> | null;
  if (typeof raw !== 'object' || raw === null || raw.format !== LAB_REPORT_FORMAT) throw new LabReportError(['It does not say it is one.']);
  if (raw.schemaVersion !== LAB_REPORT_VERSION) throw new LabReportError([`It is in format version ${String(raw.schemaVersion)}; this frontier-fly reads version ${LAB_REPORT_VERSION}.`]);
  if (raw.test !== crashTestId()) throw new LabReportError([`It is from test ${String(raw.test)}; this frontier-fly reads ${crashTestId()}. Open it with the release that made it.`]);
  const issues = validateJsonSchema(raw, labReportSchema).map((i) => `${i.path || 'The file'}: ${i.message}`);
  if (!issues.length) {
    const drone = validateDrone(raw.drone);
    if (!drone.ok) issues.push(...drone.issues.map((i) => `drone.${i.path}: ${i.message}`));
    const b = raw.building!;
    if (b.kind === 'brought') issues.push(...(b.plan ? planRecordIssues(b.plan).map((i) => `building.plan: ${i}`) : ['building.plan: Required.']));
    if (!issues.length) issues.push(...ruleIssues(raw as LabReport));
  }
  const breaking = raw.breaking === undefined ? null : readBreakingPoints(raw.breaking);
  if (breaking) issues.push(...breaking.issues);
  if (issues.length) throw new LabReportError(issues);
  const r = raw as LabReport;
  return { ...r, verdict: judge(r.flights), ...(breaking ? { breaking: breaking.points } : {}) };
}

/** Parse and check a report file's text. */
export function parseLabReport(text: string): LabReport {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new LabReportError([`It is not JSON (${(e as Error).message}).`]);
  }
  return readLabReport(data);
}
