/**
 * The parameters each autopilot flies the crash test with, for any drone file, and a team's own tuning on
 * top. The vehicle (rotor places, mass, thrust curve) always comes from the drone file, because that is
 * the drone being simulated; what a team brings is how its autopilot flies it.
 */
import type { DynParams } from '../../shared/types';
import { defaultDynParams } from '../../sim/dynamics/dr';
import type { Px4Param } from '../../px4/missionLink';
import { MOTOR_MAX, px4Geometry } from '../../px4/frontierPlant';

const GRAVITY = 9.81;

const round = (v: number, d: number) => +v.toFixed(d);

/** Angular acceleration at full roll or pitch command, rad/s²: how hard the airframe answers its motors. */
export function rollAuthority(dyn: DynParams): number {
  const thrust = 4 * dyn.kf * MOTOR_MAX * MOTOR_MAX;
  return (thrust * 0.5 * dyn.arm * Math.SQRT1_2) / dyn.inertia[0];
}

/** Angular acceleration about the vertical that the rotors' drag gives at hover, rad/s². */
export function yawAuthority(dyn: DynParams): number {
  return ((dyn.km / dyn.kf) * dyn.mass * GRAVITY) / dyn.inertia[2];
}

/** Hover thrust as a share of full thrust. */
export function hoverThrust(dyn: DynParams): number {
  return (dyn.mass * GRAVITY) / (4 * dyn.kf * MOTOR_MAX * MOTOR_MAX);
}

/** PX4 parameters for a drone: external vision indoors, offboard control and no radio or ground station failsafes. */
export function px4LabParams(dyn: DynParams, speedH = 2): Px4Param[] {
  const real = (id: string, value: number): Px4Param => ({ id, value, type: 'real32' });
  const int = (id: string, value: number): Px4Param => ({ id, value, type: 'int32' });
  const out: Px4Param[] = [
    real('MPC_TILTMAX_AIR', 55),
    real('MPC_THR_HOVER', round(hoverThrust(dyn), 3)),
    real('MPC_XY_VEL_MAX', Math.max(12, speedH * 1.5)),
    int('COM_RCL_EXCEPT', 4),
    int('NAV_RCL_ACT', 0),
    real('COM_OF_LOSS_T', 2),
    real('THR_MDL_FAC', 1),
  ];
  px4Geometry(dyn).forEach((r, i) => {
    out.push(real(`CA_ROTOR${i}_PX`, round(r.px, 4)), real(`CA_ROTOR${i}_PY`, round(r.py, 4)), real(`CA_ROTOR${i}_KM`, round(r.km, 4)));
  });
  out.push(
    int('NAV_DLL_ACT', 0),
    int('COM_RC_IN_MODE', 4),
    real('COM_DISARM_PRFLT', -1),
    real('COM_DISARM_LAND', -1),
    int('EKF2_EV_CTRL', 5),
    real('EKF2_EV_DELAY', 0),
    real('MPC_XY_VEL_P_ACC', 4),
    real('MPC_XY_VEL_I_ACC', 3),
    real('MPC_XY_VEL_D_ACC', 0.4),
  );
  // PX4's stock rate gains fly the default airframe. A drone that answers its motors harder needs less gain.
  const k = rollAuthority(defaultDynParams()) / rollAuthority(dyn);
  if (Math.abs(k - 1) > 0.02) {
    for (const axis of ['ROLL', 'PITCH']) {
      out.push(real(`MC_${axis}RATE_P`, round(0.15 * k, 4)), real(`MC_${axis}RATE_I`, round(0.2 * k, 4)), real(`MC_${axis}RATE_D`, round(0.003 * k, 5)));
    }
  }
  return out;
}

/** Roll authority of the 3DR Iris class vehicle ArduPilot's stock rate gains are for, rad/s². */
const ARDUPILOT_STOCK_AUTHORITY = 80;

/**
 * ArduPilot parameters for a drone, in the order ArduPilot reads a defaults file. The rotors of
 * frontier-fly's quad (src/sim/dynamics/quad.ts) turn the opposite way to ArduPilot's quad X, which is
 * ArduPilot's "Betaflight X reversed" frame.
 */
