/**
 * The verdict of a crash test: what each condition did, what the crashes have in common, what to fix first, and
 * one of four answers. Pure arithmetic on the flights, so a report's verdict can always be worked out again from
 * the flights it lists. docs/CRASH_TEST.md states the same rules in words.
 */
import { CAUSES, MISSES, type CauseId, type HitKind, type MissId } from './diagnose';
import { CONDITIONS, type Condition, type ConditionGroup } from './conditions';
import type { LabFlight } from './flight';
import { pow } from '../shared/fdlibm';

/** A condition fails when more than this share of its flights crash, or more than LOST_SHARE do not come back. */
export const CRASH_SHARE = 0.1;
export const LOST_SHARE = 0.2;
/** A pilot that sees less of the building than this on calm flights is not doing the job. */
export const MIN_SEEN = 0.5;
/** Flights with no crash needed to pass: 0 of 60 independent flights would bound the crash rate below 5% (95%, one-sided). Flights share buildings, so a pass says less than that. */
export const PASS_FLIGHTS = 60;

export type Grade = 'pass' | 'warn' | 'fail';
export type VerdictId = 'not-ready' | 'limits' | 'passed' | 'unproven';

export interface ConditionResult {
  id: string;
  label: string;
  group: ConditionGroup;
  what: string;
  flights: number;
  crashed: number;
  /** Flights that did not crash but did not end back at take-off. */
  lost: number;
  /** Flights a door shut in with no way home. Nobody could have come back, so they count against nothing. */
  shutIn: number;
  touched: number;
  seen: number;
  grade: Grade;
  /** Crashes whose calm twin (same building, same seed) did not crash: this condition's own doing. */
  onlyHere: number;
  /** What to tell an operator when it did not pass. */
  limit?: string;
}

export interface CauseCount {
  cause: CauseId | Exclude<MissId, 'shut-in'>;
  /** Whether these flights crashed or did not come back. */
  outcome: 'crashed' | 'lost';
  title: string;
  fix: string;
  flights: number;
  conditions: string[];
  /** What it hit in these crashes, most common first. */
  hits: { hit: HitKind; n: number }[];
}

export interface LabVerdict {
  verdict: VerdictId;
  title: string;
  /** One or two sentences: the reason for the verdict. */
  summary: string;
  flights: number;
  crashed: number;
  lost: number;
  shutIn: number;
  crashRate: number;
  /** 95% interval of the crash rate if every flight were independent. Flights that share a building are not, so the true range is wider. With no crash, the upper end is the one-sided bound. */
  crashInterval: [number, number];
  seen: number;
  conditions: ConditionResult[];
  causes: CauseCount[];
  /** What an operator would have to respect, in order of the test. */
  limits: string[];
}

export const VERDICT_TITLES: Readonly<Record<VerdictId, string>> = {
  'not-ready': 'Not ready',
  limits: 'Ready with limits, in simulation',
  passed: 'Passed, in simulation',
  unproven: 'No failure found, too few flights to pass',
};

/** What every report says about itself. */
export const DISCLAIMER = 'Every flight here is simulated. This verdict is about this test only: it is not a safety certificate and says nothing certain about a real flight.';

