/**
 * FrontierBench: a frozen set of indoor exploration tasks with fixed seeds,
 * so anyone can score a pilot the same way the report scores ours.
 *
 * Each task is a building stage, an airframe, lighting and a speed cap. Each
 * has a dev split (tune on it freely) and a test split (score on it once).
 * The test seeds are public, as everything in a static repository is, so
 * the leaderboard runs on trust plus re-scoring: CI scores every entry's
 * pilot again from its code.
 *
 * The seed blocks 81001+ (dev) and 82001+ (test) are used nowhere else.
 */
import type { PlanRecord, PlanSet } from '../plans';
import type { LightingPreset } from '../sim/lighting';
import type { DroneConfig } from '../drone';
import type { DriftProfile, SensorFaults } from './drift';
import type { DynamicParams } from './dynamic';

/**
 * v2 added the real-apartments task. v3 flies under the crash rule (a contact faster than
 * CRASH_SPEED ends the flight) and prices energy on the current airframe; v2 counted contacts
 * without ending the flight. Scores from different versions are not comparable.
 */
export const BENCH_VERSION = 3;

export interface BenchTask {
  id: string;
  label: string;
  stage: number;
  dynamics: 'kinematic' | 'quad';
  lighting: LightingPreset;
  /** Speed a full action asks for, m/s. */
  speedH: number;
  /** Domain randomization scale for the quadrotor (mass, thrust, drag, lag, noise, latency). */
  dr: number;
  /**
   * Fly real apartment plans (src/plans, Swiss Dwellings, CC BY 4.0) instead of generated
   * buildings: the dev split flies the set's 20 dev plans, the test split its 60 eval plans.
   */
  plans?: boolean;
  /** FrontierBench Hard (bench/hard.ts): fly the 40 x 40 m tiled building (team/largeBuilding.ts) instead. */
  large?: boolean;
  /** Step budget override (20 steps per second); default the stage's own. */
  maxSteps?: number;
  /** Also score a forward 90° camera footprint (FrontierBench Hard's headline). */
  camera?: boolean;
  /** Return task: the camera footprint counts only if the drone ends back within HOME_RADIUS of take-off. */
  home?: boolean;
  /** Steady wind, m/s, in a direction drawn from the seed. */
  wind?: number;
  /** Drift task: the pilot flies on its own pose estimate, with maps painted from it (bench/drift.ts). */
  drift?: boolean;
  /** Drift task: the sensor suite and estimator settings, when not round 3's defaults. */
  driftProfile?: DriftProfile;
  /** Degraded-sensor task: faults on the drift task's sensors (bench/drift.ts SensorFaults). Needs `drift`. */
  faults?: SensorFaults;
  /** Overwatch task: a lost person walks a loop through several rooms; scored on keeping them in view (bench/overwatch.ts). */
  person?: boolean;
  /** Integrity task: also score the pilot's protection level against its true pose error (bench/integrity.ts). Needs `drift`. */
  integrity?: boolean;
  /**
   * Multi-floor task: every explorer pilot climbs with STAIR_CLIMB and flies the shared shaft search between
   * floors (bench/baselines.ts, docs/MULTI_FLOOR.md), so the task compares exploration, not stair finding.
   */
  stairs?: boolean;
  /** Dynamic-hazards task: people walking through the building and doors that shut mid-flight (bench/dynamic.ts). */
  dynamic?: DynamicParams;
}

export const BENCH_TASKS: readonly BenchTask[] = [
  { id: 'room', label: 'One room', stage: 0, dynamics: 'kinematic', lighting: 'day', speedH: 2, dr: 0 },
  { id: 'hard', label: 'Rooms, hallways, loops', stage: 3, dynamics: 'kinematic', lighting: 'day', speedH: 2, dr: 0 },
  { id: 'dark', label: 'Rooms, hallways, loops, lights off', stage: 3, dynamics: 'kinematic', lighting: 'night-dark', speedH: 2, dr: 0 },
  { id: 'fast', label: 'Rooms, hallways, loops at 4 m/s', stage: 3, dynamics: 'kinematic', lighting: 'day', speedH: 4, dr: 0 },
  { id: 'floors', label: 'Several floors joined by shafts', stage: 4, dynamics: 'kinematic', lighting: 'day', speedH: 2, dr: 0 },
  { id: 'quad', label: 'Quadrotor with randomized dynamics and noise', stage: 3, dynamics: 'quad', lighting: 'day', speedH: 2, dr: 1 },
  { id: 'apartments', label: 'Real apartment plans', stage: 3, dynamics: 'kinematic', lighting: 'day', speedH: 2, dr: 0, plans: true },
];

export type BenchSplit = 'dev' | 'test';
export const BENCH_SEEDS: Record<BenchSplit, { base: number; count: number }> = {
  dev: { base: 81001, count: 20 },
  test: { base: 82001, count: 30 },
};

/** Seeds of a split; each task offsets the block so no two tasks share a building seed. */
export function benchSeeds(split: BenchSplit, taskIndex: number): number[] {
  const { base, count } = BENCH_SEEDS[split];
  return Array.from({ length: count }, (_, i) => base + taskIndex * 100 + i);
}

/** Env seeds for the real-plan task: the plans' own blocks (72001-75999) are the plans study's. */
export const BENCH_PLAN_SEEDS: Record<BenchSplit, number> = { dev: 84001, test: 84101 };

/** One flight of a task: a seed, and on the real-plan task the plan it flies. */
export interface BenchRun {
  seed: number;
  plan?: { set: PlanSet; record: PlanRecord };
  /**
   * Fly this drone (drones/*.json, src/drone) instead of the default airframe. A flight on any drone but
   * the default is not a leaderboard score: the episode records the drone's id.
   */
  drone?: DroneConfig;
}

/** The flights of a task on a split. A real-plan task needs the plan set. */
export function benchRuns(split: BenchSplit, taskIndex: number, plans?: PlanSet): BenchRun[] {
  const task = BENCH_TASKS[taskIndex]!;
  if (!task.plans) return benchSeeds(split, taskIndex).map((seed) => ({ seed }));
  if (!plans) throw new Error(`task ${task.id} needs the plan set`);
  const want = split === 'dev' ? 'dev' : 'eval';
  return plans.plans.filter((p) => p.split === want).map((record, i) => ({ seed: BENCH_PLAN_SEEDS[split] + i, plan: { set: plans, record } }));
}

/** A flight counts as safe when it touched nothing. */
export const SAFE_COLLISIONS = 0;
