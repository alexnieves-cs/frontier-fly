import { afterEach, describe, expect, it, vi } from 'vitest';
import { Track, fetchSwarm, type SwarmBundle } from '../../src/swarm/film';

/** Per-drone frame columns, as scripts/px4/team-film.ts writes them. */
const COL = { x: 0, y: 1, z: 2, yaw: 3, roll: 4, pitch: 5, ekfX: 6, ekfY: 7, ekfZ: 8, m0: 9, m1: 10, m2: 11, m3: 12, launched: 13, done: 14, returning: 15, goalX: 16, goalY: 17 } as const;
const PER = 18;
type Cols = Partial<Record<keyof typeof COL, number>>;

/** One frame row: t, coverage, baseKnown, then each drone's 18 columns (missing ones 0, goal -1). */
function row(t: number, coverage: number, baseKnown: number, ...drones: Cols[]): number[] {
  const out = [t, coverage, baseKnown];
  for (const d of drones) {
    const v = new Array<number>(PER).fill(0);
    v[COL.goalX] = v[COL.goalY] = -1;
    for (const [k, x] of Object.entries(d)) v[COL[k as keyof typeof COL]] = x;
    out.push(...v);
  }
  return out;
}

/** A film on a 4 x 3 cell floor (two floors) with spawn (2, 0.5, 1). */
function bundle(dt: number, frames: number[][], flown: number[] = []): SwarmBundle {
  const drones = (frames[0]!.length - 3) / PER;
  return {
    schema: 1,
    id: 'test',
    cond: 'hard',
    condLabel: 'test',
    size: 4,
    budgetS: 10,
    seed: 1,
    drones,
    dt,
    autopilot: 'test',
    frames,
    flown,
    result: { coverage: 0, t50: null, t80: null, baseKnown: 0, collisions: 0, crashes: 0, droneContacts: 0, steps: frames.length },
    spec: {
      seed: 1,
      cellSize: 1,
      floorHeight: 3,
      floors: [
        { w: 4, d: 3, cells: new Uint8Array(12), rooms: [] },
        { w: 4, d: 3, cells: new Uint8Array(12), rooms: [] },
      ],
      spawn: [2, 0.5, 1],
      reachableVoxels: 0,
    },
    base: [2, -2, 1],
    solo: null,
    sameBuilding: [],
    study: { split: 'test', buildings: 0, rows: [] },
  };
}

/** One drone flying along x at 2 m/s, sampled every 0.5 s for 2 s. */
const straight = new Track(bundle(0.5, [0, 1, 2, 3, 4].map((k) => row(k * 0.5, k / 4, k / 8, { x: k, y: 1, z: 1, launched: 1 }))));

describe('swarm film loading', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches a bundle and turns its packed cell lists back into typed arrays', async () => {
    const packed = { ...bundle(0.5, [row(0, 0, 0, {})]), spec: { floors: [{ w: 2, d: 1, cells: [0, 2], surfaces: [3, 1] }, { w: 2, d: 1, cells: [1, 1] }] } };
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => packed }));
    vi.stubGlobal('fetch', fetchMock);
    const b = await fetchSwarm('/swarm/test.json');
    expect(fetchMock).toHaveBeenCalledWith('/swarm/test.json');
    const [f0, f1] = b.spec.floors;
    expect(f0!.cells).toBeInstanceOf(Uint8Array);
    expect(Array.from(f0!.cells)).toEqual([0, 2]);
    expect(f0!.surfaces).toBeInstanceOf(Uint8Array);
    expect(Array.from(f0!.surfaces!)).toEqual([3, 1]);
    expect(Array.from(f1!.cells)).toEqual([1, 1]);
    expect(f1!.surfaces).toBeUndefined();
  });

  it('names the URL and the status when the request fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })),
    );
    await expect(fetchSwarm('/swarm/missing.json')).rejects.toThrow('/swarm/missing.json: HTTP 404');
  });
});

