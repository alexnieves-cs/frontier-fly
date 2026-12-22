/**
 * The standard crash test: which flights every pilot, drone and building is put through.
 *
 * Ten conditions, flown on the same buildings with the same seeds. Condition by condition only one thing
 * changes from the calm flight (the last one, the bad day, changes four at once), so when a flight crashes in
 * the draught and the same flight in calm air does not, the draught is what broke it. That pairing is what lets
 * the report say why, not only how often.
 *
 * Every condition is an ordinary bench flight (bench/run.ts runBenchEpisode) with the drone's own dynamics,
 * the crash rule and a return home; nothing here changes a FrontierBench track or score. Severities and the
 * time budget were picked on calibration seeds 365001+ only (docs/CRASH_TEST.md).
 */
import type { DroneConfig } from '../drone';
import type { PlanRecord } from '../plans/types';
import type { BenchRun, BenchTask } from '../bench/tasks';

/** The test's name and version. Any change to a condition, a seed or a rule is a new version. */
export const CRASH_TEST = 'crash-test';
export const CRASH_TEST_VERSION = 1;
export const crashTestId = (): string => `${CRASH_TEST}@${CRASH_TEST_VERSION}`;

/**
 * `everyday` conditions come up on ordinary flights: failing one means not ready. `fault` conditions are things
 * breaking: failing one is a limit on where the drone may be used.
 */
export type ConditionGroup = 'everyday' | 'fault';

export interface Condition {
  id: string;
  /** Two or three words for tables. */
  label: string;
  group: ConditionGroup;
  /** What changes from the calm flight, one sentence. */
  what: string;
  /** What to tell an operator when the drone fails here: "Do not fly ...". */
  limit: string;
  /** The change: fields of the bench task, and of the drone file. */
  task?: Partial<Pick<BenchTask, 'lighting' | 'drift' | 'faults' | 'dynamic'>>;
  windMps?: number;
  /** Multiplies the first motor's thrust. */
  weakMotor?: number;
}

export const CONDITIONS: readonly Condition[] = [
  { id: 'calm', label: 'Calm', group: 'everyday', what: 'Lights on, still air, every sensor healthy, exact position.', limit: 'Do not fly: it fails on an ordinary day.' },
  { id: 'dark', label: 'Lights off', group: 'everyday', what: 'The lights are off, so the lidar drops more returns.', limit: 'Do not fly in the dark.', task: { lighting: 'night-dark' } },
  { id: 'draught', label: 'Draught', group: 'everyday', what: 'A steady 1.5 m/s draught, as from open windows.', limit: 'Do not fly with doors or windows open on a windy day.', windMps: 1.5 },
  { id: 'people', label: 'People walking', group: 'everyday', what: 'Three people walk through the rooms at 1.0 to 1.4 m/s.', limit: 'Do not fly while people are inside.', task: { dynamic: { walkers: 3, doors: 0 } } },
  { id: 'doors', label: 'Doors closing', group: 'everyday', what: 'Up to three doors swing shut mid-flight.', limit: 'Wedge the doors open before flying.', task: { dynamic: { walkers: 0, doors: 3 } } },
  { id: 'own-position', label: 'Own position', group: 'everyday', what: 'No outside positioning: it flies on its own estimate, which drifts.', limit: 'Do not fly without an outside positioning system.', task: { drift: true } },
  { id: 'lidar-fault', label: 'Lidar sector fails', group: 'fault', what: 'A 90 degree sector of the lidar goes blind 15 to 45 s into the flight.', limit: 'Land at once if part of the lidar stops returning.', task: { drift: true, faults: { lidarSector: Math.PI / 2, failAt: [15, 45] } } },
  { id: 'flow-fault', label: 'Flow sensor fails', group: 'fault', what: 'The optical-flow sensor dies 15 to 45 s into the flight, on its own position.', limit: 'Land at once if optical flow is lost.', task: { drift: true, faults: { flowDead: true, failAt: [15, 45] } } },
  { id: 'weak-motor', label: 'Weak motor', group: 'fault', what: 'One motor gives 75% of its thrust for the whole flight.', limit: 'Check motor thrust before each flight.', weakMotor: 0.75 },
  { id: 'bad-day', label: 'Bad day', group: 'fault', what: 'Lights off, a 1.5 m/s draught, three people walking and its own drifting position, all at once.', limit: 'Do not fly when several of these happen together.', task: { lighting: 'night-dark', drift: true, dynamic: { walkers: 3, doors: 0 } }, windMps: 1.5 },
];

export const conditionById = (id: string): Condition | undefined => CONDITIONS.find((c) => c.id === id);

/** First seed of the standard test: flight j of every condition flies seed 360001 + j. */
export const CRASH_TEST_SEED = 360001;

/** Buildings (or repeat flights of one building) per condition. */
export const DEPTHS = { quick: 3, standard: 10, thorough: 30 } as const;
export type Depth = keyof typeof DEPTHS;

/** Seconds a flight gets: 120 s for up to 400 m2 of floor, then in proportion, at most 300 s. */
export function flightSeconds(areaM2: number): number {
  return Math.round(Math.min(300, Math.max(120, (120 * areaM2) / 400)));
}

/** The bench task a condition flies. `seconds` is the flight's time budget. */
export function conditionTask(c: Condition, seconds = 120): BenchTask {
  return {
    id: c.id, label: c.label, stage: 3, dynamics: 'quad', lighting: 'day', speedH: 2, dr: 1,
    maxSteps: seconds * 20, camera: true, home: true, ...structuredClone(c.task ?? {}),
  };
}

/** The drone as a condition changes it. The drone's own standing faults and wind stay; the condition adds to them. */
export function conditionDrone(c: Condition, drone: DroneConfig): DroneConfig {
  const out = structuredClone(drone);
  if (c.windMps !== undefined) out.world = { ...out.world, windMps: Math.max(c.windMps, out.world?.windMps ?? 0) };
  if (c.task?.lighting) out.world = { ...out.world, lighting: c.task.lighting };
  if (c.weakMotor !== undefined) {
    const m = [...(out.faults?.motorThrust ?? [1, 1, 1, 1])] as [number, number, number, number];
    m[0] *= c.weakMotor;
    out.faults = { ...out.faults, motorThrust: m };
  }
  return out;
}

/** One flight of the test: a seed, the building when it is one a person brought, and the drone under the condition. */
export function conditionRun(c: Condition, drone: DroneConfig, seed: number, plan?: PlanRecord): BenchRun {
  const run: BenchRun = { seed, drone: conditionDrone(c, drone) };
  if (plan) run.plan = { set: { dataset: { name: 'brought', version: '', license: '', url: '', doi: '', attribution: '', changes: '' }, plans: [plan] }, record: plan };
  return run;
}
