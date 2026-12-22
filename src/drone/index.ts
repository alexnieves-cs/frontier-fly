/**
 * Bring your own drone: a drone file (drones/drone.schema.json) describes the airframe, battery, limits,
 * sensors, standing faults and world overrides a flight uses. drones/frontier-ducted.json is the default,
 * and shared/airframe.ts reads it, so the constants every published score was flown with live in that file.
 *
 * `validateDrone` checks a parsed file against the schema and a few physical rules; `applyDrone` turns a
 * drone into the env's episode settings. Flying the default file changes nothing: every value it sets is
 * the value the env used before drone files existed, bit for bit (tests/unit/drone.test.ts and the
 * determinism check). docs/DRONES.md has the field guide.
 */
import crazyflieJson from '../../drones/crazyflie-21.json';
import defaultJson from '../../drones/frontier-ducted.json';
import heavyJson from '../../drones/heavy-inspector.json';
import microJson from '../../drones/micro-whoop.json';
import droneSchemaJson from '../../drones/drone.schema.json';
import { validateJsonSchema, type JsonSchema, type SchemaIssue } from '../mission/schemaValidate';
import { LIDAR_H, LIDAR_MAX } from '../shared/constants';
import { RNG } from '../shared/rng';
import * as fdlibm from '../shared/fdlibm';
import { DEFAULT_BATTERY, type BatteryConfig } from '../mission/autonomy/battery';
import type { DynParams, EpisodeConfig, NoiseParams, RangeFalloff } from '../shared/types';
import { dynParamsFor } from '../sim/dynamics/dr';
import { lightingPreset, type LightingPreset } from '../sim/lighting';

/** Version of the drone file format (drones/drone.schema.json). */
export const DRONE_SCHEMA_VERSION = 1;

export interface DroneAirframe {
  massKg: number;
  inertiaKgM2: [number, number, number];
  armM: number;
  propDiameterM: number;
  ductWallM?: number;
  collisionRadiusM: number;
  motorTauS: number;
  thrustToWeight: number;
  dragLinear: [number, number, number];
  dragQuadratic: [number, number, number];
  inducedDrag?: number;
  /** Tune the flight controller to this drone: rate gains to its inertia, and a tenth of full thrust kept for staying level. Off, it keeps the default drone's. */
  tunedController?: boolean;
  dragAreaM2: number;
  crashSpeedMps: number;
}

export interface DroneBattery {
  cells: number;
  mAh: number;
  nominalV: number;
  capacityWh: number;
  usableFraction?: number;
  avionicsW?: number;
  thrustLossAtEmpty?: number;
}

export interface DroneLimits {
  maxSpeedH: number;
  maxSpeedV: number;
  maxYawRate: number;
}

export interface DroneNoise {
  lidarSigmaM?: number;
  lidarDropout?: number;
  gyroSigma?: number;
  accelSigma?: number;
  baroSigmaM?: number;
  latencyTicks?: number;
  lidarFalloff?: RangeFalloff;
  lidarLagTicks?: number;
}

export interface DroneSensors {
  lidarRangeM: number;
  noise?: DroneNoise;
}

export interface DroneFaults {
  motorThrust?: [number, number, number, number];
  deadLidarRays?: number[];
}

export interface DroneWorld {
  windMps?: number;
  lighting?: LightingPreset;
}

/** A drone file, parsed and checked (drones/drone.schema.json). */
export interface DroneConfig {
  schemaVersion: 1;
  id: string;
  name: string;
  description?: string;
  airframe: DroneAirframe;
  battery: DroneBattery;
  limits: DroneLimits;
  sensors: DroneSensors;
  faults?: DroneFaults;
  world?: DroneWorld;
}

/** What the env does differently for a drone: the parts of a drone file that are not DynParams, noise or energy. */
export interface VehicleConfig {
  /** Collision sphere radius, m. */
  radiusM: number;
  /** Lidar returns beyond this read as no return, m (at most LIDAR_MAX). */
  lidarRangeM: number;
  /** Vertical speed a full action asks for, m/s. */
  speedV: number;
  /** Yaw rate a full action asks for, rad/s. */
  yawRate: number;
  /** Per-motor thrust authority (quadrotor only). */
  motorThrust: [number, number, number, number];
  /** Ring rays that never return. */
  deadLidarRays: number[];
  /** Share of full thrust gone when the usable battery is spent; thrust falls in step with the energy used. */
  thrustLossAtEmpty?: number;
}

