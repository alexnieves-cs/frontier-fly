/**
 * NanoBench flights (Crazyflie 2.1, 100 Hz, motion capture truth, real motor commands) against the
 * simulator's own rigid body: start the simulated drone in the real state, give it the motor commands
 * the real one got, and see how far apart the two are a moment later.
 */
import type { DynParams } from '../shared/types';
import { PHYSICS_DT } from '../shared/constants';
import { QuadrotorDynamics } from '../sim/dynamics/quad';
import { defaultDynParams } from '../sim/dynamics/dr';
import { makeDroneState } from '../sim/drone';
import { robustStd, slopeThroughZero } from './stats';

export interface FlightLog {
  name: string;
  n: number;
  dt: number;
  col: Record<string, Float64Array>;
  /** True where the sample and its neighbours are usable: no resampling overshoot, airborne. */
  ok: Uint8Array;
}

/** The published airframe: 40.85 g as flown, Förster 2015 system identification for inertia and drag torque. */
export const CRAZYFLIE = { massKg: 0.04085, armM: 0.046, inertia: [1.657e-5, 1.666e-5, 2.926e-5] as [number, number, number], torquePerThrustM: 0.005964552 };
/** Rotor speed units: full PWM at a full 4.2 V cell is the simulator's motor ceiling. */
const W_PER_VOLT = 1100 / 4.2;

/** Parse a numeric CSV with a header row. Blank or bad cells are NaN. */
export function parseCsv(text: string): { names: string[]; cols: Float64Array[] } {
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  const names = (lines[0] ?? '').split(',').map((s) => s.trim());
  const cols = names.map(() => new Float64Array(Math.max(0, lines.length - 1)));
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i]!.split(',');
    for (let k = 0; k < names.length; k++) cols[k]![i - 1] = c[k] === undefined || c[k] === '' ? NaN : Number(c[k]);
  }
  return { names, cols };
}

const NEEDED = ['t', 'px', 'py', 'pz', 'vx', 'vy', 'vz', 'qx', 'qy', 'qz', 'qw', 'imu_acc_x', 'imu_acc_y', 'imu_acc_z', 'imu_gyro_x', 'imu_gyro_y', 'imu_gyro_z', 'motor_motor_m1', 'motor_motor_m2', 'motor_motor_m3', 'motor_motor_m4', 'pwr_pm_vbat'];

export function parseNanoBench(name: string, text: string): FlightLog {
  const { names, cols } = parseCsv(text);
  const col: Record<string, Float64Array> = {};
  names.forEach((n, i) => (col[n] = cols[i]!));
  for (const c of NEEDED) if (!col[c]) throw new Error(`${name}: column ${c} is missing`);
  const n = col.t!.length;
  const ok = new Uint8Array(n).fill(1);
  // The published files are splines through the logged samples; near gaps they overshoot past what the
  // hardware can report. Drop those samples and 0.2 s either side.
  for (let i = 0; i < n; i++) {
    let bad = !(col.pz![i]! > 0.3) || !(col.pwr_pm_vbat![i]! > 2.5 && col.pwr_pm_vbat![i]! < 4.35);
    for (const m of ['motor_motor_m1', 'motor_motor_m2', 'motor_motor_m3', 'motor_motor_m4']) {
      const u = col[m]![i]!;
      if (!(u >= 0 && u <= 65600)) bad = true;
    }
    for (const g of ['imu_gyro_x', 'imu_gyro_y', 'imu_gyro_z']) if (!(Math.abs(col[g]![i]!) < 20)) bad = true;
    if (!(Math.abs(col.imu_acc_z![i]!) < 4)) bad = true;
    if (bad) for (let k = Math.max(0, i - 20); k <= Math.min(n - 1, i + 20); k++) ok[k] = 0;
  }
  return { name, n, dt: (col.t![n - 1]! - col.t![0]!) / (n - 1), col, ok };
}

/** What the plant model is allowed to know. */
export interface PlantFit {
  /** Hover thrust per squared rotor-speed unit, relative to a 40.85 g drone hovering at 700. */
  thrustGain: number;
  motorTauS: number;
  /** Sideways drag, N per m/s, all of it from the rotors (DynParams.inducedDrag). */
  drag: number;
  /** Rotor speed follows battery voltage (the opt-in pack model) or not (the shipped default). */
  voltage: boolean;
  /** Scale on the published inertia. */
  inertiaScale?: number;
}