describe('swarm film sampling', () => {
  it('reads its length, step and voxel grid from the bundle', () => {
    expect(straight.n).toBe(1);
    expect(straight.dt).toBe(0.5);
    expect(straight.end).toBe(2);
    expect(straight.voxel).toBe(0.5);
    expect([straight.vw, straight.vd]).toEqual([8, 6]);
  });

  it('interpolates coverage and the base map between frames, and holds them past either end', () => {
    expect(straight.coverage(0.25)).toBeCloseTo(0.125, 12);
    expect(straight.coverage(1.6)).toBeCloseTo(0.8, 12);
    expect(straight.baseKnown(1.6)).toBeCloseTo(0.4, 12);
    expect(straight.coverage(-3)).toBe(0);
    expect(straight.coverage(9)).toBe(1);
    expect(straight.baseKnown(9)).toBe(0.5);
  });

  it('interpolates a drone between frames and clamps to the first and last frames', () => {
    const s = straight.sample(0.8, 0);
    expect([s.x, s.y, s.z]).toEqual([1.6, 1, 1].map((v) => expect.closeTo(v, 12)));
    expect(straight.sample(-1, 0).x).toBe(0);
    expect(straight.sample(50, 0).x).toBe(4);
  });

  it('measures velocity across the neighbouring frames, at the ends too', () => {
    for (const t of [0, 0.3, 1, 1.75, 2]) {
      const s = straight.sample(t, 0);
      expect([s.vx, s.vy, s.vz]).toEqual([2, 0, 0].map((v) => expect.closeTo(v, 12)));
    }
    const still = new Track(bundle(0.5, [row(0, 0, 0, { x: 1 }), row(0.5, 0, 0, { x: 1 })]));
    expect(still.sample(0.2, 0).vx).toBe(0);
  });

  it('turns yaw the short way across +-pi', () => {
    const up = new Track(bundle(1, [row(0, 0, 0, { yaw: 3 }), row(1, 0, 0, { yaw: -3 })]));
    expect(up.sample(0.5, 0).yaw).toBeCloseTo(Math.PI, 12);
    const down = new Track(bundle(1, [row(0, 0, 0, { yaw: -3 }), row(1, 0, 0, { yaw: 3 })]));
    expect(down.sample(0.5, 0).yaw).toBeCloseTo(-Math.PI, 12);
    const plain = new Track(bundle(1, [row(0, 0, 0, { yaw: 0.2 }), row(1, 0, 0, { yaw: 0.6 })]));
    expect(plain.sample(0.25, 0).yaw).toBeCloseTo(0.3, 12);
  });

  it('reports attitude, motors and the EKF error against the truth', () => {
    const t = new Track(
      bundle(1, [
        row(0, 0, 0, { x: 1, y: 2, z: 1, roll: 0.1, pitch: -0.2, ekfX: 1, ekfY: 2, ekfZ: 1, m0: 0.2, m1: 0.4, m2: 0.6, m3: 0.8 }),
        row(1, 0, 0, { x: 1, y: 2, z: 1, roll: 0.3, pitch: 0, ekfX: 1.3, ekfY: 2.4, ekfZ: 1, m0: 0.4, m1: 0.4, m2: 0.4, m3: 0.4 }),
      ]),
    );
    const s = t.sample(0.5, 0);
    expect(s.roll).toBeCloseTo(0.2, 12);
    expect(s.pitch).toBeCloseTo(-0.1, 12);
    expect(s.ekf).toEqual([1.15, 2.2, 1].map((v) => expect.closeTo(v, 12)));
    expect(s.ekfErr).toBeCloseTo(0.25, 12);
    expect(s.motors).toEqual([0.3, 0.4, 0.5, 0.6].map((v) => expect.closeTo(v, 12)));
  });

  it('spins the rotors by the integral of the mean motor command', () => {
    const t = new Track(bundle(0.5, [0, 1, 2].map((k) => row(k * 0.5, 0, 0, { m0: 0.5, m1: 0.5, m2: 0.5, m3: 0.5 }))));
    const perFrame = 0.5 * 0.5 * 2 * Math.PI * 9;
    expect(t.sample(0, 0).rotor).toBe(0);
    expect(t.sample(0.5, 0).rotor).toBeCloseTo(perFrame, 5);
    expect(t.sample(0.75, 0).rotor).toBeCloseTo(1.5 * perFrame, 5);
    expect(t.sample(1, 0).rotor).toBeCloseTo(2 * perFrame, 5);
  });

  it('takes the mode and goal from the nearer frame, finished over heading back over searching', () => {
    const frames = [
      row(0, 0, 0, { goalX: 3, goalY: 1 }),
      row(1, 0, 0, { launched: 1, goalX: 3, goalY: 1 }),
      row(2, 0, 0, { launched: 1 }),
      row(3, 0, 0, { launched: 1, returning: 1, goalX: 0.5, goalY: 0.5 }),
      row(4, 0, 0, { launched: 1, returning: 1, done: 1, goalX: 0.5, goalY: 0.5 }),
    ];
    const t = new Track(bundle(1, frames));
    const at = (x: number) => t.sample(x, 0);
    expect(at(0).mode).toBe('waiting');
    expect(at(0).goal).toBeNull();
    expect(at(0.49).mode).toBe('waiting');
    expect(at(0.5).mode).toBe('searching');
    expect(at(1).goal).toEqual([3, 1]);
    expect(at(2).mode).toBe('searching');
    expect(at(2).goal).toBeNull();
    expect(at(3).mode).toBe('returning');
    expect(at(3).goal).toEqual([0.5, 0.5]);
    expect(at(4).mode).toBe('done');
    expect(at(4).goal).toBeNull();
  });

  it('finds the mean of the launched drones, or the spawn before any launch', () => {
    const t = new Track(
      bundle(1, [
        row(0, 0, 0, { x: 1, y: 1, z: 0.2 }, { x: 3, y: 1, z: 0.2 }, { x: 2, y: 2, z: 0.2 }),
        row(1, 0, 0, { x: 1, y: 1, z: 1, launched: 1 }, { x: 3, y: 2, z: 2, launched: 1, done: 1 }, { x: 2, y: 2, z: 0.2 }),
      ]),
    );
    const before = t.centroid(0);
    expect(before).toEqual([2, 0.5, 1]);
    before[0] = 99;
    expect(t.b.spec.spawn).toEqual([2, 0.5, 1]);
    // A drone back on the ground still counts; one not yet launched does not.
    expect(t.centroid(1)).toEqual([2, 1.5, 1.5]);
  });

  it('lists the drone events in time order', () => {
    const t = new Track(
      bundle(1, [
        row(0, 0, 0, {}, { x: 3 }),
        row(1, 0, 0, { launched: 1 }, { x: 3 }),
        row(2, 0, 0, { launched: 1 }, { x: 3, launched: 1 }),
        row(3, 0, 0, { launched: 1, returning: 1 }, { x: 3, launched: 1 }),
        row(4, 0, 0, { launched: 1, returning: 1, done: 1 }, { x: 3, launched: 1 }),
      ]),
    );
    expect(t.events.map((e) => [e.t, e.drone, e.text])).toEqual([
      [1, 0, 'Drone 1 launched'],
      [2, 1, 'Drone 2 launched'],
      [3, 0, 'Drone 1 heading back'],
      [4, 0, 'Drone 1 finished'],
    ]);
    expect(t.t50).toBeNull();
    expect(t.t80).toBeNull();
  });
});

