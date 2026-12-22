// The crash test for PX4, ArduPilot and ROS 2 (src/lab/autopilot, scripts/lab/autopilot) without an autopilot
// or ROS: the lab's flight on a stand-in link, the parameter files, the messages, a stand-in node
// behind a small WebSocket server, and the command line. The crash-test jobs in .github/workflows/px4.yml and ros2.yml fly the real ones.
import { fork, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { BASELINES } from '../../src/bench/baselines';
import type { BenchPilot } from '../../src/bench/pilot';
import { benchEpisodeSetup } from '../../src/bench/run';
import { DEFAULT_DRONE, DRONES, droneDynParams } from '../../src/drone';
import { buildLabReport, conditionById, conditionRun, conditionTask, flyLabFlight, readLabReport, type LabFlight } from '../../src/lab';
import { airborneDyn, AutopilotEnv, disturbedLink, draughtAir, PilotVision, steeredPilot, WIND_PUSH } from '../../src/lab/autopilot/airframe';
import { setGpsOrigin, visionPosition, visionSpeed } from '../../src/lab/autopilot/ardupilotMavlink';
import { arduPilotLabParams, arduPilotParamFile, hoverThrust, ParamFileError, px4LabParams, readTeamParams, withPx4Tuning, yawAuthority } from '../../src/lab/autopilot/params';
import { labTopics, RosNamespaceError, spreadScan } from '../../src/lab/autopilot/rosProtocol';
import type { V3 } from '../../src/mission/autonomy/contracts';
import type { Px4Link, Px4LinkCommand, Px4LinkState } from '../../src/mission/autonomy/px4Vehicle';
import { FrontierPlant, MOTOR_MAX } from '../../src/px4/frontierPlant';
import { createEnv } from '../../src/sim/env';
import { initPhysics } from '../../src/sim/world';
import { UsageError } from '../../scripts/cli/args';
import { CliError } from '../../scripts/cli/errors';
import { claimInstances, parseVersion } from '../../scripts/lab/autopilot/build';
import type { LandedFlight } from '../../scripts/lab/autopilot/flight';
import { SensedMap } from '../../src/lab/autopilot/sensedMap';
import { rosPilot, RosPilotError } from '../../scripts/lab/autopilot/rosPilot';
import { planRun, subjectOf } from '../../scripts/lab/autopilot/run';

beforeAll(async () => {
  await initPhysics();
});

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/** An autopilot that flies the commanded velocity exactly, and remembers what it was told. */
class PerfectAutopilot implements Px4Link {
  readonly cmds: Px4LinkCommand[] = [];
  private pos: V3 = [0, 0, 0];
  private vel: V3 = [0, 0, 0];
  private heading = Math.PI / 2; // east: the env's +x

  state(): Px4LinkState {
    return { posNed: [...this.pos], velNed: [...this.vel], q: [Math.cos(this.heading / 2), 0, 0, Math.sin(this.heading / 2)], ekfPosNed: [...this.pos], motors: [0.4, 0.4, 0.4, 0.4], simSec: 0 } as unknown as Px4LinkState;
  }

  advance(cmd: Px4LinkCommand): Px4LinkState {
    this.cmds.push({ ...cmd, windNed: [...cmd.windNed], thrust: [...cmd.thrust] });
    if (cmd.teleport) this.pos = [...cmd.teleport.posNed];
    this.vel = [...cmd.velNed];
    for (let i = 0; i < 3; i++) this.pos[i]! += this.vel[i]! * cmd.dt;
    this.heading += cmd.yawRateDown * cmd.dt;
    return this.state();
  }
}

function flyLab(id: string, pilot: BenchPilot, seconds = 8) {
  const c = conditionById(id)!;
  const { spec } = benchEpisodeSetup(conditionTask(c, seconds), conditionRun(c, DEFAULT_DRONE, 365001));
  const link = new PerfectAutopilot();
  const vision = new PilotVision(1);
  const env = new AutopilotEnv();
  env.board({ link, state: link.state(), origin: [...spec.spawn] }, vision);
  return { ...flyLabFlight(env, c, 365001, steeredPilot(pilot, vision), { drone: DEFAULT_DRONE, seconds }), link, env };
}

describe('the lab with an autopilot in the drone', () => {
  it('returns the engine\'s own flight record, which makes a valid report', () => {
    const { flight, trace, scene, env } = flyLab('calm', BASELINES.planner!());
    expect(flight).toMatchObject({ condition: 'calm', seed: 365001, crashed: false });
    expect(flight.seen).toBeGreaterThan(0.05);
    expect(env.airframe!.ticks).toBe(160);
    const report = buildLabReport({ frontierFly: '0.0.0', subject: { kind: 'autopilot', id: 'px4', name: 'PX4' }, drone: DEFAULT_DRONE, seconds: 8, base: 365001, count: 1, flown: [{ flight, trace, scene }] });
    expect(readLabReport(JSON.parse(JSON.stringify(report))).subject.id).toBe('px4');
  });

  it('sends each condition to the autopilot itself', () => {
    const calm = flyLab('calm', BASELINES.planner!(), 2).link.cmds;
    expect(calm.every((c) => c.windNed.every((w) => w === 0) && c.thrust.every((t) => t === 1))).toBe(true);
    const weak = flyLab('weak-motor', BASELINES.planner!(), 2).link.cmds;
    expect(weak[0]!.thrust[0]! / weak[0]!.thrust[1]!).toBeCloseTo(0.75, 5);
    const draught = flyLab('draught', BASELINES.planner!(), 2).link.cmds;
    expect(Math.hypot(...draught[0]!.windNed)).toBeGreaterThan(1);
  });

  it('gives the autopilot the position the pilot flies on, not the true one', () => {
    let seen: V3 | null = null;
    const inner = BASELINES.planner!();
    const { link } = flyLab('own-position', { name: 'watch', reset: (c) => inner.reset(c), act: (o, f) => ((seen = [f.pos[0], f.pos[1], f.pos[2]]), inner.act(o, f)) }, 8);
    const { spec } = benchEpisodeSetup(conditionTask(conditionById('own-position')!, 8), conditionRun(conditionById('own-position')!, DEFAULT_DRONE, 365001));
    const ev = link.cmds.at(-1)!.ev!;
    // External vision is NED from the take-off point, with centimetres of odometry noise.
    expect(Math.abs(spec.spawn[0] + ev.posNed[1] - seen![0])).toBeLessThan(0.15);
    expect(Math.abs(spec.spawn[1] + ev.posNed[0] - seen![1])).toBeLessThan(0.15);
    expect(link.cmds.every((c) => c.gpsFix === false)).toBe(true);
  });

  it('needs a fresh autopilot for every flight', () => {
    const env = new AutopilotEnv();
    expect(() => env.reset(benchEpisodeSetup(conditionTask(conditionById('calm')!), conditionRun(conditionById('calm')!, DEFAULT_DRONE, 365001)).spec, 1)).toThrow(/no autopilot on board/);
  });

  it('turns a draught into the air speed that pushes as hard as the built-in pilots feel', () => {
    const noDrag = { ...droneDynParams(DEFAULT_DRONE), dragLin: [0, 0, 0] as V3, dragQuad: [0, 0, 0] as V3, inducedDrag: 0 };
    for (const d of [...Object.values(DRONES).map(droneDynParams), noDrag]) {
      // The rigid body itself, level at hover thrust in that air: what its accelerometers read.
      const flown = airborneDyn(d);
      const air = draughtAir([1.5, -0.7], flown);
      const plant = new FrontierPlant(flown);
      const u = hoverThrust(d) ** 0.5;
      plant.teleport([0, 0, -5], [0, 0, 0]);
      plant.wind = [air[1], air[0], 0];
      plant.state.motors.fill(u * MOTOR_MAX);
      plant.step([u, u, u, u], 0.001);
      const [ax, ay] = [plant.s.vel[1]! / 0.001, plant.s.vel[0]! / 0.001];
      expect(ax, `${d.mass} kg`).toBeCloseTo(1.5 * WIND_PUSH, 2);
      expect(ay, `${d.mass} kg`).toBeCloseTo(-0.7 * WIND_PUSH, 2);
      expect(Math.hypot(air[0], air[1])).toBeLessThan(15);
    }
    const link = new PerfectAutopilot();
    disturbedLink(link, [1, 2, 0], [1, 0.5, 1, 1]).advance({ dt: 0.05, velNed: [0, 0, 0], yawRateDown: 0, windNed: [9, 9, 9], thrust: [1, 1, 1, 1], teleport: null, gpsFix: false, ev: null });
    expect(link.cmds[0]).toMatchObject({ windNed: [2, 1, 0], thrust: [1, 0.5, 1, 1] });
  });

  it('flags a jump of the pilot\'s position as a reset', () => {
    const v = new PilotVision(3);
    const truth = { pos: [0, 0, 0] as V3, vel: [0, 0, 0] as V3, tSec: 0 };
    const at = (x: number) => (v.observe({ pos: [x, 0, 1], vel: [0, 0] } as never), v.source(truth)!.reset);
    expect([at(0), at(0.1), at(2), at(2.1)]).toEqual([0, 0, 1, 1]);
  });
});

describe('parameter files', () => {
  it('keep a team\'s tuning and leave the simulated vehicle alone', () => {
    const qgc = '# Vehicle-Id Component-Id Name Value Type\n1\t1\tMC_ROLLRATE_P\t0.21\t9\n1\t1\tMC_AIRMODE\t1\t6\n1\t1\tCA_ROTOR0_PX\t0.3\t9\n1\t1\tMPC_THR_HOVER\t0.6\t9\n';
    const t = readTeamParams(qgc, 'px4');
    expect(t.used).toEqual([{ id: 'MC_ROLLRATE_P', value: 0.21, type: 'real32' }, { id: 'MC_AIRMODE', value: 1, type: 'int32' }]);
    expect(t.ignored).toEqual(['CA_ROTOR0_PX', 'MPC_THR_HOVER']);
    const flown = withPx4Tuning(px4LabParams(droneDynParams(DEFAULT_DRONE)), t);
    expect(flown.filter((p) => p.id === 'MC_ROLLRATE_P')).toEqual([{ id: 'MC_ROLLRATE_P', value: 0.21, type: 'real32' }]);
    const ap = readTeamParams('PSC_VELXY_P,2.5\nFRAME_TYPE 1\n', 'ardupilot');
    const file = arduPilotParamFile(droneDynParams(DEFAULT_DRONE), ap);
    expect(file).toMatch(/^PSC_VELXY_P 2\.5$/m);
    expect(file).toMatch(/^FRAME_TYPE 18$/m);
  });

  it('say which line is wrong, and when the file is the other autopilot\'s', () => {
    expect(() => readTeamParams('MC_ROLL_P 6\nhello\n', 'px4', 'my.params')).toThrow(/my\.params, line 2/);
    expect(() => readTeamParams('ATC_RAT_RLL_P 0.1\n', 'px4', 'x.parm')).toThrow(/looks like an ArduPilot file/);
    expect(() => readTeamParams('', 'px4')).toThrow(ParamFileError);
  });

  it('fit the drone file: hover thrust and rate gains follow the airframe', () => {
    for (const drone of Object.values(DRONES)) {
      const d = droneDynParams(drone);
      expect(hoverThrust(d), drone.id).toBeGreaterThan(0.1);
      expect(hoverThrust(d), drone.id).toBeLessThan(0.8);
      expect(px4LabParams(d).every((p) => Number.isFinite(p.value)), drone.id).toBe(true);
      const ap = new Map(arduPilotLabParams(d));
      expect([...ap.values()].every(Number.isFinite), drone.id).toBe(true);
      // The same turn from every airframe: gain times authority is the default drone's.
      expect(ap.get('ATC_RAT_YAW_P')! * yawAuthority(d), drone.id).toBeCloseTo(0.18 * yawAuthority(droneDynParams(DEFAULT_DRONE)), 1);
    }
  });
});

describe('ArduPilot\'s indoor messages', () => {
  // Bytes from pymavlink 2 (common.xml), sequence 7, system 255, component 190.
  it('match pymavlink', () => {
    expect(hex(setGpsOrigin({ latDeg: 47.397742, lonDeg: 8.545594, altM: 488, targetSystem: 1, timeUsec: 5 }, 7))).toBe('fd0e000007ffbe3000004c52401c44f4170540720700010576d7');
    expect(hex(visionPosition({ timeUsec: 123456, pos: [1.5, -2.25, -1], rpy: [0.1, 0.2, 0.3], posVar: 0.25, reset: 3 }, 7))).toBe('fd75000007ffbe66000040e20100000000000000c03f000010c0000080bfcdcccc3dcdcc4c3e9a99993e0000803e00000000000000000000000000000000000000000000803e000000000000000000000000000000000000803e0000000000000000000000000ad7233c00000000000000000ad7233c000000000ad7233c032df7');
    expect(hex(visionSpeed({ timeUsec: 123456, vel: [0.5, -0.25, 0.125], velVar: 0.0625, reset: 3 }, 7))).toBe('fd39000007ffbe67000040e20100000000000000003f000080be0000003e0000803d0000000000000000000000000000803d0000000000000000000000000000803d032d10');
  });
});

describe('a ROS 2 node as the pilot', () => {
  let stop: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const s of stop) await s();
    stop = [];
  });

  it('flies the lab\'s flight on its own answers, and is told only what a pilot may know', async () => {
    const child = fork(join(import.meta.dirname, '../fixtures/lab-ros-node.mjs'), [], { execArgv: [] });
    stop.push(async () => void child.kill('SIGKILL'));
    const next = <T>() => new Promise<T>((r) => child.once('message', (m) => r(m as T)));
    const { url } = await next<{ url: string }>();
    const pilot = await rosPilot(url, 'node', { lockstep: true, rate: 0, namespace: '/drone1', startTimeoutS: 5 });
    stop.push(() => pilot.close());
    const { flight } = flyLabFlight(await createEnv(), conditionById('own-position')!, 365001, pilot, { drone: DEFAULT_DRONE, seconds: 3 });
    pilot.endFlight();
    expect(pilot.stats()).toEqual({ commands: 60, silentSteps: 0 });
    expect(flight.homeM).toBeGreaterThan(0.3);
    child.send('report');
    const { got } = await next<{ got: { op: string; topic?: string; msg?: { data?: string; header?: unknown } }[] }>();
    const sent = got.filter((m) => m.op === 'publish');
    expect(new Set(sent.map((m) => m.topic))).toEqual(new Set(['/clock', '/tf', '/tf_static', '/drone1/odom', '/drone1/scan', '/drone1/frontier_fly/flight']));
    const notices = sent.filter((m) => m.topic!.endsWith('/flight')).map((m) => JSON.parse(m.msg!.data!) as { state: string });
    expect(notices.map((n) => n.state)).toEqual(['start', 'end']);
    expect(JSON.stringify(sent)).not.toMatch(/own-position|365001/);
  });

  it('publishes a map only when asked, drawn from its own scans and never the floor plan', async () => {
    const child = fork(join(import.meta.dirname, '../fixtures/lab-ros-node.mjs'), [], { execArgv: [] });
    stop.push(async () => void child.kill('SIGKILL'));
    const next = <T>() => new Promise<T>((r) => child.once('message', (m) => r(m as T)));
    const { url } = await next<{ url: string }>();
    const pilot = await rosPilot(url, 'node', { lockstep: true, rate: 0, startTimeoutS: 5, map: 'built', scanBeams: 360 });
    stop.push(() => pilot.close());
    const env = await createEnv();
    flyLabFlight(env, conditionById('calm')!, 365901, pilot, { drone: DEFAULT_DRONE, seconds: 3 });
    pilot.endFlight();
    child.send('report');
    type Grid = { header: { frame_id: string }; info: { width: number; height: number; origin: { position: { x: number; y: number } } }; data: number[] };
    const { got } = await next<{ got: { op: string; topic: string; msg: unknown; latch?: boolean }[] }>();
    const maps = got.filter((m) => m.op === 'publish' && m.topic === '/map').map((m) => m.msg as Grid);
    expect(maps).toHaveLength(3); // one a second
    expect(got.find((m) => m.op === 'advertise' && m.topic === '/map')).toMatchObject({ latch: true });
    // Each comes just before the scan it already holds.
    const order = got.filter((m) => m.op === 'publish').map((m) => m.topic);
    expect(order[order.indexOf('/map') + 1]).toBe('/scan');
    const scan = got.find((m) => m.op === 'publish' && m.topic === '/scan')!.msg as { ranges: number[]; angle_increment: number };
    expect(scan.ranges).toHaveLength(360);
    expect(scan.angle_increment).toBeCloseTo(Math.PI / 180);
    expect(new Set(scan.ranges).size).toBeLessThanOrEqual(32); // nothing a 32-ray lidar did not see
    const { info, data, header } = maps[2]!;
    expect(header.frame_id).toBe('map');
    expect(JSON.stringify(got.find((m) => m.topic === '/tf_static' && m.op === 'publish')!.msg)).toContain('"map"');
    expect(data).toHaveLength(info.width * info.height);
    const count = (v: number) => data.filter((d) => d === v).length;
    expect(count(0)).toBeGreaterThan(1000);
    expect(count(100)).toBeGreaterThan(20);
    expect(count(-1)).toBeGreaterThan(data.length / 2);
  });

  it('spreads the rays over more beams without moving or adding any', () => {
    const rays = Array.from({ length: 32 }, (_, i) => i);
    expect(spreadScan(rays, 32)).toBe(rays);
    const many = spreadScan(rays, 360);
    for (const deg of [0, 45, 90, 180, 270]) expect(many[deg]).toBe((deg / 360) * 32);
    expect(many[359]).toBe(0);
    expect(many[354]).toBe(31);
  });

  it('says so when no rosbridge answers, or the node never steers', async () => {
    await expect(rosPilot('ws://127.0.0.1:9', 'node', { startTimeoutS: 0.1 })).rejects.toThrow(RosPilotError);
    expect(() => labTopics('drone 1')).toThrow(RosNamespaceError);
  });
});

