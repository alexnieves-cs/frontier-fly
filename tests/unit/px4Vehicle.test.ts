import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBattery } from '../../src/mission/autonomy/battery';
import type { V3 } from '../../src/mission/autonomy/contracts';
import { PX4_REST_M, Px4Vehicle, type Px4Link, type Px4LinkCommand, type Px4LinkState, type Px4VehicleOptions } from '../../src/mission/autonomy/px4Vehicle';
import { MISSION_QUAD_BRAKING } from '../../src/mission/autonomy/quadVehicle';
import { CONTACT_GAP_SEC, INDOOR_LIMITS, OUTDOOR_LIMITS } from '../../src/mission/autonomy/vehicle';
import { DRONE_RADIUS } from '../../src/shared/constants';
import { generateOutdoor } from '../../src/world/outdoor/generate';
import { initOutdoorPhysics, OutdoorPhysics } from '../../src/world/outdoor/physics';
import { sampleHeight } from '../../src/world/outdoor/terrain';
import type { OutdoorWorld } from '../../src/world/outdoor/types';

type Quat = [number, number, number, number];

const TAU = Math.PI * 2;
const START: V3 = [50, 60, 12];
const DT = 0.05;

/** ENU to NED and back (the same swap both ways). */
const ned = (e: readonly number[]): V3 => [e[1]!, e[0]!, -e[2]!];

/** Body FRD to NED, w x y z, from ZYX Euler angles (heading clockwise from north). */
function nedQuat(roll: number, pitch: number, heading: number): Quat {
  const [cr, sr] = [Math.cos(roll / 2), Math.sin(roll / 2)];
  const [cp, sp] = [Math.cos(pitch / 2), Math.sin(pitch / 2)];
  const [cy, sy] = [Math.cos(heading / 2), Math.sin(heading / 2)];
  return [cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy];
}

function angleDiff(a: number, b: number): number {
  const d = (((a - b) % TAU) + TAU) % TAU;
  return d > Math.PI ? d - TAU : d;
}

/**
 * PX4 stand-in: the plant flies the commanded NED velocity for cmd.dt, starting from cmd.teleport
 * when one is sent. The attitude stays at `q` (level, heading east, unless a test sets it).
 */
class FakeLink implements Px4Link {
  pos: V3 = [0, 0, 0];
  vel: V3 = [0, 0, 0];
  q: Quat = nedQuat(0, 0, Math.PI / 2);
  omega: V3 = [0, 0, 0];
  force: V3 = [0, 0, -9.81];
  simSec = 0;
  readonly cmds: Px4LinkCommand[] = [];

  advance(cmd: Px4LinkCommand): Px4LinkState {
    this.cmds.push({ ...cmd, velNed: [...cmd.velNed], windNed: [...cmd.windNed], thrust: [...cmd.thrust] });
    if (cmd.teleport) this.pos = [...cmd.teleport.posNed];
    this.vel = [...cmd.velNed];
    for (let i = 0; i < 3; i++) this.pos[i] = this.pos[i]! + this.vel[i]! * cmd.dt;
    this.simSec += cmd.dt;
    return this.state();
  }

  state(): Px4LinkState {
    return {
      simSec: this.simSec,
      posNed: [...this.pos],
      velNed: [...this.vel],
      q: [...this.q],
      omegaFrd: [...this.omega],
      specificForceFrd: [...this.force],
      armed: true,
      customMode: 0,
      onGround: false,
      motors: [0.5, 0.5, 0.5, 0.5],
      ekfPosNed: [...this.pos],
      ekfVelNed: [...this.vel],
      landedState: 2,
      timeouts: 0,
    };
  }

  get lastCmd(): Px4LinkCommand {
    return this.cmds[this.cmds.length - 1]!;
  }
}

/** OutdoorPhysics stand-in: open air, except a wall at x = wallX that stops eastward motion. */
function wallPhysics(wallX = Infinity) {
  const moves: { pos: V3; delta: V3 }[] = [];
  const physics = {
    move(pos: V3, delta: V3) {
      moves.push({ pos: [...pos], delta: [...delta] });
      const next: V3 = [pos[0] + delta[0], pos[1] + delta[1], pos[2] + delta[2]];
      if (next[0] > wallX) return { pos: [wallX, next[1], next[2]], hit: true };
      return { pos: next, hit: false };
    },
    cast: () => null,
  } as unknown as OutdoorPhysics;
  return { physics, moves };
}

