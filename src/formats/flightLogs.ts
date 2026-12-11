// What goes into a flight log (src/formats/mcap.ts): a FrontierBench flight recorded step by step, or a
// whole woods-to-building mission, and the building each one flew in.
import { benchEpisodeSetup, runBenchEpisode, type BenchEpisode } from '../bench/run';
import type { BenchPilot } from '../bench/pilot';
import type { BenchRun, BenchTask } from '../bench/tasks';
import type { MissionWorld, RunRecord } from '../mission/autonomy/contracts';
import { CELL, LIDAR_H, LIDAR_MAX, OBS, POLICY_DT, SURFACE } from '../shared/constants';
import type { BuildingSpec } from '../shared/types';
import type { ExplorerEnv } from '../sim/env';
import { FLIGHT_LOG_VERSION, type FlightLog, type FlightLogBox, type FlightLogEntry, type FlightLogFrame } from './mcap';

type Rgba = readonly [number, number, number, number];

const WALL: Rgba = [0.62, 0.64, 0.68, 1];
const CONCRETE: Rgba = [0.5, 0.5, 0.52, 1];
const GLASS: Rgba = [0.55, 0.78, 0.95, 0.35];
const DOOR: Rgba = [0.55, 0.38, 0.22, 1];
const MIRROR: Rgba = [0.85, 0.88, 0.92, 1];
const FURNITURE: Rgba = [0.72, 0.56, 0.38, 1];

function surfaceColor(surface: number | undefined): Rgba {
  if (surface === SURFACE.GLASS) return GLASS;
  if (surface === SURFACE.DOOR) return DOOR;
  if (surface === SURFACE.MIRROR) return MIRROR;
  if (surface === SURFACE.CONCRETE) return CONCRETE;
  return WALL;
}

/**
 * The building as boxes in the world frame: each run of wall cells along a row is one box (coloured by its
 * surface: glass, shut doors and mirrors stand out), plus every furniture part. `origin` is where the
 * building's corner stands (a mission building's shell origin; 0 for a bench building).
 */
export function buildingBoxes(spec: BuildingSpec, origin: readonly [number, number, number] = [0, 0, 0]): FlightLogBox[] {
  const cs = spec.cellSize;
  const h = spec.floorHeight;
  const boxes: FlightLogBox[] = [];
  spec.floors.forEach((floor, f) => {
    const z = origin[2] + f * h + h / 2;
    for (let gz = 0; gz < floor.d; gz++) {
      let gx = 0;
      while (gx < floor.w) {
        const i = gz * floor.w + gx;
        if (floor.cells[i] !== CELL.WALL) {
          gx++;
          continue;
        }
        const surface = floor.surfaces?.[i];
        let end = gx + 1;
        while (end < floor.w && floor.cells[gz * floor.w + end] === CELL.WALL && floor.surfaces?.[gz * floor.w + end] === surface) end++;
        boxes.push({ center: [origin[0] + ((gx + end) / 2) * cs, origin[1] + (gz + 0.5) * cs, z], size: [(end - gx) * cs, cs, h], color: surfaceColor(surface) });
        gx = end;
      }
    }
  });
  for (const b of spec.furniture?.boxes ?? []) {
    boxes.push({ center: [origin[0] + b.cx, origin[1] + b.cy, origin[2] + b.cz], size: [2 * b.hx, 2 * b.hy, 2 * b.hz], color: FURNITURE, yaw: b.yaw });
  }
  return boxes;
}

/** The horizontal lidar's geometry in the observation (src/sim/OBS_LAYOUT.md): body-relative, 32 rays. */
export const LIDAR_SCAN = { startAngle: 0, angleStep: (2 * Math.PI) / LIDAR_H, maxRange: LIDAR_MAX } as const;

/** A recorded FrontierBench flight: its scored episode (the same as runBenchEpisode's) and its log. */
export interface RecordedFlight {
  episode: BenchEpisode;
  log: FlightLog;
}

/**
 * Fly one FrontierBench flight and record it: pose, velocity and lidar every `every` steps (default 2, 10 Hz),
 * the final pose, the building, and the verdict. The flight itself is runBenchEpisode's, untouched (the
 * recorder only reads the drone's state before each step), so its episode equals the published one.
 */
