import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { INTRO_S, OUTRO_S, SwarmDirector } from '../../src/swarm/director';
import { Track, unpackSwarm, type SwarmBundle, type SwarmFile } from '../../src/swarm/film';
import { CUT_H, toThree } from '../../src/swarm/scene';

const PER = 18;
/** director.ts keeps these private: sim seconds at true speed, sim seconds of the ramp, film seconds of a blend. */
const LAUNCH_S = 5;
const RAMP_S = 2.5;
const BLEND_S = 1.6;
/** Film seconds after a cue by which its blend is over. */
const SETTLED = BLEND_S + 0.01;

interface Pose {
  x: number;
  y: number;
  z: number;
  yaw?: number;
  launched?: boolean;
}
type Flight = (t: number) => Pose;

function ease(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
}

/** Waits on its pad, launches at `launch`, eases onto a circle of radius 1.5 m around (cx, cy) and loops it at 1 m/s. */
function loop(pad: [number, number], launch: number, cx: number, cy: number): Flight {
  const r = 1.5;
  return (t) => {
    if (t < launch) return { x: pad[0], y: pad[1], z: 0.2, yaw: Math.PI / 2 };
    const a = (t - launch) / r;
    const w = ease((t - launch) / 6);
    return {
      x: pad[0] + (cx + r * Math.cos(a) - pad[0]) * w,
      y: pad[1] + (cy + r * Math.sin(a) - pad[1]) * w,
      z: 0.2 + 0.8 * w,
      yaw: a + Math.PI / 2,
      launched: true,
    };
  };
}

/** Hovers at (x, y, 1) facing `yaw`, launched from t = 1. */
function hover(x: number, y: number, yaw: number): Flight {
  return (t) => ({ x, y, z: 1, yaw, launched: t >= 1 });
}

/** Holds at (x0, y, 1) until t0, then flies along +x at v m/s. */
function line(x0: number, y: number, v: number, t0: number): Flight {
  return (t) => ({ x: x0 + v * Math.max(0, t - t0), y, z: 1, yaw: 0, launched: t >= 1 });
}

/** A film of `end` sim seconds on a 16 x 12 cell floor, entrance at (8, 1), base station at (8, -3). */
function film(end: number, flights: Flight[]): SwarmBundle {
  const dt = 0.1;
  const frames: number[][] = [];
  for (let k = 0; k <= Math.round(end / dt); k++) {
    const t = k * dt;
    const row = [t, Math.min(1, t / end), 0];
    for (const fl of flights) {
      const p = fl(t);
      const v = new Array<number>(PER).fill(0);
      v[0] = v[6] = p.x;
      v[1] = v[7] = p.y;
      v[2] = v[8] = p.z;
      v[3] = p.yaw ?? 0;
      v[13] = p.launched ? 1 : 0;
      v[16] = v[17] = -1;
      row.push(...v);
    }
    frames.push(row);
  }
  return {
    schema: 1,
    id: 'test',
    cond: 'hard',
    condLabel: 'test',
    size: 16,
    budgetS: end,
    seed: 1,
    drones: flights.length,
    dt,
    autopilot: 'test',
    frames,
    flown: [],
    result: { coverage: 1, t50: null, t80: null, baseKnown: 0, collisions: 0, crashes: 0, droneContacts: 0, steps: frames.length },
    spec: { seed: 1, cellSize: 1, floorHeight: 3, floors: [{ w: 16, d: 12, cells: new Uint8Array(16 * 12), rooms: [] }], spawn: [8, 1, 1], reachableVoxels: 0 },
    base: [8, -3, 1],
    solo: null,
    sameBuilding: [],
    study: { split: 'test', buildings: 0, rows: [] },
  };
}

const W = 16;
const D = 12;
const S = Math.max(W, D);
const CENTER = new THREE.Vector3(W / 2, 0.6, D / 2);

/** Four drones, each looping its own quadrant: no close pass. */
const four = new Track(
  film(80, [loop([3, 1], 1, 3.5, 4), loop([13, 1], 1.5, 12.5, 4), loop([6, 1], 2, 4.5, 9.2), loop([10, 1], 2.5, 11.5, 9.2)]),
);

