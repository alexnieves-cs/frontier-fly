/**
 * Why a flight crashed: what the drone hit, and the most likely cause, read from the last two seconds of the
 * flight. The rules are plain and in a fixed order, and every answer carries the measurements behind it, so a
 * reader can disagree with it.
 */
import { CELL, LIDAR_H, LIDAR_MAX, POLICY_DT, SURFACE } from '../shared/constants';
import type { BuildingSpec } from '../shared/types';
import type { PhysicsWorld } from '../sim/world';
import * as fdlibm from '../shared/fdlibm';

/** One step before the end: the truth, what the pilot was told, and what it asked for. */
export interface Moment {
  t: number;
  pos: [number, number, number];
  vel: [number, number, number];
  yaw: number;
  /** The position the pilot was given, on conditions that fly on the drone's own estimate. */
  est: [number, number, number] | null;
  /** The horizontal lidar the pilot was given, m, and what a healthy one read. */
  lidar: Float64Array;
  truth: Float64Array;
  command: readonly [number, number, number, number];
}

export type HitKind = 'wall' | 'doorway' | 'furniture' | 'person' | 'door' | 'glass' | 'floor or ceiling';

/** The causes a crash is put down to, in the order the rules try them. */
export type CauseId = 'blind' | 'lost' | 'person' | 'door' | 'vertical' | 'pushed' | 'late-brake' | 'steered-in';

export interface Diagnosis {
  /** Where it hit, m. */
  at: [number, number, number];
  hit: HitKind;
  /** Speed just before, m/s. */
  speed: number;
  cause: CauseId;
  /** What was measured, one sentence. */
  evidence: string;
}

export const CAUSES: Readonly<Record<CauseId, { title: string; fix: string }>> = {
  blind: { title: 'It could not see what it hit', fix: 'Treat a lidar ray that stops returning as unknown, not as open space. Slow down, turn so a working ray covers the direction of travel, or land.' },
  lost: { title: 'It had lost its position', fix: 'Watch the position estimate\'s own uncertainty, and slow down or land when it grows. Brake on the lidar, not on the map.' },
  person: { title: 'It hit someone walking', fix: 'Compare each lidar sweep with the last to notice what moves, keep at least a metre from it, and stop when it comes closer.' },
  door: { title: 'It hit a door that had shut', fix: 'Check the lidar along the planned path on every step, and plan again when a doorway in the map is no longer open.' },
  vertical: { title: 'It lost its height', fix: 'Leave thrust in hand: limit speed and tilt so a weak motor or a gust cannot cost height, and hold altitude before anything else.' },
  pushed: { title: 'It was carried off its path', fix: 'Close the loop on measured velocity, so wind, a weak motor or momentum is corrected, and leave more room beside walls and door frames.' },
  'late-brake': { title: 'It braked too late', fix: 'Limit speed to what can be stopped within the distance the lidar has seen clear, with the delay of the motors included.' },
  'steered-in': { title: 'It flew into something it could see', fix: 'Put a last check between the planner and the motors that refuses any command toward a lidar return closer than the stopping distance.' },
};

export interface CrashInput {
  moments: readonly Moment[];
  end: [number, number, number];
  world: PhysicsWorld;
  spec: BuildingSpec;
  radius: number;
  walkers: readonly (readonly [number, number])[];
  doors: readonly { c: readonly number[]; h: readonly number[] }[];
}

/** Half width of a person's body box, m (bench/dynamic.ts DYNAMIC.half). */
const PERSON_HALF = 0.25;
/** How far past the drone's own surface counts as touching, m: one step at 2 m/s. */
const REACH = 0.15;
/** Position error that explains a crash on its own, m. */
const LOST_M = 0.5;

const gap = (p: readonly number[], c: readonly number[], h: readonly number[], n: number): number => {
  let s = 0;
  for (let k = 0; k < n; k++) s += Math.max(0, Math.abs(p[k]! - c[k]!) - h[k]!) ** 2;
  return Math.sqrt(s);
};