describe('the map drawn from the scans', () => {
  const cell = (m: SensedMap, x: number, y: number, z = 1): number => {
    const g = m.grid(z);
    const i = Math.floor((x - g.origin[0]) / g.resolution + 1e-6);
    const j = Math.floor((y - g.origin[1]) / g.resolution + 1e-6);
    return i < 0 || j < 0 || i >= g.width || j >= g.height ? -1 : g.data[j * g.width + i]!;
  };
  const ring = (r: number, over: Record<number, number> = {}) => Array.from({ length: 32 }, (_, i) => over[i] ?? r);

  it('is free along a beam, solid where it ended, and unknown behind it or where a ray did not return', () => {
    const m = new SensedMap(3);
    m.integrate([5.05, 5.05, 1], 0, ring(2, { 8: 8 })); // ray 8 looks along +y and never returned
    expect(cell(m, 6.05, 5.05)).toBe(0);
    expect(cell(m, 7.05, 5.05)).toBe(100);
    expect(cell(m, 7.55, 5.05)).toBe(-1);
    expect(cell(m, 5.05, 6.85)).toBe(-1);
    expect(cell(m, 5.05, 5.05, 4)).toBe(-1); // another storey
  });

  it('draws no wall where a beam met nothing and noise made it read just short of full range', () => {
    const m = new SensedMap(3);
    for (let k = 0; k < 40; k++) m.integrate([5.05, 5.05, 1], 0, ring(2, { 0: k % 2 ? 7.95 : 8 }));
    expect([...m.grid(1).data].filter((v) => v === 100).length).toBeGreaterThan(0);
    for (let x = 12.5; x < 13.3; x += 0.1) expect(cell(m, x, 5.05)).not.toBe(100);
  });

  it('forgets a person who walked on, and sees a door that shut', () => {
    const m = new SensedMap(3);
    for (let k = 0; k < 40; k++) m.integrate([5.05, 5.05, 1], 0, ring(1.5));
    expect(cell(m, 6.55, 5.05)).toBe(100);
    for (let k = 0; k < 20; k++) m.integrate([5.05, 5.05, 1], 0, ring(3));
    expect(cell(m, 6.55, 5.05)).toBe(0);
    for (let k = 0; k < 10; k++) m.integrate([5.05, 5.05, 1], 0, ring(1.5));
    expect(cell(m, 6.55, 5.05)).toBe(100);
  });

  it('grows with what was sensed and keeps what it had', () => {
    const m = new SensedMap(3);
    m.integrate([5.05, 5.05, 1], 0, ring(2));
    const small = m.grid(1);
    m.integrate([-9.95, 17.05, 1], 0, ring(6));
    const big = m.grid(1);
    expect(big.width).toBeGreaterThan(small.width);
    expect(big.origin[0]).toBeLessThan(-15);
    expect(cell(m, 7.05, 5.05)).toBe(100);
    expect(cell(m, -3.95, 17.05)).toBe(100);
  });
});

