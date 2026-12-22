// The ROS 2 bridge (src/ros, docs/ROS2.md) without ROS: the rosbridge protocol against an in-memory
// socket, the message builders, the camera, and the bridge flying a bench building. The real ROS 2 check
// (scripts/ros/check_bridge.py in a ROS 2 Jazzy container) runs in .github/workflows/ros2.yml.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../../scripts/cli/frontier-fly';
import { BASELINES } from '../../src/bench/baselines';
import { benchContext, benchEpisodeSetup } from '../../src/bench/run';
import { BENCH_TASKS, benchRuns } from '../../src/bench/tasks';
import { CELL, LIDAR_H, LIDAR_MAX, OBS, POLICY_DT } from '../../src/shared/constants';
import { createEnv, type ExplorerEnv } from '../../src/sim/env';
import { BridgeCamera } from '../../src/ros/camera';
import { RosSimBridge, type BridgeStatus, type RosLink } from '../../src/ros/bridge';
import { base64, depthImage, fromBase64, laserScan, rosTime, twistToAction } from '../../src/ros/messages';
import { RosbridgeClient, type RosSocket } from '../../src/ros/rosbridge';
import type { RosServiceHandler } from '../../src/ros/rosbridge';

/** A socket that records what the client sends and lets the test play the server. */
class FakeSocket implements RosSocket {
  readyState = 1;
  bufferedAmount = 0;
  sent: Record<string, unknown>[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
  server(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  ops(op: string): Record<string, unknown>[] {
    return this.sent.filter((m) => m.op === op);
  }
}

/** A RosLink that keeps the last message per topic and lets the test publish /cmd_vel and call services. */
class FakeLink implements RosLink {
  isOpen = true;
  backlog = 0;
  types = new Map<string, string>();
  latched = new Set<string>();
  last = new Map<string, unknown>();
  counts = new Map<string, number>();
  subs = new Map<string, (msg: unknown) => void>();
  services = new Map<string, RosServiceHandler>();
  advertise(topic: string, type: string, options?: { latch?: boolean }): void {
    this.types.set(topic, type);
    if (options?.latch) this.latched.add(topic);
  }
  publish(topic: string, msg: unknown): void {
    if (!this.types.has(topic)) throw new Error(`unadvertised ${topic}`);
    this.last.set(topic, msg);
    this.counts.set(topic, (this.counts.get(topic) ?? 0) + 1);
  }
  subscribe(topic: string, _type: string, callback: (msg: unknown) => void): () => void {
    this.subs.set(topic, callback);
    return () => this.subs.delete(topic);
  }
  advertiseService(service: string, _type: string, handler: RosServiceHandler): void {
    this.services.set(service, handler);
  }
  cmd(topic: string, twist: object): void {
    this.subs.get(topic)!(twist);
  }
}

describe('ROS messages', () => {
  it('encodes base64 as Node does, and back', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 255, 1000]) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 255);
      expect(base64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
      expect([...fromBase64(base64(bytes))]).toEqual([...bytes]);
    }
  });

  it('stamps sim seconds as ROS time', () => {
    expect(rosTime(0)).toEqual({ sec: 0, nanosec: 0 });
    expect(rosTime(12.05)).toEqual({ sec: 12, nanosec: 50000000 });
    expect(rosTime(-1)).toEqual({ sec: 0, nanosec: 0 });
  });

  it('maps a Twist onto the action, clamped, with junk read as zero', () => {
    const limits = { speedH: 2, speedV: 1, yawRate: Math.PI / 2 };
    expect([...twistToAction({ linear: { x: 1, y: -0.5, z: 0.25 }, angular: { z: Math.PI / 4 } }, limits)]).toEqual([0.5, -0.25, 0.25, 0.5]);
    expect([...twistToAction({ linear: { x: 9, y: -9, z: 9 }, angular: { z: -9 } }, limits)]).toEqual([1, -1, 1, -1]);
    expect([...twistToAction({ linear: { x: 'fast', y: null }, angular: {} }, limits)]).toEqual([0, 0, 0, 0]);
    expect([...twistToAction(null, limits)]).toEqual([0, 0, 0, 0]);
    expect([...twistToAction({ linear: { x: Number.NaN } }, limits)]).toEqual([0, 0, 0, 0]);
  });

  it('reports a beam with no return beyond range_max', () => {
    const scan = laserScan(1, 'laser', [1, 8, 3], { startAngle: 0, angleStep: 0.5, rangeMax: 8, scanTime: 0.05 });
    expect(scan.ranges).toEqual([1, 9, 3]);
    // Range noise makes a beam that met nothing read a little short of the full range.
    expect(laserScan(1, 'laser', [7.95, 7.8], { startAngle: 0, angleStep: 0.5, rangeMax: 8, scanTime: 0.05 }).ranges).toEqual([9, 7.8]);
    expect(scan.angle_max).toBe(1);
  });

  it('packs depth as little-endian float32', () => {
    const img = depthImage(0, 'cam', 2, 1, Float32Array.of(1.5, Number.NaN));
    const back = new Float32Array(fromBase64(img.data).buffer.slice(0));
    expect(img.step).toBe(8);
    expect(back[0]).toBe(1.5);
    expect(Number.isNaN(back[1]!)).toBe(true);
  });
});

