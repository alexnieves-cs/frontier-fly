import { describe, expect, it } from 'vitest';
import type { V3 } from '../../src/mission/autonomy/contracts';
import type { Px4Link, Px4LinkCommand, Px4LinkState, VisionSource } from '../../src/mission/autonomy/px4Vehicle';
import { LINK_STEP_US } from '../../src/px4/missionLink';
import { Px4Dynamics } from '../../src/px4/px4Dynamics';
import { rotate } from '../../src/px4/quad';
import { MAX_SPEED_H, MAX_SPEED_V, MAX_YAW_RATE } from '../../src/shared/constants';
import type { DroneState } from '../../src/shared/types';
import { defaultDynParams } from '../../src/sim/dynamics/dr';

type Quat = [number, number, number, number];

const STEP_S = LINK_STEP_US / 1e6;
const TAU = Math.PI * 2;
const ORIGIN: V3 = [10, 20, 3];
/** Digits to match a value that went through the Float32Array command. */
const F32 = 6;

/** NED to ENU and back (the same swap both ways). */
const enu = (n: readonly number[]): V3 => [n[1]!, n[0]!, -n[2]!];
const ned = enu;

/** Body FRD to NED, w x y z, from ZYX Euler angles (heading clockwise from north). */
function nedQuat(roll: number, pitch: number, heading: number): Quat {
  const [cr, sr] = [Math.cos(roll / 2), Math.sin(roll / 2)];
  const [cp, sp] = [Math.cos(pitch / 2), Math.sin(pitch / 2)];
  const [cy, sy] = [Math.cos(heading / 2), Math.sin(heading / 2)];
  return [cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy];
}

/** Smallest signed difference between two angles. */
function angleDiff(a: number, b: number): number {
  const d = (((a - b) % TAU) + TAU) % TAU;
  return d > Math.PI ? d - TAU : d;
}

/**
 * PX4 stand-in: the plant flies the commanded NED velocity (times `gain`) for cmd.dt, starting from
 * cmd.teleport when one is sent. Its heading follows the yaw rate command unless `q` pins the attitude.
 */
class FakeLink implements Px4Link {
  pos: V3 = [0, 0, 0];
  vel: V3 = [0, 0, 0];
  /** Heading, rad clockwise from north. */
  heading = 0;
  /** A fixed attitude to report instead of the heading. */
  q: Quat | null = null;
  /** PX4's position estimate minus the truth, NED. */
  ekfOffset: V3 = [0, 0, 0];
  gain = 1;
  motors: Quat = [0.4, 0.5, 0.6, 0.7];
  simSec = 0;
  readonly cmds: Px4LinkCommand[] = [];

  advance(cmd: Px4LinkCommand): Px4LinkState {
    this.cmds.push({ ...cmd, velNed: [...cmd.velNed], thrust: [...cmd.thrust] });
    if (cmd.teleport) {
      this.pos = [...cmd.teleport.posNed];
      this.vel = [...cmd.teleport.velNed];
    }
    this.vel = [cmd.velNed[0] * this.gain, cmd.velNed[1] * this.gain, cmd.velNed[2] * this.gain];
    for (let i = 0; i < 3; i++) this.pos[i] = this.pos[i]! + this.vel[i]! * cmd.dt;
    this.heading += cmd.yawRateDown * cmd.dt;
    this.simSec += cmd.dt;
    return this.state();
  }

  state(): Px4LinkState {
    const q = this.q ?? nedQuat(0, 0, this.heading);
    return {
      simSec: this.simSec,
      posNed: [...this.pos],
      velNed: [...this.vel],
      q: [...q],
      omegaFrd: [0, 0, 0],
      specificForceFrd: [0, 0, -9.81],
      armed: true,
      customMode: 0,
      onGround: false,
      motors: [...this.motors],
      ekfPosNed: [this.pos[0] + this.ekfOffset[0], this.pos[1] + this.ekfOffset[1], this.pos[2] + this.ekfOffset[2]],
      ekfVelNed: [...this.vel],
      landedState: 2,
      timeouts: 0,
    };
  }

