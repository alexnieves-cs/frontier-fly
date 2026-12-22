/**
 * The crash test with a team's own autopilot in the drone.
 *
 * PX4 and ArduPilot do not decide where to go indoors: a pilot (a built-in one, or a team's pilot.py)
 * picks the way and the autopilot flies it, with its own estimator, controllers and tuning. So a flight
 * here is the lab's flight with one part swapped. `AutopilotEnv` is the simulator every pilot flies, but
 * its airframe is the autopilot in SITL steering the drone's rigid body in lockstep
 * (src/px4/px4Dynamics.ts), and `steeredPilot` hands the autopilot the position the pilot believes in.
 * The engine sees an ordinary env and an ordinary pilot, so the same flight record and report come out.
 *
 * How each condition reaches the autopilot:
 * - a draught pushes the rigid body, so its IMU feels it (`draughtAir`);
 * - a weak motor scales that motor's thrust in the rigid body;
 * - indoors there is no GNSS: the autopilot fuses the same pose the pilot flies on as external vision,
 *   so a drifting position, a dead flow sensor or a failed lidar sector reaches both;
 * - lights, people and doors are the env's and need nothing here.
 */
import type { BenchContext, BenchPilot } from '../../bench/pilot';
import type { V3 } from '../../mission/autonomy/contracts';
import type { Px4Link, VisionSource } from '../../mission/autonomy/px4Vehicle';
import { Px4Dynamics } from '../../px4/px4Dynamics';
import { RNG } from '../../shared/rng';
import type { BuildingSpec, DynParams, EpisodeConfig } from '../../shared/types';
import { ExplorerEnv } from '../../sim/env';
import type { SensorFrame } from '../../sim/sensorPlanner';
import type { PhysicsWorld } from '../../sim/world';

/** Acceleration the env gives a drone per m/s of `EpisodeConfig.wind`, 1/s (ExplorerEnv.step). */
export const WIND_PUSH = 0.35;

/** White noise on the external vision, one sigma: what a visual-inertial or lidar odometry adds to the pose, m and m/s. */
export const VISION_POS_SIGMA = 0.03;
export const VISION_VEL_SIGMA = 0.05;
/** A pose that jumps further than this in one tick is flagged to the autopilot as a reset, m. */
const VISION_JUMP = 0.5;

/** Rotor drag when a drone file names none, N per m/s (QuadrotorDynamics). */
const ROTOR_DRAG = 0.02;
/** The least drag a drone feels, 1/s: with none at all no draught could push it. */
const MIN_DRAG = 0.05;

/**
 * The airframe an autopilot flies: `dyn` with its rotor drag counted against the air instead of the
 * ground. The rigid body applies rotor drag to ground speed, and a drone such as crazyflie-21, whose drag
 * is all from its rotors, would feel no draught. In still air the two are the same near hover.
 */
export function airborneDyn(dyn: DynParams): DynParams {
  const rotor = dyn.inducedDrag ?? ROTOR_DRAG;
  const lin = (d: number) => Math.max(d + rotor, MIN_DRAG * dyn.mass);
  return { ...dyn, dragLin: [lin(dyn.dragLin[0]), lin(dyn.dragLin[1]), dyn.dragLin[2]], inducedDrag: 0 };
}

/**
 * The air speed whose drag on a hovering drone equals the push `wind` gives the built-in pilots
 * (WIND_PUSH · wind, m/s²), world frame. The rigid body then feels a force, as in a real draught, where
 * the env's own shortcut nudges the velocity and no accelerometer would notice. `dyn` is the airframe flown (`airborneDyn`).
 */
export function draughtAir(wind: readonly [number, number], dyn: DynParams): V3 {
  const axis = (w: number, lin: number, quad: number): number => {
    const force = Math.abs(w) * WIND_PUSH * dyn.mass;
    if (force === 0) return 0;
    const v = quad > 1e-9 ? (-lin + Math.sqrt(lin * lin + 4 * quad * force)) / (2 * quad) : force / lin;
    return w < 0 ? -v : v;
  };
  return [axis(wind[0], dyn.dragLin[0], dyn.dragQuad[0]), axis(wind[1], dyn.dragLin[1], dyn.dragQuad[1]), 0];
}

/** `link` with this flight's draught (world frame, m/s of air) and motor health on every command. */
export function disturbedLink(link: Px4Link, air: V3, thrust: readonly number[]): Px4Link {
  const windNed: V3 = [air[1], air[0], air[2] === 0 ? 0 : -air[2]];
  return { advance: (cmd) => link.advance({ ...cmd, windNed, thrust }) };
}