describe('RosbridgeClient', () => {
  it('speaks the rosbridge v2 protocol', async () => {
    const socket = new FakeSocket();
    const client = new RosbridgeClient(socket);
    client.advertise('/odom', 'nav_msgs/msg/Odometry');
    client.advertise('/odom', 'nav_msgs/msg/Odometry');
    client.advertise('/map', 'nav_msgs/msg/OccupancyGrid', { latch: true });
    expect(socket.ops('advertise')).toEqual([
      { op: 'advertise', id: 'advertise:/odom', topic: '/odom', type: 'nav_msgs/msg/Odometry' },
      { op: 'advertise', id: 'advertise:/map', topic: '/map', type: 'nav_msgs/msg/OccupancyGrid', latch: true },
    ]);
    expect(() => client.advertise('/odom', 'std_msgs/msg/String')).toThrow(/already advertised/);
    expect(() => client.publish('/nope', {})).toThrow(/before advertise/);
    client.publish('/odom', { a: 1 });
    expect(socket.ops('publish')).toEqual([{ op: 'publish', topic: '/odom', msg: { a: 1 } }]);

    const got: unknown[] = [];
    const off = client.subscribe('/cmd_vel', 'geometry_msgs/msg/Twist', (m) => got.push(m));
    socket.server({ op: 'publish', topic: '/cmd_vel', msg: { linear: { x: 1 } } });
    socket.server({ op: 'publish', topic: '/other', msg: {} });
    socket.onmessage?.({ data: 'not json' });
    expect(got).toEqual([{ linear: { x: 1 } }]);
    off();
    expect(socket.ops('unsubscribe')).toHaveLength(1);

    client.advertiseService('/reset', 'std_srvs/srv/Trigger', () => ({ success: true, message: 'done' }));
    socket.server({ op: 'call_service', id: 'c1', service: '/reset', args: {} });
    socket.server({ op: 'call_service', id: 'c2', service: '/unknown', args: {} });
    client.advertiseService('/boom', 'std_srvs/srv/Trigger', () => {
      throw new Error('no');
    });
    socket.server({ op: 'call_service', id: 'c3', service: '/boom' });
    await new Promise((r) => setTimeout(r, 0));
    expect(socket.ops('service_response').sort((a, b) => String(a.id).localeCompare(String(b.id)))).toEqual([
      { op: 'service_response', service: '/reset', id: 'c1', result: true, values: { success: true, message: 'done' } },
      { op: 'service_response', service: '/unknown', id: 'c2', result: false, values: {} },
      { op: 'service_response', service: '/boom', id: 'c3', result: false, values: { message: 'no' } },
    ]);

    socket.server({ op: 'status', level: 'error', msg: 'bad message' });
    expect(client.status).toEqual([{ level: 'error', msg: 'bad message' }]);

    let closed = false;
    client.onclose = () => (closed = true);
    client.close();
    expect(closed).toBe(true);
    expect(socket.ops('unadvertise').map((m) => m.topic)).toEqual(['/odom', '/map']);
    expect(socket.ops('unadvertise_service')).toHaveLength(2);
    expect(client.isOpen).toBe(false);
    client.publish('/odom', {});
    expect(socket.ops('publish')).toHaveLength(1);
  });

  it('fails to connect with a reason', async () => {
    class Refused extends FakeSocket {
      constructor() {
        super();
        setTimeout(() => this.onerror?.({}), 0);
      }
    }
    await expect(RosbridgeClient.connect('ws://x:1', { WebSocket: Refused })).rejects.toThrow(/could not connect to ws:\/\/x:1/);
    class Silent extends FakeSocket {}
    await expect(RosbridgeClient.connect('ws://x:2', { WebSocket: Silent, timeoutMs: 10 })).rejects.toThrow(/no answer/);
  });
});