export interface DroneIssue {
  /** Where in the file, e.g. `airframe.massKg`; empty for the whole file. */
  path: string;
  message: string;
}

export type DroneValidation = { ok: true; drone: DroneConfig; issues: [] } | { ok: false; issues: DroneIssue[] };

export const droneSchema = droneSchemaJson as unknown as JsonSchema;

const DEFAULT_USABLE = 0.85;
const DEFAULT_AVIONICS_W = 8;

function schemaIssue(i: SchemaIssue): DroneIssue {
  return { path: i.path, message: i.message };
}

/** Physical rules a schema cannot say. */
function ruleIssues(d: DroneConfig): DroneIssue[] {
  const out: DroneIssue[] = [];
  const a = d.airframe;
  const reach = a.armM + a.propDiameterM / 2;
  if (a.collisionRadiusM < reach - 1e-9) {
    out.push({ path: 'airframe.collisionRadiusM', message: `Must be at least armM + propDiameterM / 2 = ${reach.toFixed(3)} m, or the props reach outside the collision sphere.` });
  }
  const rated = (d.battery.mAh * d.battery.nominalV) / 1000;
  if (Math.abs(rated - d.battery.capacityWh) > 0.1 * rated) {
    out.push({ path: 'battery.capacityWh', message: `Is more than 10% away from mAh x nominalV / 1000 = ${rated.toFixed(2)} Wh.` });
  }
  const rays = d.faults?.deadLidarRays ?? [];
  if (new Set(rays).size !== rays.length) out.push({ path: 'faults.deadLidarRays', message: 'Lists a ray twice.' });
  return out;
}

/**
 * Check a parsed drone file. Returns the drone with every issue fixed, or the list of issues, each with
 * the field it is about and what to change.
 */
export function validateDrone(data: unknown): DroneValidation {
  const issues = validateJsonSchema(data, droneSchema).map(schemaIssue);
  if (issues.length) return { ok: false, issues };
  const drone = data as DroneConfig;
  const rules = ruleIssues(drone);
  if (rules.length) return { ok: false, issues: rules };
  return { ok: true, drone, issues: [] };
}

/** An invalid drone file: `issues` says what to change. */
export class DroneFileError extends Error {
  constructor(
    readonly issues: DroneIssue[],
    readonly source = 'drone file',
  ) {
    super(`${source} is not a valid drone: ${issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join(' ')}`);
    this.name = 'DroneFileError';
  }
}

/** Parse and check a drone file's text (or an already parsed object). Throws DroneFileError when it is not valid. */
export function parseDrone(input: string | unknown, source?: string): DroneConfig {
  let data: unknown = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch (e) {
      throw new DroneFileError([{ path: '', message: `Is not JSON (${(e as Error).message}).` }], source);
    }
  }
  const v = validateDrone(data);
  if (!v.ok) throw new DroneFileError(v.issues, source);
  return v.drone;
}

/** The drones that ship with frontier-fly, by id: the default, two examples and one measured from real flights (drones/*.json). */
export const DRONES: Readonly<Record<string, DroneConfig>> = Object.freeze(
  Object.fromEntries([defaultJson, microJson, heavyJson, crazyflieJson].map((j) => {
    const d = parseDrone(j, `drones/${(j as { id: string }).id}.json`);
    return [d.id, d];
  })),
);

/** The airframe every published score was flown with (drones/frontier-ducted.json). */
export const DEFAULT_DRONE: DroneConfig = DRONES['frontier-ducted']!;

/** The quadrotor's rigid-body parameters for a drone (sim/dynamics/dr.ts dynParamsFor). */
export function droneDynParams(d: DroneConfig): DynParams {
  return dynParamsFor({ ...d.airframe, inertia: d.airframe.inertiaKgM2 });
}