export function arduPilotLabParams(dyn: DynParams): [string, number][] {
  const k = Math.min(3, ARDUPILOT_STOCK_AUTHORITY / rollAuthority(dyn));
  const p: [string, number][] = [
    ['FRAME_CLASS', 1],
    ['FRAME_TYPE', 18],
    ['MOT_PWM_MIN', 1000],
    ['MOT_PWM_MAX', 2000],
    // Thrust goes with the square of the output.
    ['MOT_THST_EXPO', 1],
    ['MOT_SPIN_ARM', 0.05],
    ['MOT_SPIN_MIN', 0.08],
    ['MOT_SPIN_MAX', 1],
    ['MOT_THST_HOVER', round(hoverThrust(dyn), 3)],
    ['MOT_BAT_VOLT_MAX', 0],
    ['MOT_BAT_VOLT_MIN', 0],
    // Indoors: no GNSS from power-on. Position, height and speed from external vision, heading from the compass.
    ['GPS_TYPE', 0],
    ['VISO_TYPE', 1],
    ['VISO_POS_M_NSE', 0.1],
    ['VISO_VEL_M_NSE', 0.1],
    ['EK3_SRC1_POSXY', 6],
    ['EK3_SRC1_VELXY', 6],
    ['EK3_SRC1_POSZ', 6],
    ['EK3_SRC1_VELZ', 6],
    ['EK3_SRC1_YAW', 1],
    // No radio, ground station, fence or battery to lose in this test.
    ['FS_THR_ENABLE', 0],
    ['FS_GCS_ENABLE', 0],
    ['FENCE_ENABLE', 0],
    ['BATT_MONITOR', 0],
    ['DISARM_DELAY', 0],
    // Follow velocity setpoints at the pace the pilot's planner expects, as PX4 is set to.
    ['GUID_TIMEOUT', 2],
    // Hold the commanded velocity only: a position target would keep pulling into a wall the drone has touched.
    ['GUID_OPTIONS', 16],
    ['AVOID_ENABLE', 0],
    ['ANGLE_MAX', 4500],
    ['WPNAV_ACCEL', 600],
    // ArduPilot caps how fast it changes its velocity target by these; the stock values are for a drone several
    // times the size and make a small one need 1.3 m to stop from 2 m/s. With them off, and the gains below, it
    // stops in 0.8 m, as PX4 does in 0.7 m (measured on calibration seed 365905).
    ['ATC_ACCEL_R_MAX', 0],
    ['ATC_ACCEL_P_MAX', 0],
    ['ATC_ANG_RLL_P', 9],
    ['ATC_ANG_PIT_P', 9],
    ['ATC_INPUT_TC', 0.1],
    ['PSC_JERK_XY', 30],
    ['PSC_VELXY_P', 4],
    ['PSC_VELXY_I', 1],
    ['PSC_VELXY_D', 0.5],
    ['ATC_ANG_YAW_P', 4.5],
  ];
  for (const axis of ['RLL', 'PIT']) {
    p.push([`ATC_RAT_${axis}_P`, round(0.135 * k, 4)], [`ATC_RAT_${axis}_I`, round(0.135 * k, 4)], [`ATC_RAT_${axis}_D`, round(0.0036 * k, 5)]);
  }
  // Stock yaw gains fly the default airframe; the others are scaled to turn like it. The stock 2.5 Hz filter on
  // the yaw error lags enough to make a drone with little yaw torque swing for ever.
  const y = Math.min(4, yawAuthority(defaultDynParams()) / yawAuthority(dyn));
  p.push(['ATC_RAT_YAW_P', round(0.18 * y, 4)], ['ATC_RAT_YAW_I', round(0.018 * y, 5)], ['ATC_RAT_YAW_FLTE', 10]);
  return p;
}

export interface TeamParams {
  /** What the flight uses. */
  used: { id: string; value: number; type?: 'int32' | 'real32' }[];
  /** Names in the file that describe hardware, wiring or the vehicle, which the simulation replaces. */
  ignored: string[];
}