/** Mean cell voltage used when the model is told to ignore the battery. */
const FIXED_VOLT = 3.7;

export function plantParams(f: PlantFit): DynParams {
  const m = CRAZYFLIE.massKg;
  const kf = ((m * 9.81) / 4 / (700 * 700)) * f.thrustGain;
  const s = f.inertiaScale ?? 1;
  return {
    mass: m,
    inertia: [CRAZYFLIE.inertia[0] * s, CRAZYFLIE.inertia[1] * s, CRAZYFLIE.inertia[2] * s],
    arm: CRAZYFLIE.armM,
    kf,
    // Crazyflie rotors spin the other way round from the simulator's.
    km: -kf * CRAZYFLIE.torquePerThrustM,
    motorTau: f.motorTauS,
    dragLin: [0, 0, 0],
    dragQuad: [0, 0, 0],
    inducedDrag: f.drag,
  };
}

export interface RolloutError {
  /** Velocity and position error of the simulated drone at the horizon, m/s and m; `up` is the vertical part of `vel`, `side` the rest. */
  vel: number;
  up: number;
  side: number;
  pos: number;
  /** The same for "keeps its velocity", the guess that needs no model. */
  velNaive: number;
  upNaive: number;
  sideNaive: number;
  posNaive: number;
  /** Tilt error, rad, and the same for "keeps its body rate". Only when attitude is simulated too. */
  tilt: number;
  tiltNaive: number;
}

function rotorCommand(log: FlightLog, i: number, voltage: boolean, out: Float64Array): void {
  const v = voltage ? log.col.pwr_pm_vbat![i]! : FIXED_VOLT;
  for (let m = 0; m < 4; m++) out[m] = Math.min(1, log.col[`motor_motor_m${m + 1}`]![i]! / 65535) * v * W_PER_VOLT;
}

/** Angle between two body z axes, rad. */
function tiltBetween(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const zx = (q: ArrayLike<number>): number => 2 * (q[0]! * q[2]! + q[1]! * q[3]!);
  const zy = (q: ArrayLike<number>): number => 2 * (q[1]! * q[2]! - q[0]! * q[3]!);
  const zz = (q: ArrayLike<number>): number => 1 - 2 * (q[0]! * q[0]! + q[1]! * q[1]!);
  const d = zx(a) * zx(b) + zy(a) * zy(b) + zz(a) * zz(b);
  return Math.acos(Math.min(1, Math.max(-1, d)));
}

/**
 * One open-loop rollout from sample i0 for `horizon` seconds, or null where the log is unusable. With
 * `realAttitude` the simulated drone is held to the real attitude, which tests thrust and drag alone;
 * without it the simulator integrates attitude from the motor commands as well.
 */