describe('RosSimBridge', () => {
  let env: ExplorerEnv;
  const task = BENCH_TASKS[0]!; // room
  const run = benchRuns('dev', 0)[0]!;
  beforeAll(async () => {
    env = await createEnv();
  });
  afterAll(() => env.dispose());

  const newBridge = (link: RosLink, options = {}) => new RosSimBridge(env, link, benchEpisodeSetup(task, run), options);

  it('advertises every topic and publishes the take-off state', () => {
    const link = new FakeLink();
    const bridge = newBridge(link);
    bridge.start();
    expect([...link.types.keys()].sort()).toEqual(['/camera/camera_info', '/camera/depth/image_raw', '/camera/image_raw', '/clock', '/frontier_fly/status', '/map', '/odom', '/scan', '/tf', '/tf_static']);
    expect([...link.latched].sort()).toEqual(['/frontier_fly/status', '/map', '/tf_static']);
    expect([...link.subs.keys()]).toEqual(['/cmd_vel']);
    expect([...link.services.keys()]).toEqual(['/frontier_fly/reset']);
    const spec = benchEpisodeSetup(task, run).spec;
    const odom = link.last.get('/odom') as { pose: { pose: { position: { x: number; y: number; z: number } } }; header: { frame_id: string }; child_frame_id: string };
    expect(odom.pose.pose.position).toEqual({ x: spec.spawn[0], y: spec.spawn[1], z: spec.spawn[2] });
    expect([odom.header.frame_id, odom.child_frame_id]).toEqual(['odom', 'base_link']);
    const statics = (link.last.get('/tf_static') as { transforms: { header: { frame_id: string }; child_frame_id: string }[] }).transforms.map((t) => `${t.header.frame_id}->${t.child_frame_id}`);
    expect(statics).toEqual(['map->odom', 'base_link->laser', 'base_link->camera_link', 'camera_link->camera_optical_frame']);
    const scan = link.last.get('/scan') as { ranges: number[]; header: { frame_id: string } };
    expect(scan.ranges).toHaveLength(LIDAR_H);
    expect(scan.header.frame_id).toBe('laser');
    const image = link.last.get('/camera/image_raw') as { width: number; height: number; data: string; encoding: string };
    expect(fromBase64(image.data)).toHaveLength(image.width * image.height * 3);
    const map = link.last.get('/map') as { info: { width: number; height: number }; data: number[] };
    expect(map.data).toHaveLength(map.info.width * map.info.height);
    expect(map.data.filter((v) => v === 100).length).toBeGreaterThan(0);
  });

  it('hovers, flies /cmd_vel in the body frame, times out, and resets with a clock that keeps counting', async () => {
    const link = new FakeLink();
    const bridge = newBridge(link);
    bridge.start();
    const spawn = bridge.state.pos;
    for (let i = 0; i < 10; i++) bridge.step();
    expect(bridge.state.control).toBe('hover');
    expect(bridge.state.pos).toEqual(spawn);

    // Fly along the most open beam, sideways in the body frame.
    const ranges = (link.last.get('/scan') as { ranges: number[] }).ranges;
    const best = ranges.indexOf(Math.max(...ranges));
    const a = (best / LIDAR_H) * 2 * Math.PI;
    const yaw0 = bridge.state.yaw;
    let status: BridgeStatus = bridge.state;
    for (let i = 0; i < 20; i++) {
      link.cmd('/cmd_vel', { linear: { x: 0.5 * Math.cos(a), y: 0.5 * Math.sin(a), z: 0 }, angular: { x: 0, y: 0, z: 0 } });
      status = bridge.step();
    }
    expect(status.control).toBe('ros');
    expect(status.commands).toBe(20);
    // Commands stop: within 0.5 s the drone is hovering again.
    for (let i = 0; i < 20; i++) status = bridge.step();
    expect(status.control).toBe('hover');
    const dx = status.pos[0] - spawn[0];
    const dy = status.pos[1] - spawn[1];
    const along = dx * Math.cos(yaw0 + a) + dy * Math.sin(yaw0 + a);
    expect(along).toBeGreaterThan(0.45);
    expect(Math.abs(-dx * Math.sin(yaw0 + a) + dy * Math.cos(yaw0 + a))).toBeLessThan(0.02);
    const odom = link.last.get('/odom') as { twist: { twist: { linear: { x: number } } } };
    expect(Math.abs(odom.twist.twist.linear.x)).toBeLessThan(0.05);

    const clockBefore = bridge.clock;
    expect(clockBefore).toBeCloseTo(50 * POLICY_DT, 9);
    const answer = await link.services.get('/frontier_fly/reset')!({});
    expect(answer).toEqual({ success: true, message: 'back at take-off (reset 1)' });
    expect(bridge.state.pos).toEqual(spawn);
    expect(bridge.state.t).toBe(0);
    expect(bridge.clock).toBeGreaterThan(clockBefore);
    const clock = link.last.get('/clock') as { clock: { sec: number; nanosec: number } };
    expect(clock.clock.sec + clock.clock.nanosec / 1e9).toBeCloseTo(bridge.clock, 6);
    expect(JSON.parse((link.last.get('/frontier_fly/status') as { data: string }).data)).toMatchObject({ resets: 1, t: 0, home: spawn });
  });

  it('lets an onboard pilot fly when ROS is quiet, and puts topics under a namespace', () => {
    const link = new FakeLink();
    const pilot = BASELINES.planner!();
    const setup = benchEpisodeSetup(task, run);
    const bridge = new RosSimBridge(env, link, setup, { pilot, pilotContext: benchContext(task, run, setup.cfg), namespace: '/drone1', camera: false });
    bridge.start();
    expect([...link.types.keys()].sort()).toEqual(['/clock', '/drone1/frontier_fly/status', '/drone1/map', '/drone1/odom', '/drone1/scan', '/tf', '/tf_static']);
    let s = bridge.state;
    for (let i = 0; i < 40; i++) s = bridge.step();
    expect(s.control).toBe('pilot');
    expect(Math.hypot(s.pos[0] - s.home[0], s.pos[1] - s.home[1])).toBeGreaterThan(0.3);
    link.cmd('/drone1/cmd_vel', {});
    expect(bridge.step().control).toBe('ros');
    expect(() => new RosSimBridge(env, link, setup, { namespace: 'bad name' })).toThrow(/not a ROS name/);
    expect(() => new RosSimBridge(env, link, setup, { pilot })).toThrow(/pilotContext/);
  });

  it('publishes only what the scan has seen with a built map, and forgets it on reset', () => {
    type Grid = { info: { width: number; height: number; resolution: number }; data: number[] };
    const link = new FakeLink();
    const bridge = newBridge(link, { camera: false, map: 'built' });
    bridge.start();
    const first = link.last.get('/map') as Grid;
    const spec = benchEpisodeSetup(task, run).spec;
    const floor = spec.floors[0]!;
    expect(first.info.resolution).toBe(0.1);
    expect(first.info.width).toBe(Math.round((floor.w * spec.cellSize) / 0.1));
    const count = (g: Grid, v: number) => g.data.filter((c) => c === v).length;
    expect(count(first, -1)).toBeGreaterThan(0);
    expect(count(first, 0)).toBeGreaterThan(100);
    expect(count(first, 100)).toBeGreaterThan(10);
    // Every free cell is really open: not one lies inside a wall cell.
    first.data.forEach((c, k) => {
      if (c !== 0) return;
      const x = ((k % first.info.width) + 0.5) * 0.1;
      const y = (Math.floor(k / first.info.width) + 0.5) * 0.1;
      const cell = floor.cells[Math.floor(y / spec.cellSize) * floor.w + Math.floor(x / spec.cellSize)];
      if (cell === CELL.WALL) throw new Error(`free inside a wall at ${x}, ${y}`);
    });
    const scan = link.last.get('/scan') as { ranges: number[]; angle_increment: number };
    expect(scan.ranges).toHaveLength(360);
    // The dense ring agrees with the simulator's own beams (every 11.25 degrees).
    const own = new FakeLink();
    newBridge(own, { camera: false }).start();
    const ring = (own.last.get('/scan') as { ranges: number[] }).ranges;
    for (const i of [0, 8, 16, 24]) expect(scan.ranges[(i * 360) / 32]).toBeCloseTo(ring[i]!, 2);
    for (let i = 0; i < 60; i++) {
      link.cmd('/cmd_vel', { linear: { x: 0.4 } });
      bridge.step();
    }
    expect(count(link.last.get('/map') as Grid, -1)).toBeLessThanOrEqual(count(first, -1));
    bridge.reset();
    expect(count(link.last.get('/map') as Grid, -1)).toBe(count(first, -1));
    expect(() => newBridge(new FakeLink(), { scanBeams: 4 })).toThrow(/scanBeams/);
  });

  it('reports what was seen as well as the air flown through, and starts both again on reset', () => {
    const link = new FakeLink();
    const bridge = newBridge(link, { camera: false });
    bridge.start();
    const start = bridge.state.footprint;
    // From take-off the drone already sees more than the spot it is in.
    expect(start).toBeGreaterThan(bridge.state.coverage);
    // Fly along the longest beam: what was out of reach comes within 3 m.
    const ranges = (link.last.get('/scan') as { ranges: number[] }).ranges;
    const a = (ranges.indexOf(Math.max(...ranges)) / LIDAR_H) * 2 * Math.PI;
    for (let i = 0; i < 40; i++) {
      link.cmd('/cmd_vel', { linear: { x: 0.8 * Math.cos(a), y: 0.8 * Math.sin(a) } });
      bridge.step();
    }
    expect(bridge.state.footprint).toBeGreaterThan(start);
    expect(bridge.state.footprint).toBeLessThanOrEqual(1);
    bridge.reset();
    expect(bridge.state.footprint).toBe(start);
  });

  it('keeps flying past full coverage, stops on a crash until reset', () => {
    const link = new FakeLink();
    const bridge = newBridge(link, { camera: false });
    bridge.start();
    // Full speed straight at the nearest wall: the crash rule ends the flight.
    const ranges = (link.last.get('/scan') as { ranges: number[] }).ranges;
    const near = ranges.indexOf(Math.min(...ranges));
    const a = (near / LIDAR_H) * 2 * Math.PI;
    let s = bridge.state;
    for (let i = 0; i < 200 && !s.done; i++) {
      link.cmd('/cmd_vel', { linear: { x: 2 * Math.cos(a), y: 2 * Math.sin(a) } });
      s = bridge.step();
    }
    expect(s.crashed).toBe(true);
    const at = s.pos;
    for (let i = 0; i < 5; i++) {
      link.cmd('/cmd_vel', { linear: { x: -1 } });
      s = bridge.step();
    }
    expect(s.pos).toEqual(at);
    expect(s.control).toBe('hover');
    bridge.reset();
    expect(bridge.state).toMatchObject({ crashed: false, done: false, t: 0 });
  });

  it('runs on the wall clock for a set time', async () => {
    const link = new FakeLink();
    const bridge = newBridge(link, { camera: false });
    const steps: number[] = [];
    const s = await bridge.run({ rate: 0, durationS: 1, onStep: (st) => steps.push(st.step) });
    expect(s.step).toBe(20);
    expect(steps).toHaveLength(20);
    const stop = new AbortController();
    stop.abort();
    expect((await bridge.run({ rate: 0, durationS: 5, signal: stop.signal })).step).toBe(20);
  });

  it('works through RosbridgeClient end to end', async () => {
    const socket = new FakeSocket();
    const client = new RosbridgeClient(socket);
    const bridge = newBridge(client, { camera: false });
    bridge.start();
    socket.server({ op: 'publish', topic: '/cmd_vel', msg: { linear: { x: 0, y: 0, z: 0.5 }, angular: { z: 0 } } });
    for (let i = 0; i < 10; i++) bridge.step();
    expect(bridge.state.pos[2]).toBeGreaterThan(bridge.state.home[2] + 0.1);
    socket.server({ op: 'call_service', id: 'r', service: '/frontier_fly/reset', args: {} });
    await new Promise((r) => setTimeout(r, 0));
    expect(socket.ops('service_response')[0]).toMatchObject({ result: true, values: { success: true } });
    expect(bridge.state.pos).toEqual(bridge.state.home);
    client.close();
    expect((await bridge.run({ rate: 0, durationS: 1 })).step).toBe(0);
  });
});