/** The energy model (mission/autonomy/battery.ts) priced on a drone's mass, props, drag and pack. */
export function droneEnergyModel(d: DroneConfig, base: BatteryConfig): BatteryConfig {
  return {
    ...base,
    massKg: d.airframe.massKg,
    rotorDiameterM: d.airframe.propDiameterM,
    cdaM2: d.airframe.dragAreaM2,
    capacityWh: d.battery.capacityWh,
    usableFraction: d.battery.usableFraction ?? DEFAULT_USABLE,
    avionicsW: d.battery.avionicsW ?? DEFAULT_AVIONICS_W,
  };
}

export function droneVehicle(d: DroneConfig): VehicleConfig {
  const t = d.faults?.motorThrust ?? [1, 1, 1, 1];
  return {
    radiusM: d.airframe.collisionRadiusM,
    lidarRangeM: Math.min(LIDAR_MAX, d.sensors.lidarRangeM),
    speedV: d.limits.maxSpeedV,
    yawRate: d.limits.maxYawRate,
    motorThrust: [t[0], t[1], t[2], t[3]],
    deadLidarRays: [...(d.faults?.deadLidarRays ?? [])].filter((r) => r >= 0 && r < LIDAR_H).sort((x, y) => x - y),
    ...(d.battery.thrustLossAtEmpty ? { thrustLossAtEmpty: d.battery.thrustLossAtEmpty } : {}),
  };
}

function droneNoise(n: DroneNoise, lowLightImu: number): NoiseParams {
  return {
    gyroSigma: n.gyroSigma ?? 0,
    accelSigma: n.accelSigma ?? 0,
    biasRW: 0,
    baroSigma: n.baroSigmaM ?? 0,
    lidarSigma: n.lidarSigmaM ?? 0,
    lidarDropout: n.lidarDropout ?? 0,
    latencyTicks: n.latencyTicks ?? 0,
    ...(n.lidarFalloff ? { lidarFalloff: { ...n.lidarFalloff } } : {}),
    ...(n.lidarLagTicks ? { lidarLagTicks: n.lidarLagTicks } : {}),
    lowLightImu,
  };
}

/** Where `applyDrone` needs the task's say. */
export interface DroneTaskContext {
  /** The task's own horizontal speed, m/s; the drone flies min(this, limits.maxSpeedH). */
  speedH: number;
  /** The flight's seed: the wind direction of a world.windMps override is drawn from it. */
  seed: number;
  /** Rooms in the building, for a lighting override. */
  nRooms: number;
}

/**
 * Put a drone into an episode's settings, in place. `cfg.dyn` is taken as the airframe to randomize from
 * when the task randomizes dynamics, so call this before sampling (bench/run.ts does). Setting the
 * default drone leaves every number the env reads as it was.
 */
export function applyDrone(cfg: EpisodeConfig, d: DroneConfig, task: DroneTaskContext): EpisodeConfig {
  cfg.dyn = droneDynParams(d);
  cfg.energyModel = droneEnergyModel(d, cfg.energyModel ?? DEFAULT_BATTERY);
  cfg.crashSpeed = d.airframe.crashSpeedMps;
  cfg.speedH = Math.min(task.speedH, d.limits.maxSpeedH);
  cfg.vehicle = droneVehicle(d);
  const w = d.world;
  if (w?.lighting) cfg.lighting = lightingPreset(w.lighting, task.nRooms);
  if (w?.windMps !== undefined) {
    const a = new RNG(task.seed, 'drone-wind').next() * Math.PI * 2;
    cfg.wind = w.windMps === 0 ? [0, 0] : [fdlibm.cos(a) * w.windMps, fdlibm.sin(a) * w.windMps];
  }
  return cfg;
}

/** Fixed noise from a drone file, if it sets any; call after a task has drawn its own. */
export function applyDroneNoise(cfg: EpisodeConfig, d: DroneConfig): EpisodeConfig {
  if (d.sensors.noise) cfg.noise = droneNoise(d.sensors.noise, cfg.noise.lowLightImu);
  return cfg;
}

/** A one-line summary for logs and the CLI. */
export function describeDrone(d: DroneConfig): string {
  const a = d.airframe;
  return `${d.name} (${d.id}): ${(a.massKg * 1000).toFixed(0)} g, ${(a.collisionRadiusM * 100).toFixed(1)} cm radius, ${d.limits.maxSpeedH} m/s, ${d.sensors.lidarRangeM} m lidar, ${d.battery.capacityWh} Wh`;
}