function setup(opts: Px4VehicleOptions & { wallX?: number; before?: (link: FakeLink) => void } = {}) {
  const link = new FakeLink();
  opts.before?.(link);
  const { physics, moves } = wallPhysics(opts.wallX);
  const battery = createBattery();
  const v = new Px4Vehicle(physics, battery, START, 0, null, link, link.state(), opts);
  return { link, v, moves, battery };
}

function expectV3(actual: readonly number[], expected: readonly number[], digits = 9): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) expect(actual[i]).toBeCloseTo(expected[i]!, digits);
}

describe('Px4Vehicle start', () => {
  it('starts where PX4 reports the plant, NED from the start, with PX4 attitude and rates', () => {
    const first = new FakeLink();
    first.pos = [1, -2, -0.5];
    first.q = nedQuat(0.2, 0.1, 0.7);
    first.omega = [0.01, 0.02, 0.3];
    const { physics } = wallPhysics();
    // The constructor's yaw is PX4's to decide.
    const v = new Px4Vehicle(physics, createBattery(), START, 2, null, first, first.state());
    expect(v.kind).toBe('quad');
    expect(v.braking).toBe(MISSION_QUAD_BRAKING);
    // Without a world the NED origin is the start itself.
    expectV3(v.origin, START);
    expectV3(v.pos, [START[0] - 2, START[1] + 1, START[2] + 0.5]);
    expect(angleDiff(v.yaw, Math.PI / 2 - 0.7)).toBeCloseTo(0, 9);
    expect(v.yaw).toBeGreaterThanOrEqual(0);
    expect(v.yaw).toBeLessThan(TAU);
    expect(v.yawRate).toBeCloseTo(-0.3, 12);
    expect(v.attitude.roll).toBeCloseTo(0.2, 9);
    expect(v.attitude.pitch).toBeCloseTo(-0.1, 9);
    expect(v.last.posNed).toEqual([1, -2, -0.5]);
  });

  it('reads the IMU from the plant in the body FLU frame', () => {
    const { link, v } = setup({
      before: (l) => {
        l.force = [0.5, 0.2, -9.7];
        l.omega = [0.01, 0.02, 0.03];
      },
    });
    expectV3(v.imu().accelBody, [0.5, -0.2, 9.7]);
    expectV3(v.imu().gyroBody, [0.01, -0.02, -0.03]);
    link.force = [-1, 0, -9.81];
    link.omega = [0, 0, -0.4];
    v.step({ vel: [0, 0, 0] }, DT, OUTDOOR_LIMITS);
    expectV3(v.imu().accelBody, [-1, 0, 9.81]);
    expectV3(v.imu().gyroBody, [0, 0, 0.4]);
    expect(v.yawRate).toBeCloseTo(0.4, 12);
  });
});

