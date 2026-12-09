/**
 * The dynamic-hazards track (FrontierBench Hard, round 7): the building does not hold still.
 *
 * - People walk through it. Each walker is a 0.5 x 0.5 x 1.75 m solid that follows a loop through
 *   several rooms of the take-off floor (the overwatch track's walker routes, bench/overwatch.ts) at
 *   1.0 to 1.4 m/s, a brisk indoor walk. The lidar and the camera see them and the drone can hit them:
 *   flying into a person is a contact like any other, under the crash rule. A person never walks into
 *   the drone: when the drone is in their way they stop until it moves (and the time they spend
 *   stopped is reported), so every contact is the pilot's.
 * - Doors swing shut. A few interior doorways get a door leaf that closes at a seeded time between
 *   a share DYNAMIC.doorWindow of the flight's time budget, as fire doors do when an alarm trips. A shut door is as solid as a wall.
 *   It never closes on the drone: while the drone is in the doorway the door waits. Only doors that
 *   leave DYNAMIC.minReachable of the floor's reachable cells joined to take-off are picked, so most of
 *   the building stays reachable, but rooms behind a shut door may not be, and a planned path through
 *   a doorway the drone has already flown can close in front of it.
 *
 * Nothing in a pilot's maps is told what moves. A person leaves a trail of lidar returns in an
 * occupancy map until later rays pass through the air they left, and a doorway the map holds as open
 * shuts without notice. The score is FrontierBench Hard's forward camera footprint, out of the same
 * reachable volume as before the doors shut, so a pilot that sees rooms before their doors close
 * scores more. People and door leaves block the camera's view too.
 */
import { findDoorways, type Doorway } from '../gen/hazards';
import { reachableMasks } from '../gen/validate';
import { CELL, DRONE_RADIUS, SURFACE } from '../shared/constants';
import { RNG } from '../shared/rng';
import type { BuildingSpec } from '../shared/types';
import { followPath } from '../targets/motion';
import type { Vec3 } from '../targets/types';
import { walkerRoute } from './overwatch';
import type { PhysicsWorld } from '../sim/world';

/** What moves on a dynamic task. */
export interface DynamicParams {
  /** People walking loops through the take-off floor. */
  walkers: number;
  /** Interior doors that swing shut mid-flight. */
  doors: number;
}

export const DYNAMIC = {
  /** Walking speed range, m/s. */
  speed: [1.0, 1.4] as [number, number],
  /** A walker's half extents across, metres, and height. */
  half: 0.25,
  height: 1.75,
  /** A walker stops while the drone is within this of the box it is about to step into, metres. */
  yield: 0.6,
  /** A door waits to shut while the drone is within this of its leaf, metres (a door closer swings it over a few seconds). */
  doorHold: 1.5,
  /** A walker starts at least this far from take-off, metres. */
  startClear: 4,
  /** Share of the flight's time budget between which each door shuts. */
  doorWindow: [0.15, 0.65] as [number, number],
  /** Thickness of a door leaf, metres. */
  leaf: 0.08,
  /** Shut doors never leave less than this share of the take-off floor's reachable cells joined to take-off. */
  minReachable: 0.6,
  /** Closer than this, horizontal metres, to a person counts as a close pass. */
  closePass: 1,
} as const;

/** One flight's dynamic-hazard columns. */
export interface DynamicStats {
  walkers: number;
  /** Doors that shut during the flight, and doors that were scheduled to. */
  doorsShut: number;
  doors: number;
  /** Seconds the drone spent within DYNAMIC.closePass of a person (horizontal, same floor). */
  closePassS: number;
  /** Seconds of walking that people lost waiting for the drone to get out of their way, summed over people. */
  blockedS: number;
  /** Seconds a door waited to shut because the drone was near its doorway, summed over doors. */
  heldS: number;
  /** Steps the drone was touching a person, and a shut door (the env counts the contacts; this says what with). */
  personTouch: number;
  doorTouch: number;
}

interface Walker {
  id: number;
  route: Vec3[];
  length: number;
  speed: number;
  /** Distance walked along the loop, metres (wraps). */
  dist: number;
  dir: 1 | -1;
  feet: Vec3;
}

