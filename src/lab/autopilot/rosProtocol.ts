/**
 * How a ROS 2 node flies a crash test: what it is sent each step, and how its answer comes back.
 *
 * The node is the pilot. Each step it gets what a built-in pilot gets, as ROS messages: its lidar
 * (/scan), its own position estimate (/odom and TF odom -> base_link), the clock (/clock), and a short
 * notice when a flight starts and ends (/frontier_fly/flight). It answers with /cmd_vel. The position is
 * the estimate the flight's sensors give, so on the drift condition it drifts, and nothing published
 * here holds the floor plan or says which condition is being flown. A node that needs a map can ask for
 * one (`map: 'built'`): it is drawn from the same scans and position (sensedMap.ts), and the report says so.
 *
 * The engine's step is synchronous and a socket is not, so the socket lives in a worker thread
 * (rosPilot.worker.ts) and the two meet in shared memory. This file is the part both sides share, with
 * no Node or socket code in it.
 */
import type { BenchContext } from '../../bench/pilot';
import type { SensorFrame } from '../../sim/sensorPlanner';
import { LIDAR_H, LIDAR_MAX, MAX_SPEED_V, MAX_YAW_RATE, POLICY_DT } from '../../shared/constants';
import { laserScan, occupancyGrid, odometry, quatOf, ROS_TYPES, rosTime, tfMessage, transform, type BridgePose } from '../../ros/messages';
import type { SensedGrid } from './sensedMap';

export const LAB_TOPICS = {
  clock: '/clock',
  odom: '/odom',
  tf: '/tf',
  tfStatic: '/tf_static',
  scan: '/scan',
  map: '/map',
  flight: '/frontier_fly/flight',
  cmdVel: '/cmd_vel',
} as const;

export const LAB_TOPIC_TYPES: Readonly<Record<keyof typeof LAB_TOPICS, string>> = {
  clock: ROS_TYPES.clock,
  odom: ROS_TYPES.odometry,
  tf: ROS_TYPES.tf,
  tfStatic: ROS_TYPES.tf,
  scan: ROS_TYPES.laserScan,
  map: ROS_TYPES.occupancyGrid,
  flight: ROS_TYPES.string,
  cmdVel: ROS_TYPES.twist,
};

/** Int32 control words shared by the engine's thread and the socket's. */
export const RCTL = { REQ: 0, ACK: 1, PHASE: 2, LENGTH: 4 } as const;
export const RPHASE = { CONNECTING: 0, READY: 1, FAILED: 2, CLOSED: 3 } as const;
/** Float64 slots of the answer. */
export const RANS = { VX: 0, VY: 1, VZ: 2, YAW: 3, AGE: 4, COMMANDS: 5, SILENT: 6, LENGTH: 8 } as const;

/** One message for the socket's thread: messages to publish, then how long to wait for the node. */
export interface RosStep {
  kind: 'start' | 'step' | 'end';
  /** ROS time of these messages, s. */
  t: number;
  publish: { topic: string; msg: unknown }[];
}

export interface RosPilotSettings {
  /** Prefix for every topic but /clock, /tf and /tf_static. */
  namespace: string;
  /** Simulated seconds per wall second; 0: as fast as the node answers. */
  rate: number;
  /**
   * Wait for the node's answer to every scan before moving on, so a slow computer does not change the
   * flight. For nodes that publish one /cmd_vel per /scan. Otherwise the latest command is used.
   */
  lockstep: boolean;
  /** A command older than this many simulated seconds stops steering and the drone hovers. */
  commandTimeoutS: number;
  /** How long to wait for the node's first command of a flight, wall seconds. */
  startTimeoutS: number;
  /** `built`: also publish /map, drawn from the scans so far, once a second. `none`: no map, as every other pilot. */
  map: 'none' | 'built';
  /** Beams in /scan. Above the lidar's own LIDAR_H, each repeats the nearest real ray (spreadScan). */
  scanBeams: number;
}

/** Most beams a /scan may be spread over. */
export const MAX_SCAN_BEAMS = 1440;

/**
 * The lidar's rays spread over `beams` even angles, for nodes written for a 360-beam scanner: each beam repeats
 * the nearest real ray. It adds no sensing: what falls between two real rays stays unseen, and a dead ray leaves
 * a dead sector.
 */
export function spreadScan(rays: ArrayLike<number>, beams: number): ArrayLike<number> {
  if (beams === rays.length) return rays;
  return Float64Array.from({ length: beams }, (_, i) => rays[Math.round((i * rays.length) / beams) % rays.length]!);
}

/** Steps between two maps: one simulated second. */
export const MAP_EVERY = Math.round(1 / POLICY_DT);