describe('the command line', () => {
  it('gives two tests on one computer simulator ports of their own', async () => {
    const a = await claimInstances('px4', 2);
    const b = await claimInstances('px4', 2);
    expect(new Set([...a.instances, ...b.instances]).size).toBe(4);
    a.release();
    b.release();
    await expect(claimInstances('px4', 99)).rejects.toThrow(/no free simulator ports/);
  });

  it.runIf(process.platform !== 'win32')('leaves no autopilot running and no scratch files when it is stopped mid-flight', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lab-stop-'));
    const tmp = join(dir, 'tmp');
    for (const d of ['build/bin', 'build/etc', 'tmp']) mkdirSync(join(dir, d), { recursive: true });
    // A stand-in PX4 that never answers and ignores a polite stop.
    writeFileSync(join(dir, 'build/bin/px4'), `#!/bin/sh\ntrap '' TERM INT\necho $$ > '${dir}/pid'\nwhile :; do sleep 0.2; done\n`);
    chmodSync(join(dir, 'build/bin/px4'), 0o755);
    const root = join(import.meta.dirname, '../..');
    const run = spawn(process.execPath, [join(root, 'node_modules/vite-node/dist/cli.mjs'), 'scripts/lab/autopilot/run.ts', '--', 'px4', '--build', join(dir, 'build'), '--depth', 'quick', '--only', 'calm', '--jobs', '1', '--out', join(dir, 'out')], { cwd: root, env: { ...process.env, VITEST: undefined, TMPDIR: tmp }, stdio: 'ignore', detached: true });
    onTestFinished(() => void run.kill('SIGTERM'));
    const exited = new Promise<number | null>((r) => run.once('exit', r));
    await vi.waitFor(() => expect(existsSync(join(dir, 'pid')) && readFileSync(join(dir, 'pid'), 'utf8').trim()).toBeTruthy(), { timeout: 100_000, interval: 50 });
    const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
    process.kill(-run.pid!, 'SIGINT'); // as Ctrl-C does: to the command and everything in its group
    expect(await exited).toBe(1);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 5000 });
    expect(readdirSync(tmp).filter((f) => f.startsWith('ff-lab-'))).toEqual([]);
  }, 150_000);

  const dir = mkdtempSync(join(tmpdir(), 'ff-lab-'));
  it.each([
    [[], /say what to test/],
    [['betaflight'], /got "betaflight"/],
    [['px4', '--url', 'ws://x'], /--url does not go with px4/],
    [['ros2', '--build', '.'], /--build does not go with ros2/],
    [['ros2', '--depth', 'deep'], /--depth must be/],
    [['ros2', '--only', 'calm,fog'], /no condition "fog"/],
    [['ros2', '--rate', '0'], /--rate/],
    [['ros2', '--map', 'true'], /never publishes the floor plan/],
    [['ros2', '--scan-beams', '16'], /--scan-beams must be from 32/],
    [['px4', '--map', 'built'], /--map does not go with px4/],
    [['ros2', '--jobs', '2'], /one node flies one drone/],
    [['ros2', '--url', 'http://x'], /ws:\/\//],
  ])('stops before flying on %j', async (argv, why) => {
    await expect(planRun(argv)).rejects.toThrow(why);
    await expect(planRun(argv)).rejects.toBeInstanceOf(UsageError);
  });

  it('checks the build, the drone and the building', async () => {
    await expect(planRun(['px4', '--build', dir])).rejects.toThrow(/has no bin\/px4/);
    await expect(planRun(['ros2', '--drone', 'nope'])).rejects.toBeInstanceOf(CliError);
    await expect(planRun(['ros2', '--building', 'nope.json'])).rejects.toThrow(/no such file/);
    const p = await planRun(['ros2', '--building', 'public/buildings/office.geojson', '--drone', 'micro-whoop', '--depth', 'quick', '--lockstep']);
    expect(p.units).toHaveLength(30);
    expect(p.test).toMatchObject({ system: 'ros2', ros: { lockstep: true, rate: 0 }, drone: { id: 'micro-whoop' } });
    expect(p.test.seconds).toBeGreaterThanOrEqual(120);
  });

  const flight = (condition: string): LabFlight => ({ condition, seed: 360001, crashed: false, returned: true, touched: false, seen: 0.9, seconds: 100, energyWh: 3, end: [0, 0, 1], homeM: 0.1 });
  const landed = (over: Partial<LandedFlight> = {}): LandedFlight => ({ flown: { flight: flight('calm') }, tries: 1, late: false, ...over });

  it('names what was in the loop and says what a reader must know', async () => {
    const ros = await planRun(['ros2']);
    expect(subjectOf(ros, [landed({ commands: 2000, silentSteps: 0 })]).note).toMatch(/kept up with every flight/);
    expect(subjectOf(ros, [landed({ silentSteps: 1000 })]).note).toMatch(/no fresh command for 50%/);
    expect(subjectOf(ros, [landed()]).note).not.toMatch(/\/map/);
    expect(subjectOf(await planRun(['ros2', '--map', 'built']), [landed()]).note).toMatch(/with a \/map drawn from its own scans/);
    expect(subjectOf(await planRun(['ros2', '--scan-beams', '360']), [landed()]).note).toMatch(/the lidar's 32 rays spread over 360 beams/);
    const px4 = { ...ros, pilotName: 'planner-view', test: { ...ros.test, system: 'px4' as const } };
    const s = subjectOf(px4, [landed({ version: '1.15.4', drops: 1, tries: 2 })]);
    expect(s).toMatchObject({ kind: 'autopilot', id: 'px4', name: 'PX4 1.15.4 with the reference pilot' });
    expect(s.note).toMatch(/left its guided mode or disarmed in 1 flight\. 1 flight was flown again/);
    expect(parseVersion('ardupilot', 'ArduCopter V4.5.7 (2a3dc4b7)')).toBe('4.5.7');
    expect(parseVersion('px4', 'HW arch: PX4_SITL\nPX4 version: Release 1.15.4 (17761535)')).toBe('1.15.4');
  });
});
