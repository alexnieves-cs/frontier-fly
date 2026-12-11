import * as C from '../shared/constants';
import type { ExplorerEnv } from './env';
import type { GainSource } from './mapPredict';
import { approachSpeed, CommandShaper, cornerSpeed, profileSpeed, uTurnSpeed, resolveTracker, TRACKER_DEFAULTS, type ResolvedTracker, type TrackerOptions } from './tracker';
import { MAX_CANDIDATES, PICK_DIM, type GoalPicker, type PickCandidates } from './picker';
import { BRAKING_MARGIN, brakingFilter, descentClear, filterVelocity, SAFETY_HORIZON, SAFETY_MARGIN, type BrakingModel } from './lidarSafety';
import { voxelLayout } from '../shared/voxels';
import type { PersonSighting } from '../bench/overwatch';
import type { PoseHealth } from '../loc/types';
import * as fdlibm from '../shared/fdlibm';

// Module-local copies (imported bindings are getter calls under vite-node).
const LIDAR_H = C.LIDAR_H;
const LIDAR_MAX = C.LIDAR_MAX;
const VOXEL = C.VOXEL;
const MAX_SPEED_H = C.MAX_SPEED_H;
const MAX_SPEED_V = C.MAX_SPEED_V;
const MAX_YAW_RATE = C.MAX_YAW_RATE;
const POLICY_DT = C.POLICY_DT;
const DRONE_RADIUS = C.DRONE_RADIUS;

/**
 * What a robot actually has: its own pose, its lidar, and the maps it built
 * from them. Nothing here comes from the building's floor plan. `vw`, `vd`,
 * `floors` and `floorHeight` only size the grids (the building's outer
 * footprint, which a drone measures from outside before it enters).
 */
export interface SensorFrame {
  /** Seen-free voxels (SeenMap layout: f * vw * vd + vy * vw + vx). */
  seen: Uint8Array;
  /** Voxels the drone center has flown through, same layout. */
  visited: Uint8Array;
  /** Voxels a lidar return landed in (walls, furniture), same layout. Optional. */
  occupied?: Uint8Array;
  vw: number;
  vd: number;
  floors: number;
  floorHeight: number;
  pos: readonly [number, number, number];
  yaw: number;
  /** Horizontal lidar ranges in meters, ray i at yaw + i * 2π / LIDAR_H. LIDAR_MAX means no return. */
  lidar: ArrayLike<number>;
  /** Distance to whatever is below, meters. */
  alt: number;
  /** Measured horizontal velocity in the world frame, m/s (the IMU's estimate). The braking filter needs it. */
  vel?: readonly [number, number];
  /** Fraction of the step budget left, when the pilot knows it (a feature for SensorPlannerOptions.picker). */
  timeLeft?: number;
  /**
   * Overwatch tasks only (bench/overwatch.ts): the camera's sighting of the person this step, or null
   * when they are not in view. Absent on every other task.
   */
  person?: PersonSighting | null;
  /** Drift tasks only: the pose estimator's own health (loc/types.ts). It never reads the truth. */
  health?: PoseHealth;
}

/** World-frame command. */
export interface SensorCommand {
  vx: number;
  vy: number;
  vz: number;
  yawRate: number;
  /** False when no reachable frontier is left on this floor: exploration is done. */
  exploring: boolean;
}

export interface SensorPlannerOptions {
  /** Cruise speed, m/s. */
  speed?: number;
  /** Flight height above the floor, meters. */
  flyHeight?: number;
  /**
   * Shaft-search lanes (sim/climber.ts `searcher`): a voxel counts as covered once it or the voxel
   * beside it across the lane (y ± 1) is flown, so the sweep flies lanes 1 m apart, half the
   * distance of a full sweep, and still passes under every opening at least 1 m across, which is all
   * the up and down range finders need to find a shaft.
   */
  lanes?: boolean;
  /** Replan every this many steps even when the goal is still valid. */
  replanEvery?: number;
  /** Turn to face the direction of travel (the camera looks forward). */
  faceTravel?: boolean;
  /** Path-cost credit per flown or blocked neighbour of a frontier voxel. */
  edgeBonus?: number;
  /** Safety-filter horizon, seconds. */
  horizon?: number;
  /**
   * Stopping model of the airframe. When set, the lidar filter keeps the
   * drone able to stop before every return given its measured velocity
   * (brakingFilter) instead of the kinematic closing-speed rule.
   */
  braking?: BrakingModel;
  /**
   * Meters of path a full reversal at 1 m/s costs when choosing the next
   * frontier: goals ahead of the current velocity win ties, so a drone that
   * can't turn on the spot sweeps instead of zig-zagging. 0 = off.
   */
  momentum?: number;
  /** Margin the braking filter keeps, meters (default BRAKING_MARGIN). */
  brakingMargin?: number;
  /**
   * The drone's collision radius, m, when it is not the default airframe's (a drone file, src/drone). The
   * lidar filters keep their margins from its surface instead of from a 0.15 m sphere.
   */
  radius?: number;
  /**
   * Hidden-gain estimate for frontier candidates (mapPredict.ts). When set,
   * a candidate's cost is its path cost minus gainWeight × its gain, so a
   * frontier that likely opens into unseen space beats a nearer dead end.
   */
  gain?: GainSource;
  /** Path cost, in voxel steps, traded for one voxel of predicted gain. */
  gainWeight?: number;
  /**
   * Extra cost per frontier candidate, in voxel steps (team/allocate.ts: frontiers a
   * teammate has claimed cost more). Must be zero or positive.
   */
  penalty?: CandidatePenalty;
  /**
   * Quad-aware trajectory tracking (sim/tracker.ts): a speed profile from the
   * corners of the path ahead and an acceleration limit on the command. Off
   * by default; pass {} for the tuned defaults.
   */
  tracker?: TrackerOptions;
  /**
   * Learned goal choice (sim/picker.ts): replaces the rule that picks the next frontier goal among
   * one candidate per frontier cluster. Path search, filters and tracker are unchanged.
   */
  picker?: GoalPicker;
  /** Tell the picker the flight only counts if the drone comes home (its `returnTask` feature). */
  returnTask?: boolean;
  /**
   * View-first exploration: a voxel stops being a goal once the
   * drone's own lidar ring has had it in line of sight within `radius` meters, not only once the
   * drone has flown through it. The drone then visits rooms to look into them instead of sweeping
   * lanes, which is what sensor-footprint coverage scores. When nothing known is left unviewed it flies
   * to the edge of unknown space (unflown voxels next to unmapped ones), or with `frontiers` it weighs
   * both kinds of goal by path cost from the start; when both are gone, with `sweep`, it flies to
   * unflown voxels for the rest of the budget. Each replan starts again at the top.
   */
  view?: ViewOptions;
  /**
   * Map-backed safety: a lidar ray with no return is filled, for the safety filter only, with the
   * distance along it to the nearest wall voxel of the drone's own occupancy map (`occupied`). A dead
   * or blocked lidar sector then still brakes for walls the drone mapped earlier. Off by default.
   */
  mapFill?: boolean;
}