describe('Px4Vehicle.step', () => {
  it('sends the world velocity command and the wind to PX4 NED, and follows the plant', () => {
    const { link, v, moves, battery } = setup();
    const r = v.step({ vel: [1, 0.5, -0.3] }, DT, OUTDOOR_LIMITS, { wind: [2, -1, 0.5] });
    const c = link.lastCmd;
    // One tick is one advance of the raw tick length.
    expect(link.cmds).toHaveLength(1);
    expect(c.dt).toBe(DT);
    expectV3(c.velNed, [0.5, 1, 0.3]);
    expectV3(c.windNed, [-1, 2, -0.5]);
    expect(c.yawRateDown).toBeCloseTo(0, 12);
    expect(c.teleport).toBeNull();
    expect(c.gpsFix).toBe(true);
    expect(c.ev).toBeNull();
    expectV3(c.thrust, [1, 1, 1, 1]);
    expectV3(v.lastSetpoint, [1, 0.5, -0.3]);

    // The motion PX4 flew went through the world's collision pass.
    expect(moves).toHaveLength(1);
    expectV3(moves[0]!.pos, START);
    expectV3(moves[0]!.delta, [0.05, 0.025, -0.015]);
    expect(v.physicsMoves).toBe(1);
    expectV3(v.pos, [START[0] + 0.05, START[1] + 0.025, START[2] - 0.015]);
    expectV3(v.vel, [1, 0.5, -0.3]);
    expectV3(v.accel, [20, 10, -6]);
    expect(v.tSec).toBeCloseTo(DT, 12);
    expect(v.odometer).toBeCloseTo(Math.hypot(0.05, 0.025, 0.015), 12);
    expect(r).toMatchObject({ collided: false, touching: false, impactSpeed: 0 });
    expect(r.powerW).toBeGreaterThan(0);
    expect(battery.usedPct()).toBeGreaterThan(0);
    expect(v.pose()).toEqual({ pos: v.pos, yaw: v.yaw, vel: v.vel });
  });

  it('caps the horizontal speed by magnitude, keeping the direction, and clamps the climb rate', () => {
    const { link, v } = setup();
    v.step({ vel: [3, 4, 2] }, DT, INDOOR_LIMITS);
    expectV3(v.lastSetpoint, [0.6, 0.8, INDOOR_LIMITS.speedV]);
    expectV3(link.lastCmd.velNed, [0.8, 0.6, -INDOOR_LIMITS.speedV]);
    v.step({ vel: [0.3, -0.4, -2] }, DT, INDOOR_LIMITS);
    expectV3(v.lastSetpoint, [0.3, -0.4, -INDOOR_LIMITS.speedV]);
  });

  it('turns toward a commanded heading the short way, no faster than the yaw rate limit', () => {
    const { link, v } = setup();
    // Heading east: yaw 0.
    expect(angleDiff(v.yaw, 0)).toBeCloseTo(0, 9);
    const rateUp = (cmd: { yaw?: number | null; yawRate?: number }, dt = DT) => {
      v.step({ vel: [0, 0, 0], ...cmd }, dt, INDOOR_LIMITS);
      return -link.lastCmd.yawRateDown;
    };
    // A small error closes over a quarter second at least.
    expect(rateUp({ yaw: 0.1 })).toBeCloseTo(0.4, 9);
    expect(rateUp({ yaw: TAU - 0.1 })).toBeCloseTo(-0.4, 9);
    expect(rateUp({ yaw: 0.1 }, 0.5)).toBeCloseTo(0.2, 9);
    expect(rateUp({ yaw: Math.PI - 0.01 })).toBeCloseTo(INDOOR_LIMITS.yawRate, 12);
    expect(rateUp({ yaw: Math.PI + 0.01 })).toBeCloseTo(-INDOOR_LIMITS.yawRate, 12);
    // An explicit rate wins over a heading, and is clamped too.
    expect(rateUp({ yawRate: 0.3, yaw: 1 })).toBeCloseTo(0.3, 12);
    expect(rateUp({ yawRate: -5 })).toBeCloseTo(-INDOOR_LIMITS.yawRate, 12);
    expect(rateUp({ yaw: null })).toBeCloseTo(0, 12);
    expect(rateUp({})).toBeCloseTo(0, 12);
  });

  it('stops at a wall, counts one contact while it slides, and puts the plant back on the next tick', () => {
    const wallX = START[0] + 0.02;
    const { link, v } = setup({ wallX });
    const r1 = v.step({ vel: [1, 0, 0] }, DT, INDOOR_LIMITS);
    expect(link.cmds[0]!.teleport).toBeNull();
    // PX4 flew 5 cm; the wall let 2 cm through.
    expectV3(v.pos, [wallX, START[1], START[2]]);
    expectV3(v.vel, [0.4, 0, 0]);
    expectV3(v.accel, [8, 0, 0]);
    expect(r1.collided).toBe(true);
    expect(r1.touching).toBe(true);
    expect(r1.impactSpeed).toBeCloseTo(0.6, 9);
    expect(v.contacts).toBe(1);
    expect(v.odometer).toBeCloseTo(0.02, 12);

    // Still pushing into the wall: the plant starts the tick where the wall left it.
    const r2 = v.step({ vel: [1, 0, 0] }, DT, INDOOR_LIMITS);
    const tp = link.cmds[1]!.teleport;
    expect(tp).not.toBeNull();
    expectV3(tp!.posNed, [0, 0.02, 0]);
    expectV3(tp!.velNed, [0, 0.4, 0]);
    expect(r2.touching).toBe(true);
    expect(r2.collided).toBe(false);
    expect(r2.impactSpeed).toBe(0);
    expect(v.contacts).toBe(1);
    expectV3(v.pos, [wallX, START[1], START[2]]);
    expectV3(v.vel, [0, 0, 0]);

    // Backing off clears the contact; the last correction is sent once and not again.
    const r3 = v.step({ vel: [-1, 0, 0] }, DT, INDOOR_LIMITS);
    expect(r3.touching).toBe(false);
    expectV3(link.cmds[2]!.teleport!.posNed, [0, 0.02, 0]);
    expectV3(link.cmds[2]!.teleport!.velNed, [0, 0, 0]);
    expectV3(v.pos, [wallX - 0.05, START[1], START[2]]);
    v.step({ vel: [0, 0, 0] }, DT, INDOOR_LIMITS);
    expect(link.cmds[3]!.teleport).toBeNull();

    // A new contact after the gap is a new event.
    const ticks = Math.ceil(CONTACT_GAP_SEC / DT) + 1;
    for (let i = 0; i < ticks; i++) v.step({ vel: [0, 0, 0] }, DT, INDOOR_LIMITS);
    const r4 = v.step({ vel: [1, 0, 0] }, 2 * DT, INDOOR_LIMITS);
    expect(r4.collided).toBe(true);
    expect(v.contacts).toBe(2);
  });

  it('flies on external vision while GNSS is denied', () => {
    const seen: { pos: V3; vel: V3; tSec: number }[] = [];
    let blind = false;
    const { link, v } = setup({
      gnssDenied: (p) => p[0] > START[0] + 0.04,
      vision: (truth) => {
        seen.push({ pos: [...truth.pos], vel: [...truth.vel], tSec: truth.tSec });
        if (blind) return null;
        return { pos: [truth.pos[0] + 0.3, truth.pos[1], truth.pos[2] - 0.2], vel: [0.9, 0.1, 0], posVar: 0.02, velVar: 0.05, reset: 1 };
      },
    });
    // Outside: GNSS, no vision.
    v.step({ vel: [1, 0, 0] }, DT, INDOOR_LIMITS);
    expect(link.lastCmd.gpsFix).toBe(true);
    expect(link.lastCmd.ev).toBeNull();
    expect(v.lastDenied).toBe(false);
    expect(v.lastVision).toBe(false);
    expect(seen).toHaveLength(0);

    // Past the line: no fix, and the onboard estimate goes to PX4, NED from the origin.
    const before: V3 = [v.pos[0], v.pos[1], v.pos[2]];
    v.step({ vel: [1, 0, 0] }, DT, INDOOR_LIMITS);
    const c = link.lastCmd;
    expect(c.gpsFix).toBe(false);
    expect(c.ev).not.toBeNull();
    expectV3(c.ev!.posNed, ned([before[0] + 0.3 - START[0], before[1] - START[1], before[2] - 0.2 - START[2]]));
    expectV3(c.ev!.velNed, [0.1, 0.9, 0]);
    expect(c.ev).toMatchObject({ posVar: 0.02, velVar: 0.05, reset: 1 });
    expectV3(seen[0]!.pos, before);
    expectV3(seen[0]!.vel, [1, 0, 0]);
    expect(seen[0]!.tSec).toBeCloseTo(DT, 12);
    expect(v.lastDenied).toBe(true);
    expect(v.lastVision).toBe(true);
    expect(v.deniedTicks).toBe(1);
    expect(v.visionTicks).toBe(1);

    // The estimator has nothing this tick: still denied, nothing sent.
    blind = true;
    v.step({ vel: [1, 0, 0] }, DT, INDOOR_LIMITS);
    expect(link.lastCmd.gpsFix).toBe(false);
    expect(link.lastCmd.ev).toBeNull();
    expect(v.lastVision).toBe(false);
    expect(v.deniedTicks).toBe(2);
    expect(v.visionTicks).toBe(1);
  });

  it('loses the fix with no vision to fall back on, and ignores vision while GNSS is fine', () => {
    const denied = setup({ gnssDenied: () => true });
    denied.v.step({ vel: [0, 0, 0] }, DT, INDOOR_LIMITS);
    expect(denied.link.lastCmd.gpsFix).toBe(false);
    expect(denied.link.lastCmd.ev).toBeNull();
    expect(denied.v.deniedTicks).toBe(1);
    expect(denied.v.visionTicks).toBe(0);

    let calls = 0;
    const open = setup({ vision: () => (calls++, null) });
    open.v.step({ vel: [0, 0, 0] }, DT, INDOOR_LIMITS);
    expect(open.link.lastCmd.gpsFix).toBe(true);
    expect(calls).toBe(0);
    expect(open.v.deniedTicks).toBe(0);
  });

  it('passes per-motor thrust authority to PX4, clamped to 0..1, and leaves the speed caps to PX4', () => {
    const { link, v } = setup();
    v.setThrustAuthority(0.7);
    v.step({ vel: [1, 0, 0] }, DT, INDOOR_LIMITS);
    expectV3(link.lastCmd.thrust, [0.7, 0.7, 0.7, 0.7]);
    // The kinematic airframe would slow to 0.7 m/s; PX4 is asked for the full setpoint.
    expectV3(v.lastSetpoint, [1, 0, 0]);
    v.setThrustAuthority([1, 0.5, 2, -1]);
    v.step({ vel: [0, 0, 0] }, DT, INDOOR_LIMITS);
    expectV3(link.lastCmd.thrust, [1, 0.5, 1, 0]);
    v.setThrustAuthority([0.3]);
    v.step({ vel: [0, 0, 0] }, DT, INDOOR_LIMITS);
    expectV3(link.lastCmd.thrust, [0.3, 1, 1, 1]);
  });
});