interface Door {
  id: number;
  way: Doorway;
  /** Leaf centre and half extents. */
  c: [number, number, number];
  h: [number, number, number];
  /** Step at which it starts trying to shut. */
  at: number;
  shut: boolean;
}

function loopLength(route: Vec3[]): number {
  let total = 0;
  for (let i = 0; i < route.length; i++) {
    const a = route[i]!;
    const b = route[(i + 1) % route.length]!;
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return total;
}

function sphereBox(p: readonly [number, number, number], r: number, c: readonly number[], h: readonly number[]): boolean {
  let s = 0;
  for (let k = 0; k < 3; k++) {
    const v = Math.max(c[k]! - h[k]!, Math.min(p[k]!, c[k]! + h[k]!)) - p[k]!;
    s += v * v;
  }
  return s < r * r;
}

/** The doorways to shut on the take-off floor, seeded, each keeping the floor joined (DYNAMIC.minReachable). */
export function pickDoors(spec: BuildingSpec, n: number, rng: RNG, floor: number): Doorway[] {
  if (n <= 0) return [];
  const all = findDoorways(spec).filter((d) => d.floor === floor);
  const base = reachableMasks(spec)[floor]!.reduce((a, v) => a + v, 0);
  const cells = spec.floors[floor]!.cells.slice();
  const chosen: Doorway[] = [];
  const order = all.map((d) => ({ d, k: rng.next() })).sort((a, b) => a.k - b.k).map((x) => x.d);
  for (const way of order) {
    if (chosen.length >= n) break;
    const w = spec.floors[floor]!.w;
    const leaf: number[] = [];
    for (let p = way.from; p <= way.to; p++) leaf.push(way.axis === 'x' ? p * w + way.at : way.at * w + p);
    // Skip a doorway the drone takes off in or next to.
    const sx = Math.floor(spec.spawn[0] / spec.cellSize);
    const sy = Math.floor(spec.spawn[1] / spec.cellSize);
    if (leaf.some((k) => Math.abs((k % w) - sx) <= 2 && Math.abs(Math.floor(k / w) - sy) <= 2)) continue;
    const saved = leaf.map((k) => cells[k]!);
    for (const k of leaf) cells[k] = CELL.WALL;
    const trial: BuildingSpec = { ...spec, floors: spec.floors.map((f, i) => (i === floor ? { ...f, cells } : f)) };
    const left = reachableMasks(trial)[floor]!.reduce((a, v) => a + v, 0);
    if (left >= DYNAMIC.minReachable * base) chosen.push(way);
    else leaf.forEach((k, j) => (cells[k] = saved[j]!));
  }
  return chosen;
}

/**
 * The moving people and closing doors of one flight. Build it after env.reset, call `advance` after each env
 * step with the drone's true position, and `finish` at the end (it takes the solids out of the world).
 */
export class DynamicScene {
  readonly walkers: Walker[] = [];
  readonly doors: Door[] = [];
  private readonly floor: number;
  private closeSteps = 0;
  private blockedSteps = 0;
  private heldSteps = 0;
  private personTouch = 0;
  private doorTouch = 0;

  constructor(
    private readonly world: PhysicsWorld,
    private readonly spec: BuildingSpec,
    seed: number,
    start: readonly [number, number, number],
    params: DynamicParams,
    maxSteps: number,
  ) {
    world.clearDynamic();
    const rng = new RNG(seed >>> 0, 'dynamic');
    this.floor = Math.max(0, Math.min(spec.floors.length - 1, Math.floor(start[2] / spec.floorHeight)));
    for (let i = 0; i < params.walkers; i++) {
      const route = walkerRoute(spec, (seed * 31 + i * 7919) >>> 0, start);
      const length = loopLength(route);
      const speed = DYNAMIC.speed[0] + (DYNAMIC.speed[1] - DYNAMIC.speed[0]) * rng.next();
      const dir: 1 | -1 = rng.next() < 0.5 ? 1 : -1;
      // Start somewhere along the loop at least DYNAMIC.startClear from take-off (the route's own start is far).
      let dist = 0;
      for (let tries = 0; tries < 20; tries++) {
        const d = rng.next() * length;
        const p = followPath(route, 1, d).feet;
        if (Math.hypot(p[0] - start[0], p[1] - start[1]) >= DYNAMIC.startClear) {
          dist = d;
          break;
        }
      }
      const id = world.addDynamic(DYNAMIC.half, DYNAMIC.half, DYNAMIC.height / 2, SURFACE.DRYWALL);
      this.walkers.push({ id, route, length, speed, dist, dir, feet: followPath(route, 1, dist).feet });
    }
    const cs = spec.cellSize;
    const H = spec.floorHeight;
    for (const way of pickDoors(spec, params.doors, rng.fork('doors'), this.floor)) {
      const at = (way.at + 0.5) * cs;
      const mid = ((way.from + way.to + 1) / 2) * cs;
      const span = ((way.to - way.from + 1) * cs) / 2;
      const c: [number, number, number] = way.axis === 'x' ? [at, mid, this.floor * H + H / 2] : [mid, at, this.floor * H + H / 2];
      const h: [number, number, number] = way.axis === 'x' ? [DYNAMIC.leaf / 2, span, H / 2] : [span, DYNAMIC.leaf / 2, H / 2];
      const id = world.addDynamic(h[0], h[1], h[2], SURFACE.DOOR);
      const t = DYNAMIC.doorWindow[0] + (DYNAMIC.doorWindow[1] - DYNAMIC.doorWindow[0]) * rng.next();
      this.doors.push({ id, way, c, h, at: Math.round(t * maxSteps), shut: false });
      world.moveDynamic(id, c[0], c[1], c[2], false);
    }
    this.place();
  }

  private walkerAt(w: Walker, dist: number): Vec3 {
    const d = ((dist % w.length) + w.length) % w.length;
    return followPath(w.route, 1, d).feet;
  }

  /** Put every walker where it stands now and bring the ray casts up to date. */
  private place(): void {
    for (const w of this.walkers) this.world.moveDynamic(w.id, w.feet[0], w.feet[1], w.feet[2] + DYNAMIC.height / 2, true);
    this.world.syncDynamic();
  }

  /** Move everything one policy step (1/20 s) on, with the drone at its true position `pos`. */
  advance(step: number, pos: readonly [number, number, number]): void {
    const dt = 1 / 20;
    const z = this.floor * this.spec.floorHeight;
    const touch = DRONE_RADIUS + 0.02;
    if (this.walkers.some((w) => sphereBox(pos, touch, [w.feet[0], w.feet[1], z + DYNAMIC.height / 2], [DYNAMIC.half, DYNAMIC.half, DYNAMIC.height / 2]))) this.personTouch += 1;
    if (this.doors.some((d) => d.shut && sphereBox(pos, touch, d.c, d.h))) this.doorTouch += 1;
    const sameFloor = Math.floor(pos[2] / this.spec.floorHeight) === this.floor;
    let close = false;
    for (const w of this.walkers) {
      const nextDist = w.dist + w.dir * w.speed * dt;
      const next = this.walkerAt(w, nextDist);
      const c = [next[0], next[1], z + DYNAMIC.height / 2];
      const h = [DYNAMIC.half + DYNAMIC.yield, DYNAMIC.half + DYNAMIC.yield, DYNAMIC.height / 2];
      if (sphereBox(pos, DRONE_RADIUS, c, h)) this.blockedSteps += 1;
      else {
        w.dist = nextDist;
        w.feet = next;
      }
      if (sameFloor && Math.hypot(w.feet[0] - pos[0], w.feet[1] - pos[1]) < DYNAMIC.closePass) close = true;
    }
    if (close) this.closeSteps += 1;
    for (const d of this.doors) {
      if (d.shut || step < d.at) continue;
      if (sphereBox(pos, DRONE_RADIUS + DYNAMIC.doorHold, d.c, d.h)) {
        this.heldSteps += 1;
        continue;
      }
      d.shut = true;
      this.world.moveDynamic(d.id, d.c[0], d.c[1], d.c[2], true);
    }
    this.place();
  }

  /** The flight's columns; takes the moving solids out of the world. */
  finish(): DynamicStats {
    this.world.clearDynamic();
    return {
      walkers: this.walkers.length,
      doorsShut: this.doors.filter((d) => d.shut).length,
      doors: this.doors.length,
      closePassS: this.closeSteps / 20,
      blockedS: this.blockedSteps / 20,
      heldS: this.heldSteps / 20,
      personTouch: this.personTouch,
      doorTouch: this.doorTouch,
    };
  }
}