/**
 * Lidar fault rule of mapFill: when FAULT_RAYS or more rays read no return where the drone's map has a
 * wall within FAULT_RANGE m, FAULT_STEPS steps in a row, the lidar is declared faulty and the drone
 * flies at FAULT_SPEED of its speed for the rest of the flight.
 */
const FAULT_RAYS = 2;
const FAULT_RANGE = 4;
const FAULT_STEPS = 10;
const FAULT_SPEED = 0.6;

export interface ViewOptions {
  /** Line-of-sight radius that counts a voxel as viewed, meters (default 3, the footprint metric's headline). */
  radius?: number;
  /** Rays cast over the drone's own map each step (default 72). */
  rays?: number;
  /** After the view phase, sweep unflown voxels for the rest of the budget (default true). */
  sweep?: boolean;
  /**
   * Field of view of a forward camera to aim, radians (default 0: off). Goals still come from the
   * 360° view mask, but the heading turns toward the most voxels within `radius` that the camera has
   * not yet had in view, instead of along the path (when fewer than `lookMin` are left in any
   * direction, it faces travel).
   */
  look?: number;
  /** Fewest camera-unviewed voxels in a direction worth turning for (default 4). */
  lookMin?: number;
  /** Yaw-rate cap while aiming the camera, rad/s (default: the tracker's cap, or the airframe's). */
  lookYawRate?: number;
  /**
   * The view phase also takes unflown voxels on the edge of unknown space as goals, not only once
   * nothing known is left unviewed (default false: v3's rule, which on a 40 m building spends the
   * whole flight on corners of the mapped part and never opens the unmapped rooms). The baseline
   * turns it on for the kinematic airframe only: on the quadrotor flying on its own pose estimate it
   * cost 11 points (docs/VIEW_FIRST.md, version 4).
   */
  frontiers?: boolean;
}

/** Non-negative extra cost of a frontier candidate, for coordinating with other drones. */
export interface CandidatePenalty {
  /** Called once per replan, before any cost() on that floor. */
  prepare(floor: number, vw: number): void;
  /** Cost of voxel k on the floor plane (k = vy * vw + vx), in voxel steps. */
  cost(k: number): number;
}

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];
const STEP = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrap(a: number): number {
  return a - Math.round(a / (Math.PI * 2)) * Math.PI * 2;
}

/**
 * Classical, sensor-only frontier explorer. It plans on the voxels its own
 * lidar has seen free or it has flown through, never on the floor plan:
 * Dijkstra from the drone to the cheapest frontier voxel (seen free, not yet
 * flown), with a cost that keeps paths off voxels next to unknown space,
 * pure-pursuit along the path, a lidar velocity filter, and an altitude hold.
 * A goal that stops getting closer is dropped and remembered.
 *
 * This is the honest counterpart of the privileged teacher in sim/frontier.ts,
 * which plans on the true floor plan: it is the baseline the learned policy
 * has to beat, and the mission's indoor fallback.
 */
export class SensorPlanner {
  readonly speed: number;
  readonly flyHeight: number;
  readonly replanEvery: number;
  readonly faceTravel: boolean;
  readonly edgeBonus: number;
  readonly horizon: number;
  readonly braking: BrakingModel | null;
  readonly brakingMargin: number;
  /** Margin the kinematic lidar filter keeps, meters (SAFETY_MARGIN, plus the drone's extra radius). */
  private readonly safetyMargin: number;
  private readonly mapFill: boolean;
  private readonly filled = new Float64Array(LIDAR_H);
  /** Steps in a row with lidar rays the map contradicts (no return where a mapped wall is near). */
  private contradicted = 0;
  /** A lidar fault was declared: fly slower for the rest of the flight. */
  sensorFault = false;
  readonly momentum: number;
  readonly gain: GainSource | null;
  readonly gainWeight: number;
  /** Swappable so a team can attach its claim map after construction. */
  penalty: CandidatePenalty | null;
  readonly tracker: ResolvedTracker | null;
  readonly picker: GoalPicker | null;
  private readonly returnTask: boolean;
  readonly view: Required<ViewOptions> | null;
  private readonly lanes: boolean;
  /** Own-map line-of-sight view mask (SeenMap layout), when `view` is set. */
  private viewed = new Uint8Array(0);
  /** Camera view mask (view.look), same layout. */
  private camViewed = new Uint8Array(0);
  /** Per lidar-plane ray of markView: voxels within the radius the camera has not had in view. */
  private rayGain = new Float64Array(0);
  /** The view phase on the current floor found nothing left to look at; goals are unflown voxels again. */
  private phase: 0 | 1 | 2 = 0;
  /** Goal choices the picker made (diagnostics). */
  picks = 0;
  private candScore = new Float64Array(0);
  private candOrder = new Int32Array(0);
  private candLabel = new Int32Array(0);
  private candQueue = new Int32Array(0);
  private readonly cands: PickCandidates = { n: 0, feats: new Float32Array(MAX_CANDIDATES * PICK_DIM), ruleScore: new Float64Array(MAX_CANDIDATES), current: -1 };
  private readonly candVox = new Int32Array(MAX_CANDIDATES);
  private readonly candSize = new Int32Array(MAX_CANDIDATES);
  private readonly shaper = new CommandShaper();
  private readonly corners: [number, number][] = [];
  /** The last string-pulled point is the path's end (the goal), not a lookahead cut. */
  private pulledToEnd = false;
  private n = 0;
  private dist = new Float64Array(0);
  private prev = new Int32Array(0);
  private clear = new Uint8Array(0);
  private heap = new Int32Array(0);
  private banned = new Uint8Array(0);
  private path: number[] = [];
  private goal = -1;
  private goalFloor = -1;
  /** Take-off voxel (SeenMap index), set on the first frame after a reset. */
  private home = -1;
  /** Fly back to the take-off voxel instead of exploring (FrontierBench Hard's return tasks). */
  homing = false;
  /**
   * On a drifting pose estimate (bench/drift.ts), walls painted at a drifted pose can close the doorway
   * the drone came through, leaving no known path home. With this set, a home plan that finds no path
   * plans again over every voxel seen free or flown, ignoring lidar hits; the safety layer still flies it.
   */
  relaxHome = false;
  private ignoreOccupied = false;
  /** Plan toward this voxel (SeenMap index) instead of frontier goals, or -1. */
  private target = -1;
  private sinceReplan = 0;
  private bestGoalDist = Infinity;
  private noProgress = 0;
  private lastFloor = -1;
  /** Steps in a row without a reachable frontier. */
  private idle = 0;

