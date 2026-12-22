/**
 * Checks for floor-plan files (public/plans/*.json, and any plan set a person points the tools at). A plan is
 * outside input: the converter allocates a grid from its extent and walks every ring, so a record with a
 * missing array, a NaN, an odd-length ring or a plan the size of a city is refused here with a reason instead
 * of failing (or eating memory) inside the converter. Every shipped plan passes unchanged.
 */

import type { PlanRecord } from './types';

/** Widest plan, in metres (the shipped plans are under 30 m). The sim grid grows with the square of it. */
export const MAX_PLAN_EXTENT_M = 200;
/** Most vertices in one ring (the shipped plans use at most 68). */
const MAX_RING_POINTS = 2000;
/** Most rings of one kind (walls, doors, windows, stairs, areas) on a storey. */
const MAX_RINGS = 2000;
/** Most storeys in one home. */
export const MAX_STOREYS = 10;

type Issues = string[];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** One flat ring [x0, y0, x1, y1, ...]: at least a triangle, finite, inside the extent box. */
function checkRing(ring: unknown, where: string, issues: Issues, box: { x0: number; y0: number; x1: number; y1: number }): void {
  if (!Array.isArray(ring) || ring.length < 6 || ring.length % 2 !== 0 || ring.length > 2 * MAX_RING_POINTS) {
    issues.push(`${where} is not a ring of 3 to ${MAX_RING_POINTS} points`);
    return;
  }
  for (let i = 0; i < ring.length; i++) {
    const v: unknown = ring[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      issues.push(`${where} has a value that is not a finite number`);
      return;
    }
    if (i % 2 === 0) {
      box.x0 = Math.min(box.x0, v);
      box.x1 = Math.max(box.x1, v);
    } else {
      box.y0 = Math.min(box.y0, v);
      box.y1 = Math.max(box.y1, v);
    }
  }
}

function checkRings(value: unknown, where: string, issues: Issues, box: { x0: number; y0: number; x1: number; y1: number }, optional = false): void {
  if (value === undefined && optional) return;
  if (!Array.isArray(value) || value.length > MAX_RINGS) {
    issues.push(`${where} is not a list of at most ${MAX_RINGS} rings`);
    return;
  }
  value.forEach((ring, i) => checkRing(ring, `${where}[${i}]`, issues, box));
}

/** One storey's geometry (a plan record, or one storey of a home). */
function checkStorey(s: Record<string, unknown>, where: string, issues: Issues, box: { x0: number; y0: number; x1: number; y1: number }): void {
  if (!Array.isArray(s.areas) || s.areas.length === 0 || s.areas.length > MAX_RINGS) {
    issues.push(`${where}areas is not a list of 1 to ${MAX_RINGS} rooms`);
  } else {
    s.areas.forEach((a: unknown, i) => {
      if (!isRecord(a) || typeof a.type !== 'string' || a.type.length > 64) issues.push(`${where}areas[${i}] needs a type`);
      else checkRing(a.poly, `${where}areas[${i}].poly`, issues, box);
    });
  }
  checkRings(s.walls, `${where}walls`, issues, box);
  checkRings(s.doors, `${where}doors`, issues, box);
  checkRings(s.windows, `${where}windows`, issues, box);
  checkRings(s.stairs, `${where}stairs`, issues, box, true);
}

function checkHeader(r: Record<string, unknown>, issues: Issues): void {
  if (typeof r.id !== 'string' || r.id.length === 0 || r.id.length > 128) issues.push('id is not a string of 1 to 128 characters');
  if (r.split !== 'dev' && r.split !== 'eval') issues.push('split is not "dev" or "eval"');
  if (typeof r.rotation !== 'number' || !Number.isFinite(r.rotation)) issues.push('rotation is not a finite number');
  if (!isRecord(r.source)) issues.push('source is missing');
}

function checkExtent(box: { x0: number; y0: number; x1: number; y1: number }, issues: Issues): void {
  if (!(box.x1 - box.x0 <= MAX_PLAN_EXTENT_M && box.y1 - box.y0 <= MAX_PLAN_EXTENT_M)) issues.push(`plan is wider than ${MAX_PLAN_EXTENT_M} m`);
  else if (Math.max(Math.abs(box.x0), Math.abs(box.x1), Math.abs(box.y0), Math.abs(box.y1)) > 10 * MAX_PLAN_EXTENT_M) issues.push('plan lies far from its origin');
}

const emptyBox = () => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });

/** What is wrong with a single-storey plan record, or an empty list. */
export function planRecordIssues(raw: unknown): string[] {
  if (!isRecord(raw)) return ['plan is not an object'];
  const issues: Issues = [];
  const box = emptyBox();
  checkHeader(raw, issues);
  checkStorey(raw, '', issues, box);
  if (raw.fit !== undefined && raw.fit !== 'widths') issues.push('fit is not "widths"');
  if (issues.length === 0) checkExtent(box, issues);
  return issues;
}

/** A plan the importer wrote before it kept widths true (PlanRecord.fit), brought up to date; any other plan unchanged. */
export function withTrueWidths(plan: PlanRecord): PlanRecord {
  return plan.fit === undefined && String(plan.source.dataset).startsWith('imported ') ? { ...plan, fit: 'widths' } : plan;
}

/** What is wrong with a multi-storey home record, or an empty list. */
export function homeRecordIssues(raw: unknown): string[] {
  if (!isRecord(raw)) return ['home is not an object'];
  const issues: Issues = [];
  const box = emptyBox();
  checkHeader(raw, issues);
  if (!Array.isArray(raw.storeys) || raw.storeys.length === 0 || raw.storeys.length > MAX_STOREYS) {
    issues.push(`storeys is not a list of 1 to ${MAX_STOREYS} storeys`);
  } else {
    raw.storeys.forEach((s: unknown, i) => {
      if (!isRecord(s)) issues.push(`storeys[${i}] is not an object`);
      else checkStorey(s, `storeys[${i}].`, issues, box);
    });
  }
  if (issues.length === 0) checkExtent(box, issues);
  return issues;
}

/** Throws one readable error naming the first bad record, or returns the list unchanged. */
export function assertRecords<T>(list: unknown[], what: 'plan' | 'home'): T[] {
  const check = what === 'plan' ? planRecordIssues : homeRecordIssues;
  for (let i = 0; i < list.length; i++) {
    const issues = check(list[i]);
    if (issues.length) throw new Error(`not a valid ${what} set: ${what} ${i}: ${issues.slice(0, 3).join('; ')}`);
  }
  return list as T[];
}
