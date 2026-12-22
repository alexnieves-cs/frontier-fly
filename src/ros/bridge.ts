// The ROS 2 bridge: one simulated drone, stepped on the simulator's clock, seen and steered through ROS 2
// topics over rosbridge (docs/ROS2.md). Simulation only.
//
// Out: /clock, /odom, /tf, /tf_static, /scan, /camera/image_raw, /camera/depth/image_raw, /camera/camera_info,
// /map (the true floor plan of the floor the drone is on, or the map its scan has drawn so far) and
// /frontier_fly/status (JSON).
// In: /cmd_vel (geometry_msgs/Twist, body frame) and the /frontier_fly/reset service (std_srvs/Trigger).
//
// Each bridge step is one policy step of the simulator (POLICY_DT, 20 Hz). The drone flies the latest
// /cmd_vel until it is older than `cmdTimeoutS`; then it hovers, or, when the bridge was given an onboard
// pilot, the pilot flies until the next /cmd_vel arrives (ROS can take over at any time).
import { CELL, LIDAR_H, LIDAR_MAX, MAX_SPEED_H, MAX_SPEED_V, MAX_YAW_RATE, OBS, POLICY_DT } from '../shared/constants';
import type { BuildingSpec, EpisodeConfig, StepInfo } from '../shared/types';
import type { ExplorerEnv } from '../sim/env';
import { sensorFrame } from '../sim/sensorPlanner';
import type { BenchContext, BenchPilot } from '../bench/pilot';
import { FOOTPRINT_RADIUS, FootprintCoverage } from '../eval/footprint';
import { BuiltMap } from './builtMap';
import { BridgeCamera, type BridgeCameraOptions } from './camera';
import {
  ROS_TYPES,
  cameraInfo,
  depthImage,
  laserScan,
  occupancyGrid,
  odometry,
  quatOf,
  rgbImage,
  rosTime,
  tfMessage,
  transform,
  twistToAction,
  type BridgePose,
  type RosQuaternion,
} from './messages';
import type { RosServiceHandler } from './rosbridge';

/** What the bridge needs of a rosbridge connection (RosbridgeClient fits; tests pass a fake). */
export interface RosLink {
  readonly isOpen: boolean;
  readonly backlog: number;
  advertise(topic: string, type: string, options?: { latch?: boolean; queueSize?: number }): void;
  publish(topic: string, msg: unknown): void;
  subscribe(topic: string, type: string, callback: (msg: unknown) => void, options?: { throttleMs?: number; queueLength?: number }): () => void;
  advertiseService(service: string, type: string, handler: RosServiceHandler): void;
}

/** TF frame names. */
export interface RosFrames {
  map: string;
  odom: string;
  base: string;
  laser: string;
  camera: string;
  optical: string;
}

export const DEFAULT_FRAMES: RosFrames = { map: 'map', odom: 'odom', base: 'base_link', laser: 'laser', camera: 'camera_link', optical: 'camera_optical_frame' };

/** Topic and service names, before the namespace. */
export const ROS_TOPICS = {
  clock: '/clock',
  odom: '/odom',
  tf: '/tf',
  tfStatic: '/tf_static',
  scan: '/scan',
  image: '/camera/image_raw',
  depth: '/camera/depth/image_raw',
  cameraInfo: '/camera/camera_info',
  map: '/map',
  status: '/frontier_fly/status',
  cmdVel: '/cmd_vel',
  reset: '/frontier_fly/reset',
} as const;

/** One flight's building, env seed and episode config (benchEpisodeSetup or buildingEpisodeSetup). */
export interface BridgeSetup {
  spec: BuildingSpec;
  envSeed: number;
  cfg: EpisodeConfig;
}