  constructor(opts: SensorPlannerOptions = {}) {
    this.speed = opts.speed ?? 2;
    this.flyHeight = opts.flyHeight ?? 1.2;
    this.replanEvery = opts.replanEvery ?? 5;
    this.faceTravel = opts.faceTravel ?? true;
    this.edgeBonus = opts.edgeBonus ?? 0.3;
    this.horizon = opts.horizon ?? SAFETY_HORIZON;
    this.braking = opts.braking ?? null;
    // A bigger (or smaller) drone keeps the same gap from its own surface: the filters measure from a
    // DRONE_RADIUS sphere, so the difference goes on their margins. Left out, nothing is added.
    const grow = opts.radius !== undefined ? opts.radius - DRONE_RADIUS : null;
    this.brakingMargin = grow === null ? (opts.brakingMargin ?? BRAKING_MARGIN) : Math.max(0, (opts.brakingMargin ?? BRAKING_MARGIN) + grow);
    this.safetyMargin = grow === null ? SAFETY_MARGIN : Math.max(0, SAFETY_MARGIN + grow);
    this.mapFill = opts.mapFill ?? false;
    this.momentum = opts.momentum ?? 0;
    this.gain = opts.gain ?? null;
    this.gainWeight = opts.gain ? (opts.gainWeight ?? 0.05) : 0;
    this.penalty = opts.penalty ?? null;
    this.tracker = opts.tracker ? resolveTracker(opts.tracker) : null;
    this.picker = opts.picker ?? null;
    this.returnTask = opts.returnTask ?? false;
    this.lanes = opts.lanes ?? false;
    this.view = opts.view
      ? { radius: opts.view.radius ?? 3, rays: opts.view.rays ?? 72, sweep: opts.view.sweep ?? true, look: opts.view.look ?? 0, lookMin: opts.view.lookMin ?? 4, lookYawRate: opts.view.lookYawRate ?? 0, frontiers: opts.view.frontiers ?? false }
      : null;
  }

  /**
   * A voxel (SeenMap index) no longer needs a visit: flown, or in view mode viewed and not on the
   * edge of unknown space (a viewed doorway into unmapped rooms is still worth flying to).
   */
  /** The lidar with each no-return ray replaced by the distance to the first mapped wall voxel along it. */
  private fillFromMap(f: SensorFrame, floor: number): ArrayLike<number> {
    const occ = f.occupied!;
    const out = this.filled;
    const base = floor * f.vw * f.vd;
    let bad = 0;
    for (let i = 0; i < LIDAR_H; i++) {
      const r = f.lidar[i]!;
      out[i] = r;
      if (r < LIDAR_MAX - 1e-3) continue;
      const a = f.yaw + (i / LIDAR_H) * Math.PI * 2;
      const dx = fdlibm.cos(a);
      const dy = fdlibm.sin(a);
      // Start past the drone's own voxel: a drifted map can put a wall voxel under it.
      for (let t = 0.3; t < LIDAR_MAX; t += 0.1) {
        const vx = Math.floor((f.pos[0] + dx * t) / VOXEL);
        const vy = Math.floor((f.pos[1] + dy * t) / VOXEL);
        if (vx < 0 || vy < 0 || vx >= f.vw || vy >= f.vd) break;
        const k = base + vy * f.vw + vx;
        if (occ[k] === 1 || (f.seen[k] !== 1 && f.visited[k] !== 1)) {
          out[i] = t;
          if (occ[k] === 1 && t < FAULT_RANGE) bad += 1;
          break;
        }
      }
    }
    this.contradicted = bad >= FAULT_RAYS ? this.contradicted + 1 : 0;
    if (this.contradicted >= FAULT_STEPS) this.sensorFault = true;
    return out;
  }

  private covered(f: SensorFrame, k: number): boolean {
    if (this.lanes) {
      if (f.visited[k] === 1) return true;
      const y = Math.floor((k % this.plane) / f.vw);
      return (y > 0 && f.visited[k - f.vw] === 1) || (y < f.vd - 1 && f.visited[k + f.vw] === 1);
    }
    if (!this.view || this.phase === 2) return f.visited[k] === 1;
    if (this.phase === 0) return this.viewed[k] === 1 && (!this.view.frontiers || f.visited[k] === 1 || !this.bordersUnknown(f, k));
    return f.visited[k] === 1 || !this.bordersUnknown(f, k);
  }

  /** One of k's four neighbours (same floor) is unknown: not seen, flown or mapped as a wall. */
  private bordersUnknown(f: SensorFrame, k: number): boolean {
    const plane = f.vw * f.vd;
    const base = k - (k % plane);
    const j = k - base;
    const x = j % f.vw;
    const y = (j - x) / f.vw;
    for (let d = 0; d < 4; d++) {
      const nx = x + DX[d]!;
      const ny = y + DY[d]!;
      if (nx < 0 || ny < 0 || nx >= f.vw || ny >= f.vd) continue;
      const nk = base + ny * f.vw + nx;
      if (f.seen[nk] !== 1 && f.visited[nk] !== 1 && !(f.occupied && f.occupied[nk] === 1)) return true;
    }
    return false;
  }

  /** Mark what the drone's lidar plane has in line of sight within the view radius, on its own map. */
  private markView(f: SensorFrame, base: number): void {
    const v = this.view!;
    const { vw, vd } = f;
    const step = VOXEL * 0.4;
    const n = Math.ceil(v.radius / step);
    const vx0 = Math.floor(f.pos[0] / VOXEL);
    const vy0 = Math.floor(f.pos[1] / VOXEL);
    if (vx0 >= 0 && vy0 >= 0 && vx0 < vw && vy0 < vd) this.viewed[base + vy0 * vw + vx0] = 1;
    const look = v.look > 0;
    if (look && this.rayGain.length !== v.rays) this.rayGain = new Float64Array(v.rays);
    for (let i = 0; i < v.rays; i++) {
      const a = (i / v.rays) * Math.PI * 2;
      const inCam = look && Math.abs(wrap(a - f.yaw)) <= v.look / 2;
      const ux = fdlibm.cos(a);
      const uy = fdlibm.sin(a);
      let left = 0;
      for (let s = 1; s <= n; s++) {
        const x = Math.floor((f.pos[0] + ux * s * step) / VOXEL);
        const y = Math.floor((f.pos[1] + uy * s * step) / VOXEL);
        if (x < 0 || y < 0 || x >= vw || y >= vd) break;
        const k = y * vw + x;
        if (!this.traversable(f, base, k)) break;
        this.viewed[base + k] = 1;
        if (inCam) this.camViewed[base + k] = 1;
        else if (look && this.camViewed[base + k] !== 1) left += 1;
      }
      if (look) this.rayGain[i] = left;
    }
  }

  /**
   * The drone has changed floors (sim/climber.ts): forget goals and paths like reset(), but keep what
   * the drone has already had in view on every floor, so a floor it comes back to is not looked at again.
   */
  floorChanged(): void {
    const carry = { viewed: this.viewed.slice(), cam: this.camViewed.slice() };
    this.reset();
    this.carry = carry;
  }

  private carry: { viewed: Uint8Array; cam: Uint8Array } | null = null;

  reset(): void {
    this.carry = null;
    this.contradicted = 0;
    this.sensorFault = false;
    this.n = 0;
    this.path = [];
    this.goal = -1;
    this.goalFloor = -1;
    this.home = -1;
    this.homing = false;
    this.target = -1;
    this.sinceReplan = 0;
    this.bestGoalDist = Infinity;
    this.noProgress = 0;
    this.lastFloor = -1;
    this.idle = 0;
    this.picks = 0;
    this.phase = 0;
    this.viewed.fill(0);
    this.camViewed.fill(0);
    this.shaper.reset();
    this.picker?.reset?.();
  }