/** 95% Wilson interval of k of n; with k = 0 the upper end is the exact one-sided 95% bound, 1 - 0.05^(1/n). */
export function crashInterval(k: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  if (k === 0) return [0, 1 - pow(0.05, 1 / n)];
  const z = 1.959964;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

const isShutIn = (f: LabFlight): boolean => f.missed?.why === 'shut-in';
const isLost = (f: LabFlight): boolean => !f.crashed && !f.returned && !isShutIn(f);

function gradeOf(n: number, crashed: number, lost: number): Grade {
  if (crashed / n > CRASH_SHARE + 1e-9 || lost / n > LOST_SHARE + 1e-9) return 'fail';
  return crashed + lost > 0 ? 'warn' : 'pass';
}

const times = (k: number, n: number): string => `${k} of ${n}`;
const list = (xs: readonly string[]): string => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const lower = (s: string): string => s[0]!.toLowerCase() + s.slice(1);

/** The cause a flight that went wrong is put down to, or null when it went well or nobody could have done better. */
export function causeOf(f: LabFlight): CauseCount['cause'] | null {
  if (f.crash) return f.crash.cause;
  return f.missed && f.missed.why !== 'shut-in' ? f.missed.why : null;
}

/** The cause behind the most flights. `causes` lists crashes first, so its first entry need not be the commonest. */
export function topCause(v: Pick<LabVerdict, 'causes'>): CauseCount | undefined {
  return v.causes.reduce<CauseCount | undefined>((best, c) => (best && best.flights >= c.flights ? best : c), undefined);
}

/** Judge a pilot's flights. Conditions with no flights are left out. */
export function judge(flights: readonly LabFlight[], conditions: readonly Condition[] = CONDITIONS): LabVerdict {
  const calm = new Map(flights.filter((f) => f.condition === 'calm').map((f) => [f.seed, f]));
  const rows: ConditionResult[] = [];
  for (const c of conditions) {
    const own = flights.filter((f) => f.condition === c.id);
    if (!own.length) continue;
    const crashed = own.filter((f) => f.crashed).length;
    const lost = own.filter(isLost).length;
    const grade = gradeOf(own.length, crashed, lost);
    rows.push({
      id: c.id, label: c.label, group: c.group, what: c.what, flights: own.length, crashed, lost, shutIn: own.filter(isShutIn).length,
      touched: own.filter((f) => f.touched && !f.crashed).length,
      seen: own.reduce((a, f) => a + f.seen, 0) / own.length, grade,
      onlyHere: c.id === 'calm' ? 0 : own.filter((f) => f.crashed && calm.get(f.seed)?.crashed === false).length,
      ...(grade === 'pass' ? {} : { limit: c.limit }),
    });
  }

  const byCause = new Map<CauseCount['cause'], LabFlight[]>();
  for (const f of flights) {
    const cause = causeOf(f);
    if (cause) byCause.set(cause, [...(byCause.get(cause) ?? []), f]);
  }
  const causes: CauseCount[] = [...byCause].map(([cause, own]) => {
    const hits = new Map<HitKind, number>();
    for (const f of own) if (f.crash) hits.set(f.crash.hit, (hits.get(f.crash.hit) ?? 0) + 1);
    return {
      cause, outcome: own[0]!.crashed ? 'crashed' as const : 'lost' as const, ...(cause in CAUSES ? CAUSES[cause as CauseId] : MISSES[cause as keyof typeof MISSES]), flights: own.length,
      conditions: conditions.filter((c) => own.some((f) => f.condition === c.id)).map((c) => c.id),
      hits: [...hits].map(([hit, n]) => ({ hit, n })).sort((a, b) => b.n - a.n || a.hit.localeCompare(b.hit)),
    };
  }).sort((a, b) => Number(b.outcome === 'crashed') - Number(a.outcome === 'crashed') || b.flights - a.flights || a.cause.localeCompare(b.cause));

  const n = flights.length;
  const crashed = flights.filter((f) => f.crashed).length;
  const lost = flights.filter(isLost).length;
  const shut = flights.filter(isShutIn).length;
  const calmRow = rows.find((r) => r.id === 'calm');
  const everyday = rows.filter((r) => r.group === 'everyday');
  const badDays = everyday.filter((r) => r.grade === 'fail');
  const weak = rows.filter((r) => r.grade !== 'pass');
  const lazy = !!calmRow && calmRow.seen < MIN_SEEN;

  let verdict: VerdictId;
  let summary: string;
  if (n === 0) {
    verdict = 'unproven';
    summary = 'Nothing has flown yet.';
  } else if ((calmRow && (calmRow.crashed > 0 || calmRow.grade === 'fail')) || badDays.length || lazy) {
    verdict = 'not-ready';
    if (calmRow && calmRow.crashed > 0) summary = `It crashed in ${times(calmRow.crashed, calmRow.flights)} flights with nothing wrong: lights on, still air, healthy sensors.`;
    else if (calmRow && calmRow.grade === 'fail') summary = `It did not come back from ${times(calmRow.lost, calmRow.flights)} calm flights.`;
    else if (badDays.length) summary = `It is fine in calm conditions, but not in ones that come up on ordinary flights: ${list(badDays.map((r) => lower(r.label)))}.`;
    else summary = `It flew without trouble but saw only ${Math.round(100 * calmRow!.seen)}% of the building on calm flights. A search has to see at least half.`;
  } else if (weak.length) {
    verdict = 'limits';
    summary = `It holds up on ordinary flights. It had trouble with ${list(weak.map((r) => lower(r.label)))}.`;
  } else if (n < PASS_FLIGHTS || rows.length < conditions.length) {
    verdict = 'unproven';
    summary = rows.length < conditions.length ? `Nothing went wrong in ${n} flights, but only ${rows.length} of the ${conditions.length} conditions were flown.` : `Nothing went wrong in ${n} flights. A pass needs at least ${PASS_FLIGHTS}.`;
  } else {
    verdict = 'passed';
    summary = `It came back from ${shut ? 'every flight it could' : `all ${n} flights`} without a crash, in all ${rows.length} conditions.`;
  }

  return {
    verdict, title: VERDICT_TITLES[verdict], summary, flights: n, crashed, lost, shutIn: shut,
    crashRate: n ? crashed / n : 0, crashInterval: crashInterval(crashed, n),
    seen: n ? flights.reduce((a, f) => a + f.seen, 0) / n : 0,
    conditions: rows, causes, limits: weak.map((r) => r.limit!),
  };
}

/** Exit code of a command that ran the test: 0 unless the pilot is not ready. */
export function verdictExitCode(v: VerdictId): 0 | 1 {
  return v === 'not-ready' ? 1 : 0;
}