export function rollout(log: FlightLog, i0: number, horizon: number, fit: PlantFit, realAttitude: boolean, trim?: readonly [number, number]): RolloutError | null {
  const steps = Math.round(horizon / log.dt);
  const warm = 30;
  if (i0 < warm || i0 + steps >= log.n) return null;
  for (let i = i0 - warm; i <= i0 + steps; i++) if (!log.ok[i]) return null;
  const c = log.col;
  const q = (i: number): [number, number, number, number] => [c.qx![i]!, c.qy![i]!, c.qz![i]!, c.qw![i]!];
  const dyn = new QuadrotorDynamics();
  const s = makeDroneState([c.px![i0]!, c.py![i0]!, c.pz![i0]! + 100], 0);
  s.vel[0] = c.vx![i0]!;
  s.vel[1] = c.vy![i0]!;
  s.vel[2] = c.vz![i0]!;
  s.quat = q(i0);
  const cmd = new Float64Array(4);
  // Bring the rotor lag to where the last 0.3 s of real commands leave it.
  const w = new Float64Array(4);
  rotorCommand(log, i0 - warm, fit.voltage, w);
  const a = 1 - Math.exp(-log.dt / fit.motorTauS);
  for (let i = i0 - warm; i < i0; i++) {
    rotorCommand(log, i, fit.voltage, cmd);
    for (let m = 0; m < 4; m++) w[m]! += (cmd[m]! - w[m]!) * a;
  }
  s.motors = Float32Array.from(w);
  dyn.reset(s, plantParams(fit));
  const rates = dyn.bodyRates as Float64Array;
  rates[0] = c.imu_gyro_x![i0]!;
  rates[1] = c.imu_gyro_y![i0]!;
  rates[2] = c.imu_gyro_z![i0]!;
  const w0: [number, number, number] = [rates[0]!, rates[1]!, rates[2]!];
  const sub = Math.max(1, Math.round(log.dt / PHYSICS_DT));
  const h = log.dt / sub;
  for (let i = i0; i < i0 + steps; i++) {
    rotorCommand(log, i, fit.voltage, cmd);
    if (trim) {
      // A constant differential that cancels what the airframe's own imbalance asks of the motors.
      cmd[0]! += trim[0] - trim[1];
      cmd[1]! += trim[0] + trim[1];
      cmd[2]! += -trim[0] + trim[1];
      cmd[3]! += -trim[0] - trim[1];
    }
    if (realAttitude) s.quat = q(i);
    for (let k = 0; k < sub; k++) {
      dyn.stepPlant(cmd, h);
      if (realAttitude) s.quat = q(i);
    }
  }
  const e = i0 + steps;
  const T = steps * log.dt;
  const dv = Math.hypot(s.vel[0] - c.vx![e]!, s.vel[1] - c.vy![e]!, s.vel[2] - c.vz![e]!);
  const dp = Math.hypot(s.pos[0] - c.px![e]!, s.pos[1] - c.py![e]!, s.pos[2] - 100 - c.pz![e]!);
  const nv = Math.hypot(c.vx![i0]! - c.vx![e]!, c.vy![i0]! - c.vy![e]!, c.vz![i0]! - c.vz![e]!);
  const np = Math.hypot(c.px![i0]! + c.vx![i0]! * T - c.px![e]!, c.py![i0]! + c.vy![i0]! * T - c.py![e]!, c.pz![i0]! + c.vz![i0]! * T - c.pz![e]!);
  // Constant body rate, as a rotation vector on the starting attitude.
  const th = Math.hypot(...w0) * T;
  const k = th > 1e-9 ? Math.sin(th / 2) / (th / T) : T / 2;
  const [ax, ay, az] = [w0[0] * k, w0[1] * k, w0[2] * k];
  const aw = Math.cos(th / 2);
  const [x, y, z, qw] = q(i0);
  const qn = [qw * ax + x * aw + y * az - z * ay, qw * ay - x * az + y * aw + z * ax, qw * az + x * ay - y * ax + z * aw, qw * aw - x * ax - y * ay - z * az];
  return {
    vel: dv,
    up: Math.abs(s.vel[2] - c.vz![e]!),
    side: Math.hypot(s.vel[0] - c.vx![e]!, s.vel[1] - c.vy![e]!),
    pos: dp,
    velNaive: nv,
    upNaive: Math.abs(c.vz![i0]! - c.vz![e]!),
    sideNaive: Math.hypot(c.vx![i0]! - c.vx![e]!, c.vy![i0]! - c.vy![e]!),
    posNaive: np,
    tilt: tiltBetween(s.quat, q(e)),
    tiltNaive: tiltBetween(qn, q(e)),
  };
}

/**
 * The steady roll and pitch rotor differential of a flight, as `rollout`'s trim: over a flight the mean
 * torque is zero, so a mean differential is the airframe's imbalance and not a manoeuvre.
 */
export function trimOf(log: FlightLog, voltage: boolean): [number, number] {
  const w = new Float64Array(4);
  let r = 0;
  let p = 0;
  let n = 0;
  for (let i = 0; i < log.n; i++) {
    if (!log.ok[i]) continue;
    rotorCommand(log, i, voltage, w);
    r += (w[2]! + w[3]! - w[0]! - w[1]!) / 4;
    p += (w[0]! + w[3]! - w[1]! - w[2]!) / 4;
    n++;
  }
  return n ? [r / n, p / n] : [0, 0];
}

/** Thrust per squared motor command of one flight, with and without the battery voltage in the command. */
export interface ThrustGain {
  volts: number;
  /** Mean vertical thrust (g) over mean Σu², u the PWM fraction. */
  perPwm: number;
  /** The same with u times the battery voltage. */
  perPwmVolt: number;
}