  get lastCmd(): Px4LinkCommand {
    return this.cmds[this.cmds.length - 1]!;
  }
}

function droneState(): DroneState {
  return { pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, t: 0, quat: [0, 0, 0, 1], motors: new Float32Array(4), roll: 0, pitch: 0 };
}

/** A Px4Dynamics reset on a fresh env state. `heading` pins the attitude (yaw = π/2 − heading) unless null. */
function setup(opts: { heading?: number | null; vision?: VisionSource; before?: (link: FakeLink) => void } = {}) {
  const link = new FakeLink();
  const heading = opts.heading === undefined ? Math.PI / 2 : opts.heading;
  if (heading !== null) link.q = nedQuat(0, 0, heading);
  opts.before?.(link);
  const dyn = new Px4Dynamics(link, link.state(), { origin: ORIGIN, vision: opts.vision });
  const s = droneState();
  dyn.reset(s, defaultDynParams());
  return { link, dyn, s };
}

const cmd = (vx: number, vy: number, vz: number, rate: number) => new Float32Array([vx, vy, vz, rate]);

function expectV3(actual: readonly number[], expected: readonly number[], digits = 9): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) expect(actual[i]).toBeCloseTo(expected[i]!, digits);
}

describe('Px4Dynamics state from PX4', () => {
  it('has no state before reset and refuses to step', () => {
    const link = new FakeLink();
    const dyn = new Px4Dynamics(link, link.state(), { origin: ORIGIN });
    expect(dyn.state).toBeNull();
    expect(() => dyn.step(cmd(0, 0, 0, 0), 0.05)).toThrow('Px4Dynamics.step before reset');
    expect(link.cmds).toHaveLength(0);
  });

  it('writes the first PX4 state into the env state on reset: NED from the origin becomes ENU world', () => {
    const { dyn, s } = setup({
      before: (link) => {
        link.pos = [1, 2, -0.5];
        link.vel = [0.3, -0.2, 0.1];
      },
    });
    expect(dyn.state).toBe(s);
    // 1 m north, 2 m east, 0.5 m up of the origin.
    expectV3(s.pos, [12, 21, 3.5]);
    expectV3(s.vel, [-0.2, 0.3, -0.1]);
    // Heading east is yaw 0, level.
    expect(angleDiff(s.yaw, 0)).toBeCloseTo(0, 9);
    expect(s.roll).toBeCloseTo(0, 9);
    expect(s.pitch).toBeCloseTo(0, 9);
    expectV3(s.quat, [0, 0, 0, 1]);
    expectV3(Array.from(s.motors), [0.4, 0.5, 0.6, 0.7], 6);
    expect(s.t).toBe(0);
  });

  it('gives a state with too few motor slots four of them', () => {
    const link = new FakeLink();
    const dyn = new Px4Dynamics(link, link.state(), { origin: ORIGIN });
    const s = droneState();
    s.motors = new Float32Array(0);
    dyn.reset(s, defaultDynParams());
    expect(s.motors).toHaveLength(4);
    expectV3(Array.from(s.motors), [0.4, 0.5, 0.6, 0.7], 6);
  });

  it('turns heading clockwise from north into yaw counter-clockwise from east, in [0, 2π)', () => {
    const cases: [number, number][] = [
      [0, Math.PI / 2],
      [Math.PI / 2, 0],
      [Math.PI, (3 * Math.PI) / 2],
      [-Math.PI / 2, Math.PI],
      [(3 * Math.PI) / 4, (7 * Math.PI) / 4],
      [0.3, Math.PI / 2 - 0.3],
    ];
    for (const [heading, yaw] of cases) {
      const { s } = setup({ heading });
      expect(s.yaw).toBeGreaterThanOrEqual(0);
      expect(s.yaw).toBeLessThan(TAU);
      expect(angleDiff(s.yaw, yaw)).toBeCloseTo(0, 9);
      // Level at any heading: the env quaternion is a pure turn about up.
      expectV3(s.quat, [0, 0, Math.sin(s.yaw / 2), Math.cos(s.yaw / 2)]);
    }
  });

  it('keeps roll right-wing-down positive and makes pitch positive nose down', () => {
    const { s } = setup({ heading: null, before: (link) => (link.q = nedQuat(0.2, 0.1, 0.7)) });
    expect(s.roll).toBeCloseTo(0.2, 9);
    // FRD pitch 0.1 is nose up.
    expect(s.pitch).toBeCloseTo(-0.1, 9);
    expect(angleDiff(s.yaw, Math.PI / 2 - 0.7)).toBeCloseTo(0, 9);
  });

  it('writes a body-to-world quaternion that points the body axes where PX4 says they point', () => {
    const attitudes: [number, number, number][] = [
      [0, 0, 1.1],
      [0.3, 0, 0],
      [0, -0.4, 2.5],
      [0.25, 0.15, -1.9],
      [-0.6, 0.5, 3],
    ];
    for (const [roll, pitch, heading] of attitudes) {
      const q = nedQuat(roll, pitch, heading);
      const { s } = setup({ heading: null, before: (link) => (link.q = q) });
      expect(Math.hypot(...s.quat)).toBeCloseTo(1, 9);
      const envQ: Quat = [s.quat[3], s.quat[0], s.quat[1], s.quat[2]];
      // FLU forward, left and up are FRD forward, -right and -down.
      expectV3(rotate(envQ, [1, 0, 0]), enu(rotate(q, [1, 0, 0])));
      expectV3(rotate(envQ, [0, 1, 0]), enu(rotate(q, [0, -1, 0])));
      expectV3(rotate(envQ, [0, 0, 1]), enu(rotate(q, [0, 0, -1])));
    }
  });
});