  /**
   * Tell the tracker which horizontal command the airframe was last given (world frame, m/s), when
   * it was not this planner's own: the acceleration limit then ramps from that command. Used when
   * the planner labels another pilot's states (train/ppoJob.ts, labels 'planner').
   */
  /** How much the safety filter cut the last horizontal command, m/s (0 = untouched). */
  lastSafetyCut = 0;

  holdCommand(vx: number, vy: number): void {
    this.shaper.hold(vx, vy);
  }

  /** Goals dropped for lack of progress (diagnostics). */
  get bannedCount(): number {
    let n = 0;
    for (let i = 0; i < this.banned.length; i++) n += this.banned[i]!;
    return n;
  }

  /** The current goal voxel center in world xy, or null. */
  get goalPoint(): [number, number] | null {
    if (this.goal < 0 || this.n === 0) return null;
    const vw = this.vwCache;
    const k = this.goal % this.plane;
    return [((k % vw) + 0.5) * VOXEL, (Math.floor(k / vw) + 0.5) * VOXEL];
  }

  private vwCache = 1;
  private plane = 1;

  private ensure(f: SensorFrame): void {
    const n = f.floors * f.vw * f.vd;
    if (n === this.n) return;
    this.n = n;
    this.vwCache = f.vw;
    this.plane = f.vw * f.vd;
    this.dist = new Float64Array(this.plane);
    this.prev = new Int32Array(this.plane);
    this.clear = new Uint8Array(this.plane);
    this.heap = new Int32Array(this.plane * 8 + 16);
    this.banned = new Uint8Array(n);
    this.viewed = new Uint8Array(this.view ? n : 0);
    this.camViewed = new Uint8Array(this.view?.look ? n : 0);
    if (this.carry) {
      if (this.carry.viewed.length === this.viewed.length) this.viewed.set(this.carry.viewed);
      if (this.carry.cam.length === this.camViewed.length) this.camViewed.set(this.carry.cam);
      this.carry = null;
    }
    this.candScore = new Float64Array(this.plane);
    this.candOrder = new Int32Array(this.plane);
    this.candLabel = new Int32Array(this.plane);
    this.candQueue = new Int32Array(this.plane);
  }

  private floorOf(f: SensorFrame): number {
    return clamp(Math.floor(f.pos[2] / f.floorHeight), 0, f.floors - 1);
  }

  private traversable(f: SensorFrame, base: number, k: number): boolean {
    return f.visited[base + k] === 1 || (f.seen[base + k] === 1 && (this.ignoreOccupied || !(f.occupied && f.occupied[base + k] === 1)));
  }

  /** Voxel distance (0..3) from each traversable voxel to the nearest non-traversable one, on one floor. */
  private clearance(f: SensorFrame, base: number): void {
    const { vw, vd } = f;
    const c = this.clear;
    for (let k = 0; k < this.plane; k++) c[k] = this.traversable(f, base, k) ? 3 : 0;
    for (let level = 1; level <= 2; level++) {
      for (let y = 0; y < vd; y++) {
        for (let x = 0; x < vw; x++) {
          const k = y * vw + x;
          if (c[k]! <= level) continue;
          let near = x === 0 || y === 0 || x === vw - 1 || y === vd - 1;
          for (let d = 0; d < 8 && !near; d++) {
            const nx = x + DX[d]!;
            const ny = y + DY[d]!;
            if (c[ny * vw + nx]! === level - 1) near = true;
          }
          if (near) c[k] = level;
        }
      }
    }
  }

  /** Plan to `target` (home); with `relaxHome`, again ignoring lidar hits when the first plan finds no path. */
  private planHome(f: SensorFrame, floor: number): number {
    const g = this.plan(f, floor);
    if (g >= 0 || !this.relaxHome) return g;
    this.ignoreOccupied = true;
    try {
      return this.plan(f, floor);
    } finally {
      this.ignoreOccupied = false;
    }
  }