/** The thrust gain over usable samples whose voltage lies in [lo, hi), or null with fewer than 100 of them. */
export function thrustGain(log: FlightLog, lo = 0, hi = 9): ThrustGain | null {
  const c = log.col;
  let n = 0;
  let a = 0;
  let u2 = 0;
  let uv2 = 0;
  let v = 0;
  for (let i = 0; i < log.n; i++) {
    const volt = c.pwr_pm_vbat![i]!;
    if (!log.ok[i] || volt < lo || volt >= hi) continue;
    let s = 0;
    for (let m = 1; m <= 4; m++) s += (c[`motor_motor_m${m}`]![i]! / 65535) ** 2;
    a += c.imu_acc_z![i]!;
    u2 += s;
    uv2 += s * volt * volt;
    v += volt;
    n++;
  }
  return n < 100 ? null : { volts: v / n, perPwm: a / u2, perPwmVolt: a / uv2 };
}

/**
 * Sideways drag from the accelerometer: at a steady tilt it reads only drag, so body acceleration against
 * body velocity is a line through the flight's own offset. Returns the slope sums for pooling: Σ(v v), Σ(v a).
 */
export function dragSums(log: FlightLog): { vv: number; va: number; n: number } {
  const c = log.col;
  const out = { vv: 0, va: 0, n: 0 };
  const sum = [0, 0, 0, 0];
  const pts: [number, number, number, number][] = [];
  for (let i = 0; i < log.n; i++) {
    if (!log.ok[i]) continue;
    const [x, y, z, w] = [c.qx![i]!, c.qy![i]!, c.qz![i]!, c.qw![i]!];
    const [vx, vy, vz] = [c.vx![i]!, c.vy![i]!, c.vz![i]!];
    const bx = (1 - 2 * (y * y + z * z)) * vx + 2 * (x * y + w * z) * vy + 2 * (x * z - w * y) * vz;
    const by = 2 * (x * y - w * z) * vx + (1 - 2 * (x * x + z * z)) * vy + 2 * (y * z + w * x) * vz;
    const p: [number, number, number, number] = [bx, by, c.imu_acc_x![i]! * 9.81, c.imu_acc_y![i]! * 9.81];
    if (!p.every(Number.isFinite) || Math.abs(p[2]) > 10 || Math.abs(p[3]) > 10) continue;
    pts.push(p);
    p.forEach((v, k) => (sum[k]! += v));
  }
  for (const p of pts) {
    for (let k = 0; k < 2; k++) {
      const v = p[k]! - sum[k]! / pts.length;
      const a = p[k + 2]! - sum[k + 2]! / pts.length;
      out.vv += v * v;
      out.va += v * a;
    }
  }
  out.n = pts.length;
  return out;
}

/** Per-sample noise of a signal from its second differences, which slow motion does not reach. */
export function sampleNoise(log: FlightLog, column: string): number {
  const v = log.col[column]!;
  const d: number[] = [];
  for (let i = 1; i < log.n - 1; i++) if (log.ok[i - 1] && log.ok[i] && log.ok[i + 1]) d.push(v[i - 1]! - 2 * v[i]! + v[i + 1]!);
  return robustStd(d) / Math.sqrt(6);
}

/** How a flight holds its commanded position: RMS distance to the setpoint while the setpoint is at height. */
export interface Tracking {
  real: number;
  sim: number;
  samples: number;
}

/**
 * Fly the flight's own position setpoints with the simulator's controller on the fitted airframe and compare
 * how far each strays from them. The position loop is the Crazyflie firmware's (2 m/s per metre); below it
 * runs the simulator's velocity and attitude control, with the rate loop scaled to the airframe's inertia.
 */
