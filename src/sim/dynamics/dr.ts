import type { DynParams, NoiseParams } from '../../shared/types';
import { AIRFRAME } from '../../shared/airframe';
import { GRAVITY } from '../../shared/constants';
import type { RNG } from '../../shared/rng';

/** Rotor speed at full throttle in the quadrotor model, rad/s (controller.ts and quad.ts MOTOR_MAX). */
const MOTOR_MAX = 1100;
/** Yaw reaction torque per newton of rotor thrust. */
const YAW_TORQUE_RATIO = 0.02;

function cloneDyn(base: DynParams): DynParams {
  return {
    mass: base.mass,
    inertia: [base.inertia[0], base.inertia[1], base.inertia[2]],
    arm: base.arm,
    kf: base.kf,
    km: base.km,
    motorTau: base.motorTau,
    dragLin: [base.dragLin[0], base.dragLin[1], base.dragLin[2]],
    dragQuad: [base.dragQuad[0], base.dragQuad[1], base.dragQuad[2]],
    ...(base.inducedDrag === undefined ? {} : { inducedDrag: base.inducedDrag }),
    ...(base.rateGain === undefined ? {} : { rateGain: base.rateGain }),
  };
}

function scalePos(rng: RNG, value: number, scale: number): number {
  const factor = 1 + rng.range(-0.2, 0.2) * scale;
  const out = value * factor;
  return out > 1e-9 ? out : 1e-9;
}

/** What `dynParamsFor` reads from an airframe: the fields of a drone file's `airframe` (drones/drone.schema.json). */
export interface AirframeDynamics {
  massKg: number;
  inertia: readonly [number, number, number];
  armM: number;
  motorTauS: number;
  thrustToWeight: number;
  dragLinear: readonly [number, number, number];
  dragQuadratic: readonly [number, number, number];
  inducedDrag?: number;
  tunedController?: boolean;
}

/**
 * Rigid-body parameters of an airframe. Rotors hover at MOTOR_MAX / sqrt(thrustToWeight) rad/s; the
 * default's thrust-to-weight of (1100 / 700)^2 puts that at exactly 700 rad/s.
 */
export function dynParamsFor(a: AirframeDynamics): DynParams {
  const hoverW = MOTOR_MAX / Math.sqrt(a.thrustToWeight);
  const kf = (a.massKg * GRAVITY) / 4 / (hoverW * hoverW);
  return {
    mass: a.massKg,
    inertia: [a.inertia[0], a.inertia[1], a.inertia[2]],
    arm: a.armM,
    kf,
    km: kf * YAW_TORQUE_RATIO,
    motorTau: a.motorTauS,
    dragLin: [a.dragLinear[0], a.dragLinear[1], a.dragLinear[2]],
    dragQuad: [a.dragQuadratic[0], a.dragQuadratic[1], a.dragQuadratic[2]],
    ...(a.inducedDrag === undefined ? {} : { inducedDrag: a.inducedDrag }),
    ...(a.tunedController ? { rateGain: a.inertia[0] / AIRFRAME.inertia[0] } : {}),
  };
}

/** The default airframe (shared/airframe.ts, drones/frontier-ducted.json); hover rotor speed is 700 rad/s. */
export function defaultDynParams(): DynParams {
  return dynParamsFor(AIRFRAME);
}

export function zeroNoise(): NoiseParams {
  return {
    gyroSigma: 0,
    accelSigma: 0,
    biasRW: 0,
    baroSigma: 0,
    lidarSigma: 0,
    lidarDropout: 0,
    latencyTicks: 0,
    lowLightImu: 1,
  };
}

/**
 * scale 0 copies `base` and does not draw random numbers.
 * Otherwise mass, kf, km, motorTau, and each drag coefficient are multiplied by
 * (1 + U(-0.2, 0.2) * scale). Inertia scales with mass. Arm is unchanged.
 */
export function sampleDynParams(rng: RNG, base: DynParams, scale: number): DynParams {
  if (scale === 0) return cloneDyn(base);
  const mass = scalePos(rng, base.mass, scale);
  const ratio = base.mass > 1e-9 ? mass / base.mass : 1;
  return {
    mass,
    inertia: [base.inertia[0] * ratio, base.inertia[1] * ratio, base.inertia[2] * ratio],
    arm: base.arm,
    kf: scalePos(rng, base.kf, scale),
    km: scalePos(rng, base.km, scale),
    motorTau: scalePos(rng, base.motorTau, scale),
    dragLin: [
      scalePos(rng, base.dragLin[0], scale),
      scalePos(rng, base.dragLin[1], scale),
      scalePos(rng, base.dragLin[2], scale),
    ],
    dragQuad: [
      scalePos(rng, base.dragQuad[0], scale),
      scalePos(rng, base.dragQuad[1], scale),
      scalePos(rng, base.dragQuad[2], scale),
    ],
    ...(base.inducedDrag === undefined ? {} : { inducedDrag: base.inducedDrag }),
    ...(base.rateGain === undefined ? {} : { rateGain: base.rateGain }),
  };
}

/**
 * scale 0 is zero noise (lowLightImu is still 1.5 when `lowLight` is set).
 * Does not draw random numbers when scale is 0.
 */
export function sampleNoise(rng: RNG, scale: number, lowLight: boolean): NoiseParams {
  const lowLightImu = lowLight ? 1.5 : 1;
  if (scale === 0) {
    return {
      gyroSigma: 0,
      accelSigma: 0,
      biasRW: 0,
      baroSigma: 0,
      lidarSigma: 0,
      lidarDropout: 0,
      latencyTicks: 0,
      lowLightImu,
    };
  }
  const u = (): number => rng.range(0.5, 2);
  return {
    gyroSigma: 0.01 * u() * scale,
    accelSigma: 0.05 * u() * scale,
    biasRW: 0.001 * u() * scale * lowLightImu,
    baroSigma: 0.1 * u() * scale,
    lidarSigma: 0.02 * u() * scale,
    lidarDropout: 0.01 * u() * scale,
    latencyTicks: scale < 0.5 ? 0 : rng.int(3),
    lowLightImu,
  };
}
