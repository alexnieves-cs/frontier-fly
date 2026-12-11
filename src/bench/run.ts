/** One FrontierBench episode: the task's building and airframe, flown by a pilot. */
import { evalEpisodeSetup } from '../eval/coverage';
import { CoverageCurve, curveArea, EpisodeFootprint, FOOTPRINT_RADIUS, FootprintCoverage, timeTo } from '../eval/footprint';
import { generateLargeBuilding } from '../team/largeBuilding';
import { defaultEpisodeConfig, policyEpisodeLimits } from '../sim/env';
import { lightingPreset } from '../sim/lighting';
import { sensorFrame, type SensorFrame } from '../sim/sensorPlanner';
import { DriftFrames, type DriftStats } from './drift';
import { DynamicScene, type DynamicStats } from './dynamic';
import { IntegrityMeter, type IntegrityStats } from './integrity';
import { Overwatch, type WatchStats } from './overwatch';
import { RNG } from '../shared/rng';
import { defaultDynParams, sampleDynParams, sampleNoise } from '../sim/dynamics/dr';
import type { ExplorerEnv } from '../sim/env';
import type { BuildingSpec, EpisodeConfig, StepResult } from '../shared/types';
import type { BenchContext, BenchPilot } from './pilot';
import { planEpisodeSetup } from '../plans';
import type { BenchRun, BenchTask } from './tasks';
import * as fdlibm from '../shared/fdlibm';
import { applyDrone, applyDroneNoise } from '../drone';

export interface BenchEpisode {
  task: string;
  seed: number;
  /** The real plan flown, on the real-plan task. */
  plan?: string;
  coverage: number;
  collisions: number;
  /** The crash rule ended the flight (a contact faster than CRASH_SPEED). */
  crashed: boolean;
  energyWh: number;
  /** Seconds until half the building was flown, or null. */
  halfS: number | null;
  steps: number;
  /** Share of the reachable volume inside the 3 m sensor footprint (eval/footprint.ts). Flown coverage stays the score. */
  footprint: number;
  /** Normalized area under the coverage-over-time curve, flown and footprint (1 = everything covered at once). */
  area: { flown: number; footprint: number };
  /** Seconds until half the building was inside the footprint, or null. */
  footprintHalfS: number | null;
  /** Tasks with `camera` only: the forward 90° camera footprint at 3 m (FrontierBench Hard), its curve area and half time. */
  camera?: { footprint: number; area: number; halfS: number | null; seen?: number };
  /**
   * Return tasks only: the drone ended within HOME_RADIUS of take-off, on its floor, without a crash.
   * When it did not, `camera.footprint` is 0 and `camera.seen` holds what it had seen.
   */
  returned?: boolean;
  /** Drift tasks only: how far the pilot's pose estimate was from the truth, horizontal metres. */
  drift?: DriftStats;
  /** Overwatch tasks only: keeping the lost person in view (bench/overwatch.ts). */
  watch?: WatchStats;
  /** Integrity tasks only: the pilot's protection levels against its true pose error (bench/integrity.ts). */
  integrity?: IntegrityStats;
  /** Dynamic-hazard tasks only: people, doors and how close the drone came (bench/dynamic.ts). */
  dynamic?: DynamicStats;
  /** The drone flown, when the run named one (BenchRun.drone); left out on the default airframe's runs. */
  drone?: string;
}

/** How close to the take-off point a return task's flight has to end, m (horizontal). */
export const HOME_RADIUS = 1.5;

/** Field of view of FrontierBench Hard's camera footprint, radians. */
export const CAMERA_FOV = Math.PI / 2;

/** Building, env seed and config of one flight of a task (no env touched). */
export function benchEpisodeSetup(task: BenchTask, run: BenchRun): { spec: BuildingSpec; envSeed: number; cfg: EpisodeConfig & { maxSteps: number } } {
  const seed = run.seed;
  const setup = run.plan ? planEpisodeSetup(run.plan.set, run.plan.record, task.lighting) : task.large ? largeEpisodeSetup(seed, task.lighting) : evalEpisodeSetup(task.stage, seed, task.lighting);
  const { spec, cfg } = setup;
  // Real plans fly with the bench's own env seed, not the plans study's.
  const envSeed = run.plan ? seed : setup.envSeed;
  cfg.dynamics = task.dynamics;
  if (task.maxSteps) cfg.maxSteps = task.maxSteps;
  cfg.speedH = task.speedH;
  // v3 flies under the crash rule (shared/constants.ts CRASH_SPEED: a contact faster than 0.5 m/s ends
  // the flight, coverage counts what was flown until then) and prices energy on the current airframe
  // (shared/airframe.ts), the same as every study in the report. v2 did neither (bench/results/v2/).
  // A return flight crosses air it has already flown, so the no-new-voxels stall cut is off. So is a watcher
  // holding on a lost person (overwatch) and a pilot that keeps flying on its estimate after it has seen
  // everything (integrity): both are scored on every step of the budget.
  if (task.home || task.person || task.integrity) cfg.stallSteps = cfg.maxSteps + 1;
  if (task.wind) {
    const a = new RNG(seed, 'bench-wind').next() * Math.PI * 2;
    cfg.wind = [fdlibm.cos(a) * task.wind, fdlibm.sin(a) * task.wind];
  }
  // A drone file replaces the airframe, its limits and sensors, and may override the task's wind and
  // lighting (src/drone). Randomized dynamics are then drawn around the drone's airframe.
  const drone = run.drone;
  if (drone) applyDrone(cfg, drone, { speedH: task.speedH, seed, nRooms: spec.floors.reduce((n, f) => n + f.rooms.length, 0) });
  const lighting = drone?.world?.lighting ?? task.lighting;
  if (task.dynamics === 'quad' && task.dr > 0) {
    const rng = new RNG(seed, 'bench-dr');
    cfg.dyn = sampleDynParams(rng, drone ? cfg.dyn : defaultDynParams(), task.dr);
    cfg.noise = sampleNoise(rng, task.dr, lighting !== 'day');
  }
  if (drone) applyDroneNoise(cfg, drone);
  return { spec, envSeed, cfg };
}