export interface RosBridgeOptions {
  /** A pilot that flies whenever ROS is not steering (no /cmd_vel for `cmdTimeoutS`). Left out, the drone hovers. */
  pilot?: BenchPilot;
  /** The context the pilot is reset with (benchContext); required with `pilot`. */
  pilotContext?: BenchContext;
  /** Prefix for every topic and service except /clock and /tf, /tf_static (e.g. `/drone1`). Default none. */
  namespace?: string;
  frames?: Partial<RosFrames>;
  /** Camera size and field of view, or false for no camera topics. */
  camera?: BridgeCameraOptions | false;
  /**
   * What /map carries: `true`, the building's plan (default), or `built`, only what the scan has seen so far,
   * unknown (-1) elsewhere, once a simulated second. A frontier explorer needs `built`.
   */
  map?: 'true' | 'built';
  /**
   * Beams in /scan. Default the simulator's own ring of 32 with its noise, or 360 with `map: 'built'`. Any other
   * number is cast against the same building, without sensor noise.
   */
  scanBeams?: number;
  /** Steps between camera frames. Default 4 (5 Hz). */
  cameraEvery?: number;
  /** A /cmd_vel older than this many simulated seconds stops steering. Default 0.5. */
  cmdTimeoutS?: number;
  /** Skip a camera frame while the socket has more than this many bytes queued. Default 4 MB. */
  maxBacklog?: number;
}

/** What /frontier_fly/status carries (JSON in a std_msgs/String) and what `state` returns. */
export interface BridgeStatus {
  /** Simulated seconds since the flight (re)started. */
  t: number;
  /** The ROS clock (/clock and every stamp), seconds: it keeps counting through resets, so ROS time never jumps back. */
  clock: number;
  step: number;
  /** Who flew the last step: ROS (/cmd_vel), the onboard pilot, or nobody (hover). */
  control: 'ros' | 'pilot' | 'hover';
  pos: [number, number, number];
  yaw: number;
  /** Where the drone took off (and where a reset puts it), map frame. */
  home: [number, number, number];
  /** Share of the building's reachable air flown so far. */
  coverage: number;
  /** Share of the building within 3 m and in view so far, the best measure of how much an explorer has seen. */
  footprint: number;
  collisions: number;
  /** A contact faster than the crash speed ended the flight; the drone stays put until reset. */
  crashed: boolean;
  /** The flight is over (crashed or left the building) until /frontier_fly/reset. */
  done: boolean;
  resets: number;
  /** /cmd_vel messages received since the bridge started. */
  commands: number;
}

const ZERO = new Float32Array(4);
const IDENTITY: RosQuaternion = { x: 0, y: 0, z: 0, w: 1 };
// camera_link (x forward, y left, z up) to the optical frame (x right, y down, z forward), REP 103.
const OPTICAL: RosQuaternion = { x: -0.5, y: 0.5, z: -0.5, w: 0.5 };

/** Bridge one ExplorerEnv to ROS 2. Construct, then call `start()` once and `step()` per policy step (or `run()`). */
export class RosSimBridge {
  readonly frames: RosFrames;
  readonly topics: Record<keyof typeof ROS_TOPICS, string>;
  private readonly cfg: EpisodeConfig;
  private readonly camera: BridgeCamera | null;
  private readonly cameraEvery: number;
  private readonly cmdTimeoutS: number;
  private readonly maxBacklog: number;
  private readonly limits: { speedH: number; speedV: number; yawRate: number };
  private readonly rangeMax: number;
  private readonly command = new Float32Array(4);
  private readonly ranges: Float32Array;
  private readonly built: BuiltMap | null;
  private readonly footprint = new FootprintCoverage([FOOTPRINT_RADIUS]);
  private obs: Float32Array;
  private info: StepInfo | null = null;
  private done = false;
  private steps = 0;
  /** ROS time at the start of this flight: the sum of every earlier flight's length. */
  private clockOffset = 0;
  private lastCommandStep = -Infinity;
  private commands = 0;
  private resets = 0;
  private control: BridgeStatus['control'] = 'hover';
  private prevYaw = 0;
  private yawRate = 0;
  private mapFloor = -1;
  private lastStatus = '';
  private started = false;