/** Three drones: drone 2 flies along y = 10.2 past drone 3, hovering at (8, 10), at sim time `passAt`. */
function passFilm(passAt: number): Track {
  return new Track(film(80, [loop([7, 1], 1, 4, 3.5), line(2, 10.2, 0.25, passAt - 24), hover(8, 10, Math.PI / 2)]));
}

/** Film time at which sim time s plays, by bisection on the public clock. */
function filmTime(dir: SwarmDirector, s: number): number {
  let lo = 0;
  let hi = dir.simEndFilm;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (dir.simTime(mid) < s) lo = mid;
    else hi = mid;
  }
  return hi;
}

function shotAt(dir: SwarmDirector, tau: number): string {
  dir.frame(tau);
  return dir.shotName;
}

/** The shots in the order they play, sampled at 20 fps. */
function shotList(dir: SwarmDirector): string[] {
  const out: string[] = [];
  for (let i = 0; i <= Math.ceil(dir.total * 20); i++) {
    const s = shotAt(dir, i / 20);
    if (out[out.length - 1] !== s) out.push(s);
  }
  return out;
}

/** Where the camera's line of sight crosses the horizontal plane at Three height h. */
function lookPoint(cam: THREE.PerspectiveCamera, h: number): THREE.Vector3 {
  const dir = cam.getWorldDirection(new THREE.Vector3());
  return cam.position.clone().addScaledVector(dir, (h - cam.position.y) / dir.y);
}

/** Distance, elevation and azimuth of the camera seen from p (as director.ts places its orbits). */
function angles(cam: THREE.PerspectiveCamera, p: THREE.Vector3): { dist: number; elev: number; az: number } {
  const o = cam.position.clone().sub(p);
  return { dist: o.length(), elev: Math.asin(o.y / o.length()), az: Math.atan2(o.z, o.x) };
}

/** Where sim point (x, y, z) lands in the frame, in normalised device coordinates. */
function ndc(cam: THREE.PerspectiveCamera, x: number, y: number, z: number): THREE.Vector3 {
  cam.updateMatrixWorld();
  return toThree(x, y, z).project(cam);
}

function snapshot(dir: SwarmDirector, tau: number): number[] {
  const { t, wide } = dir.frame(tau);
  return [t, wide, dir.camera.fov, ...dir.camera.position.toArray(), ...dir.camera.quaternion.toArray()];
}

/** Largest camera move, fov change and wide change between consecutive frames over [t0, t1]. */
function steps(dir: SwarmDirector, t0: number, t1: number, fps: number): { pos: number; fov: number; wide: number; finite: boolean } {
  const out = { pos: 0, fov: 0, wide: 0, finite: true };
  const prev = new THREE.Vector3();
  let prevFov = 0;
  let prevWide = 0;
  for (let i = Math.ceil(t0 * fps); i <= Math.floor(t1 * fps); i++) {
    const { wide } = dir.frame(i / fps);
    const p = dir.camera.position;
    out.finite &&= Number.isFinite(p.x + p.y + p.z + dir.camera.fov + wide);
    if (i > Math.ceil(t0 * fps)) {
      out.pos = Math.max(out.pos, p.distanceTo(prev));
      out.fov = Math.max(out.fov, Math.abs(dir.camera.fov - prevFov));
      out.wide = Math.max(out.wide, Math.abs(wide - prevWide));
    }
    prev.copy(p);
    prevFov = dir.camera.fov;
    prevWide = wide;
  }
  return out;
}