/** What a pilot is told about a flight (BenchContext): the task's flags, and the drone when the run names one. */
export function benchContext(task: BenchTask, run: BenchRun, cfg: EpisodeConfig & { maxSteps: number }): BenchContext {
  const v = cfg.vehicle;
  return {
    speedH: cfg.speedH ?? task.speedH,
    maxSteps: cfg.maxSteps,
    dynamics: task.dynamics,
    ...(task.home ? { home: true } : {}),
    ...(task.person ? { person: true } : {}),
    ...(task.stairs ? { stairs: true } : {}),
    ...(task.dynamic ? { dynamic: true } : {}),
    ...(run.drone && v ? { drone: { id: run.drone.id, radiusM: v.radiusM, lidarRangeM: v.lidarRangeM, speedV: v.speedV, yawRate: v.yawRate } } : {}),
  };
}

/** The 40 x 40 m tiled building (four stage-3 plans, team/largeBuilding.ts) as a single-drone episode. */
function largeEpisodeSetup(seed: number, lighting: BenchTask['lighting']): { spec: BuildingSpec; envSeed: number; cfg: EpisodeConfig & { maxSteps: number } } {
  const spec = generateLargeBuilding(seed);
  const nRooms = spec.floors.reduce((n, f) => n + f.rooms.length, 0);
  const cfg = defaultEpisodeConfig(3, nRooms);
  Object.assign(cfg, policyEpisodeLimits(3));
  cfg.lighting = lightingPreset(lighting, nRooms);
  return { spec, envSeed: spec.seed, cfg: cfg as EpisodeConfig & { maxSteps: number } };
}

/**
 * A bench episode in progress. The constructor resets the env to the task's
 * building and airframe; the caller steps the env with any pilot and hands each
 * step to `record`, which says when the episode is over (done or out of steps).
 * `finish` returns the scored episode. The Python bridge (scripts/py/server.ts)
 * drives this one step at a time; `runBenchEpisode` drives it with a BenchPilot.
 */
export class BenchEpisodeRecorder {
  readonly ctx: BenchContext;
  readonly obs: Float32Array;
  private readonly fp = new EpisodeFootprint();
  private readonly cam: { fp: FootprintCoverage; curve: CoverageCurve } | null;
  private info = { coverage: 0, collisions: 0, energyWh: 0, crashed: false };
  private halfS: number | null = null;
  private steps = 0;
  private over = false;
  private start: [number, number, number] = [0, 0, 0];
  /** Overwatch tasks: the lost person and the scoring of the drone's view of them. */
  readonly overwatch: Overwatch | null;
  /** Dynamic-hazard tasks: the people and doors that move during the flight. */
  readonly scene: DynamicScene | null;

  constructor(
    private readonly env: ExplorerEnv,
    private readonly task: BenchTask,
    private readonly run: BenchRun,
  ) {
    const { spec, envSeed, cfg } = benchEpisodeSetup(task, run);
    this.ctx = benchContext(task, run, cfg);
    this.obs = env.reset(spec, envSeed, cfg);
    const p0 = env.snapshot().pos;
    this.start = [p0[0], p0[1], p0[2]];
    this.overwatch = task.person ? new Overwatch(spec, run.seed, this.start) : null;
    this.scene = task.dynamic && env.world ? new DynamicScene(env.world, spec, run.seed, this.start, task.dynamic, cfg.maxSteps) : null;
    if (this.overwatch) this.overwatch.observe(0, p0, env.snapshot().yaw);
    this.fp.start(env, spec, cfg.maxSteps);
    this.cam = task.camera ? { fp: new FootprintCoverage([FOOTPRINT_RADIUS], CAMERA_FOV), curve: new CoverageCurve(cfg.maxSteps) } : null;
    if (this.cam) {
      this.cam.fp.reset(spec);
      this.observeCamera();
    }
  }