  constructor(
    private readonly env: ExplorerEnv,
    private readonly link: RosLink,
    private readonly setup: BridgeSetup,
    private readonly options: RosBridgeOptions = {},
  ) {
    if (options.pilot && !options.pilotContext) throw new Error('RosSimBridge: a pilot needs its pilotContext');
    this.frames = { ...DEFAULT_FRAMES, ...options.frames };
    const ns = trimEnd(options.namespace ?? '', '/');
    if (ns && !/^\/[A-Za-z][A-Za-z0-9_/]*$/.test(ns)) throw new Error(`RosSimBridge: namespace ${JSON.stringify(ns)} is not a ROS name (like /drone1)`);
    const global = new Set(['clock', 'tf', 'tfStatic']);
    this.topics = Object.fromEntries(Object.entries(ROS_TOPICS).map(([k, v]) => [k, global.has(k) ? v : `${ns}${v}`])) as Record<keyof typeof ROS_TOPICS, string>;
    // A bridged flight never ends on coverage, a step budget or a stall: whoever steers decides when it is
    // over. The crash rule and leaving the building still end it (then the drone waits for a reset).
    this.cfg = { ...setup.cfg, openEnded: true, maxSteps: Number.MAX_SAFE_INTEGER, stallSteps: Number.MAX_SAFE_INTEGER, maxCollisions: Number.MAX_SAFE_INTEGER };
    const v = setup.cfg.vehicle;
    this.limits = { speedH: setup.cfg.speedH ?? MAX_SPEED_H, speedV: v?.speedV ?? MAX_SPEED_V, yawRate: v?.yawRate ?? MAX_YAW_RATE };
    this.rangeMax = v ? Math.min(LIDAR_MAX, v.lidarRangeM) : LIDAR_MAX;
    const beams = options.scanBeams ?? (options.map === 'built' ? 360 : LIDAR_H);
    if (!Number.isInteger(beams) || beams < 8 || beams > 1440) throw new Error('RosSimBridge: scanBeams must be a whole number from 8 to 1440');
    this.ranges = new Float32Array(beams);
    this.built = options.map === 'built' ? new BuiltMap(setup.spec) : null;
    this.camera = options.camera === false ? null : new BridgeCamera(setup.spec, options.camera ?? {});
    this.cameraEvery = Math.max(1, Math.floor(options.cameraEvery ?? 4));
    this.cmdTimeoutS = options.cmdTimeoutS ?? 0.5;
    this.maxBacklog = options.maxBacklog ?? 4 * 1024 * 1024;
    this.obs = this.restart();
  }

  /** Simulated seconds since the flight (re)started. */
  get time(): number {
    return this.steps * POLICY_DT;
  }

  /** ROS time now, seconds. */
  get clock(): number {
    return this.clockOffset + this.time;
  }

  /** Commands as the env's action, [-1, 1] each (forward, left, up, yaw rate). */
  get lastCommand(): Float32Array {
    return this.command;
  }

  get state(): BridgeStatus {
    const s = this.env.snapshot();
    return {
      t: this.time,
      clock: this.clock,
      step: this.steps,
      control: this.control,
      pos: [s.pos[0], s.pos[1], s.pos[2]],
      yaw: s.yaw,
      home: [this.setup.spec.spawn[0], this.setup.spec.spawn[1], this.setup.spec.spawn[2]],
      coverage: this.info?.coverage ?? this.env.coverage,
      footprint: this.footprint.coverage(),
      collisions: this.info?.collisions ?? 0,
      crashed: this.info?.crashed ?? false,
      done: this.done,
      resets: this.resets,
      commands: this.commands,
    };
  }

  private restart(): Float32Array {
    const obs = this.env.reset(this.setup.spec, this.setup.envSeed, this.cfg);
    if (this.options.pilot) this.options.pilot.reset(this.options.pilotContext!);
    this.steps = 0;
    this.lastCommandStep = -Infinity;
    this.command.fill(0);
    this.info = null;
    this.done = false;
    this.control = 'hover';
    this.prevYaw = this.env.snapshot().yaw;
    this.yawRate = 0;
    this.mapFloor = -1;
    this.built?.clear();
    this.footprint.reset(this.setup.spec);
    this.look();
    return obs;
  }

  /** Count what can be seen from where the drone is now toward `footprint`. */
  private look(): void {
    const p = this.env.position;
    if (this.env.world) this.footprint.observe(this.env.world, p[0]!, p[1]!, p[2]!);
  }

  /** Put the drone back at take-off: what /frontier_fly/reset does. Topics and the ROS clock carry on. */
  reset(): void {
    // One step on, so the take-off state is not stamped with the time of the last state before the reset.
    this.clockOffset += this.time + POLICY_DT;
    this.obs = this.restart();
    this.resets += 1;
    if (this.started) this.publishAll(true);
  }