/** The external vision an autopilot gets: the pose its pilot flies on, plus odometry noise. */
export class PilotVision {
  private readonly rng: RNG;
  private frame: { pos: V3; vel: readonly [number, number] | null } | null = null;
  private resets = 0;

  constructor(seed: number) {
    this.rng = new RNG(seed >>> 0, 'lab-vision');
  }

  /** The frame the pilot has just been given. */
  observe(f: Pick<SensorFrame, 'pos' | 'vel'>): void {
    const pos: V3 = [f.pos[0], f.pos[1], f.pos[2]];
    const last = this.frame;
    if (last && Math.hypot(pos[0] - last.pos[0], pos[1] - last.pos[1]) > VISION_JUMP) this.resets = (this.resets + 1) & 0xff;
    this.frame = { pos, vel: f.vel ? [f.vel[0], f.vel[1]] : null };
  }

  /** Before the pilot's first frame the drone is at its known take-off point, and vision reads the truth. */
  readonly source: VisionSource = (truth) => {
    const f = this.frame;
    const noise = (sigma: number) => sigma * this.rng.gaussian();
    const pos = f?.pos ?? truth.pos;
    const vel = f?.vel ?? truth.vel;
    return {
      pos: [pos[0] + noise(VISION_POS_SIGMA), pos[1] + noise(VISION_POS_SIGMA), pos[2] + noise(VISION_POS_SIGMA)],
      // The pilot's frame has no climb rate; the range finder the drone lands with gives one.
      vel: [vel[0]! + noise(VISION_VEL_SIGMA), vel[1]! + noise(VISION_VEL_SIGMA), truth.vel[2] + noise(VISION_VEL_SIGMA)],
      posVar: VISION_POS_SIGMA ** 2 + 0.05 ** 2,
      velVar: VISION_VEL_SIGMA ** 2,
      reset: this.resets,
    };
  };
}

/** `pilot`, telling `vision` the pose it is given each step. */
export function steeredPilot(pilot: BenchPilot, vision: PilotVision): BenchPilot {
  const wrapped: BenchPilot = {
    name: pilot.name,
    reset: (ctx: BenchContext) => pilot.reset(ctx),
    act: (obs, frame) => {
      vision.observe(frame);
      return pilot.act(obs, frame);
    },
  };
  if (pilot.protectionLevel) wrapped.protectionLevel = () => pilot.protectionLevel!();
  return wrapped;
}

/** An autopilot hovering at the flight's take-off point, ready to be steered. */
export interface HoveringAutopilot {
  link: Px4Link;
  /** The rigid body's state now. */
  state: ConstructorParameters<typeof Px4Dynamics>[1];
  /** World point of the link's NED origin. */
  origin: V3;
}

/**
 * The lab's simulator with an autopilot flying the drone. Give it the autopilot before each flight
 * (`board`), then let the engine reset and step it like any env. One autopilot flies one flight.
 */
export class AutopilotEnv extends ExplorerEnv {
  private next: { ap: HoveringAutopilot; vision: PilotVision } | null = null;
  /** The airframe of the current flight, with its tracking and estimate errors. */
  airframe: Px4Dynamics | null = null;

  board(ap: HoveringAutopilot, vision: PilotVision): void {
    this.next = { ap, vision };
  }

  override reset(spec: BuildingSpec, seed: number, cfg?: EpisodeConfig, physics?: PhysicsWorld): Float32Array {
    const boarded = this.next;
    if (!boarded) throw new Error('AutopilotEnv.reset: no autopilot on board (each flight needs its own; call board first)');
    if (!cfg) throw new Error('AutopilotEnv.reset needs the flight\'s episode config');
    this.next = null;
    const { ap, vision } = boarded;
    // One env step per command: the rigid body's own small steps happen in the link. The draught and the
    // motors act there too, on the body itself, so the env must not apply its own.
    super.reset(spec, seed, { ...cfg, dynamics: 'kinematic', wind: [0, 0] }, physics);
    const link = disturbedLink(ap.link, draughtAir(cfg.wind, airborneDyn(cfg.dyn)), cfg.vehicle?.motorThrust ?? [1, 1, 1, 1]);
    this.airframe = new Px4Dynamics(link, ap.state, { origin: ap.origin, vision: vision.source });
    return this.useDynamics(this.airframe);
  }
}