  /** Dijkstra from the drone voxel; returns the chosen frontier voxel index on this floor plane, or -1. */
  private plan(f: SensorFrame, floor: number): number {
    const { vw, vd } = f;
    const base = floor * this.plane;
    this.clearance(f, base);
    const dist = this.dist;
    const prev = this.prev;
    dist.fill(Infinity);
    prev.fill(-1);
    const sx = clamp(Math.floor(f.pos[0] / VOXEL), 0, vw - 1);
    const sy = clamp(Math.floor(f.pos[1] / VOXEL), 0, vd - 1);
    const start = sy * vw + sx;
    dist[start] = 0;
    // Binary heap of (dist, index) packed as indices; dist read from the array (lazy deletion).
    const heap = this.heap;
    let size = 0;
    const push = (k: number) => {
      let i = size++;
      heap[i] = k;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (dist[heap[p]!]! <= dist[heap[i]!]!) break;
        const t = heap[p]!;
        heap[p] = heap[i]!;
        heap[i] = t;
        i = p;
      }
    };
    const pop = (): number => {
      const top = heap[0]!;
      heap[0] = heap[--size]!;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < size && dist[heap[l]!]! < dist[heap[m]!]!) m = l;
        if (r < size && dist[heap[r]!]! < dist[heap[m]!]!) m = r;
        if (m === i) break;
        const t = heap[m]!;
        heap[m] = heap[i]!;
        heap[i] = t;
        i = m;
      }
      return top;
    };
    push(start);
    const done = this.clear; // reuse: bit 7 marks settled
    let best = -1;
    let bestCost = Infinity;
    let keepCost = Infinity;
    const keep = this.goalFloor === floor ? this.goal % this.plane : -1;
    const gain = this.gain;
    const gw = this.gainWeight;
    const mom = this.momentum;
    const vel = f.vel ?? [0, 0];
    const vmag = Math.hypot(vel[0], vel[1]);
    // How far past the cheapest candidate a better one could still lie, once gains are counted.
    const reach = gain ? gw * gain.max : 0;
    if (gain) gain.prepare({ vw, vd, base, seen: f.seen, visited: f.visited, occupied: f.occupied });
    const claim = this.penalty;
    claim?.prepare(floor, vw);
    const picker = this.picker;
    const cs = this.candScore;
    if (picker) cs.fill(NaN);
    let popped = 0;
    while (size > 0) {
      const k = pop();
      if (done[k]! & 128) continue;
      done[k] = done[k]! | 128;
      const d0 = dist[k]!;
      if (k !== start && (this.target >= 0 ? base + k === this.target : !this.covered(f, base + k) && this.traversable(f, base, k) && !this.banned[base + k])) {
        // Prefer frontier voxels that border flown or blocked space: sweeping edges first
        // leaves fewer isolated stragglers to come back for.
        let score = d0 - this.edgeBonus * this.edgeCount(f, base, k);
        // Momentum: a goal behind the drone costs the distance it takes to stop and come back.
        if (mom > 0) {
          const ox = ((k % vw) + 0.5) * VOXEL - f.pos[0];
          const oy = (Math.floor(k / vw) + 0.5) * VOXEL - f.pos[1];
          const ol = Math.hypot(ox, oy);
          if (ol > 1e-6) score += mom * (1 - (ox * vel[0] + oy * vel[1]) / (ol * vmag + 1e-6)) * 0.5 * vmag;
        }
        // The gain is only worth computing where it could still change the choice.
        if (gain && (picker || score - reach < bestCost)) score -= gw * gain.gain(k);
        // A penalty only raises the score, so the early-exit bound below still holds.
        if (claim) score += claim.cost(k);
        if (k === keep) keepCost = score;
        if (picker) {
          cs[k] = score;
          this.candOrder[k] = popped++;
        }
        if (score < bestCost) {
          bestCost = score;
          best = k;
        }
      }
      if (!picker && d0 - 8 * this.edgeBonus - reach > bestCost + 1.5 && (keep < 0 || keepCost < Infinity)) break;
      const x = k % vw;
      const y = (k - x) / vw;
      for (let d = 0; d < 8; d++) {
        const nx = x + DX[d]!;
        const ny = y + DY[d]!;
        if (nx < 0 || ny < 0 || nx >= vw || ny >= vd) continue;
        const nk = ny * vw + nx;
        if (!this.traversable(f, base, nk)) continue;
        if (d >= 4 && (!this.traversable(f, base, y * vw + nx) || !this.traversable(f, base, ny * vw + x))) continue;
        const cl = done[nk]! & 127;
        const penalty = cl <= 1 ? 2.5 : cl === 2 ? 0.6 : 0;
        const nd = d0 + STEP[d]! * (1 + penalty);
        if (nd < dist[nk]!) {
          dist[nk] = nd;
          prev[nk] = k;
          if (size < heap.length) push(nk);
        }
      }
    }
    for (let k = 0; k < this.plane; k++) done[k] = done[k]! & 127;
    if (picker) {
      if (best < 0) return -1;
      const chosen = this.pickGoal(f, base, start, keep);
      return this.setPath(chosen, start);
    }
    // Hysteresis: keep the current goal unless another is clearly cheaper.
    if (keep >= 0 && keepCost < Infinity && keepCost <= bestCost + 1.5) best = keep;
    if (best < 0) return -1;
    return this.setPath(best, start);
  }

  private setPath(best: number, start: number): number {
    this.path = this.pathTo(best, start);
    return best;
  }

  private pathTo(k0: number, start: number): number[] {
    const path: number[] = [];
    for (let k = k0; k >= 0 && k !== start; k = this.prev[k]!) path.push(k);
    path.reverse();
    return path;
  }

  /**
   * One candidate per 8-connected cluster of scored frontier voxels (its lowest-score voxel, ties to
   * the earliest settled), the MAX_CANDIDATES − 1 best by score plus the current goal; features for
   * each; then the picker's choice. Returns the chosen voxel on the floor plane.
   */
  private pickGoal(f: SensorFrame, base: number, start: number, keep: number): number {
    const { vw, vd } = f;
    const cs = this.candScore;
    const ord = this.candOrder;
    const lab = this.candLabel;
    const q = this.candQueue;
    lab.fill(-1);
    // Cluster representatives, kept sorted by (score, order); at most MAX_CANDIDATES - 1.
    const reps: { k: number; s: number; o: number; size: number }[] = [];
    let nl = 0;
    for (let k0 = 0; k0 < this.plane; k0++) {
      if (!(cs[k0]! === cs[k0]!) || lab[k0]! >= 0) continue;
      let head = 0;
      let tail = 0;
      q[tail++] = k0;
      lab[k0] = nl;
      let bk = k0;
      let size = 0;
      while (head < tail) {
        const k = q[head++]!;
        size++;
        if (cs[k]! < cs[bk]! || (cs[k]! === cs[bk]! && ord[k]! < ord[bk]!)) bk = k;
        const x = k % vw;
        const y = (k - x) / vw;
        for (let d = 0; d < 8; d++) {
          const nx = x + DX[d]!;
          const ny = y + DY[d]!;
          if (nx < 0 || ny < 0 || nx >= vw || ny >= vd) continue;
          const nk = ny * vw + nx;
          if (lab[nk]! >= 0 || !(cs[nk]! === cs[nk]!)) continue;
          lab[nk] = nl;
          q[tail++] = nk;
        }
      }
      nl++;
      reps.push({ k: bk, s: cs[bk]!, o: ord[bk]!, size });
    }
    reps.sort((a, b) => a.s - b.s || a.o - b.o);
    const c = this.cands;
    c.n = 0;
    c.current = -1;
    const sizeOf = (k: number) => reps.find((r) => lab[r.k] === lab[k])?.size ?? 1;
    for (let i = 0; i < reps.length && c.n < MAX_CANDIDATES - 1; i++) {
      this.candVox[c.n] = reps[i]!.k;
      this.candSize[c.n] = reps[i]!.size;
      c.ruleScore[c.n] = reps[i]!.s;
      if (reps[i]!.k === keep) c.current = c.n;
      c.n++;
    }
    if (keep >= 0 && c.current < 0 && cs[keep]! === cs[keep]!) {
      this.candVox[c.n] = keep;
      this.candSize[c.n] = sizeOf(keep);
      c.ruleScore[c.n] = cs[keep]!;
      c.current = c.n++;
    }
    for (let i = 0; i < c.n; i++) this.candidateFeatures(f, base, start, i);
    const pick = this.picker!.pick(c);
    this.picks++;
    return this.candVox[Math.max(0, Math.min(c.n - 1, pick))]!;
  }

  private candidateFeatures(f: SensorFrame, base: number, start: number, i: number): void {
    const c = this.cands;
    const k = this.candVox[i]!;
    const vw = f.vw;
    const o = i * PICK_DIM;
    const out = c.feats;
    const gx = ((k % vw) + 0.5) * VOXEL;
    const gy = (Math.floor(k / vw) + 0.5) * VOXEL;
    const vel = f.vel ?? [0, 0];
    const vmag = Math.hypot(vel[0], vel[1]);
    const tr = this.tracker ?? TRACKER_DEFAULTS;
    const legs = this.stringPullPath(f, base, this.pathTo(k, start), 40, 16, []);
    let meters = 0;
    let turns = 0;
    let time = 0;
    let px = f.pos[0];
    let py = f.pos[1];
    let lx = 0;
    let ly = 0;
    for (let j = 0; j < legs.length; j++) {
      const [qx, qy] = legs[j]!;
      const ax = qx - px;
      const ay = qy - py;
      const l = Math.hypot(ax, ay);
      meters += l;
      time += l / this.speed;
      if (j > 0 && l > 1e-6 && Math.hypot(lx, ly) > 1e-6) {
        const th = fdlibm.acos(clamp((ax * lx + ay * ly) / (l * Math.hypot(lx, ly)), -1, 1));
        turns += th;
        const vc = cornerSpeed(th, tr, this.speed);
        time += ((this.speed - vc) * (this.speed - vc)) / (tr.accel * this.speed);
      }
      if (l > 1e-6) {
        lx = ax;
        ly = ay;
      }
      px = qx;
      py = qy;
    }
    let cosH = 0;
    if (legs.length) {
      const [qx, qy] = legs[0]!;
      const ax = qx - f.pos[0];
      const ay = qy - f.pos[1];
      const l = Math.hypot(ax, ay);
      if (l > 1e-6) {
        if (vmag > 1e-6) cosH = (ax * vel[0] + ay * vel[1]) / (l * vmag);
        // Turning the current velocity onto the first leg at cruise.
        time += Math.hypot((ax / l) * this.speed - vel[0], (ay / l) * this.speed - vel[1]) / (2 * tr.accel);
      }
    }
    const ll = Math.hypot(lx, ly);
    const lane = ll > 1e-6 ? this.laneFrom(f, base, gx, gy, lx / ll, ly / ll, 6) : 0;
    // Unknown space and frontier around the candidate.
    const cx = k % vw;
    const cy = (k - cx) / vw;
    let unk = 0;
    let tot = 0;
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        if (dx * dx + dy * dy > 16) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= vw || y >= f.vd) continue;
        tot++;
        const kk = base + y * vw + x;
        if (f.seen[kk] !== 1 && f.visited[kk] !== 1) unk++;
      }
    }
    let fn = 0;
    for (let d = 0; d < 8; d++) {
      const x = cx + DX[d]!;
      const y = cy + DY[d]!;
      if (x < 0 || y < 0 || x >= vw || y >= f.vd) continue;
      if (this.candScore[y * vw + x]! === this.candScore[y * vw + x]!) fn++;
    }
    out[o + 0] = this.dist[k]! / 40;
    out[o + 1] = Math.hypot(gx - f.pos[0], gy - f.pos[1]) / 10;
    out[o + 2] = c.ruleScore[i]! / 40;
    out[o + 3] = this.edgeCount(f, base, k) / 8;
    out[o + 4] = fdlibm.log1p(this.candSize[i]!) / 5;
    out[o + 5] = tot ? unk / tot : 0;
    out[o + 6] = (cosH * vmag) / 2;
    out[o + 7] = ((1 - cosH) * vmag) / 2;
    out[o + 8] = Math.min(4, turns / Math.PI);
    out[o + 9] = time / 20;
    out[o + 10] = lane / 6;
    out[o + 11] = i === c.current ? 1 : 0;
    out[o + 12] = meters / 10;
    out[o + 13] = fn / 8;
    out[o + 14] = f.timeLeft ?? 1;
    out[o + 15] = vmag / 2;
    out[o + 16] = c.n / MAX_CANDIDATES;
    out[o + 17] = 1;
    // View-first features: what is left to see around the candidate, the phase, and the way home.
    let vLeft = 0;
    let cLeft = 0;
    let free = 0;
    if (this.view) {
      const vm = this.viewed;
      const cm = this.camViewed;
      for (let dy = -6; dy <= 6; dy++) {
        for (let dx = -6; dx <= 6; dx++) {
          if (dx * dx + dy * dy > 36) continue;
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= vw || y >= f.vd) continue;
          const kk = base + y * vw + x;
          if (f.seen[kk] !== 1 && f.visited[kk] !== 1) continue;
          free++;
          if (vm[kk] !== 1) vLeft++;
          if (cm.length && cm[kk] !== 1) cLeft++;
        }
      }
    }
    const h = this.homeOn(f);
    const hx = h >= 0 ? ((h % vw) + 0.5) * VOXEL : 0;
    const hy = h >= 0 ? (Math.floor(h / vw) + 0.5) * VOXEL : 0;
    out[o + 18] = free ? vLeft / free : 0;
    out[o + 19] = free ? cLeft / free : 0;
    out[o + 20] = this.view ? this.phase / 2 : 0;
    out[o + 21] = h >= 0 ? Math.hypot(gx - hx, gy - hy) / 20 : 0;
    out[o + 22] = h >= 0 ? Math.hypot(f.pos[0] - hx, f.pos[1] - hy) / 20 : 0;
    out[o + 23] = this.returnTask ? 1 : 0;
  }

  /** Neighbours of k (8-connected) that are flown or not traversable. */
  private edgeCount(f: SensorFrame, base: number, k: number): number {
    const x = k % f.vw;
    const y = (k - x) / f.vw;
    let n = 0;
    for (let d = 0; d < 8; d++) {
      const nx = x + DX[d]!;
      const ny = y + DY[d]!;
      if (nx < 0 || ny < 0 || nx >= f.vw || ny >= f.vd) {
        n += 1;
        continue;
      }
      const nk = base + ny * f.vw + nx;
      if (f.visited[nk] === 1 || !this.traversable(f, base, ny * f.vw + nx)) n += 1;
    }
    return n;
  }

  /** Straight segment between two world points stays on traversable voxels away from unknown space. */
  private lineClear(f: SensorFrame, base: number, ax: number, ay: number, bx: number, by: number): boolean {
    const l = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.ceil(l / (VOXEL * 0.4)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = Math.floor((ax + (bx - ax) * t) / VOXEL);
      const y = Math.floor((ay + (by - ay) * t) / VOXEL);
      if (x < 0 || y < 0 || x >= f.vw || y >= f.vd) return false;
      const k = y * f.vw + x;
      if (!this.traversable(f, base, k)) return false;
      if ((this.clear[k]! & 127) < 2 && i < steps) return false;
    }
    return true;
  }

  /** The take-off voxel's floor-plane index when the drone is on the take-off floor, else -1. */
  private homeOn(f: SensorFrame): number {
    if (this.home < 0) {
      const x = clamp(Math.floor(f.pos[0] / VOXEL), 0, f.vw - 1);
      const y = clamp(Math.floor(f.pos[1] / VOXEL), 0, f.vd - 1);
      this.home = this.floorOf(f) * this.plane + y * f.vw + x;
    }
    return Math.floor(this.home / this.plane) === this.floorOf(f) ? this.home % this.plane : -1;
  }

  /** A world-frame velocity command through this planner's safety filter (braking model on the quadrotor). */
  safeVelocity(f: SensorFrame, vx: number, vy: number): [number, number] {
    return this.braking ? brakingFilter(vx, vy, f.yaw, f.lidar, f.vel, this.braking, this.brakingMargin) : filterVelocity(vx, vy, f.yaw, f.lidar, this.safetyMargin, this.horizon);
  }

  /** The take-off voxel's centre when the drone is on the take-off floor, else null. */
  homePoint(f: SensorFrame): [number, number] | null {
    this.ensure(f);
    const h = this.homeOn(f);
    return h < 0 ? null : [((h % f.vw) + 0.5) * VOXEL, (Math.floor(h / f.vw) + 0.5) * VOXEL];
  }

  /**
   * Move the home goal to (x, y) on the take-off floor (a re-anchored take-off point, sim/homeAnchor.ts).
   * Before the first frame the take-off floor is not known yet, so this does nothing.
   */
  setHome(f: SensorFrame, x: number, y: number): void {
    if (this.home < 0) return;
    const hx = clamp(Math.floor(x / VOXEL), 0, f.vw - 1);
    const hy = clamp(Math.floor(y / VOXEL), 0, f.vd - 1);
    this.home = Math.floor(this.home / this.plane) * this.plane + hy * f.vw + hx;
  }

  /**
   * Meters of known-free path from the drone back to its take-off voxel (Infinity when there is none on
   * this floor). Plans on the current maps and leaves the goal being flown alone.
   */
  homeDistance(f: SensorFrame): number {
    this.ensure(f);
    const h = this.homeOn(f);
    if (h < 0) return Infinity;
    const hx = ((h % f.vw) + 0.5) * VOXEL;
    const hy = (Math.floor(h / f.vw) + 0.5) * VOXEL;
    if (Math.hypot(hx - f.pos[0], hy - f.pos[1]) < VOXEL * 1.5) return 0;
    const floor = this.floorOf(f);
    const flying = this.path;
    this.target = floor * this.plane + h;
    const g = this.planHome(f, floor);
    this.target = -1;
    const back = this.path;
    this.path = flying;
    if (g < 0) return Infinity;
    let d = 0;
    let px = f.pos[0];
    let py = f.pos[1];
    for (const k of back) {
      const x = ((k % f.vw) + 0.5) * VOXEL;
      const y = (Math.floor(k / f.vw) + 0.5) * VOXEL;
      d += Math.hypot(x - px, y - py);
      px = x;
      py = y;
    }
    return d;
  }

  act(f: SensorFrame): SensorCommand {
    this.ensure(f);
    this.lastSafetyCut = 0;
    const floor = this.floorOf(f);
    const base = floor * this.plane;
    if (floor !== this.lastFloor) {
      this.goal = -1;
      this.lastFloor = floor;
    }
    const h = this.homeOn(f);
    const homing = this.homing && h >= 0;
    if (homing) {
      const hx = ((h % f.vw) + 0.5) * VOXEL;
      const hy = (Math.floor(h / f.vw) + 0.5) * VOXEL;
      // Back over the take-off voxel: hold there.
      if (Math.hypot(hx - f.pos[0], hy - f.pos[1]) < 0.4) {
        const zt = floor * f.floorHeight + this.flyHeight;
        return { vx: 0, vy: 0, vz: clamp((zt - f.pos[2]) * 2, -0.6, 0.6), yawRate: 0, exploring: false };
      }
    }
    if (this.view && !homing) this.markView(f, base);
    const goalValid = homing
      ? this.goal === base + h && this.goalFloor === floor
      : this.goal >= 0 && this.goalFloor === floor && !this.covered(f, this.goal) && this.traversable(f, 0, this.goal) && !this.banned[this.goal];
    if (homing && (!goalValid || this.sinceReplan >= this.replanEvery)) {
      this.target = base + h;
      const g = this.planHome(f, floor);
      this.target = -1;
      this.goal = g >= 0 ? base + g : -1;
      this.goalFloor = floor;
      this.sinceReplan = 0;
    } else if (!goalValid || this.sinceReplan >= this.replanEvery) {
      // View mode escalates per replan: unviewed voxels, then the edge of unknown space (a corridor
      // the sparse lidar ring has not mapped to its end), then, with `sweep`, unflown voxels.
      if (this.view) this.phase = 0;
      let g = this.plan(f, floor);
      if (g < 0 && this.view) {
        this.phase = 1;
        g = this.plan(f, floor);
        if (g < 0 && this.view.sweep) {
          this.phase = 2;
          g = this.plan(f, floor);
        }
      }
      const next = g >= 0 ? base + g : -1;
      if (next !== this.goal) {
        this.bestGoalDist = Infinity;
        this.noProgress = 0;
      }
      this.goal = next;
      this.goalFloor = floor;
      this.sinceReplan = 0;
    } else {
      this.clearance(f, base);
    }
    this.sinceReplan += 1;

    const zTarget = floor * f.floorHeight + this.flyHeight;
    let vz = clamp((zTarget - f.pos[2]) * 2, -0.6, 0.6);
    // Something under the drone (a table, a bed): climb over it rather than settle onto it.
    if (vz < 0 && !descentClear(f.lidar)) vz = 0;
    if (vz < 0 && !descentClear(f.lidar)) vz = 0;
    if (f.alt < 0.55) vz = Math.max(vz, 0.4);

    if (this.goal < 0) {
      this.idle += 1;
      return { vx: 0, vy: 0, vz, yawRate: 0.6, exploring: this.idle < 20 };
    }
    this.idle = 0;

    // Progress watchdog: a goal that has not gotten closer in 60 steps is banned.
    const g = this.goal % this.plane;
    const gx = ((g % f.vw) + 0.5) * VOXEL;
    const gy = (Math.floor(g / f.vw) + 0.5) * VOXEL;
    const dGoal = Math.hypot(gx - f.pos[0], gy - f.pos[1]);
    if (dGoal < this.bestGoalDist - 0.05) {
      this.bestGoalDist = dGoal;
      this.noProgress = 0;
    } else if (++this.noProgress > 60 && !homing) {
      this.banned[this.goal] = 1;
      this.goal = -1;
      this.noProgress = 0;
      this.bestGoalDist = Infinity;
    }

    // Pure pursuit: the farthest path voxel within 2.5 m that is in clear line of sight.
    let tx = gx;
    let ty = gy;
    const path = this.path;
    let picked = false;
    for (let i = Math.min(path.length - 1, 6); i >= 0; i--) {
      const k = path[i]!;
      const px = ((k % f.vw) + 0.5) * VOXEL;
      const py = (Math.floor(k / f.vw) + 0.5) * VOXEL;
      if (Math.hypot(px - f.pos[0], py - f.pos[1]) > 2.5) continue;
      if (this.lineClear(f, base, f.pos[0], f.pos[1], px, py)) {
        tx = px;
        ty = py;
        picked = true;
        break;
      }
    }
    if (!picked && path.length) {
      const k = path[0]!;
      tx = ((k % f.vw) + 0.5) * VOXEL;
      ty = (Math.floor(k / f.vw) + 0.5) * VOXEL;
    }
    const ex = tx - f.pos[0];
    const ey = ty - f.pos[1];
    const el = Math.hypot(ex, ey);
    const tr = this.tracker;
    let sp = this.speed;
    if (tr && el > 1e-6) {
      sp = profileSpeed(f.pos[0], f.pos[1], this.stringPull(f, base, tr.lookahead), sp, tr, this.pulledToEnd);
      // Lane end: the sweep turns where the run of unflown air ahead stops, so arrive there at turning speed.
      if (tr.lane) sp = Math.min(sp, approachSpeed(uTurnSpeed(tr, sp), this.laneAhead(f, base, ex / el, ey / el, tr.lookahead), tr));
    }
    let vx = el > 1e-6 ? (ex / el) * sp : 0;
    let vy = el > 1e-6 ? (ey / el) * sp : 0;
    if (tr) [vx, vy] = this.shaper.shape(vx, vy, tr.accel, POLICY_DT, f.vel);
    const sx = vx;
    const sy = vy;
    const lidar = this.mapFill && f.occupied ? this.fillFromMap(f, floor) : f.lidar;
    [vx, vy] = this.braking
      ? brakingFilter(vx, vy, f.yaw, lidar, f.vel, this.braking, this.brakingMargin)
      : filterVelocity(vx, vy, f.yaw, lidar, this.safetyMargin, this.horizon);
    this.lastSafetyCut = Math.hypot(sx - vx, sy - vy);
    // A cut by the safety filter is where the next ramp starts from.
    if (tr && (vx !== sx || vy !== sy)) this.shaper.hold(vx, vy);
    if (this.sensorFault) {
      vx *= FAULT_SPEED;
      vy *= FAULT_SPEED;
    }
    let yawRate = 0;
    const aim = this.view?.look && !homing ? this.lookHeading() : null;
    if (aim !== null) {
      const v = this.view!;
      const cap = v.lookYawRate > 0 ? Math.min(v.lookYawRate, MAX_YAW_RATE) : tr ? Math.min(tr.yawRate, MAX_YAW_RATE) : MAX_YAW_RATE;
      yawRate = clamp(wrap(aim - f.yaw) * 2, -cap, cap);
    } else if (this.faceTravel && el > 0.2) {
      const cap = tr ? Math.min(tr.yawRate, MAX_YAW_RATE) : MAX_YAW_RATE;
      yawRate = clamp(wrap(fdlibm.atan2(ey, ex) - f.yaw) * 2, -cap, cap);
    }
    return { vx, vy, vz, yawRate, exploring: true };
  }

  /** Heading whose camera window holds the most camera-unviewed voxels within the view radius, or null. */
  private lookHeading(): number | null {
    const v = this.view!;
    const g = this.rayGain;
    const m = g.length;
    if (!m) return null;
    const w = Math.max(0, Math.floor(((v.look / (Math.PI * 2)) * m) / 2));
    let best = -1;
    let bestSum = 0;
    for (let c = 0; c < m; c++) {
      let sum = 0;
      for (let d = -w; d <= w; d++) sum += g[(c + d + m) % m]!;
      if (sum > bestSum) {
        bestSum = sum;
        best = c;
      }
    }
    return best >= 0 && bestSum >= v.lookMin ? (best / m) * Math.PI * 2 : null;
  }

  /**
   * Meters of unflown, traversable air straight ahead along (ux, uy) before the
   * first flown or blocked voxel, up to `max`: where the current sweep lane ends.
   */
  private laneAhead(f: SensorFrame, base: number, ux: number, uy: number, max: number): number {
    return this.laneFrom(f, base, f.pos[0], f.pos[1], ux, uy, max);
  }

  private laneFrom(f: SensorFrame, base: number, ox: number, oy: number, ux: number, uy: number, max: number): number {
    const stepM = VOXEL * 0.5;
    let lastK = -1;
    for (let d = stepM; d <= max; d += stepM) {
      const x = Math.floor((ox + ux * d) / VOXEL);
      const y = Math.floor((oy + uy * d) / VOXEL);
      if (x < 0 || y < 0 || x >= f.vw || y >= f.vd) return d - stepM;
      const k = y * f.vw + x;
      if (k === lastK) continue;
      lastK = k;
      if (f.visited[base + k] === 1 && d > VOXEL) return d - stepM;
      if (!this.traversable(f, base, k)) return d - stepM;
    }
    return max;
  }

  /**
   * The path ahead as straight legs: from the drone, repeatedly jump to the
   * farthest path voxel in clear line of sight, up to `lookahead` meters of
   * path. Returns the leg end points (the last one is the path's end or the
   * lookahead cut).
   */
  private stringPull(f: SensorFrame, base: number, lookahead: number): [number, number][] {
    this.corners.length = 0;
    this.pulledToEnd = false;
    if (!this.path.length) return this.corners;
    this.stringPullPath(f, base, this.path, lookahead, 8, this.corners);
    return this.corners;
  }

  /** String-pull `path` into at most `maxLegs` legs within `lookahead` meters; sets pulledToEnd. */
  private stringPullPath(f: SensorFrame, base: number, path: readonly number[], lookahead: number, maxLegs: number, out: [number, number][]): [number, number][] {
    out.length = 0;
    if (!path.length) return out;
    const vw = f.vw;
    const px = (k: number) => ((k % vw) + 0.5) * VOXEL;
    const py = (k: number) => (Math.floor(k / vw) + 0.5) * VOXEL;
    // Path voxels within the lookahead, by path length from the first one.
    let last = 0;
    let along = Math.hypot(px(path[0]!) - f.pos[0], py(path[0]!) - f.pos[1]);
    while (last + 1 < path.length && along < lookahead) {
      along += Math.hypot(px(path[last + 1]!) - px(path[last]!), py(path[last + 1]!) - py(path[last]!));
      last += 1;
    }
    let ax = f.pos[0];
    let ay = f.pos[1];
    let i = -1;
    while (i < last && out.length < maxLegs) {
      let j = i + 1;
      for (let c = last; c > i + 1; c--) {
        if (this.lineClear(f, base, ax, ay, px(path[c]!), py(path[c]!))) {
          j = c;
          break;
        }
      }
      ax = px(path[j]!);
      ay = py(path[j]!);
      out.push([ax, ay]);
      i = j;
    }
    this.pulledToEnd = last === path.length - 1;
    return out;
  }
}