  /** Advertise every topic, subscribe to /cmd_vel, offer the reset service and publish the take-off state. */
  start(): void {
    if (this.started) return;
    this.started = true;
    const L = this.link;
    const T = this.topics;
    L.advertise(T.clock, ROS_TYPES.clock);
    L.advertise(T.odom, ROS_TYPES.odometry);
    L.advertise(T.tf, ROS_TYPES.tf);
    L.advertise(T.tfStatic, ROS_TYPES.tf, { latch: true });
    L.advertise(T.scan, ROS_TYPES.laserScan);
    L.advertise(T.map, ROS_TYPES.occupancyGrid, { latch: true });
    L.advertise(T.status, ROS_TYPES.string, { latch: true });
    if (this.camera) {
      L.advertise(T.image, ROS_TYPES.image, { queueSize: 2 });
      L.advertise(T.depth, ROS_TYPES.image, { queueSize: 2 });
      L.advertise(T.cameraInfo, ROS_TYPES.cameraInfo);
    }
    L.subscribe(T.cmdVel, ROS_TYPES.twist, (msg) => {
      twistToAction(msg, this.limits, this.command);
      this.lastCommandStep = this.steps;
      this.commands += 1;
    });
    L.advertiseService(T.reset, ROS_TYPES.trigger, () => {
      this.reset();
      return { success: true, message: `back at take-off (reset ${this.resets})` };
    });
    this.publishAll(true);
  }

  /** Fly one policy step and publish what it produced. Returns the status after the step. */
  step(): BridgeStatus {
    if (!this.started) this.start();
    if (!this.done) {
      const steering = (this.steps - this.lastCommandStep) * POLICY_DT <= this.cmdTimeoutS;
      let action: Float32Array;
      if (steering) {
        action = this.command;
        this.control = 'ros';
      } else if (this.options.pilot) {
        action = this.options.pilot.act(this.obs, sensorFrame(this.env, this.obs));
        this.control = 'pilot';
      } else {
        action = ZERO;
        this.control = 'hover';
      }
      const r = this.env.step(action);
      this.obs = r.obs;
      this.info = r.info;
      this.look();
      this.done = r.done;
      this.steps += 1;
      const yaw = this.env.snapshot().yaw;
      let d = yaw - this.prevYaw;
      d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
      this.yawRate = d / POLICY_DT;
      this.prevYaw = yaw;
    } else {
      // The flight is over: time still runs (so ROS clocks keep ticking) but the drone does not move.
      this.steps += 1;
      this.control = 'hover';
      this.yawRate = 0;
    }
    this.publishAll(false);
    return this.state;
  }

  private pose(): BridgePose {
    const s = this.env.snapshot();
    return { pos: s.pos, vel: this.done ? [0, 0, 0] : s.vel, yaw: s.yaw, roll: s.roll, pitch: s.pitch, yawRate: this.yawRate };
  }

  private publishAll(first: boolean): void {
    const L = this.link;
    if (!L.isOpen) return;
    const T = this.topics;
    const F = this.frames;
    const t = this.clock;
    const pose = this.pose();
    L.publish(T.clock, { clock: rosTime(t) });
    if (first || this.steps % 100 === 0) this.publishStatic(t);
    L.publish(T.tf, tfMessage([transform(t, F.odom, F.base, pose.pos, quatOf(pose))]));
    L.publish(T.odom, odometry(t, pose, { odom: F.odom, base: F.base }));
    this.scan(pose);
    L.publish(T.scan, laserScan(t, F.laser, this.ranges, { startAngle: 0, angleStep: (2 * Math.PI) / this.ranges.length, rangeMax: this.rangeMax, scanTime: POLICY_DT }));
    const floor = this.floorOf(pose.pos[2]);
    this.built?.integrate(floor, pose.pos[0], pose.pos[1], pose.yaw, this.ranges, this.rangeMax);
    if (floor !== this.mapFloor || this.steps % (this.built ? 20 : 100) === 0) this.publishMap(t, floor);
    if (this.camera && (first || this.steps % this.cameraEvery === 0) && L.backlog <= this.maxBacklog) {
      const frame = this.camera.render(pose.pos, pose.yaw, pose.pitch, pose.roll);
      const { width, height } = this.camera;
      L.publish(T.cameraInfo, cameraInfo(t, F.optical, this.camera.intrinsics));
      L.publish(T.image, rgbImage(t, F.optical, width, height, frame.rgb));
      L.publish(T.depth, depthImage(t, F.optical, width, height, frame.depth));
    }
    const status = this.state;
    const changed = `${status.control}|${status.crashed}|${status.done}|${status.resets}`;
    if (first || changed !== this.lastStatus || this.steps % 20 === 0) {
      this.lastStatus = changed;
      L.publish(T.status, { data: JSON.stringify(status) });
    }
  }