  private observeCamera(): void {
    const world = this.env.world;
    if (!this.cam || !world) return;
    const s = this.env.snapshot();
    this.cam.fp.observe(world, s.pos[0], s.pos[1], s.pos[2], s.yaw);
  }

  /**
   * The running score signal a learner can be rewarded on: on overwatch tasks the share of the step budget
   * the person has been in view so far, on camera tasks the camera footprint so far, else flown coverage.
   */
  progress(): number {
    if (this.overwatch) return this.overwatch.watchedSteps / Math.max(1, this.ctx.maxSteps);
    return this.cam ? this.cam.fp.coverage(0) : this.info.coverage;
  }

  /** Record one env step; true when the episode is over. */
  record(s: StepResult): boolean {
    if (this.over) throw new Error('bench episode already over');
    this.info = { coverage: s.info.coverage, collisions: s.info.collisions, energyWh: s.info.energyWh, crashed: this.info.crashed || s.info.crashed };
    this.steps += 1;
    if (this.halfS === null && this.info.coverage >= 0.5) this.halfS = this.steps / 20;
    this.fp.step(this.env, this.steps, this.info.coverage);
    if (this.cam) {
      this.observeCamera();
      this.cam.curve.step(this.steps, [this.cam.fp.coverage(0)]);
    }
    if (this.overwatch) {
      const snap = this.env.snapshot();
      this.overwatch.observe(this.steps, snap.pos, snap.yaw);
    }
    this.over = s.done || this.steps >= this.ctx.maxSteps;
    if (this.scene && !this.over) this.scene.advance(this.steps, this.env.snapshot().pos);
    return this.over;
  }

  finish(): BenchEpisode {
    const dynamic = this.scene ? this.scene.finish() : undefined;
    const rec = this.fp.finish(this.info.coverage);
    let camera: BenchEpisode['camera'];
    let returned: boolean | undefined;
    if (this.task.home) {
      const p = this.env.snapshot().pos;
      returned = !this.info.crashed && Math.hypot(p[0] - this.start[0], p[1] - this.start[1]) <= HOME_RADIUS && Math.abs(p[2] - this.start[2]) < 1.5;
    }
    if (this.cam) {
      const v = this.cam.fp.coverage(0);
      this.cam.curve.finish([v]);
      const series = this.cam.curve.series(0);
      camera = { footprint: returned === false ? 0 : v, area: curveArea(series), halfS: timeTo(series, 0.5, this.ctx.maxSteps / 20), ...(returned === undefined ? {} : { seen: v }) };
    }
    return {
      task: this.task.id,
      seed: this.run.seed,
      ...(this.run.plan ? { plan: this.run.plan.record.id } : {}),
      coverage: this.info.coverage,
      collisions: this.info.collisions,
      crashed: this.info.crashed,
      energyWh: this.info.energyWh,
      halfS: this.halfS,
      steps: this.steps,
      footprint: rec.footprint[String(FOOTPRINT_RADIUS)]!,
      area: { flown: curveArea(rec.curve.flown), footprint: curveArea(rec.curve.footprint) },
      footprintHalfS: timeTo(rec.curve.footprint, 0.5, this.ctx.maxSteps / 20),
      ...(camera ? { camera } : {}),
      ...(returned === undefined ? {} : { returned }),
      ...(this.overwatch ? { watch: this.overwatch.stats(this.ctx.maxSteps) } : {}),
      ...(dynamic ? { dynamic } : {}),
      ...(this.run.drone ? { drone: this.run.drone.id } : {}),
    };
  }

  /** The pilot's frame with what this task adds: the person sighting on overwatch tasks. */
  decorate(frame: SensorFrame): SensorFrame {
    return this.overwatch ? { ...frame, person: this.overwatch.seen() } : frame;
  }
}

/** `beforeAct`, if given, sees the episode and the observation before each pilot step (a learner reads `rec.progress()` there; a flight log reads the lidar). */
export function runBenchEpisode(env: ExplorerEnv, task: BenchTask, run: BenchRun, pilot: BenchPilot, beforeAct?: (step: number, rec: BenchEpisodeRecorder, obs: Float32Array) => void): BenchEpisode {
  const rec = new BenchEpisodeRecorder(env, task, run);
  pilot.reset(rec.ctx);
  let obs = rec.obs;
  const drift = task.drift ? new DriftFrames(env, run.seed, task.lighting !== 'day', task.faults ?? null, task.driftProfile) : null;
  const meter = task.integrity && drift ? new IntegrityMeter() : null;
  let first = true;
  for (let step = 0; ; step++) {
    beforeAct?.(step, rec, obs);
    const action = pilot.act(obs, rec.decorate(drift ? drift.frame(obs, first) : sensorFrame(env, obs)));
    if (meter) meter.step(drift!.error(), pilot.protectionLevel?.() ?? 0);
    const s = env.step(action);
    first = false;
    obs = s.obs;
    if (rec.record(s)) break;
  }
  const ep = rec.finish();
  return drift ? { ...ep, drift: drift.stats(), ...(meter ? { integrity: meter.stats(rec.ctx.maxSteps) } : {}) } : ep;
}
