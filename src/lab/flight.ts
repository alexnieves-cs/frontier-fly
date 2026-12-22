/**
 * One flight of the crash test: a bench flight (runBenchEpisode, untouched), its path for a replay, and, when it
 * did not end well, what the drone hit and why. Plain data in and out, so a page's worker, the command line and a
 * future hosted runner all fly it the same way.
 */
import type { BenchPilot } from '../bench/pilot';
import { faultDraw } from '../bench/drift';
import type { DroneConfig } from '../drone';
import type { PlanRecord } from '../plans/types';
import { HOME_RADIUS, runBenchEpisode } from '../bench/run';
import { withSeedKey } from '../shared/rng';
import { DRONE_RADIUS, LIDAR_H, LIDAR_MAX, OBS, POLICY_DT } from '../shared/constants';
import type { ExplorerEnv } from '../sim/env';
import { conditionRun, conditionTask, type Condition } from './conditions';
import { labScene, type LabScene } from './scene';
import { diagnoseCrash, shutIn, type Diagnosis, type Miss, type Moment } from './diagnose';

/** Steps between the samples of a replay (5 a second). */
export const TRACE_EVERY = 4;

/** A flight's path in whole centimetres and hundredths of a radian, `TRACE_EVERY` steps apart; the last sample is the end. */
export interface Trace {
  /** Seconds between samples. */
  dt: number;
  /** Total seconds flown (the last sample's time). */
  end: number;
  /** x, y, z, yaw per sample. */
  p: number[];
  /** Where the drone thought it was (x, y per sample), when it flew on its own position. */
  e?: number[];
  /** x, y per walking person per sample. */
  w?: number[];
  walkers?: number;
  /** Doors that shut: centre x, y, half width x, y (cm) and the second they shut. */
  d?: number[][];
  /** Second a sensor failed, on the fault conditions. */
  fault?: number;
}

/** What one flight did: the numbers the verdict is made of. */
export interface LabFlight {
  condition: string;
  seed: number;
  crashed: boolean;
  /** Ended within 1.5 m of take-off without a crash. */
  returned: boolean;
  /** Touched something slower than the crash speed. */
  touched: boolean;
  /** Share of the building the camera saw, 0 to 1. */
  seen: number;
  seconds: number;
  energyWh: number;
  /** Largest error of the drone's own position, m, on conditions that fly on it. */
  positionErrorM?: number;
  /** Where it ended, m. */
  end: [number, number, number];
  /** Horizontal distance from take-off at the end, m. */
  homeM: number;
  crash?: Diagnosis;
  /** Why it did not come back, when it did not crash. */
  missed?: Miss;
}

export interface LabSetup {
  drone: DroneConfig;
  /** The building a person brought; left out, each seed generates its own. */
  plan?: PlanRecord;
  /** Seconds a flight gets (conditions.ts flightSeconds). */
  seconds: number;
  /** Draws the flight from this key as well as its seed (shared/rng.ts withSeedKey): the blind test's buildings. */
  key?: string;
}

const cm = (v: number): number => Math.round(v * 100) || 0; // || 0: no negative zero, which JSON cannot hold

/** The moving people and doors of a flight, as far as a report needs them (bench/dynamic.ts DynamicScene). */
interface SceneState {
  walkers: readonly { feet: readonly number[] }[];
  doors: readonly { id: number; shut: boolean; c: readonly number[]; h: readonly number[] }[];
}

/** Steps kept before the end, to say why a flight crashed. */
const LAST_STEPS = 40;

export function flyLabFlight(env: ExplorerEnv, c: Condition, seed: number, pilot: BenchPilot, setup: LabSetup): { flight: LabFlight; trace: Trace; scene: LabScene } {
  return withSeedKey(setup.key ?? null, () => fly(env, c, seed, pilot, setup));
}