export const ROS_DEFAULTS: RosPilotSettings = { namespace: '', rate: 1, lockstep: false, commandTimeoutS: 0.5, startTimeoutS: 60, map: 'none', scanBeams: LIDAR_H };

export class RosNamespaceError extends Error {}

/** Topic names under a namespace. */
export function labTopics(namespace: string): Record<keyof typeof LAB_TOPICS, string> {
  let end = namespace.length;
  while (end > 0 && namespace[end - 1] === '/') end--;
  const ns = namespace.slice(0, end);
  if (ns && !/^(\/[A-Za-z][A-Za-z0-9_]*)+$/u.test(ns)) throw new RosNamespaceError(`${JSON.stringify(namespace)} is not a ROS namespace (one looks like /drone1)`);
  const shared = new Set(['clock', 'tf', 'tfStatic']);
  return Object.fromEntries(Object.entries(LAB_TOPICS).map(([k, v]) => [k, shared.has(k) ? v : `${ns}${v}`])) as Record<keyof typeof LAB_TOPICS, string>;
}

/** The speeds a full action asks for, from the flight's context. */
export function limitsOf(ctx: BenchContext): { speedH: number; speedV: number; yawRate: number } {
  return { speedH: ctx.speedH, speedV: ctx.drone?.speedV ?? MAX_SPEED_V, yawRate: ctx.drone?.yawRate ?? MAX_YAW_RATE };
}

/** What /frontier_fly/flight carries, as JSON. A node resets its map when `flight` changes. */
export interface FlightNotice {
  flight: number;
  state: 'start' | 'end';
  /** Longest the flight can last, s. */
  durationS: number;
  /** Fastest the drone can be asked to go: m/s, m/s and rad/s. */
  maxSpeedH: number;
  maxSpeedV: number;
  maxYawRate: number;
  /** Radius of the drone, m, and range of its lidar, m. */
  radiusM: number;
  lidarRangeM: number;
}

export function flightNotice(ctx: BenchContext, flight: number, state: 'start' | 'end', radiusM: number): FlightNotice {
  const l = limitsOf(ctx);
  return {
    flight,
    state,
    durationS: +(ctx.maxSteps * POLICY_DT).toFixed(2),
    maxSpeedH: l.speedH,
    maxSpeedV: l.speedV,
    maxYawRate: l.yawRate,
    radiusM: ctx.drone?.radiusM ?? radiusM,
    lidarRangeM: ctx.drone?.lidarRangeM ?? LIDAR_MAX,
  };
}

/** The messages of one step, built from the pilot's own frame and nothing else. */
export function stepMessages(topics: Record<keyof typeof LAB_TOPICS, string>, t: number, f: SensorFrame, last: { z: number; yaw: number } | null, rangeMax: number, map?: SensedGrid, beams = LIDAR_H): RosStep['publish'] {
  const wrap = (a: number) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
  const pose: BridgePose = {
    pos: f.pos,
    vel: [f.vel?.[0] ?? 0, f.vel?.[1] ?? 0, last ? (f.pos[2] - last.z) / POLICY_DT : 0],
    yaw: f.yaw,
    roll: 0,
    pitch: 0,
    yawRate: last ? wrap(f.yaw - last.yaw) / POLICY_DT : 0,
  };
  const scan = laserScan(t, 'laser', spreadScan(f.lidar, beams), { startAngle: 0, angleStep: (2 * Math.PI) / beams, rangeMax, scanTime: POLICY_DT });
  return [
    { topic: topics.clock, msg: { clock: rosTime(t) } },
    { topic: topics.tf, msg: tfMessage([transform(t, 'odom', 'base_link', pose.pos, quatOf(pose))]) },
    { topic: topics.odom, msg: odometry(t, pose, { odom: 'odom', base: 'base_link' }) },
    ...(map ? [{ topic: topics.map, msg: occupancyGrid(t, 'map', map) }] : []),
    // The scan goes last: a node that answers each scan then has the pose and map that belong to it.
    { topic: topics.scan, msg: scan },
  ];
}

/**
 * The fixed transforms: the lidar sits at the drone's centre, and the map, when there is one, is drawn in the
 * odometry's own frame. Nothing corrects the drift between them, because nothing here knows it.
 */
export function staticMessages(topics: Record<keyof typeof LAB_TOPICS, string>, t: number, map = false): RosStep['publish'] {
  const same = { x: 0, y: 0, z: 0, w: 1 };
  return [{ topic: topics.tfStatic, msg: tfMessage([transform(t, 'base_link', 'laser', [0, 0, 0], same), ...(map ? [transform(t, 'map', 'odom', [0, 0, 0], same)] : [])]) }];
}