describe('Px4Vehicle in an outdoor world', () => {
  let world: OutdoorWorld;
  let physics: OutdoorPhysics;

  beforeAll(async () => {
    await initOutdoorPhysics();
    world = generateOutdoor({ seed: 20 });
    physics = new OutdoorPhysics(world);
  });

  afterAll(() => physics.free());

  it('puts the NED origin on the ground under the start, the plant resting just over it', () => {
    // The mission home pose is 1.7 m over the pad; PX4 boots on the ground.
    const start: V3 = [world.spawn[0], world.spawn[1], world.spawn[2] + 1.7];
    const link = new FakeLink();
    const v = new Px4Vehicle(physics, createBattery(), start, 0, world, link, link.state());
    const ground = sampleHeight(world.terrain, start[0], start[1]);
    expect(PX4_REST_M).toBeCloseTo(DRONE_RADIUS + 0.05, 12);
    expectV3(v.origin, [start[0], start[1], ground + PX4_REST_M]);
    expectV3(v.pos, v.origin);
  });

  it('takes the open-air fast path aloft and follows the plant', () => {
    const start: V3 = [world.spawn[0], world.spawn[1], world.spawn[2]];
    const link = new FakeLink();
    link.pos = [0, 0, -25];
    const v = new Px4Vehicle(physics, createBattery(), start, 0, world, link, link.state());
    const at: V3 = [v.pos[0], v.pos[1], v.pos[2]];
    for (let i = 0; i < 10; i++) v.step({ vel: [1, 0.5, 0] }, DT, OUTDOOR_LIMITS);
    expect(v.freeMoves).toBe(10);
    expect(v.physicsMoves).toBe(0);
    expect(v.contacts).toBe(0);
    expectV3(v.pos, [at[0] + 0.5, at[1] + 0.25, at[2]]);
    expect(link.cmds.every((c) => c.teleport === null)).toBe(true);
  });
});
