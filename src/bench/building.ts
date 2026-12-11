/**
 * Score a pilot in a building a person brought (src/plans/import): the real-apartments task's protocol (stage-3
 * limits, the crash rule, camera footprint and coverage) on their plan, one flight per seed. Used by
 * `frontier-fly fly` and by the Python package; the scoreboard never flies these.
 */
import type { LightingPreset } from '../sim/lighting';
import type { PlanRecord } from '../plans/types';
import type { BenchRun, BenchTask } from './tasks';

export interface BuildingTaskOptions {
  lighting?: LightingPreset;
  /** `quad` flies the quadrotor model with randomized dynamics and noise, as FrontierBench's quad task. */
  dynamics?: 'kinematic' | 'quad';
}

/** A FrontierBench task that flies one imported plan. */
export function buildingTask(opts: BuildingTaskOptions = {}): BenchTask {
  const quad = opts.dynamics === 'quad';
  return { id: 'building', label: 'Your building', stage: 3, dynamics: quad ? 'quad' : 'kinematic', lighting: opts.lighting ?? 'day', speedH: 2, dr: quad ? 1 : 0, plans: true };
}

/** `flights` flights of the plan, on seeds `seed`, `seed + 1`, ... (the seed draws lighting, noise and dynamics). */
export function buildingRuns(plan: PlanRecord, flights: number, seed = 1): BenchRun[] {
  const set = { dataset: { name: 'imported', version: '', license: '', url: '', doi: '', attribution: '', changes: '' }, plans: [plan] };
  return Array.from({ length: Math.max(0, flights) }, (_, i) => ({ seed: (seed + i) >>> 0, plan: { set, record: plan } }));
}
