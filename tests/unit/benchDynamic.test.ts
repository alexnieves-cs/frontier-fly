import { beforeAll, describe, expect, it } from 'vitest';
import { BASELINES } from '../../src/bench/baselines';
import { DYNAMIC, DynamicScene, pickDoors } from '../../src/bench/dynamic';
import { DYNAMIC_TASKS, trackRuns } from '../../src/bench/hard';
import { runBenchEpisode } from '../../src/bench/run';
import { CELL, DRONE_RADIUS } from '../../src/shared/constants';
import { RNG } from '../../src/shared/rng';
import type { BuildingSpec } from '../../src/shared/types';
import { createEnv } from '../../src/sim/env';
import { followPath } from '../../src/targets/motion';
import { initPhysics, PhysicsWorld } from '../../src/sim/world';

beforeAll(async () => {
  await initPhysics();
});

/** Two rooms side by side, the wall between them at x = 7 with doorways at y = 1 and y = 6 (a loop). */
function loopRooms(): BuildingSpec {
  const w = 14;
  const d = 8;
  const cells = new Uint8Array(w * d).fill(CELL.WALL);
  for (let y = 1; y < 7; y++) for (let x = 1; x < 13; x++) if (x !== 7) cells[y * w + x] = CELL.EMPTY;
  cells[1 * w + 7] = CELL.DOOR;
  cells[6 * w + 7] = CELL.DOOR;
  return {
    seed: 3,
    cellSize: 1,
    floorHeight: 3,
    floors: [{ w, d, cells, rooms: [{ id: 0, x: 1, z: 1, w: 6, d: 6 }, { id: 1, x: 8, z: 1, w: 5, d: 6 }] }],
    spawn: [2.5, 3.5, 1.2],
    reachableVoxels: 0,
  };
}

describe('Dynamic-hazards track', () => {
  it('shuts only doors that keep the floor joined to take-off', () => {
    const spec = loopRooms();
    const doors = pickDoors(spec, 2, new RNG(1, 't'), 0);
    // Either doorway alone leaves the loop's other side open; both would cut the second room off.
    expect(doors.length).toBe(1);
  });

  it('walks people, blocks the lidar with them, and leaves the world as built', () => {
    const spec = loopRooms();
    const world = new PhysicsWorld(spec);
    const before = world.cast(1.5, 3.5, 1.2, 1, 0, 0, 20)!.dist;
    const scene = new DynamicScene(world, spec, 5, spec.spawn, { walkers: 2, doors: 1 }, 400);
    const p0 = scene.walkers.map((w) => [...w.feet]);
    // Far from everything: nothing holds the walkers up.
    for (let s = 1; s <= 40; s++) scene.advance(s, [0.5, 0.5, 1.2]);
    scene.walkers.forEach((w, i) => expect(Math.hypot(w.feet[0] - p0[i]![0]!, w.feet[1] - p0[i]![1]!)).toBeGreaterThan(1));
    // A walker is a solid: the contact test and a ray through it both see it.
    const w = scene.walkers[0]!;
    expect(world.penetrates([w.feet[0], w.feet[1], 1.2])).toBe(true);
    const hit = world.cast(w.feet[0] - 2, w.feet[1], 1.0, 1, 0, 0, 20);
    expect(hit!.dist).toBeLessThan(2);
    const stats = scene.finish();
    expect(stats.walkers).toBe(2);
    expect(world.penetrates([w.feet[0], w.feet[1], 1.2])).toBe(false);
    expect(world.cast(1.5, 3.5, 1.2, 1, 0, 0, 20)!.dist).toBeCloseTo(before, 6);
    world.free();
  });

  it('shuts a door on time, but never on the drone', () => {
    const spec = loopRooms();
    const world = new PhysicsWorld(spec);
    const scene = new DynamicScene(world, spec, 5, spec.spawn, { walkers: 0, doors: 1 }, 400);
    const door = scene.doors[0]!;
    const inDoorway: [number, number, number] = [door.c[0], door.c[1], 1.2];
    for (let s = 1; s <= door.at + 20; s++) scene.advance(s, inDoorway);
    expect(door.shut).toBe(false);
    for (let s = door.at + 21; s <= door.at + 22; s++) scene.advance(s, [2.5, 3.5, 1.2]);
    expect(door.shut).toBe(true);
    expect(world.penetrates([door.c[0], door.c[1], 1.2])).toBe(true);
    const stats = scene.finish();
    expect(stats.doorsShut).toBe(1);
    expect(stats.heldS).toBeGreaterThan(0.9);
    world.free();
  });

  it('stops a person in front of the drone instead of walking into it', () => {
    const spec = loopRooms();
    const world = new PhysicsWorld(spec);
    const scene = new DynamicScene(world, spec, 5, spec.spawn, { walkers: 1, doors: 0 }, 400);
    const w = scene.walkers[0]!;
    // Hover half a metre ahead of the walker on its loop: they hold, and never touch the drone.
    const at = (dist: number) => followPath(w.route, 1, ((dist % w.length) + w.length) % w.length).feet;
    const ahead = at(w.dist + w.dir * 0.5);
    const drone: [number, number, number] = [ahead[0], ahead[1], 1.2];
    const start = w.dist;
    for (let s = 1; s <= 40; s++) scene.advance(s, drone);
    expect(w.dist).toBe(start);
    const stats = scene.finish();
    expect(stats.blockedS).toBeCloseTo(2, 6);
    expect(stats.personTouch).toBe(0);
    expect(DRONE_RADIUS).toBeLessThan(0.5);
    world.free();
  });

  it('flies a dynamic task end to end, the same way twice', async () => {
    const env = await createEnv();
    const task = { ...DYNAMIC_TASKS[2]!, maxSteps: 200 };
    const run = trackRuns('dynamic', 'dev', 2)[0]!;
    const a = runBenchEpisode(env, task, run, BASELINES['yamauchi']!());
    const b = runBenchEpisode(env, task, run, BASELINES['yamauchi']!());
    expect(a.dynamic).toBeDefined();
    expect(a.dynamic!.doors).toBeGreaterThan(0);
    expect(b).toEqual(a);
    expect(DYNAMIC.doorWindow[1]).toBeLessThan(1);
    env.dispose();
  });
});