describe('swarm director clock', () => {
  it('freezes the sim for the title and the results', () => {
    const dir = new SwarmDirector(four, W, D);
    expect(dir.total).toBeCloseTo(dir.simEndFilm + OUTRO_S, 9);
    for (const tau of [-1, 0, INTRO_S / 2, INTRO_S]) {
      expect(dir.simTime(tau)).toBe(0);
      expect(dir.frame(tau).t).toBe(0);
    }
    expect(dir.speedAt(0)).toBe(0);
    expect(dir.speedAt(INTRO_S - 0.01)).toBe(0);
    for (const tau of [dir.simEndFilm, dir.simEndFilm + 1, dir.total, dir.total + 10]) {
      expect(dir.simTime(tau)).toBeCloseTo(four.end, 9);
      expect(dir.frame(tau).t).toBeCloseTo(four.end, 9);
    }
    expect(dir.speedAt(dir.simEndFilm + 0.01)).toBe(0);
    expect(dir.speedAt(dir.total)).toBe(0);
  });

  it('plays the launch at true speed, then ramps to the cruise speed', () => {
    const dir = new SwarmDirector(four, W, D);
    for (const x of [0.5, 2, 4.9]) {
      expect(dir.simTime(INTRO_S + x)).toBeCloseTo(x, 9);
      expect(dir.speedAt(INTRO_S + x)).toBe(1);
    }
    let last = 1;
    for (let s = LAUNCH_S; s <= LAUNCH_S + RAMP_S; s += 0.1) {
      const v = dir.speedAt(filmTime(dir, s));
      expect(v).toBeGreaterThanOrEqual(last - 1e-9);
      last = v;
    }
    const mid = dir.speedAt(filmTime(dir, LAUNCH_S + RAMP_S / 2));
    expect(mid).toBeGreaterThan(1);
    expect(mid).toBeLessThan(dir.speed);
    for (const s of [LAUNCH_S + RAMP_S + 0.1, 40, 79]) expect(dir.speedAt(filmTime(dir, s))).toBeCloseTo(dir.speed, 6);
  });

  it('picks a cruise speed in half steps, 2x to 6x, that fits the search into about 32 film seconds', () => {
    for (const [end, speed] of [
      [20, 2],
      [80, 2.5],
      [104, 3],
      [400, 6],
    ] as const) {
      const dir = new SwarmDirector(new Track(film(end, [hover(8, 6, 0)])), W, D);
      expect(dir.speed, `${end} s`).toBe(speed);
      // True speed for the launch, the cruise speed once the ramp is done, and never faster.
      const length = dir.simEndFilm - INTRO_S;
      expect(length).toBeGreaterThanOrEqual(LAUNCH_S + (end - LAUNCH_S) / speed - 1e-6);
      expect(length).toBeLessThanOrEqual(LAUNCH_S + RAMP_S + (end - LAUNCH_S - RAMP_S) / speed + 1e-6);
    }
  });

  it('keeps the clock continuous and in step with the speed it reports', () => {
    const dir = new SwarmDirector(four, W, D);
    let prev = 0;
    for (let i = 1; i <= Math.ceil(dir.total * 100); i++) {
      const t = dir.simTime(i / 100);
      expect(t).toBeGreaterThanOrEqual(prev);
      expect(t - prev).toBeLessThanOrEqual(dir.speed / 100 + 1e-9);
      prev = t;
    }
    // The clock's slope is the speed it reports: in the launch, the ramp and the cruise.
    for (const s of [2, 5.8, 6.5, 30, 70]) {
      const tau = filmTime(dir, s);
      const h = 1e-3;
      const slope = (dir.simTime(tau + h) - dir.simTime(tau - h)) / (2 * h);
      expect(slope / dir.speedAt(tau), `sim ${s} s`).toBeCloseTo(1, 1);
    }
  });

  it('drops to true speed from 3 s before a close pass to 1.5 s after it', () => {
    const track = passFilm(60);
    const pass = track.events.find((e) => e.warn)!;
    expect(pass.t).toBeCloseTo(60, 5);
    const dir = new SwarmDirector(track, W, D);
    for (const s of [pass.t - 3, pass.t, pass.t + 1.5]) expect(dir.speedAt(filmTime(dir, s))).toBeCloseTo(1, 6);
    // Easing in and out over 2 s, and at the cruise speed outside that.
    const easing = dir.speedAt(filmTime(dir, pass.t - 4));
    expect(easing).toBeGreaterThan(1.01);
    expect(easing).toBeLessThan(dir.speed - 0.01);
    for (const s of [pass.t - 6, pass.t + 4]) expect(dir.speedAt(filmTime(dir, s))).toBeCloseTo(dir.speed, 6);
    // The slow pass costs film time: the same length of search without one is shorter.
    expect(dir.speed).toBe(new SwarmDirector(four, W, D).speed);
    expect(dir.simEndFilm).toBeGreaterThan(new SwarmDirector(four, W, D).simEndFilm);
  });
});

