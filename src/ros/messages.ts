// ROS 2 messages, as the JSON that rosbridge (https://github.com/RobotWebTools/rosbridge_suite) turns into the
// real message types. Field names and types follow the ROS 2 interface definitions (sensor_msgs, nav_msgs,
// geometry_msgs, tf2_msgs, rosgraph_msgs, std_msgs). Frames follow REP 103 and REP 105: x forward, y left,
// z up on the drone; `map` is the building's frame (x east, y north, z up, metres, the sim frame) and
// `odom` coincides with it, since the bridge reports the true pose.
//
// Everything here is plain data and runs anywhere (Node, a browser, a worker): no Buffer, no node:*.
import * as fdlibm from '../shared/fdlibm';
import { yawPitchRollQuat } from '../formats/mcap';

/** builtin_interfaces/msg/Time. */
export interface RosTime {
  sec: number;
  nanosec: number;
}

export interface RosHeader {
  stamp: RosTime;
  frame_id: string;
}

export interface RosVector3 {
  x: number;
  y: number;
  z: number;
}

export interface RosQuaternion {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** geometry_msgs/msg/Twist: what /cmd_vel carries. */
export interface RosTwist {
  linear: RosVector3;
  angular: RosVector3;
}

/** The ROS 2 type of every topic and service the bridge uses. */
export const ROS_TYPES = {
  clock: 'rosgraph_msgs/msg/Clock',
  odometry: 'nav_msgs/msg/Odometry',
  tf: 'tf2_msgs/msg/TFMessage',
  laserScan: 'sensor_msgs/msg/LaserScan',
  image: 'sensor_msgs/msg/Image',
  cameraInfo: 'sensor_msgs/msg/CameraInfo',
  occupancyGrid: 'nav_msgs/msg/OccupancyGrid',
  string: 'std_msgs/msg/String',
  twist: 'geometry_msgs/msg/Twist',
  trigger: 'std_srvs/srv/Trigger',
} as const;

/** Sim seconds as a ROS time stamp. */
export function rosTime(t: number): RosTime {
  const ns = Math.round(Math.max(0, t) * 1e9);
  const sec = Math.floor(ns / 1e9);
  return { sec, nanosec: ns - sec * 1e9 };
}

/** A ROS time stamp as seconds. */
export function rosSeconds(time: RosTime): number {
  return time.sec + time.nanosec / 1e9;
}

export const header = (t: number, frame: string): RosHeader => ({ stamp: rosTime(t), frame_id: frame });

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard base64, as rosbridge expects for uint8[] fields (sensor_msgs/Image data). */
export function base64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += `${B64[n >> 18]!}${B64[(n >> 12) & 63]!}==`;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += `${B64[n >> 18]!}${B64[(n >> 12) & 63]!}${B64[(n >> 6) & 63]!}=`;
  }
  return out;
}

/** Decode standard base64 (padding optional). Throws on any other character. */
export function fromBase64(text: string): Uint8Array {
  let end = text.length;
  while (end > 0 && text[end - 1] === '=') end--; // a loop, not /=+$/: linear on any input
  const clean = text.slice(0, end);
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let acc = 0;
  let o = 0;
  for (const ch of clean) {
    const v = B64.indexOf(ch);
    if (v < 0) throw new Error(`fromBase64: bad character ${JSON.stringify(ch)}`);
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 255;
    }
  }
  return out.subarray(0, o);
}

/** The drone's pose and velocity in the map frame, as the bridge reads it from the simulator. */
export interface BridgePose {
  pos: readonly [number, number, number];
  /** World-frame velocity, m/s. */
  vel: readonly [number, number, number];
  /** Radians, counter-clockwise from +x (east). */
  yaw: number;
  roll: number;
  pitch: number;
  /** Measured yaw rate, rad/s. */
  yawRate: number;
}

export const quatOf = (p: Pick<BridgePose, 'yaw' | 'pitch' | 'roll'>): RosQuaternion => yawPitchRollQuat(p.yaw, p.pitch, p.roll);

/** nav_msgs/msg/Odometry: pose in `odom`, twist in `base_link` (REP 105). */
export function odometry(t: number, p: BridgePose, frames: { odom: string; base: string }) {
  const c = fdlibm.cos(p.yaw);
  const s = fdlibm.sin(p.yaw);
  const zero36 = new Array<number>(36).fill(0);
  return {
    header: header(t, frames.odom),
    child_frame_id: frames.base,
    pose: { pose: { position: { x: p.pos[0], y: p.pos[1], z: p.pos[2] }, orientation: quatOf(p) }, covariance: zero36 },
    twist: {
      twist: { linear: { x: c * p.vel[0] + s * p.vel[1], y: -s * p.vel[0] + c * p.vel[1], z: p.vel[2] }, angular: { x: 0, y: 0, z: p.yawRate } },
      covariance: zero36,
    },
  };
}

export interface RosTransform {
  header: RosHeader;
  child_frame_id: string;
  transform: { translation: RosVector3; rotation: RosQuaternion };
}