describe('BridgeCamera', () => {
  it('sees the wall the lidar sees, at the same distance', async () => {
    const env = await createEnv();
    try {
      for (const seed of [81001, 81002, 81003]) {
        const setup = benchEpisodeSetup(BENCH_TASKS[1]!, { seed });
        const obs = env.reset(setup.spec, setup.envSeed, setup.cfg);
        const cam = new BridgeCamera(setup.spec, { width: 64, height: 48, mount: [0, 0, 0] });
        for (const beam of [0, 8, 16, 24]) {
          const yaw = (beam / LIDAR_H) * 2 * Math.PI;
          const lidar = obs[OBS.lidar + beam]! * LIDAR_MAX;
          if (lidar >= LIDAR_MAX - 0.01) continue;
          const frame = cam.render(setup.spec.spawn, yaw);
          const centre = frame.depth[24 * 64 + 32]!;
          expect(Math.abs(centre - lidar)).toBeLessThan(0.15);
        }
        const frame = cam.render(setup.spec.spawn, 0);
        expect(Math.max(...frame.rgb) - Math.min(...frame.rgb)).toBeGreaterThan(20);
      }
      // A multi-floor building (open stair shafts between the slabs), tilted as a quadrotor tilts.
      const floors = benchEpisodeSetup(BENCH_TASKS.find((t) => t.id === 'floors')!, { seed: 81001 });
      expect(floors.spec.floors.length).toBeGreaterThan(1);
      const cam = new BridgeCamera(floors.spec);
      const frame = cam.render(floors.spec.spawn, 0.3, 0.1, -0.05);
      expect(frame.depth.some((d) => Number.isFinite(d))).toBe(true);
      expect(Math.max(...frame.rgb) - Math.min(...frame.rgb)).toBeGreaterThan(20);
    } finally {
      env.dispose();
    }
  });
});

describe('frontier-fly ros', () => {
  let stderr: string[];
  beforeEach(() => {
    stderr = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => (stderr.push(String(s)), true));
    return () => vi.restoreAllMocks();
  });

  it('checks its options before connecting', async () => {
    expect(await main(['ros', '--url', 'http://x'])).toBe(2);
    expect(await main(['ros', '--rate', 'fast'])).toBe(2);
    expect(await main(['ros', '--duration', '-1'])).toBe(2);
    expect(await main(['ros', '--task', 'apartments'])).toBe(2);
    expect(stderr.join('')).toMatch(/unknown task "apartments"/);
  });

  it('says how to start rosbridge when nothing answers', async () => {
    expect(await main(['ros', '--url', 'ws://127.0.0.1:9', '--duration', '1'])).toBe(3);
    expect(stderr.join('')).toMatch(/rosbridge_websocket_launch\.xml/);
  });
});