/** Parameters that say how an autopilot flies, as opposed to what it is bolted to. */
const TUNING: Readonly<Record<'px4' | 'ardupilot', RegExp>> = {
  px4: /^(MC_|MPC_(?!THR_HOVER)|IMU_GYRO_(CUTOFF|NF|DNF)|IMU_DGYRO_|EKF2_\w+_(NOISE|GATE)$|EKF2_(ACC|GYR|MAG)_\w*(NOISE|B)$)/u,
  ardupilot: /^(ATC_|PSC_|WPNAV_|GUID_|LOIT_|ANGLE_MAX$|INS_(GYRO|ACCEL)_FILTER$|INS_HNTC|EK3_\w+_(NSE|GATE|NOISE)$|VISO_\w+_NSE$)/u,
};

export class ParamFileError extends Error {}

/**
 * Read a parameter file and keep its tuning. Both ground stations' formats: QGroundControl's `.params`
 * (vehicle, component, name, value and type, tab separated) and Mission Planner's or MAVProxy's `.parm`
 * (name and value). Throws ParamFileError naming the line that cannot be read.
 */
export function readTeamParams(text: string, autopilot: 'px4' | 'ardupilot', source = 'the parameter file'): TeamParams {
  const used = new Map<string, TeamParams['used'][number]>();
  const ignored: string[] = [];
  const lines = text.split('\n');
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const cols = line.split(/[\s,]+/u);
    const qgc = cols.length >= 5 && /^\d+$/u.test(cols[0]!) && /^\d+$/u.test(cols[1]!);
    const id = qgc ? cols[2]! : cols[0]!;
    const value = Number(qgc ? cols[3] : cols[1]);
    if (!/^[A-Z][A-Z0-9_]{1,15}$/u.test(id) || cols.length < 2 || !Number.isFinite(value)) {
      throw new ParamFileError(`${source}, line ${n + 1}: expected a parameter name and a number, got ${JSON.stringify(line.slice(0, 60))}`);
    }
    if (!TUNING[autopilot].test(id)) {
      ignored.push(id);
      continue;
    }
    // MAV_PARAM_TYPE 1 to 6 are the integers of up to 32 bits; without a type column PX4's tuning is real, bar its known integers.
    const type = qgc ? (Number(cols[4]) <= 6 ? 'int32' : 'real32') : undefined;
    used.set(id, { id, value, ...(type ? { type } : {}) });
  }
  if (used.size === 0) {
    const other = autopilot === 'px4' ? 'ardupilot' : 'px4';
    const looksOther = ignored.some((id) => TUNING[other].test(id));
    throw new ParamFileError(`${source} has no ${autopilot === 'px4' ? 'PX4' : 'ArduPilot'} tuning parameters${looksOther ? `; it looks like ${other === 'px4' ? 'a PX4' : 'an ArduPilot'} file` : ''}`);
  }
  return { used: [...used.values()], ignored };
}

/** PX4 tuning parameters that are integers (a file without a type column does not say). */
const PX4_INTEGERS = /^(MC_AIRMODE|MPC_(POS_MODE|USE_HTE|ALT_MODE|YAW_MODE|TILTMAX_LND_EN|LAND_RC_HELP|COL_PREV_\w+|HOLD_DZ_EN)|IMU_GYRO_(DNF_EN|DNF_HMC|RATEMAX|FFT_\w+))$/u;

/** The lab's PX4 parameters with a team's tuning over them. */
export function withPx4Tuning(base: Px4Param[], team: TeamParams | null): Px4Param[] {
  if (!team) return base;
  const out = new Map(base.map((p) => [p.id, p]));
  for (const p of team.used) out.set(p.id, { id: p.id, value: p.value, type: p.type ?? (PX4_INTEGERS.test(p.id) ? 'int32' : 'real32') });
  return [...out.values()];
}

/** An ArduPilot defaults file: the lab's parameters, then a team's tuning. */
export function arduPilotParamFile(dyn: DynParams, team: TeamParams | null): string {
  const out = new Map(arduPilotLabParams(dyn));
  for (const p of team?.used ?? []) out.set(p.id, p.value);
  return `${[...out].map(([k, v]) => `${k} ${v}`).join('\n')}\n`;
}
