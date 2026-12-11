/**
 * What a FrontierBench pilot sees and returns. A pilot gets the observation
 * vector (OBS_LAYOUT.md) and the sensor frame: its own pose, lidar, the voxels
 * it has seen and flown, and its measured velocity. It never sees the floor
 * plan. It returns the env's action: forward, left, up and yaw rate, each in
 * [-1, 1], scaled by the task's speed cap.
 */
import type { SensorFrame } from '../sim/sensorPlanner';

export interface BenchContext {
  /** Speed a full horizontal action asks for this episode, m/s. */
  speedH: number;
  /** Policy steps in this episode (20 per second). */
  maxSteps: number;
  dynamics: 'kinematic' | 'quad';
  /**
   * A return task (FrontierBench Hard, bench/hard.ts): the flight counts only if the drone is back
   * within HOME_RADIUS of where it took off when time runs out.
   */
  home?: boolean;
  /**
   * An overwatch task (bench/overwatch.ts): the frame carries the camera's sighting of a lost person
   * (SensorFrame.person), and the score is the time they are in view from a standoff.
   */
  person?: boolean;
  /**
   * A multi-floor task on which every explorer pilot shares the stair supervisor (BenchTask.stairs): the
   * faster climb and the shaft search between floors (bench/baselines.ts).
   */
  stairs?: boolean;
  /**
   * A dynamic-hazards task (bench/dynamic.ts): people walk through the building and doors may shut. The pilot is
   * told only that things move, not what or where.
   */
  dynamic?: boolean;
  /**
   * The drone flown, when it is not the default airframe (a drone file, src/drone): its collision radius
   * and lidar range, m, and what a full vertical (m/s) and yaw (rad/s) action asks for. `speedH` is
   * already the drone's. Left out on the default airframe (0.15 m, 8 m, 1 m/s, pi/2 rad/s).
   */
  drone?: { id: string; radiusM: number; lidarRangeM: number; speedV: number; yawRate: number };
}

export interface BenchPilot {
  /** A short name for tables. */
  readonly name: string;
  reset(ctx: BenchContext): void;
  act(obs: Float32Array, frame: SensorFrame): Float32Array;
  /**
   * Integrity tasks (bench/integrity.ts): after each act, the horizontal radius, metres, the pilot
   * claims holds its true position; Infinity when it does not trust its pose. A pilot without it
   * claims 0 on every step (it flies as if its pose were exact).
   */
  protectionLevel?(): number;
}

/** A pilot module default-exports one of these. */
export type BenchPilotFactory = () => BenchPilot | Promise<BenchPilot>;