describe('swarm director shots', () => {
  it('cuts from the establishing shot to the entry, two orbits and chases, the crane and the top view', () => {
    expect(four.events.some((e) => e.warn)).toBe(false);
    expect(shotList(new SwarmDirector(four, W, D))).toEqual(['establish', 'entry', 'orbit', 'chase', 'orbit', 'chase', 'crane', 'top']);
  });

  it('starts each shot on its cue, placed by sim time', () => {
    const dir = new SwarmDirector(four, W, D);
    const T = four.end;
    const cues: [number, string, string][] = [
      [INTRO_S - 0.4, 'establish', 'entry'],
      [filmTime(dir, LAUNCH_S + 0.5), 'entry', 'orbit'],
      [filmTime(dir, T * 0.36), 'orbit', 'chase'],
      [filmTime(dir, T * 0.5), 'chase', 'orbit'],
      [filmTime(dir, T * 0.66), 'orbit', 'chase'],
      [filmTime(dir, T * 0.8), 'chase', 'crane'],
      [dir.simEndFilm + 0.2, 'crane', 'top'],
    ];
    for (const [at, before, after] of cues) {
      expect(shotAt(dir, at - 1e-3), `before ${after}`).toBe(before);
      expect(shotAt(dir, at + 1e-3), `at ${after}`).toBe(after);
    }
  });

  it('opens high and wide on the building and pushes in toward the entrance under the title', () => {
    const dir = new SwarmDirector(four, W, D);
    const { wide } = dir.frame(0);
    expect(wide).toBe(1);
    expect(dir.camera.fov).toBe(40);
    const start = lookPoint(dir.camera, 0.6);
    expect(start.distanceTo(CENTER)).toBeLessThan(1e-9);
    const a = angles(dir.camera, start);
    expect(a.dist).toBeCloseTo(1.55 * S, 9);
    expect(a.elev).toBeCloseTo(0.62, 9);
    let prev = a.dist;
    for (let tau = 0.25; tau < INTRO_S - 0.4; tau += 0.25) {
      dir.frame(tau);
      const d = angles(dir.camera, lookPoint(dir.camera, 0.6)).dist;
      expect(d).toBeLessThan(prev);
      prev = d;
    }
    // By the cut the aim has moved from the centre toward the entrance (sim y 1, Three z 1).
    dir.frame(INTRO_S - 0.41);
    const end = lookPoint(dir.camera, 0.6);
    expect(end.z).toBeLessThan(CENTER.z - 0.5);
    expect(end.x).toBeCloseTo(CENTER.x, 9);
  });

  it('watches the launch from over the base station, looking in through the entrance', () => {
    const dir = new SwarmDirector(four, W, D);
    for (const tau of [INTRO_S - 0.4 + SETTLED, 6, 9]) {
      const { t, wide } = dir.frame(tau);
      expect(dir.shotName).toBe('entry');
      expect(t).toBeLessThan(LAUNCH_S + 0.5);
      expect(wide).toBe(0.3);
      expect(dir.camera.fov).toBe(48);
      // Behind the base (sim y -3, Three z -3) as seen from the building, and above it.
      expect(dir.camera.position.z).toBeLessThan(-3);
      expect(dir.camera.position.y).toBeGreaterThan(6);
      // Aimed just inside the entrance (sim y 1), on the line from the base through it.
      const aim = lookPoint(dir.camera, 0.8);
      expect(aim.x).toBeCloseTo(8, 9);
      expect(aim.z).toBeGreaterThan(2);
      expect(aim.z).toBeLessThan(3.5);
    }
  });

  it('looks straight down on the entrance when the base station sits on it', () => {
    const b = film(40, [hover(8, 6, 0)]);
    b.base = [8, 1, 1];
    const dir = new SwarmDirector(new Track(b), W, D);
    dir.frame(INTRO_S - 0.4 + SETTLED);
    expect(dir.shotName).toBe('entry');
    expect([dir.camera.position.x, dir.camera.position.z]).toEqual([8, 1]);
    expect(dir.camera.quaternion.toArray().every(Number.isFinite)).toBe(true);
    expect(dir.camera.getWorldDirection(new THREE.Vector3()).y).toBeCloseTo(-1, 6);
  });

  it('circles the building in the orbits, the second the other way and closer', () => {
    const dir = new SwarmDirector(four, W, D);
    const T = four.end;
    const orbits = [
      { from: filmTime(dir, LAUNCH_S + 0.5), to: filmTime(dir, T * 0.36), radius: 0.92, elev: 0.95, turn: 1 },
      { from: filmTime(dir, T * 0.5), to: filmTime(dir, T * 0.66), radius: 0.78, elev: 0.74, turn: -1 },
    ];
    for (const o of orbits) {
      let az: number | null = null;
      for (let tau = o.from + SETTLED; tau < o.to; tau += 0.5) {
        const { wide } = dir.frame(tau);
        expect(dir.shotName).toBe('orbit');
        expect(wide).toBe(1);
        expect(dir.camera.fov).toBe(40);
        // The aim stays near the building's centre, drawn a little toward the drones.
        const aim = lookPoint(dir.camera, 0.6);
        expect(aim.distanceTo(CENTER)).toBeLessThan(1.5);
        const a = angles(dir.camera, aim);
        expect(a.dist).toBeCloseTo(S * o.radius * 1.25, 6);
        expect(a.elev).toBeCloseTo(o.elev, 6);
        if (az !== null) expect((a.az - az) * o.turn).toBeGreaterThan(0);
        az = a.az;
      }
    }
  });

  it('chases drone 1, then drone 3, from above the cut walls and behind', () => {
    const dir = new SwarmDirector(four, W, D);
    const T = four.end;
    const chases = [
      { drone: 0, from: filmTime(dir, T * 0.36), to: filmTime(dir, T * 0.5) },
      { drone: 2, from: filmTime(dir, T * 0.66), to: filmTime(dir, T * 0.8) },
    ];
    for (const c of chases) {
      for (let tau = c.from + SETTLED; tau < c.to; tau += 0.4) {
        const { t, wide } = dir.frame(tau);
        expect(dir.shotName).toBe('chase');
        expect(wide).toBe(0);
        expect(dir.camera.fov).toBe(44);
        const s = four.sample(t, c.drone);
        const cam = dir.camera.position;
        expect(cam.y).toBeGreaterThanOrEqual(CUT_H + 5.4);
        // The aim leads the chased drone by 0.4 m, and every other drone is well away from it.
        const aim = lookPoint(dir.camera, s.z - 0.5);
        const gap = (k: number) => Math.hypot(four.sample(t, k).x - aim.x, four.sample(t, k).y - aim.z);
        expect(gap(c.drone)).toBeCloseTo(0.4, 1);
        for (let k = 0; k < four.n; k++) if (k !== c.drone) expect(gap(k)).toBeGreaterThan(2);
        // 2.3 m behind it along its way, so the drone sits a little below the centre of the frame.
        expect(Math.hypot(s.x - cam.x, s.y - cam.z)).toBeCloseTo(2.3, 1);
        expect((s.x - cam.x) * s.vx + (s.y - cam.z) * s.vy).toBeGreaterThan(0);
        const p = ndc(dir.camera, s.x, s.y, s.z);
        expect(Math.abs(p.x)).toBeLessThan(0.1);
        expect(p.y).toBeLessThan(0);
        expect(p.y).toBeGreaterThan(-0.3);
      }
    }
  });

  it('cranes up over the whole floor, then looks nearly straight down with the building left of the results', () => {
    const dir = new SwarmDirector(four, W, D);
    let elev = 0;
    for (let tau = filmTime(dir, four.end * 0.8) + SETTLED; tau < dir.simEndFilm + 0.2; tau += 0.5) {
      expect(shotAt(dir, tau)).toBe('crane');
      const aim = lookPoint(dir.camera, 0.6);
      expect(aim.distanceTo(CENTER)).toBeLessThan(1e-9);
      const a = angles(dir.camera, aim);
      expect(a.elev).toBeGreaterThan(elev);
      elev = a.elev;
    }
    expect(elev).toBeGreaterThan(1.2);
    for (const tau of [dir.simEndFilm + 0.2 + SETTLED, dir.total]) {
      const { t, wide } = dir.frame(tau);
      expect(dir.shotName).toBe('top');
      expect(t).toBeCloseTo(four.end, 9);
      expect(wide).toBe(1);
      expect(dir.camera.getWorldDirection(new THREE.Vector3()).y).toBeCloseTo(-Math.sin(1.36), 9);
      const c = ndc(dir.camera, CENTER.x, CENTER.z, CENTER.y);
      expect(c.x).toBeLessThan(-0.2);
      expect(c.x).toBeGreaterThan(-0.8);
      expect(Math.abs(c.y)).toBeLessThan(0.05);
    }
  });

  it('chases the first drone of a close pass into it at true speed, then cranes up', () => {
    const track = passFilm(60);
    const pass = track.events.find((e) => e.warn)!;
    expect(pass.pair).toEqual([1, 2]);
    const dir = new SwarmDirector(track, W, D);
    expect(shotList(dir)).toEqual(['establish', 'entry', 'orbit', 'chase', 'orbit', 'chase', 'crane', 'top']);
    const chaseAt = filmTime(dir, pass.t - 7);
    expect(shotAt(dir, chaseAt - 1e-3)).toBe('orbit');
    expect(shotAt(dir, chaseAt + 1e-3)).toBe('chase');
    expect(shotAt(dir, filmTime(dir, pass.t + 3) + 1e-3)).toBe('crane');
    // At the closest point: on drone 2 (not drone 3, whom the second chase follows without a pass), with drone 3 in frame.
    const tau = filmTime(dir, pass.t);
    const { t } = dir.frame(tau);
    expect(dir.shotName).toBe('chase');
    expect(dir.speedAt(tau)).toBeCloseTo(1, 6);
    const aim = lookPoint(dir.camera, 0.5);
    const s = track.sample(t, 1);
    expect(Math.hypot(s.x - aim.x, s.y - aim.z)).toBeCloseTo(0.4, 2);
    expect(dir.camera.position.x).toBeCloseTo(s.x - 2.3, 2);
    for (const k of pass.pair!) {
      const q = track.sample(t, k);
      const p = ndc(dir.camera, q.x, q.y, q.z);
      expect(Math.abs(p.x)).toBeLessThan(1);
      expect(Math.abs(p.y)).toBeLessThan(1);
    }
  });

  it('skips the crane when a close pass comes in the last seconds', () => {
    const track = passFilm(75);
    expect(track.events.find((e) => e.warn)!.t).toBeCloseTo(75, 5);
    expect(shotList(new SwarmDirector(track, W, D))).toEqual(['establish', 'entry', 'orbit', 'chase', 'orbit', 'chase', 'top']);
  });

  it('follows a lone drone in both chases, and shoots a hovering drone along its yaw', () => {
    const track = new Track(film(40, [hover(8, 6, Math.PI / 2)]));
    const dir = new SwarmDirector(track, W, D);
    expect(shotList(dir)).toEqual(['establish', 'entry', 'orbit', 'chase', 'orbit', 'chase', 'crane', 'top']);
    const windows = [
      [0.36, 0.5],
      [0.66, 0.8],
    ] as const;
    for (const [a, b] of windows) {
      for (const tau of [filmTime(dir, track.end * a) + SETTLED, filmTime(dir, track.end * b) - 0.01]) {
        dir.frame(tau);
        expect(dir.shotName).toBe('chase');
        // Facing sim +y (Three +z): 2.3 m back and 6.6 m above the drone, aimed 0.4 m ahead of it and 0.5 m down.
        expect(dir.camera.position.toArray()).toEqual([8, 7.6, 6 - 2.3].map((v) => expect.closeTo(v, 9)));
        expect(lookPoint(dir.camera, 0.5).toArray()).toEqual([8, 0.5, 6.4].map((v) => expect.closeTo(v, 9)));
      }
    }
  });
});