describe('Px4Dynamics.step', () => {
  it('rotates the body velocity command into the world by yaw and sends it to PX4 NED', () => {
    const yaw = 0.5;
    const { link, dyn, s } = setup({ heading: Math.PI / 2 - yaw });
    const out = dyn.step(cmd(1, 0.5, 0.4, 0.3), 0.05);
    expect(out).toBe(s);
    const sp: V3 = [Math.cos(yaw) * 1 - Math.sin(yaw) * 0.5, Math.sin(yaw) * 1 + Math.cos(yaw) * 0.5, 0.4];
    expectV3(dyn.setpoint, sp, F32);
    const c = link.lastCmd;
    expectV3(c.velNed, ned(sp), F32);
    expect(c.yawRateDown).toBeCloseTo(-0.3, F32);
    expectV3(c.windNed, [0, 0, 0]);
    expectV3(c.thrust, [1, 1, 1, 1]);
    expect(c.teleport).toBeNull();
    expect(c.gpsFix).toBe(true);
    expect(c.ev).toBeNull();
    // The env state is where the plant went.
    expectV3(s.pos, [ORIGIN[0] + sp[0] * c.dt, ORIGIN[1] + sp[1] * c.dt, ORIGIN[2] + sp[2] * c.dt], F32);
    expectV3(s.vel, sp, F32);
    expect(s.t).toBeCloseTo(0.05, 12);
    expect(dyn.ticks).toBe(1);
    expect(dyn.last.simSec).toBeCloseTo(link.simSec, 12);
  });

  it('turns the plant with the yaw rate command and flies the next tick on the new heading', () => {
    const { link, dyn, s } = setup({ heading: null });
    const yaw0 = s.yaw;
    dyn.step(cmd(0, 0, 0, 1), 0.05);
    // Yaw rate up is yaw rate about down, negated; the fake plant turned for exactly cmd.dt.
    expect(angleDiff(s.yaw, yaw0 + link.lastCmd.dt)).toBeCloseTo(0, 9);
    dyn.step(cmd(1, 0, 0, 0), 0.05);
    expectV3(dyn.setpoint, [Math.cos(s.yaw), Math.sin(s.yaw), 0]);
  });

  it('clamps each horizontal axis to the speed limit, and the climb and yaw rates', () => {
    const { link, dyn } = setup();
    dyn.step(cmd(5, -5, 3, 10), 0.05);
    expectV3(dyn.setpoint, [MAX_SPEED_H, -MAX_SPEED_H, MAX_SPEED_V]);
    expect(link.lastCmd.yawRateDown).toBeCloseTo(-MAX_YAW_RATE, 12);
    dyn.step(cmd(-9, 9, -3, -10), 0.05);
    expectV3(dyn.setpoint, [-MAX_SPEED_H, MAX_SPEED_H, -MAX_SPEED_V]);
    expect(link.lastCmd.yawRateDown).toBeCloseTo(MAX_YAW_RATE, 12);
    // Per axis, as the env scales actions: a full diagonal asks for √2 times the limit.
    expect(Math.hypot(dyn.setpoint[0], dyn.setpoint[1])).toBeCloseTo(MAX_SPEED_H * Math.SQRT2, 9);

    dyn.setSpeedLimit(0.5);
    dyn.step(cmd(5, 0.3, 0, 0), 0.05);
    expectV3(dyn.setpoint, [0.5, 0.3, 0], F32);
  });

  it('reads a short command as zeros', () => {
    const { link, dyn } = setup();
    dyn.step(new Float32Array(0), 0.05);
    expectV3(dyn.setpoint, [0, 0, 0]);
    expect(link.lastCmd.yawRateDown).toBeCloseTo(0, 12);
  });

  it('flies 50 ms ticks as whole 4 ms lockstep steps that keep pace with the env clock', () => {
    const { link, dyn, s } = setup();
    const ticks = 200;
    let flown = 0;
    for (let i = 0; i < ticks; i++) {
      dyn.step(cmd(0.2, 0, 0, 0), 0.05);
      const steps = link.lastCmd.dt / STEP_S;
      expect(steps).toBeCloseTo(Math.round(steps), 9);
      expect([12, 13]).toContain(Math.round(steps));
      flown += link.lastCmd.dt;
      // PX4's clock is never more than half a step off the env's.
      expect(Math.abs(flown - s.t)).toBeLessThanOrEqual(STEP_S / 2 + 1e-9);
    }
    // 12.5 steps a tick: 13 then 12.
    expect(Math.round(link.cmds[0]!.dt / STEP_S)).toBe(13);
    expect(Math.round(link.cmds[1]!.dt / STEP_S)).toBe(12);
    expect(s.t).toBeCloseTo(ticks * 0.05, 9);
    expect(link.simSec).toBeCloseTo(ticks * 0.05, 9);
    expect(dyn.ticks).toBe(ticks);
  });

  it('flies a 100 ms tick as 25 steps and never sends an empty advance', () => {
    const a = setup();
    a.dyn.step(cmd(0, 0, 0, 0), 0.1);
    expect(a.link.lastCmd.dt).toBeCloseTo(25 * STEP_S, 12);
    const b = setup();
    b.dyn.step(cmd(0, 0, 0, 0), 0.001);
    expect(b.link.lastCmd.dt).toBeCloseTo(STEP_S, 12);
  });

  it('puts the plant back where the env left the drone when a wall moved it', () => {
    const { link, dyn, s } = setup();
    dyn.step(cmd(1, 0, 0, 0), 0.05);
    expect(link.lastCmd.teleport).toBeNull();
    expect(dyn.teleports).toBe(0);

    // The env's collision pass pushed the drone back off a wall and stopped it.
    s.pos[0] -= 0.03;
    s.vel[0] = 0;
    const at: V3 = [s.pos[0], s.pos[1], s.pos[2]];
    dyn.step(cmd(1, 0, 0, 0), 0.05);
    const tp = link.cmds[1]!.teleport;
    expect(tp).not.toBeNull();
    expectV3(tp!.posNed, ned([at[0] - ORIGIN[0], at[1] - ORIGIN[1], at[2] - ORIGIN[2]]));
    expectV3(tp!.velNed, [0, 0, 0]);
    expect(dyn.teleports).toBe(1);
    // The plant flew on from where the wall left it.
    expectV3(s.pos, [at[0] + link.cmds[1]!.dt, at[1], at[2]]);

    // Left alone, or nudged by less than a micrometre, the drone is not moved again.
    dyn.step(cmd(1, 0, 0, 0), 0.05);
    s.pos[1] += 1e-7;
    dyn.step(cmd(1, 0, 0, 0), 0.05);
    expect(link.cmds[2]!.teleport).toBeNull();
    expect(link.cmds[3]!.teleport).toBeNull();
    expect(dyn.teleports).toBe(1);
  });

  it('flies on external vision instead of GNSS when a vision source is given', () => {
    const seen: { pos: V3; vel: V3; tSec: number }[] = [];
    let blind = false;
    const vision: VisionSource = (truth) => {
      seen.push({ pos: [...truth.pos], vel: [...truth.vel], tSec: truth.tSec });
      if (blind) return null;
      return { pos: [truth.pos[0] + 0.5, truth.pos[1] - 0.25, truth.pos[2] + 0.1], vel: [0.1, 0.2, 0.3], posVar: 0.01, velVar: 0.04, reset: 2 };
    };
    const { link, dyn, s } = setup({ vision });
    const at: V3 = [s.pos[0], s.pos[1], s.pos[2]];
    dyn.step(cmd(1, 0, 0, 0), 0.05);
    const c = link.lastCmd;
    expect(c.gpsFix).toBe(false);
    expect(c.ev).not.toBeNull();
    expectV3(c.ev!.posNed, ned([at[0] + 0.5 - ORIGIN[0], at[1] - 0.25 - ORIGIN[1], at[2] + 0.1 - ORIGIN[2]]));
    expectV3(c.ev!.velNed, [0.2, 0.1, -0.3]);
    expect(c.ev!.posVar).toBe(0.01);
    expect(c.ev!.velVar).toBe(0.04);
    expect(c.ev!.reset).toBe(2);
    // The source sees the true pose at the start of the tick.
    expectV3(seen[0]!.pos, at);
    expect(seen[0]!.tSec).toBe(0);

    // No estimate this tick: no vision message, and still no GNSS.
    blind = true;
    const before: V3 = [s.pos[0], s.pos[1], s.pos[2]];
    dyn.step(cmd(1, 0, 0, 0), 0.05);
    expect(link.lastCmd.ev).toBeNull();
    expect(link.lastCmd.gpsFix).toBe(false);
    expectV3(seen[1]!.pos, before);
    expect(seen[1]!.tSec).toBeCloseTo(0.05, 12);
  });

  it('measures PX4 horizontal estimate error against the truth, ignoring height', () => {
    const { link, dyn } = setup();
    expect(dyn.ekfErrRms).toBe(0);
    expect(dyn.ekfErrMax).toBe(0);
    link.ekfOffset = [3, 4, 12];
    dyn.step(cmd(0, 0, 0, 0), 0.05);
    expect(dyn.ekfErrMax).toBeCloseTo(5, 9);
    expect(dyn.ekfErrRms).toBeCloseTo(5, 9);
    link.ekfOffset = [0, 0, 0];
    dyn.step(cmd(0, 0, 0, 0), 0.05);
    expect(dyn.ekfErrMax).toBeCloseTo(5, 9);
    expect(dyn.ekfErrRms).toBeCloseTo(Math.sqrt(25 / 2), 9);
  });

  it('measures horizontal velocity tracking error against the setpoint', () => {
    const { link, dyn } = setup();
    expect(dyn.trackErrRms).toBe(0);
    // The plant reaches half of what it is asked for; the vertical miss does not count.
    link.gain = 0.5;
    dyn.step(cmd(2, 0, 1, 0), 0.05);
    expect(dyn.trackErrRms).toBeCloseTo(1, 9);
    dyn.step(cmd(0, 0, 0, 0), 0.05);
    expect(dyn.trackErrRms).toBeCloseTo(Math.sqrt(1 / 2), 9);
  });
});
