/**
 * What a crash test flies, in order. Seed by seed across every condition, so a test that is stopped early has
 * flown whole columns: every condition on the same buildings.
 */
import { CELL } from '../shared/constants';
import type { BuildingSpec } from '../shared/types';
import { CONDITIONS, CRASH_TEST_SEED, flightSeconds, type Condition } from './conditions';

/** One flight to fly: a condition's id and a seed. */
export interface LabUnit {
  condition: string;
  seed: number;
  /** How far the condition is turned up, on its dial in breaking.ts; left out, it is the crash test's own strength. */
  level?: number;
}

/** The flights of a test: `count` seeds from `base`, each under every condition. */
export function labUnits(count: number, base: number = CRASH_TEST_SEED, conditions: readonly Condition[] = CONDITIONS): LabUnit[] {
  const units: LabUnit[] = [];
  for (let j = 0; j < count; j++) for (const c of conditions) units.push({ condition: c.id, seed: base + j });
  return units;
}

export const unitKey = (u: Pick<LabUnit, 'condition' | 'seed'>): string => `${u.condition}:${u.seed}`;

/** Seconds each flight gets in a brought building: 120 s up to 400 m2 of floor, more above (conditions.ts). */
export function buildingSeconds(spec: BuildingSpec): number {
  let cells = 0;
  for (const f of spec.floors) for (const c of f.cells) if (c !== CELL.WALL) cells++;
  return flightSeconds(cells * spec.cellSize * spec.cellSize);
}