export function transform(t: number, parent: string, child: string, translation: readonly [number, number, number], rotation: RosQuaternion): RosTransform {
  return { header: header(t, parent), child_frame_id: child, transform: { translation: { x: translation[0], y: translation[1], z: translation[2] }, rotation } };
}

/** tf2_msgs/msg/TFMessage. */
export const tfMessage = (transforms: RosTransform[]) => ({ transforms });

/**
 * A reading this close to the sensor's full range is no return, m. The simulator adds its range noise to beams that
 * met nothing as well, so half of them read a few centimetres short: taken as hits, they draw walls in open space.
 */
export const RANGE_MARGIN = 0.15;

/**
 * sensor_msgs/msg/LaserScan from the drone's horizontal lidar ring: `ranges` in metres, beam i at
 * startAngle + i * angleStep (counter-clockwise from the nose). A beam that read the sensor's full range, give or
 * take the sensor's noise (RANGE_MARGIN), had
 * no return; it is reported beyond range_max, which ROS consumers (slam_toolbox, costmaps) treat as free.
 */
export function laserScan(t: number, frame: string, ranges: ArrayLike<number>, geometry: { startAngle: number; angleStep: number; rangeMax: number; scanTime: number }) {
  const out: number[] = new Array<number>(ranges.length);
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i]!;
    out[i] = r >= geometry.rangeMax - RANGE_MARGIN ? geometry.rangeMax + 1 : r;
  }
  return {
    header: header(t, frame),
    angle_min: geometry.startAngle,
    angle_max: geometry.startAngle + geometry.angleStep * (ranges.length - 1),
    angle_increment: geometry.angleStep,
    time_increment: 0,
    scan_time: geometry.scanTime,
    range_min: 0.05,
    range_max: geometry.rangeMax,
    ranges: out,
    intensities: [] as number[],
  };
}

/** sensor_msgs/msg/Image, 8-bit RGB. */
export function rgbImage(t: number, frame: string, width: number, height: number, rgb: Uint8Array) {
  return { header: header(t, frame), height, width, encoding: 'rgb8', is_bigendian: 0, step: width * 3, data: base64(rgb) };
}

/** sensor_msgs/msg/Image, 32-bit float depth in metres (REP 118), little-endian; NaN where nothing was hit. */
export function depthImage(t: number, frame: string, width: number, height: number, depth: Float32Array) {
  const bytes = new Uint8Array(depth.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < depth.length; i++) view.setFloat32(i * 4, depth[i]!, true);
  return { header: header(t, frame), height, width, encoding: '32FC1', is_bigendian: 0, step: width * 4, data: base64(bytes) };
}

/** A pinhole camera's intrinsics, pixels. */
export interface PinholeIntrinsics {
  width: number;
  height: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
}

/** sensor_msgs/msg/CameraInfo for an ideal pinhole camera (no distortion). */
export function cameraInfo(t: number, frame: string, k: PinholeIntrinsics) {
  return {
    header: header(t, frame),
    height: k.height,
    width: k.width,
    distortion_model: 'plumb_bob',
    d: [0, 0, 0, 0, 0],
    k: [k.fx, 0, k.cx, 0, k.fy, k.cy, 0, 0, 1],
    r: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    p: [k.fx, 0, k.cx, 0, 0, k.fy, k.cy, 0, 0, 0, 1, 0],
    binning_x: 0,
    binning_y: 0,
    roi: { x_offset: 0, y_offset: 0, height: 0, width: 0, do_rectify: false },
  };
}

/** nav_msgs/msg/OccupancyGrid: row-major from the origin's corner, 0 free, 100 occupied, -1 unknown. */
export function occupancyGrid(t: number, frame: string, grid: { width: number; height: number; resolution: number; origin: readonly [number, number, number]; data: ArrayLike<number> }) {
  return {
    header: header(t, frame),
    info: {
      map_load_time: rosTime(t),
      resolution: grid.resolution,
      width: grid.width,
      height: grid.height,
      origin: { position: { x: grid.origin[0], y: grid.origin[1], z: grid.origin[2] }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
    },
    data: Array.from(grid.data),
  };
}

const finite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * A geometry_msgs/Twist on /cmd_vel as the env's action: body frame, linear.x forward, linear.y left,
 * linear.z up (m/s) and angular.z counter-clockwise (rad/s), each divided by what a full action asks for
 * and clamped to [-1, 1]. Missing or non-numeric fields read as 0.
 */
export function twistToAction(twist: unknown, limits: { speedH: number; speedV: number; yawRate: number }, out = new Float32Array(4)): Float32Array {
  const m = (twist ?? {}) as { linear?: Partial<RosVector3>; angular?: Partial<RosVector3> };
  const clamp = (v: number) => (v < -1 ? -1 : v > 1 ? 1 : v);
  out[0] = clamp(finite(m.linear?.x) / limits.speedH);
  out[1] = clamp(finite(m.linear?.y) / limits.speedH);
  out[2] = clamp(finite(m.linear?.z) / limits.speedV);
  out[3] = clamp(finite(m.angular?.z) / limits.yawRate);
  return out;
}