  private publishStatic(t: number): void {
    const F = this.frames;
    const transforms = [transform(t, F.map, F.odom, [0, 0, 0], IDENTITY), transform(t, F.base, F.laser, [0, 0, 0], IDENTITY)];
    if (this.camera) {
      transforms.push(transform(t, F.base, F.camera, this.camera.mount, IDENTITY));
      transforms.push(transform(t, F.camera, F.optical, [0, 0, 0], OPTICAL));
    }
    this.link.publish(this.topics.tfStatic, tfMessage(transforms));
  }

  private floorOf(z: number): number {
    const spec = this.setup.spec;
    return Math.max(0, Math.min(spec.floors.length - 1, Math.floor(z / spec.floorHeight)));
  }

  /** This step's horizontal ring into `ranges`: the simulator's own beams, or as many as were asked for. */
  private scan(pose: BridgePose): void {
    const n = this.ranges.length;
    if (n === LIDAR_H) {
      for (let i = 0; i < n; i++) this.ranges[i] = this.obs[OBS.lidar + i]! * LIDAR_MAX;
      return;
    }
    const world = this.env.world!;
    for (let i = 0; i < n; i++) {
      const a = pose.yaw + (i / n) * Math.PI * 2;
      this.ranges[i] = world.cast(pose.pos[0], pose.pos[1], pose.pos[2], Math.cos(a), Math.sin(a), 0, this.rangeMax)?.dist ?? this.rangeMax;
    }
  }

  /** One floor's map: the true plan (walls occupied, the rest free), or what the scan has drawn so far. */
  private publishMap(t: number, floor: number): void {
    this.mapFloor = floor;
    const spec = this.setup.spec;
    if (this.built) {
      const { width, height, resolution } = this.built;
      this.link.publish(this.topics.map, occupancyGrid(t, this.frames.map, { width, height, resolution, origin: [0, 0, floor * spec.floorHeight], data: this.built.floor(floor) }));
      return;
    }
    const f = spec.floors[floor]!;
    const data = new Int8Array(f.w * f.d);
    for (let i = 0; i < data.length; i++) data[i] = f.cells[i] === CELL.WALL ? 100 : 0;
    this.link.publish(this.topics.map, occupancyGrid(t, this.frames.map, { width: f.w, height: f.d, resolution: spec.cellSize, origin: [0, 0, floor * spec.floorHeight], data }));
  }

  /**
   * Step on the wall clock until `durationS` simulated seconds have passed (Infinity: until stopped),
   * the link closes or `signal` aborts. `rate` is simulated seconds per wall second (1 = real time;
   * 0 = as fast as the machine goes). Resolves with the last status.
   */
  async run(options: { rate?: number; durationS?: number; signal?: AbortSignal; onStep?: (s: BridgeStatus) => void } = {}): Promise<BridgeStatus> {
    const rate = options.rate ?? 1;
    const duration = options.durationS ?? Infinity;
    this.start();
    let status = this.state;
    let simElapsed = 0;
    const t0 = performance.now();
    while (simElapsed < duration - 1e-9 && this.link.isOpen && !options.signal?.aborted) {
      status = this.step();
      simElapsed += POLICY_DT;
      options.onStep?.(status);
      if (rate > 0) {
        const due = t0 + (simElapsed / rate) * 1000;
        const wait = due - performance.now();
        await new Promise((r) => setTimeout(r, Math.max(0, wait)));
      } else if (this.steps % 20 === 0) {
        // Let socket traffic (commands, service calls) through.
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    return status;
  }
}

/** `text` without the trailing run of `ch` (a loop, not a regex: linear on any input). */
function trimEnd(text: string, ch: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === ch) end--;
  return text.slice(0, end);
}