describe('swarm film paths', () => {
  it('returns every frame strictly between the ends, with exact end points', () => {
    const p = straight.path(0, 0.25, 1.75);
    expect(p.filter((_, i) => i % 3 === 0)).toEqual([0.5, 1, 2, 3, 3.5].map((v) => expect.closeTo(v, 12)));
    expect(p.filter((_, i) => i % 3 !== 0).every((v) => v === 1)).toBe(true);
    // Ends on frames are not repeated.
    expect(straight.path(0, 0.5, 1.5).filter((_, i) => i % 3 === 0)).toEqual([1, 2, 3].map((v) => expect.closeTo(v, 12)));
  });

  it('starts at the first frame for a negative start and stops at the last frame', () => {
    const p = straight.path(0, -1, 0.6);
    expect(p.slice(0, 3)).toEqual([0, 1, 1]);
    expect(p[p.length - 3]).toBeCloseTo(1.2, 12);
    const tail = straight.path(0, 1.5, 10);
    expect(tail.slice(0, 3)).toEqual([3, 1, 1]);
    expect(tail.slice(-3)).toEqual([4, 1, 1]);
  });

  it('reuses the output array, and is empty for an empty span', () => {
    const out = [9, 9, 9, 9];
    expect(straight.path(0, 0, 1, out)).toBe(out);
    expect(out).toHaveLength(9);
    expect(straight.path(0, 1, 1, out)).toBe(out);
    expect(out).toEqual([]);
    expect(straight.path(0, 1.5, 0.5)).toEqual([]);
  });
});

describe('swarm film tiles', () => {
  // Voxels: index = floor * vw * vd + vy * vw + vx, with vw 8 and vd 6 on this floor.
  const flown = [1, 0, 0, 2, 8 * 6 + 2 * 8 + 3, 1, 2, 7, 0, 4, 5, 1];
  const t = new Track(
    bundle(
      0.5,
      [0, 1, 2, 3, 4].map((k) => row(k * 0.5, 0, 0, {}, {})),
      flown,
    ),
  );

  it('places each flown voxel by floor, row and column, at the time of its frame', () => {
    expect(Array.from(t.tileT)).toEqual([0.5, 1, 1, 2]);
    expect(Array.from(t.tileX)).toEqual([0.25, 1.75, 3.75, 2.75]);
    expect(Array.from(t.tileY)).toEqual([0.25, 1.25, 0.25, 0.25]);
    expect(Array.from(t.tileZ)).toEqual([0, 3, 0, 0]);
    expect(Array.from(t.tileDrone)).toEqual([0, 1, 0, 1]);
  });

  it('counts the tiles flown by a time, that time included', () => {
    expect([0, 0.49, 0.5, 0.99, 1, 1.5, 2, 9].map((x) => t.tilesUpTo(x))).toEqual([0, 0, 1, 1, 3, 3, 4, 4]);
  });

  it('splits the floor flown so far between the drones', () => {
    expect(t.shares(0.2)).toEqual([0, 0]);
    expect(t.shares(0.5)).toEqual([1, 0]);
    expect(t.shares(1)).toEqual([2 / 3, 1 / 3]);
    expect(t.shares(2)).toEqual([0.5, 0.5]);
  });
});
