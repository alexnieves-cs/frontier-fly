import droneFile from '../../drones/frontier-ducted.json';

/**
 * The default airframe, read from its drone file (drones/frontier-ducted.json): the rigid-body dynamics
 * and flight controller (sim/dynamics), the collision sphere (shared/constants.ts DRONE_RADIUS), the
 * battery and energy model (mission/autonomy/battery.ts) and the 3D mesh (viz/droneMesh.ts) all start
 * from it. Any other drone file (src/drone, docs/DRONES.md) can replace it for a flight.
 *
 * It is a ducted indoor quad of the size and mass of a 2022 ducted cinewhoop (published specs):
 * 410 g takeoff weight, 180 x 180 x 80 mm with ducts, 2.9-inch props, 4S 2420 mAh / 35.71 Wh pack,
 * 18 min rated flight time. A ducted frame is the airframe class built to fly through a 1 m doorway
 * and bump a wall at walking pace (the crash rule, shared/constants.ts CRASH_SPEED).
 *
 * Where frontier-fly departs from that reference: mass is 40 g over it for the lidar ring and the
 * onboard computer; the collision radius is arm + prop radius + duct wall (0.144 m) rounded up, where
 * the reference frame's half-diagonal is 0.127 m; drag area is about 0.015 m^2 of frontal area
 * (180 x 80 mm) at Cd ~1 for a bluff ducted body. PX4 SITL runs its own stock model (px4/quad.ts IRIS)
 * when PX4 flies the exported mission plans; that model belongs to PX4's simulator, not to this airframe.
 */
const a = droneFile.airframe;
const b = droneFile.battery;

export const AIRFRAME = {
  /** All-up mass, kg. */
  massKg: a.massKg,
  /** Body inertia about x, y, z, kg m^2 (a 0.45 kg X frame with 0.1 m arms). */
  inertia: [a.inertiaKgM2[0]!, a.inertiaKgM2[1]!, a.inertiaKgM2[2]!] as readonly [number, number, number],
  /** Motor axis to frame center, m (a 200 mm motor-to-motor diagonal). */
  armM: a.armM,
  /** Propeller diameter, m (3 inch). */
  propDiameterM: a.propDiameterM,
  /** Duct wall plus clearance around each prop, m. */
  ductWallM: a.ductWallM,
  /** Radius of the sphere every collision and clearance check uses, m. */
  collisionRadiusM: a.collisionRadiusM,
  /** First-order motor lag, s. */
  motorTauS: a.motorTauS,
  /** Full-throttle thrust over weight: rotors hover at 700 rad/s and top out at 1100. */
  thrustToWeight: a.thrustToWeight,
  /** Linear and quadratic body drag, N per m/s and per (m/s)^2. */
  dragLinear: [a.dragLinear[0]!, a.dragLinear[1]!, a.dragLinear[2]!] as readonly [number, number, number],
  dragQuadratic: [a.dragQuadratic[0]!, a.dragQuadratic[1]!, a.dragQuadratic[2]!] as readonly [number, number, number],
  /** Battery: 4S LiPo, the reference pack. */
  pack: { cells: b.cells, mAh: b.mAh, nominalV: b.nominalV, capacityWh: b.capacityWh, usableFraction: b.usableFraction, avionicsW: b.avionicsW } as const,
  /** Parasite drag area, m^2. */
  cdaM2: a.dragAreaM2,
  /** A contact faster than this is a crash, m/s (shared/constants.ts CRASH_SPEED). */
  crashSpeedMps: a.crashSpeedMps,
};

/** Total rotor count. */
export const ROTORS = 4;
