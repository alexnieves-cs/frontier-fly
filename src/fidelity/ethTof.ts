/**
 * ETH Zurich PBL "matrix ToF drones" flights: a Crazyflie 2.1 with a flow deck and a forward VL53L5CX
 * 8 x 8 time-of-flight sensor, tracked by motion capture. Gives the real error of a small range sensor
 * against a surface whose position is known, and the real drift of flow-and-gyro dead reckoning.
 */
import type { TrajectoryLog } from '../loc/replay';
import { interp, lastAtOrBefore, unwrap } from './stats';

export interface PoseTrack {
  /** Seconds. */
  t: Float64Array;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  /** Unit quaternion w, x, y, z per sample. */
  q: Float64Array;
  yaw: Float64Array;
}

/** state_Vicon.csv: one track per tracked object ("Drone", "Surface"). Repeated time stamps are dropped. */
export function parseVicon(text: string): Record<string, PoseTrack> {
  const rows: Record<string, number[][]> = {};
  const lines = text.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i]!.split(',');
    if (c.length < 9 || !c[0]) continue;
    const v = c.slice(1, 9).map(Number);
    if (v.every(Number.isFinite)) (rows[c[0]] ??= []).push(v);
  }
  const out: Record<string, PoseTrack> = {};
  for (const [name, all] of Object.entries(rows)) {
    all.sort((a, b) => a[0]! - b[0]!);
    const r = all.filter((v, i) => i === 0 || v[0]! > all[i - 1]![0]!);
    const n = r.length;
    const q = new Float64Array(4 * n);
    const yaw: number[] = [];
    r.forEach((v, i) => {
      const len = Math.hypot(v[4]!, v[5]!, v[6]!, v[7]!) || 1;
      for (let k = 0; k < 4; k++) q[4 * i + k] = v[4 + k]! / len;
      const [w, x, y, z] = [q[4 * i]!, q[4 * i + 1]!, q[4 * i + 2]!, q[4 * i + 3]!];
      yaw.push(Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)));
    });
    out[name] = {
      t: Float64Array.from(r, (v) => v[0]! / 1000),
      x: Float64Array.from(r, (v) => v[1]!),
      y: Float64Array.from(r, (v) => v[2]!),
      z: Float64Array.from(r, (v) => v[3]!),
      q,
      yaw: Float64Array.from(unwrap(yaw)),
    };
  }
  return out;
}

export interface TofFrame {
  /** Seconds. */
  t: number;
  /** Per zone: millimetres, number of targets, ST status byte (5 and 9 are good ranges). */
  mm: Float64Array;
  targets: Float64Array;
  status: Float64Array;
}

/** state_ToF.csv: a time stamp row, then 64 rows of `range, targets, status`, over and over. */
export function parseTof(text: string): TofFrame[] {
  const rows = text.split(/\r?\n/).filter((l) => l.length > 0).map((l) => l.split(',').map(Number));
  const out: TofFrame[] = [];
  for (let i = 0; i + 65 <= rows.length; i += 65) {
    const f: TofFrame = { t: rows[i]![0]! / 1000, mm: new Float64Array(64), targets: new Float64Array(64), status: new Float64Array(64) };
    for (let z = 0; z < 64; z++) {
      const r = rows[i + 1 + z]!;
      f.mm[z] = r[0]!;
      f.targets[z] = r[1]!;
      f.status[z] = r[2]!;
    }
    out.push(f);
  }
  return out;
}

/** The four zones around the optical axis: a cone of about 11 degrees. */
export const CENTRE_ZONES = [27, 28, 35, 36] as const;

export interface TofSample {
  /** True distance along the sensor axis to the panel at the frame's time stamp, m. */
  range: number;
  /** How fast that distance shrinks, m/s (positive when approaching). */
  closing: number;
  /** Mean of the good centre-zone readings, m, or NaN when none was good. */
  measured: number;
  /** Share of the four centre zones that returned a good range. */
  valid: number;
}