export function recordBenchFlight(
  env: ExplorerEnv,
  task: BenchTask,
  run: BenchRun,
  pilot: BenchPilot,
  options: { every?: number; metadata?: Record<string, string>; onFrame?: (frame: FlightLogFrame) => void } = {},
): RecordedFlight {
  const every = Math.max(1, Math.floor(options.every ?? 2));
  const frames: FlightLogFrame[] = [];
  const frame = (step: number, obs: Float32Array | null, progress: number): FlightLogFrame => {
    const s = env.snapshot();
    const out: FlightLogFrame = { t: step * POLICY_DT, pos: [s.pos[0], s.pos[1], s.pos[2]], vel: [s.vel[0], s.vel[1], s.vel[2]], yaw: s.yaw, roll: s.roll, pitch: s.pitch, progress };
    if (obs) out.scan = Array.from(obs.subarray(OBS.lidar, OBS.lidar + LIDAR_H), (r) => r * LIDAR_MAX);
    return out;
  };
  let lastProgress = 0;
  const episode = runBenchEpisode(env, task, run, pilot, (step, rec, obs) => {
    lastProgress = rec.progress();
    if (step % every === 0) {
      const f = frame(step, obs, lastProgress);
      frames.push(f);
      options.onFrame?.(f);
    }
  });
  // The pose the flight ended on, after its last step (the env holds it until the next reset).
  const steps = episode.steps;
  const lastFrame = frame(steps, null, lastProgress);
  frames.push(lastFrame);
  options.onFrame?.(lastFrame);
  const tEnd = steps * POLICY_DT;
  const entries: FlightLogEntry[] = [{ t: 0, level: 'info', message: `${pilot.name}: ${task.label} (${task.id}), seed ${run.seed}` }];
  if (episode.crashed) entries.push({ t: tEnd, level: 'error', message: 'Crashed: a contact faster than the crash speed ended the flight.' });
  else if (episode.collisions > 0) entries.push({ t: tEnd, level: 'warning', message: `${episode.collisions} contact step(s) with walls or furniture.` });
  if (episode.returned === false) entries.push({ t: tEnd, level: 'warning', message: 'Did not end within the home radius.' });
  const score = episode.watch?.score ?? episode.integrity?.score ?? episode.camera?.footprint ?? episode.coverage;
  entries.push({ t: tEnd, level: 'info', message: `Flight over after ${steps} steps: score ${(score * 100).toFixed(1)}%, flown coverage ${(episode.coverage * 100).toFixed(1)}%.` });
  const { spec } = benchEpisodeSetup(task, run);
  return {
    episode,
    log: {
      frames,
      scan: LIDAR_SCAN,
      boxes: buildingBoxes(spec),
      log: entries,
      metadata: {
        flightLogVersion: String(FLIGHT_LOG_VERSION),
        kind: 'bench-flight',
        task: task.id,
        seed: String(run.seed),
        pilot: pilot.name,
        ...(run.drone ? { drone: run.drone.id } : {}),
        ...options.metadata,
      },
      extraMetadata: { episode: flatStrings(episode) },
    },
  };
}

/** A flat key-value view of a JSON object, for MCAP metadata (dotted keys, JSON values). */
function flatStrings(value: object, prefix = '', into: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(value)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) flatStrings(v as object, key, into);
    else if (v !== undefined) into[key] = typeof v === 'string' ? v : JSON.stringify(v);
  }
  return into;
}

const TONE: Record<RunRecord['log'][number]['tone'], FlightLogEntry['level']> = { info: 'info', action: 'info', warn: 'warning' };

/**
 * A finished mission as a flight log: the flown track with its phases (positions only: the mission records
 * no attitude), the mission log, every contact (a crash as an error), and each building in the world.
 */
export function missionFlightLog(run: RunRecord, world: MissionWorld, metadata: Record<string, string> = {}): FlightLog {
  const frames: FlightLogFrame[] = run.track.map((s) => ({ t: s.t, pos: [s.pos[0], s.pos[1], s.pos[2]], phase: s.phase }));
  const log: FlightLogEntry[] = run.log.map((l) => ({ t: l.tSec, level: TONE[l.tone], message: l.message }));
  for (const c of run.collisions) {
    const where = `(${c.pos.map((v) => v.toFixed(1)).join(', ')})${c.inside ? ` inside ${c.inside}` : ''}`;
    log.push({ t: c.tSec, level: c.crash ? 'error' : 'warning', message: `${c.crash ? 'Crash' : 'Contact'} at ${where}${c.speed !== undefined ? `, ${c.speed.toFixed(2)} m/s` : ''}.` });
  }
  log.push({ t: run.tSec, level: 'info', message: `Mission over: ${run.outcome}${run.landedHome ? ', landed home' : ''}; battery ${run.batteryStartPct.toFixed(0)}% to ${run.batteryEndPct.toFixed(0)}%.` });
  log.sort((a, b) => a.t - b.t);
  return {
    frames,
    boxes: world.buildings.flatMap((b) => buildingBoxes(b.shell.spec, b.shell.origin)),
    log,
    metadata: { flightLogVersion: String(FLIGHT_LOG_VERSION), kind: 'mission', seed: String(run.seed), outcome: run.outcome, ...metadata },
  };
}
