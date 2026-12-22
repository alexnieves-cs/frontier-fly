/**
 * The building a visitor imported on build.html, kept in this browser so the 3D sim (sim.html?plan=mine)
 * can fly it. Nothing leaves the browser.
 */
import type { PlanRecord } from '../../plans/types';
import { planRecordIssues, withTrueWidths } from '../../plans/validate';

export const MY_BUILDING_KEY = 'frontier-fly:my-building';
/** The `?plan=` value that flies it. */
export const MY_BUILDING_PLAN = 'mine';

export function saveMyBuilding(plan: PlanRecord): boolean {
  try {
    localStorage.setItem(MY_BUILDING_KEY, JSON.stringify(plan));
    return true;
  } catch {
    return false;
  }
}

/** The stored plan, or null when there is none or it no longer passes the plan checks. */
export function loadMyBuilding(): PlanRecord | null {
  try {
    const raw = localStorage.getItem(MY_BUILDING_KEY);
    if (!raw) return null;
    const plan: unknown = JSON.parse(raw);
    return planRecordIssues(plan).length === 0 ? withTrueWidths(plan as PlanRecord) : null;
  } catch {
    return null;
  }
}