const wrap = (a: number): number => fdlibm.atan2(fdlibm.sin(a), fdlibm.cos(a));
const deg = (a: number): string => `${Math.round((Math.abs(a) * 180) / Math.PI)}°`;

/** What the drone is touching at `end`, where, and the horizontal bearing to it. */
function whatItHit(i: CrashInput, heading: number): { hit: HitKind; at: [number, number, number]; bearing: number | null } {
  const [x, y, z] = i.end;
  const near = i.radius + REACH;
  for (const [px, py] of i.walkers) {
    if (gap(i.end, [px, py], [PERSON_HALF, PERSON_HALF], 2) <= near) return { hit: 'person', at: [px, py, z], bearing: fdlibm.atan2(py - y, px - x) };
  }
  for (const d of i.doors) {
    if (gap(i.end, d.c, d.h, 3) <= near) {
      const at: [number, number, number] = [clamp(x, d.c[0]! - d.h[0]!, d.c[0]! + d.h[0]!), clamp(y, d.c[1]! - d.h[1]!, d.c[1]! + d.h[1]!), z];
      return { hit: 'door', at, bearing: fdlibm.atan2(at[1] - y, at[0] - x) };
    }
  }
  // The nearest solid around the drone, with ties broken toward where it was heading.
  let best: { d: number; score: number; a: number; surface: number } | null = null;
  const n = 48;
  for (let k = 0; k < n; k++) {
    const a = heading + (k / n) * 2 * Math.PI;
    const h = i.world.cast(x, y, z, fdlibm.cos(a), fdlibm.sin(a), 0, near + 0.2);
    if (!h) continue;
    const score = h.dist - 0.03 * fdlibm.cos(a - heading);
    if (!best || score < best.score) best = { d: h.dist, score, a, surface: h.surface };
  }
  const up = i.world.cast(x, y, z, 0, 0, 1, near)?.dist ?? Infinity;
  const down = i.world.cast(x, y, z, 0, 0, -1, near)?.dist ?? Infinity;
  const lid = Math.min(up, down, z);
  if (!best || lid < best.d - 0.02) return { hit: 'floor or ceiling', at: [x, y, z], bearing: null };
  const at: [number, number, number] = [x + fdlibm.cos(best.a) * best.d, y + fdlibm.sin(best.a) * best.d, z];
  const hit: HitKind = best.surface === SURFACE.WOOD || best.surface === SURFACE.METAL ? 'furniture' : best.surface === SURFACE.GLASS || best.surface === SURFACE.MIRROR ? 'glass' : best.surface === SURFACE.DOOR ? 'door' : besideDoorway(i.spec, at) ? 'doorway' : 'wall';
  return { hit, at, bearing: best.a };
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** True within 0.6 m of a doorway's cells: the drone clipped the frame. */
function besideDoorway(spec: BuildingSpec, at: readonly number[]): boolean {
  const f = spec.floors[clamp(Math.floor(at[2]! / spec.floorHeight), 0, spec.floors.length - 1)]!;
  const cs = spec.cellSize;
  for (let gy = Math.floor((at[1]! - 0.6) / cs); gy <= Math.floor((at[1]! + 0.6) / cs); gy++) {
    for (let gx = Math.floor((at[0]! - 0.6) / cs); gx <= Math.floor((at[0]! + 0.6) / cs); gx++) {
      if (gx < 0 || gy < 0 || gx >= f.w || gy >= f.d || f.cells[gy * f.w + gx] !== CELL.DOOR) continue;
      if (gap(at, [(gx + 0.5) * cs, (gy + 0.5) * cs], [cs / 2, cs / 2], 2) <= 0.6) return true;
    }
  }
  return false;
}

export function diagnoseCrash(i: CrashInput): Diagnosis {
  const last = i.moments[i.moments.length - 1];
  if (!last) return { at: i.end, hit: 'wall', speed: 0, cause: 'steered-in', evidence: 'It crashed on its first step.' };
  // The velocity it arrived with, read before the step that hit.
  const v = last.vel;
  const speed = Math.hypot(v[0], v[1], v[2]);
  const flat = Math.hypot(v[0], v[1]);
  const heading = flat > 0.05 ? fdlibm.atan2(v[1], v[0]) : last.yaw;
  const { hit, at, bearing } = whatItHit(i, heading);
  const base = { at: at.map((q) => Math.round(q * 100) / 100) as [number, number, number], hit, speed: Math.round(speed * 100) / 100 };
  const say = (cause: CauseId, evidence: string): Diagnosis => ({ ...base, cause, evidence });
  const v1 = `${speed.toFixed(1)} m/s`;

  if (hit === 'floor or ceiling') {
    const then = i.moments[Math.max(0, i.moments.length - 21)]!;
    return say('vertical', `It was moving ${v[2] < 0 ? 'down' : 'up'} at ${Math.abs(v[2]).toFixed(1)} m/s, from ${then.pos[2].toFixed(1)} m a second earlier.`);
  }
  // Rays the pilot was given toward what it hit, over the last half second, against a healthy lidar's.
  if (bearing !== null) {
    const recent = i.moments.slice(-10);
    let dark = 0;
    let truth = Infinity;
    for (const m of recent) {
      const ray = ((Math.round((wrap(bearing - m.yaw) / (2 * Math.PI)) * LIDAR_H) % LIDAR_H) + LIDAR_H) % LIDAR_H;
      const real = m.truth[ray]!;
      if (real < 3 && m.lidar[ray]! >= LIDAR_MAX - 1e-6) dark += 1;
      truth = Math.min(truth, real);
    }
    if (dark >= 0.6 * recent.length && truth < 3) return say('blind', `The lidar ray toward it read "nothing there" for ${dark} of the last ${recent.length} steps, while a healthy ray read ${truth.toFixed(1)} m.`);
  }
  if (last.est) {
    const err = Math.hypot(last.est[0] - last.pos[0], last.est[1] - last.pos[1]);
    if (err >= LOST_M) return say('lost', `It believed it was ${err.toFixed(1)} m from where it really was.`);
  }
  if (hit === 'person') return say('person', `It was moving at ${v1} when they met.`);
  if (hit === 'door') return say('door', `It reached the shut door at ${v1}.`);

  // What it asked for against what it did: the command's direction in the world, over the last quarter second.
  let cx = 0;
  let cy = 0;
  for (const m of i.moments.slice(-5)) {
    const c = fdlibm.cos(m.yaw);
    const s = fdlibm.sin(m.yaw);
    cx += (m.command[0] * c - m.command[1] * s) / 5;
    cy += (m.command[0] * s + m.command[1] * c) / 5;
  }
  const asked = Math.hypot(cx, cy);
  const into = bearing ?? heading;
  const toward = cx * fdlibm.cos(into) + cy * fdlibm.sin(into);
  const off = asked > 0.05 ? wrap(fdlibm.atan2(cy, cx) - into) : Math.PI;
  if (toward > 0.1 && Math.abs(off) < Math.PI / 3) return say('steered-in', `Its last commands pointed at the ${hit}, ${deg(off)} off straight, and it arrived at ${v1}.`);
  // Not steering into it. Had it been flying at it a second before, and turned away too late?
  const before = i.moments.slice(-25, -5);
  let aimed = 0;
  for (const m of before) {
    const c = fdlibm.cos(m.yaw);
    const s = fdlibm.sin(m.yaw);
    const wx = m.command[0] * c - m.command[1] * s;
    const wy = m.command[0] * s + m.command[1] * c;
    if (wx * fdlibm.cos(into) + wy * fdlibm.sin(into) > 0.1) aimed += 1;
  }
  if (aimed >= 0.4 * Math.max(1, before.length)) {
    return say('late-brake', `It was heading for the ${hit} until about ${(5 * POLICY_DT).toFixed(2)} s before, then eased off or turned away, and still arrived at ${v1}.`);
  }
  return say('pushed', `It was asking to move ${asked > 0.05 ? `${deg(off)} away from the ${hit}` : 'nowhere'}, and still moved into it at ${v1}.`);
}