const lidarScratch = new Float64Array(LIDAR_H);

/** World-frame horizontal velocity from the observation's IMU estimate (body frame, normalized). */
export function measuredVelocity(obs: Float32Array, yaw: number): [number, number] {
  const f = obs[C.OBS.vel]! * C.MAX_SPEED_H;
  const l = obs[C.OBS.vel + 1]! * C.MAX_SPEED_H;
  const cy = fdlibm.cos(yaw);
  const sy = fdlibm.sin(yaw);
  return [cy * f - sy * l, sy * f + cy * l];
}

/** The sensor frame a pilot in the coverage env may use: its pose, lidar, and its own maps. */
export function sensorFrame(env: ExplorerEnv, obs: Float32Array): SensorFrame {
  const spec = env.building!;
  const s = env.snapshot();
  for (let i = 0; i < LIDAR_H; i++) lidarScratch[i] = obs[C.OBS.lidar + i]! * LIDAR_MAX;
  return {
    seen: env.seenGrid,
    visited: env.visitedGrid,
    ...voxelLayout(spec),
    floorHeight: spec.floorHeight,
    pos: s.pos,
    yaw: s.yaw,
    lidar: lidarScratch,
    alt: obs[C.OBS.alt]! * spec.floorHeight,
    vel: measuredVelocity(obs, s.yaw),
    timeLeft: obs[C.OBS.time]!,
  };
}

/** World-frame command to the env's body-frame tanh action; the speeds are what a full action asks for (a drone file's, src/drone). */
export function commandToAction(
  cmd: { vx: number; vy: number; vz: number; yawRate: number },
  yaw: number,
  out = new Float32Array(4),
  speedH = MAX_SPEED_H,
  speedV = MAX_SPEED_V,
  yawRate = MAX_YAW_RATE,
): Float32Array {
  const cy = fdlibm.cos(yaw);
  const sy = fdlibm.sin(yaw);
  const fwd = cy * cmd.vx + sy * cmd.vy;
  const left = -sy * cmd.vx + cy * cmd.vy;
  out[0] = clamp(fwd / speedH, -1, 1);
  out[1] = clamp(left / speedH, -1, 1);
  out[2] = clamp(cmd.vz / speedV, -1, 1);
  out[3] = clamp(cmd.yawRate / yawRate, -1, 1);
  return out;
}