/** Body x axis and position at time t, or null inside a tracking gap longer than 0.15 s. */
function poseAt(d: PoseTrack, t: number): { p: [number, number, number]; fwd: [number, number, number] } | null {
  const i = lastAtOrBefore(d.t, t);
  if (i < 0 || i >= d.t.length - 1 || d.t[i + 1]! - d.t[i]! > 0.15) return null;
  const f = (t - d.t[i]!) / (d.t[i + 1]! - d.t[i]!);
  const mix = (a: Float64Array): number => a[i]! + (a[i + 1]! - a[i]!) * f;
  const q = [0, 1, 2, 3].map((k) => d.q[4 * i + k]! + (d.q[4 * i + 4 + k]! - d.q[4 * i + k]!) * f);
  const len = Math.hypot(...q) || 1;
  const [w, x, y, z] = q.map((v) => v / len) as [number, number, number, number];
  return { p: [mix(d.x), mix(d.y), mix(d.z)], fwd: [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)] };
}

/** Half the panel the axis may land on, m: inside it the whole centre cone is on the panel at short range. */
const PANEL_HALF = 0.25;
const PANEL_HALF_Z = 0.35;

/**
 * Every ToF frame whose optical axis lands on the tracked panel, with the true distance to it `lagS`
 * earlier: a range sensor integrates and transfers a frame before it is stamped.
 */
export function tofSamples(drone: PoseTrack, surface: PoseTrack, frames: readonly TofFrame[], lagS = 0): TofSample[] {
  const m = surface.t.length;
  const avg = (a: Float64Array): number => a.reduce((s, v) => s + v, 0) / m;
  const c: [number, number, number] = [avg(surface.x), avg(surface.y), avg(surface.z)];
  // The panel does not move: its first good quaternion is its attitude. Its normal is its own x axis.
  const mid = Math.floor(m / 2);
  const [w, x, y, z] = [surface.q[4 * mid]!, surface.q[4 * mid + 1]!, surface.q[4 * mid + 2]!, surface.q[4 * mid + 3]!];
  const nx: [number, number, number] = [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)];
  const ny: [number, number, number] = [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
  const distance = (t: number): { range: number; ok: boolean } | null => {
    const o = poseAt(drone, t);
    if (!o) return null;
    const cosine = o.fwd[0] * nx[0] + o.fwd[1] * nx[1] + o.fwd[2] * nx[2];
    if (cosine < 0.9 || o.p[2] < 0.25) return null;
    const d = [c[0] - o.p[0], c[1] - o.p[1], c[2] - o.p[2]];
    const range = (d[0]! * nx[0] + d[1]! * nx[1] + d[2]! * nx[2]) / cosine;
    const hit = [0, 1, 2].map((k) => o.p[k]! + o.fwd[k]! * range - c[k]!);
    const side = hit[0]! * ny[0] + hit[1]! * ny[1] + hit[2]! * ny[2];
    return { range, ok: range > 0.1 && Math.abs(side) < PANEL_HALF && Math.abs(hit[2]!) < PANEL_HALF_Z };
  };
  const out: TofSample[] = [];
  for (const f of frames) {
    const a = distance(f.t - lagS);
    if (!a?.ok) continue;
    const b = distance(f.t - lagS - 0.1);
    const e = distance(f.t - lagS + 0.1);
    if (!b || !e) continue;
    let sum = 0;
    let good = 0;
    for (const k of CENTRE_ZONES) {
      if ((f.status[k] === 5 || f.status[k] === 9) && f.targets[k] === 1) {
        sum += f.mm[k]! / 1000;
        good++;
      }
    }
    out.push({ range: a.range, closing: (b.range - e.range) / 0.2, measured: good ? sum / good : NaN, valid: good / CENTRE_ZONES.length });
  }
  return out;
}

/** The drone's own state estimate (gyro, accelerometer, optical flow, down range finder). */
export interface OnboardTrack {
  t: Float64Array;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  yaw: Float64Array;
}