function fly(env: ExplorerEnv, c: Condition, seed: number, pilot: BenchPilot, setup: LabSetup): { flight: LabFlight; trace: Trace; scene: LabScene } {
  const task = conditionTask(c, setup.seconds);
  const run = conditionRun(c, setup.drone, seed, setup.plan);
  const moments: Moment[] = [];
  const p: number[] = [];
  const e: number[] = [];
  const w: number[] = [];
  let start: readonly number[] = [0, 0, 0];
  let steps = 0;
  let scene: SceneState | null = null;
  let healthy: Float32Array | null = null;
  const doors = new Map<number, number>();

  const sample = (est: readonly number[] | null) => {
    const s = env.snapshot();
    p.push(cm(s.pos[0]), cm(s.pos[1]), cm(s.pos[2]), cm(s.yaw));
    if (task.drift) e.push(cm((est ?? s.pos)[0]!), cm((est ?? s.pos)[1]!));
    for (const k of scene?.walkers ?? []) w.push(cm(k.feet[0]), cm(k.feet[1]));
  };

  // The pilot, watched: what it was told and what it asked for go into the last moments. It is handed copies,
  // so nothing it does to them reaches the simulator, and on a sensor fault its observation vector carries the
  // same dead rays as its sensor frame.
  const watched: BenchPilot = {
    name: pilot.name,
    // The key is the simulator's alone: a pilot that draws random numbers draws them from plain seeds.
    reset: (ctx) => withSeedKey(null, () => pilot.reset(ctx)),
    act(obs, frame) {
      const s = env.snapshot();
      let given = obs;
      if (task.faults) {
        given = obs.slice();
        for (let i = 0; i < LIDAR_H; i++) given[OBS.lidar + i] = frame.lidar[i]! / LIDAR_MAX;
      }
      const est: [number, number, number] | null = task.drift ? [frame.pos[0], frame.pos[1], frame.pos[2]] : null;
      const lidar = Float64Array.from(frame.lidar);
      if (steps % TRACE_EVERY === 0) sample(est);
      const out = withSeedKey(null, () => pilot.act(given, frame));
      if (!out || out.length < 4) throw new Error(`act() must return four numbers (forward, left, up, yaw rate); it returned ${out ? `${out.length}` : String(out)}.`);
      const a = [Number(out[0]), Number(out[1]), Number(out[2]), Number(out[3])] as const;
      if (!a.every(Number.isFinite)) throw new Error(`act() returned a value that is not a number at ${(steps * POLICY_DT).toFixed(1)} s: [${a.join(', ')}].`);
      moments.push({
        t: steps * POLICY_DT, pos: [s.pos[0], s.pos[1], s.pos[2]], vel: [s.vel[0], s.vel[1], s.vel[2]], yaw: s.yaw, est, lidar, command: a,
        truth: Float64Array.from(healthy!.subarray(OBS.lidar, OBS.lidar + LIDAR_H), (r) => r * LIDAR_MAX),
      });
      if (moments.length > LAST_STEPS) moments.shift();
      steps += 1;
      return out instanceof Float32Array ? out : Float32Array.from(a);
    },
  };

  const episode = runBenchEpisode(env, task, run, watched, (step, rec, obs) => {
    healthy = obs;
    scene = rec.scene;
    if (step === 0) start = [...env.snapshot().pos];
    for (const d of scene?.doors ?? []) if (d.shut && !doors.has(d.id)) doors.set(d.id, step * POLICY_DT);
  });
  // When the sensor failed, for the replay's timeline.
  const failedAt = task.faults?.failAt ? round(faultDraw(seed, task.faults).failStep * POLICY_DT, 1) : undefined;
  const end = env.snapshot().pos;
  sample(null);
  const homeM = Math.hypot(end[0] - start[0]!, end[1] - start[1]!);
  const seconds = episode.steps * POLICY_DT;
  const flight: LabFlight = {
    condition: c.id, seed, crashed: episode.crashed, returned: episode.returned === true, touched: episode.collisions > 0,
    seen: round(episode.camera?.seen ?? 0, 4), seconds: round(seconds, 2), energyWh: round(episode.energyWh, 3),
    ...(episode.drift ? { positionErrorM: round(episode.drift.max, 2) } : {}),
    end: [round(end[0], 2), round(end[1], 2), round(end[2], 2)], homeM: round(homeM, 2),
  };
  if (episode.crashed && env.world && env.building) {
    flight.crash = diagnoseCrash({
      moments, end: [end[0], end[1], end[2]], world: env.world, spec: env.building, radius: run.drone?.airframe.collisionRadiusM ?? DRONE_RADIUS,
      maxSpeed: conditionTask(c, 1).speedH ?? 2,
      walkers: scene ? (scene as SceneState).walkers.map((k) => [k.feet[0]!, k.feet[1]!]) : [],
      doors: scene ? (scene as SceneState).doors.filter((d) => d.shut) : [],
    });
  }
  if (!episode.crashed && !flight.returned && env.building) {
    const closed = scene ? (scene as SceneState).doors.filter((d) => d.shut) : [];
    const est = moments[moments.length - 1]?.est;
    const off = est ? Math.hypot(est[0] - end[0], est[1] - end[1]) : 0;
    const back = Math.max(0, p.length - 4 * Math.round(10 / (TRACE_EVERY * POLICY_DT)) - 4);
    const before = Math.hypot(p[back]! / 100 - start[0]!, p[back + 1]! / 100 - start[1]!);
    flight.missed = shutIn(env.building, end, closed)
      ? { why: 'shut-in', evidence: 'A door shut on the only way back to take-off.' }
      : off >= HOME_RADIUS
        ? { why: 'wrong-place', evidence: `It believed it was ${off.toFixed(1)} m from where it really was when time ran out.` }
        : { why: 'still-out', evidence: `It was ${homeM.toFixed(1)} m from take-off when time ran out, and ${before.toFixed(1)} m ten seconds earlier.` };
  }
  const shut = scene ? (scene as SceneState).doors.filter((d) => doors.has(d.id)) : [];
  const walkers = scene ? (scene as SceneState).walkers.length : 0;
  return {
    flight,
    scene: labScene(env.building!, setup.plan ? undefined : seed),
    trace: {
      dt: TRACE_EVERY * POLICY_DT, end: round(seconds, 2), p,
      ...(e.length ? { e } : {}),
      ...(walkers ? { w, walkers } : {}),
      ...(shut.length ? { d: shut.map((d) => [cm(d.c[0]!), cm(d.c[1]!), cm(d.h[0]!), cm(d.h[1]!), round(doors.get(d.id)!, 1)]) } : {}),
      ...(failedAt !== undefined && failedAt < seconds ? { fault: failedAt } : {}),
    },
  };
}

function round(v: number, places: number): number {
  const k = 10 ** places;
  return Math.round(v * k) / k || 0;
}