describe('swarm director motion', () => {
  it('never jumps between consecutive 30 fps frames', () => {
    const dir = new SwarmDirector(four, W, D);
    const s = steps(dir, 0, dir.total, 30);
    expect(s.finite).toBe(true);
    // The fastest move is a 1.6 s blend between shots some 20 m apart: about 0.6 m a frame.
    expect(s.pos).toBeLessThan(1);
    expect(s.fov).toBeLessThan(0.5);
    expect(s.wide).toBeLessThan(0.05);
  });

  it('moves continuously through the establishing, entry, orbit, crane and top shots', () => {
    const dir = new SwarmDirector(four, W, D);
    // At 3000 fps a continuous camera moves millimetres a frame; a cut or a snap would show here.
    const early = steps(dir, 0, filmTime(dir, four.end * 0.36) - 1e-3, 3000);
    const late = steps(dir, filmTime(dir, four.end * 0.8) + SETTLED, dir.total, 3000);
    for (const s of [early, late]) {
      expect(s.finite).toBe(true);
      expect(s.pos).toBeLessThan(0.005);
      expect(s.fov).toBeLessThan(0.005);
      expect(s.wide).toBeLessThan(0.001);
    }
  });

  it('gives the same camera for the same film time, whatever was shown before', () => {
    const a = new SwarmDirector(four, W, D);
    const b = new SwarmDirector(four, W, D);
    const taus = Array.from({ length: 60 }, (_, i) => (i / 59) * a.total);
    const inOrder = taus.map((tau) => snapshot(a, tau));
    // The same times backwards, then each straight after an unrelated frame.
    const backwards = [...taus].reverse().map((tau) => snapshot(b, tau));
    expect(backwards.reverse()).toEqual(inOrder);
    const shuffled = taus.map((tau, i) => {
      b.frame(taus[(i * 37) % taus.length]!);
      return snapshot(b, tau);
    });
    expect(shuffled).toEqual(inOrder);
  });

  it('holds the first and last frames at their ends', () => {
    const dir = new SwarmDirector(four, W, D);
    const first = snapshot(dir, 0);
    expect(dir.shotName).toBe('establish');
    expect(first.slice(0, 3)).toEqual([0, 1, 40]);
    expect(snapshot(dir, -2)).toEqual(first);
    const last = snapshot(dir, dir.total);
    expect(dir.shotName).toBe('top');
    expect(last[0]).toBeCloseTo(four.end, 9);
    expect(last.slice(1, 3)).toEqual([1, 40]);
    const after = snapshot(dir, dir.total + 5);
    expect(dir.shotName).toBe('top');
    expect(after[0]).toBeCloseTo(four.end, 9);
    expect(after.every(Number.isFinite)).toBe(true);
  });

  it('keeps both drones of the shipped close pass in view at true speed', () => {
    const b = unpackSwarm(JSON.parse(readFileSync(join(__dirname, '../../public/swarm/hard-83102-4.json'), 'utf8')) as SwarmFile);
    const track = new Track(b);
    const pass = track.events.find((e) => e.warn && e.pair)!;
    const f0 = b.spec.floors[0]!;
    const dir = new SwarmDirector(track, f0.w * b.spec.cellSize, f0.d * b.spec.cellSize);
    for (const s of [pass.t - 3, pass.t, pass.t + 1]) {
      const tau = filmTime(dir, s);
      const { t } = dir.frame(tau);
      expect(dir.shotName).toBe('chase');
      expect(dir.speedAt(tau)).toBeCloseTo(1, 6);
      for (const k of pass.pair!) {
        const q = track.sample(t, k);
        const p = ndc(dir.camera, q.x, q.y, q.z);
        expect(Math.abs(p.x), `drone ${k + 1} at sim ${s} s`).toBeLessThan(0.5);
        expect(Math.abs(p.y), `drone ${k + 1} at sim ${s} s`).toBeLessThan(0.5);
      }
    }
  });
});