/** state_Crazyflie_group00.csv (position) and group01.csv (attitude, degrees). */
export function parseOnboard(position: string, attitude: string): OnboardTrack {
  const read = (text: string): number[][] => text.split(/\r?\n/).slice(1).map((l) => l.split(',').map(Number)).filter((r) => r.length > 3 && r.every(Number.isFinite));
  const p = read(position);
  const a = read(attitude);
  const ta = Float64Array.from(a, (r) => r[0]! / 1000);
  const ya = Float64Array.from(unwrap(a.map((r) => (r[3]! * Math.PI) / 180)));
  const t = Float64Array.from(p, (r) => r[0]! / 1000);
  return {
    t,
    x: Float64Array.from(p, (r) => r[1]!),
    y: Float64Array.from(p, (r) => r[2]!),
    z: Float64Array.from(p, (r) => r[3]!),
    yaw: Float64Array.from(t, (s) => interp(ta, ya, s)),
  };
}

/** Policy rate of the localizer: truth is resampled to it. */
export const DRIFT_DT = 0.05;

export interface DriftFlight {
  name: string;
  /** Truth at 20 Hz from take-off to landing, as src/loc/replay.ts replays it. */
  truth: TrajectoryLog;
  seconds: number;
  /** Path flown, m. */
  path: number;
  /** Where the drone's own estimate ended up from the truth, m, once both start from the same pose. */
  endError: number;
  /** The worst of it along the way, m. */
  maxError: number;
  /** Heading error at the end, rad. */
  yawError: number;
}

/** Line the drone's estimate up with the truth at take-off and measure how far it drifts by landing. */
export function driftFlight(name: string, v: PoseTrack, o: OnboardTrack): DriftFlight | null {
  const from = Math.max(v.t[0]!, o.t[0]!) + 0.1;
  const to = Math.min(v.t[v.t.length - 1]!, o.t[o.t.length - 1]!) - 0.1;
  const ts: number[] = [];
  for (let t = from; t <= to; t += DRIFT_DT) ts.push(t);
  const air = ts.filter((t) => interp(v.t, v.z, t) > 0.2);
  if (air.length < 100) return null;
  const t0 = air[0]!;
  const n = Math.round((air[air.length - 1]! - t0) / DRIFT_DT) + 1;
  const poses = new Float32Array(7 * n);
  const at = (i: number): [number, number, number, number] => {
    const t = t0 + i * DRIFT_DT;
    return [interp(v.t, v.x, t), interp(v.t, v.y, t), interp(v.t, v.z, t), interp(v.t, v.yaw, t)];
  };
  let path = 0;
  let maxError = 0;
  let endError = 0;
  const p0 = at(0);
  const e0 = [interp(o.t, o.x, t0), interp(o.t, o.y, t0), interp(o.t, o.yaw, t0)] as const;
  const turn = p0[3] - e0[2];
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  for (let i = 0; i < n; i++) {
    const p = at(i);
    const a = at(Math.max(0, i - 2));
    const b = at(Math.min(n - 1, i + 2));
    const span = (Math.min(n - 1, i + 2) - Math.max(0, i - 2)) * DRIFT_DT;
    poses.set([p[0], p[1], p[2], p[3], (b[0] - a[0]) / span, (b[1] - a[1]) / span, (b[2] - a[2]) / span], 7 * i);
    path += Math.hypot(poses[7 * i + 4]!, poses[7 * i + 5]!) * DRIFT_DT;
    const t = t0 + i * DRIFT_DT;
    const dx = interp(o.t, o.x, t) - e0[0];
    const dy = interp(o.t, o.y, t) - e0[1];
    endError = Math.hypot(p0[0] + c * dx - s * dy - p[0], p0[1] + s * dx + c * dy - p[1]);
    maxError = Math.max(maxError, endError);
  }
  const tEnd = t0 + (n - 1) * DRIFT_DT;
  const yawError = Math.abs(interp(o.t, o.yaw, tEnd) - e0[2] - (at(n - 1)[3] - p0[3]));
  return { name, truth: { dt: DRIFT_DT, poses }, seconds: (n - 1) * DRIFT_DT, path, endError, maxError, yawError };
}
