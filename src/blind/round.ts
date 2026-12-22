/**
 * A round of the blind test: every entry flown through the same crash test in buildings that did not exist until
 * the entries were fixed. This file is the published record and how it is checked and ordered; scripts/blind flies
 * it, results.html shows it and docs/BLIND_TEST.md explains it. A record never decides anything itself: each row is
 * worked out from the entry's crash-test report, and `roundIssues` says where the two differ.
 */
import { CONDITIONS, crashTestId } from '../lab/conditions';
import type { LabReport } from '../lab/report';
import type { Grade, VerdictId } from '../lab/verdict';
import { SEED_KEY } from '../shared/constants';

export const ROUND_FORMAT = 'frontier-fly/blind-round';
/** Buildings per round; each is flown under every condition. */
export const ROUND_BUILDINGS = 30;
/** Seeds count from 1: the key, not the seed, is what makes a round's buildings. */
export const ROUND_SEED = 1;
/** The team name kept for this project's own pilots. */
export const OUR_TEAM = 'frontier-fly';
/** An entry's folder name, which is also its id. */
export const ENTRY_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A flight whose pilot stopped answering. The drone hovered from there on, and the flight counts as it ended. */
export interface PilotFailure {
  condition: string;
  seed: number;
  why: string;
}

export interface BlindEntry {
  id: string;
  name: string;
  team: string;
  /** What it is, one or two sentences. */
  about: string;
  link?: string;
  /** `builtin:<id>` for a pilot that ships with frontier-fly, else the file in the entry's folder. */
  pilot: string;
  /** SHA-256 over the entry's folder. */
  sha256: string;
}

export interface BlindRow extends BlindEntry {
  verdict: VerdictId;
  flights: number;
  crashed: number;
  lost: number;
  shutIn: number;
  crashInterval: [number, number];
  /** Share of the building the camera saw, mean over flights. */
  seen: number;
  conditions: { id: string; grade: Grade; crashed: number; lost: number }[];
  failures: PilotFailure[];
}

export interface BlindRound {
  format: typeof ROUND_FORMAT;
  schemaVersion: 1;
  round: number;
  test: string;
  frontierFly: string;
  /** When the key was drawn, ISO 8601 UTC. */
  drawn: string;
  /** The commit that fixed the entries and flew them. */
  commit: string;
  /** The public log of the run. */
  run?: string;
  key: string;
  drone: string;
  seconds: number;
  seeds: { base: number; count: number };
  entries: BlindRow[];
}

const RANK: Record<VerdictId, number> = { passed: 0, limits: 1, unproven: 2, 'not-ready': 3 };

/** Best first: the verdict, then fewer crashes, then more flights home, then more of the building seen. */
export function byResult(a: BlindRow, b: BlindRow): number {
  return RANK[a.verdict] - RANK[b.verdict] || a.crashed / a.flights - b.crashed / b.flights || a.lost / a.flights - b.lost / b.flights || b.seen - a.seen || a.id.localeCompare(b.id);
}

const places = (v: number): number => Math.round(v * 1e4) / 1e4;

export function rowOf(entry: BlindEntry, report: LabReport, failures: readonly PilotFailure[]): BlindRow {
  const v = report.verdict;
  return {
    ...entry, verdict: v.verdict, flights: v.flights, crashed: v.crashed, lost: v.lost, shutIn: v.shutIn,
    crashInterval: [places(v.crashInterval[0]), places(v.crashInterval[1])], seen: places(v.seen),
    conditions: v.conditions.map((c) => ({ id: c.id, grade: c.grade, crashed: c.crashed, lost: c.lost })), failures: [...failures],
  };
}

/** What is wrong with a round, given each entry's report (already read and judged by `readLabReport`); empty when it holds. */
export function roundIssues(r: BlindRound, reports: ReadonlyMap<string, LabReport>): string[] {
  const out: string[] = [];
  if (r.format !== ROUND_FORMAT || r.schemaVersion !== 1) return ['It is not a blind test round this version reads.'];
  if (!Number.isInteger(r.round) || r.round < 1) out.push('It has no round number.');
  if (!SEED_KEY.test(r.key)) out.push('Its key is not 64 hexadecimal digits.');
  if (r.test !== crashTestId()) out.push(`It is from test ${r.test}, not ${crashTestId()}.`);
  const want = r.seeds.count * CONDITIONS.length;
  const ids = new Set<string>();
  for (const row of r.entries) {
    const at = `Entry ${row.id}`;
    if (!ENTRY_ID.test(row.id)) out.push(`${at} has a name that is not allowed.`);
    if (ids.has(row.id)) out.push(`${at} is listed twice.`);
    ids.add(row.id);
    const report = reports.get(row.id);
    if (!report) {
      out.push(`${at} has no report.`);
      continue;
    }
    if (report.seeds.key !== r.key || report.seeds.base !== r.seeds.base || report.seeds.count !== r.seeds.count) out.push(`${at}'s report is from other buildings.`);
    if (report.drone.id !== r.drone || report.seconds !== r.seconds || report.building.kind !== 'generated') out.push(`${at}'s report is from another drone, time or building.`);
    if (report.subject.name !== row.name) out.push(`${at}'s report is about ${report.subject.name}.`);
    if (report.flights.length !== want) out.push(`${at} flew ${report.flights.length} of ${want} flights.`);
    if (JSON.stringify(rowOf(row, report, row.failures)) !== JSON.stringify(row)) out.push(`${at}'s row does not match its report.`);
  }
  const sorted = [...r.entries].sort(byResult).map((e) => e.id);
  if (sorted.join() !== r.entries.map((e) => e.id).join()) out.push('The entries are not in order.');
  return out;
}

/** Every published round, newest first (public/blind/rounds.json). */
export interface RoundList {
  format: 'frontier-fly/blind-rounds';
  rounds: { round: number; drawn: string; entries: number }[];
}