export function trackSetpoints(log: FlightLog, fit: PlantFit): Tracking | null {
  const c = log.col;
  const [sx, sy, sz] = [c.sp_ctrltarget_x, c.sp_ctrltarget_y, c.sp_ctrltarget_z];
  if (!sx || !sy || !sz) return null;
  let i0 = 0;
  while (i0 < log.n && !(sz[i0]! > 0.8 && c.pz![i0]! > 0.7)) i0++;
  let i1 = log.n - 1;
  while (i1 > i0 && !(sz[i1]! > 0.8)) i1--;
  if (i1 - i0 < 300) return null;
  const p = plantParams(fit);
  const dyn = new QuadrotorDynamics();
  const s = makeDroneState([c.px![i0]!, c.py![i0]!, c.pz![i0]! + 100], 0);
  s.vel[0] = c.vx![i0]!;
  s.vel[1] = c.vy![i0]!;
  s.vel[2] = c.vz![i0]!;
  // The simulator's controller drives the simulator's spin directions.
  dyn.reset(s, { ...p, km: -p.km });
  dyn.controller.setLimits(4, 2, 2, p.inertia[0] / defaultDynParams().inertia[0]);
  const cmd = new Float32Array(4);
  const sub = Math.max(1, Math.round(log.dt / PHYSICS_DT));
  const h = log.dt / sub;
  const KP = 2;
  let r2 = 0;
  let s2 = 0;
  let n = 0;
  for (let i = i0; i < i1; i++) {
    const t = [sx[i]!, sy[i]!, sz[i]! + 100];
    if (!t.every(Number.isFinite)) return null;
    const cy = Math.cos(s.yaw);
    const sn = Math.sin(s.yaw);
    const ex = KP * (t[0]! - s.pos[0]);
    const ey = KP * (t[1]! - s.pos[1]);
    cmd[0] = cy * ex + sn * ey;
    cmd[1] = -sn * ex + cy * ey;
    cmd[2] = KP * (t[2]! - s.pos[2]);
    cmd[3] = -2 * s.yaw;
    for (let k = 0; k < sub; k++) dyn.step(cmd, h);
    if (i - i0 < 100 || !log.ok[i]) continue;
    r2 += (c.px![i]! - t[0]!) ** 2 + (c.py![i]! - t[1]!) ** 2 + (c.pz![i]! + 100 - t[2]!) ** 2;
    s2 += (s.pos[0] - t[0]!) ** 2 + (s.pos[1] - t[1]!) ** 2 + (s.pos[2] - t[2]!) ** 2;
    n++;
  }
  return n < 100 ? null : { real: Math.sqrt(r2 / n), sim: Math.sqrt(s2 / n), samples: n };
}

/**
 * Motor lag: the first-order delay between motor command and vertical thrust that leaves the least
 * accelerometer residual, each flight with its own thrust gain, over `taus` seconds.
 */
export function motorLag(logs: readonly FlightLog[], taus: readonly number[]): number {
  let best = NaN;
  let least = Infinity;
  for (const tau of taus) {
    let sse = 0;
    for (const log of logs) {
      const c = log.col;
      const a = 1 - Math.exp(-log.dt / tau);
      const w = [NaN, NaN, NaN, NaN];
      const x: number[] = [];
      const y: number[] = [];
      for (let i = 0; i < log.n; i++) {
        let s = 0;
        for (let m = 0; m < 4; m++) {
          const u = Math.min(1, Math.max(0, c[`motor_motor_m${m + 1}`]![i]! / 65535)) * c.pwr_pm_vbat![i]!;
          w[m] = Number.isFinite(w[m]) ? w[m]! + (u - w[m]!) * a : u;
          s += w[m]! * w[m]!;
        }
        if (log.ok[i] && Number.isFinite(s)) {
          x.push(s);
          y.push(c.imu_acc_z![i]!);
        }
      }
      if (x.length < 100) continue;
      const k = slopeThroughZero(x, y);
      for (let i = 0; i < x.length; i++) sse += (y[i]! - k * x[i]!) ** 2;
    }
    if (sse < least) {
      least = sse;
      best = tau;
    }
  }
  return best;
}

/** How thrust at a fixed motor command goes with battery voltage inside flights: thrust ~ V^exponent. */
export function voltageExponent(logs: readonly FlightLog[]): { exponent: number; perFlight: { xx: number; xy: number }[] } {
  const perFlight: { xx: number; xy: number }[] = [];
  for (const log of logs) {
    const p: [number, number][] = [];
    for (let v = 2.8; v < 4.2; v += 0.05) {
      const g = thrustGain(log, v, v + 0.05);
      if (g) p.push([Math.log(g.volts), Math.log(g.perPwm)]);
    }
    if (p.length < 3) continue;
    const mx = p.reduce((a, q) => a + q[0], 0) / p.length;
    const my = p.reduce((a, q) => a + q[1], 0) / p.length;
    perFlight.push({ xx: p.reduce((a, q) => a + (q[0] - mx) ** 2, 0), xy: p.reduce((a, q) => a + (q[0] - mx) * (q[1] - my), 0) });
  }
  return { exponent: perFlight.reduce((a, f) => a + f.xy, 0) / perFlight.reduce((a, f) => a + f.xx, 0), perFlight };
}
