// The Node half of the Python package (python/frontierfly). One process holds one
// ExplorerEnv and speaks a framed protocol on stdin/stdout:
//
//   frame   = u32 total length (LE) | u32 JSON length (LE) | JSON header | binary payload
//
// Python sends {cmd, ...} headers; the server answers {ok: true, ...} or {ok: false, error}.
// Float arrays travel as the binary payload (little-endian float32), never as JSON.
// `npm run build:py` bundles this file with esbuild into python/frontierfly/_server/server.mjs,
// so a Python user needs Node 22+ on PATH and nothing from npm.
//
// Commands
//   hello                                      versions, sizes, the FrontierBench tasks, seeds and scoreboard tracks
//   reset  {seed, task? | stage, lighting, dynamics, speedH, dr, maxSteps?, drone?}   training episode
//   bench_reset {task, split, index, track?, drone?}   flight `index` of a FrontierBench split (or a scoreboard track's), scored
//   step   {pilot?, protectionLevel?} + 4 float32 action   one policy step (20 Hz); `pilot` lets a baseline act
//   act    {pilot}                             the baseline's action for the current observation
//   frame                                      the bench sensor frame (pose, lidar, seen/visited grids)
//   summarize {episodes, track?}               the leaderboard summary of scored episodes
//   building {names, sizes, format?, resolution?, doorWidth?} + the files' bytes, one after another
//                                              import a floor plan (src/plans/import); later resets may fly it
//   reset / bench_reset {building: true, seed, lighting?, dynamics?}   a flight in the imported building
//   close
//
// `drone` is a built-in drone id or a drone file's JSON (drones/drone.schema.json, src/drone); left out, the
// default airframe flies.
//
// A scoreboard track's flight runs the loop runBenchEpisode runs (src/bench/run.ts): on drift tasks the
// pilot's frame comes from the pose estimator, which takes one sensor update per step whether or not
// anyone reads the frame, and integrity tasks meter the protection level the pilot reports each step.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASELINES, policyPilot } from '../../src/bench/baselines';
import type { BenchContext, BenchPilot } from '../../src/bench/pilot';
import { DriftFrames } from '../../src/bench/drift';
import { HARD_TRACKS, HARD_VERSION, trackRuns, trackTasks, type HardTrack } from '../../src/bench/hard';
import { IntegrityMeter } from '../../src/bench/integrity';
import { buildingRuns, buildingTask } from '../../src/bench/building';
import { BenchEpisodeRecorder, benchContext, benchEpisodeSetup, type BenchEpisode } from '../../src/bench/run';
import { DRONES, parseDrone, type DroneConfig } from '../../src/drone';
import { BENCH_SEEDS, BENCH_TASKS, BENCH_VERSION, benchRuns, type BenchSplit, type BenchTask } from '../../src/bench/tasks';
import { parsePlanSet, type PlanSet } from '../../src/plans';
import { BUILDING_FORMATS, checkBuilding, importBuilding, type BuildingFormat } from '../../src/plans/import';
import type { PlanRecord } from '../../src/plans/types';
import { parseCheckpoint, SHIPPED_POLICY_URL } from '../../src/rl/checkpoint';
import { actingWeights, InferPolicy } from '../../src/rl/infer';
import { RNG } from '../../src/shared/rng';
import { ACT_DIM, FLOOR_HEIGHT, OBS, OBS_DIM, OBS_VERSION } from '../../src/shared/constants';
import type { StepResult } from '../../src/shared/types';
import { createEnv, type ExplorerEnv } from '../../src/sim/env';
import { LIGHTING_PRESETS, type LightingPreset } from '../../src/sim/lighting';
import { sensorFrame, type SensorFrame } from '../../src/sim/sensorPlanner';
import { summarize } from '../bench/lib';

/** Bumped when the wire protocol changes; the Python side refuses a mismatch. */
const PROTOCOL = 4;

const assetsArg = process.argv.indexOf('--assets');
const ASSETS = assetsArg >= 0 ? process.argv[assetsArg + 1]! : 'public';

type Header = Record<string, unknown> & { cmd: string };

let planSet: PlanSet | null = null;
function plans(): PlanSet {
  planSet ??= parsePlanSet(JSON.parse(readFileSync(join(ASSETS, 'plans/swiss-dwellings.json'), 'utf8')));
  return planSet;
}

/**
 * The shipped network, deterministic. Same as bench:score's loadPolicy, but from the
 * actor-only policy.bin (half the size; its observation normalizer is the identity).
 */
function loadShippedPolicy(path: string): (obs: Float32Array) => Float32Array {
  const ck = parseCheckpoint(readFileSync(path));
  const policy = new InferPolicy(ck.obsDim, ck.actDim, ck.hidden, 1);
  policy.setWeights(actingWeights(ck.weights, ck.obsDim, ck.actDim, ck.hidden));
  const rng = new RNG(1);
  return (obs) => policy.actWith(obs, 1, rng, true).action.slice();
}

let shippedPolicy: ((obs: Float32Array) => Float32Array) | null = null;
function makePilot(id: string): BenchPilot {
  if (id === 'policy' || id === 'guarded') {
    shippedPolicy ??= loadShippedPolicy(join(ASSETS, SHIPPED_POLICY_URL));
    return policyPilot(id === 'policy' ? 'Shipped policy (DAgger + PPO)' : 'Shipped policy under the lidar guard', shippedPolicy, id === 'guarded');
  }
  const make = BASELINES[id];
  if (!make) throw new Error(`unknown pilot "${id}"; known: ${[...Object.keys(BASELINES), 'policy', 'guarded'].join(', ')}`);
  return make();
}

function findTask(id: unknown): { task: BenchTask; index: number } {
  const index = BENCH_TASKS.findIndex((t) => t.id === id);
  if (index < 0) throw new Error(`unknown task "${String(id)}"; known: ${BENCH_TASKS.map((t) => t.id).join(', ')}`);
  return { task: BENCH_TASKS[index]!, index };
}

function findTrack(id: unknown): HardTrack | null {
  if (id === undefined || id === null) return null;
  if (!HARD_TRACKS.includes(id as HardTrack)) throw new Error(`unknown track "${String(id)}"; known: ${HARD_TRACKS.join(', ')}`);
  return id as HardTrack;
}

function findTrackTask(track: HardTrack, id: unknown): { task: BenchTask; index: number } {
  const tasks = trackTasks(track);
  const index = tasks.findIndex((t) => t.id === id);
  if (index < 0) throw new Error(`unknown task "${String(id)}" on track ${track}; known: ${tasks.map((t) => t.id).join(', ')}`);
  return { task: tasks[index]!, index };
}

/** Each scoreboard track's tasks and flights per split, for hello. */
function trackInfo() {
  return Object.fromEntries(HARD_TRACKS.map((track) => [track, { tasks: trackTasks(track), flights: { dev: trackRuns(track, 'dev', 0).length, test: trackRuns(track, 'test', 0).length } }]));
}

function num(h: Header, key: string, fallback: number): number {
  const v = h[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${key} must be a finite number`);
  return v;
}

/** The drone a reset names: a built-in id, or a drone file's parsed JSON (src/drone). None for the default airframe. */
function droneFrom(h: Header): DroneConfig | undefined {
  const d = h.drone;
  if (d === undefined || d === null) return undefined;
  if (typeof d === 'string') {
    const builtIn = Object.hasOwn(DRONES, d) ? DRONES[d] : undefined;
    if (!builtIn) throw new Error(`unknown drone "${d}"; built-in: ${Object.keys(DRONES).join(', ')} (or pass a drone file's path)`);
    return builtIn;
  }
  return parseDrone(d, 'drone');
}

/** A custom task from reset() options, or a named FrontierBench task. */
function taskFrom(h: Header): BenchTask {
  if (h.task !== undefined && h.task !== null) return findTask(h.task).task;
  const lighting = (h.lighting ?? 'day') as LightingPreset;
  if (!LIGHTING_PRESETS.includes(lighting)) throw new Error(`lighting must be one of ${LIGHTING_PRESETS.join(', ')}`);
  const dynamics = h.dynamics ?? 'kinematic';
  if (dynamics !== 'kinematic' && dynamics !== 'quad') throw new Error('dynamics must be "kinematic" or "quad"');
  const stage = num(h, 'stage', 0);
  if (!Number.isInteger(stage) || stage < 0 || stage > 5) throw new Error('stage must be an integer 0..5');
  return { id: 'custom', label: 'Custom', stage, dynamics, lighting, speedH: num(h, 'speedH', 2), dr: num(h, 'dr', 0) };
}

class Session {
  private env!: ExplorerEnv;
  private obs: Float32Array | null = null;
  private ctx: BenchContext | null = null;
  private maxSteps = 0;
  private steps = 0;
  private bench: BenchEpisodeRecorder | null = null;
  private pilots = new Map<string, BenchPilot>();
  /** Drift tasks: the estimator the pilot flies on; integrity tasks: the meter of its protection levels. */
  private drift: DriftFrames | null = null;
  private meter: IntegrityMeter | null = null;
  /** This step's sensor frame, built once: a drift frame advances the estimator. */
  private frameNow: SensorFrame | null = null;
  private firstFrame = true;
  /** The floor plan the last `building` command imported, if it can be flown. */
  private building: PlanRecord | null = null;

  async init(): Promise<void> {
    this.env = await createEnv();
  }

  private startEpisode(obs: Float32Array, ctx: BenchContext): void {
    this.obs = obs;
    this.ctx = ctx;
    this.maxSteps = ctx.maxSteps;
    this.steps = 0;
    this.pilots.clear();
    this.frameNow = null;
    this.firstFrame = true;
  }

  /** The pilot's frame for the current observation, as runBenchEpisode builds it. */
  private frame(): SensorFrame {
    const obs = this.requireEpisode();
    if (!this.frameNow) {
      const raw = this.drift ? this.drift.frame(obs, this.firstFrame) : sensorFrame(this.env, obs);
      this.frameNow = this.bench ? this.bench.decorate(raw) : raw;
      this.firstFrame = false;
    }
    return this.frameNow;
  }

  private pilot(id: string): BenchPilot {
    let p = this.pilots.get(id);
    if (!p) {
      p = makePilot(id);
      p.reset(this.ctx!);
      this.pilots.set(id, p);
    }
    return p;
  }

  private requireEpisode(): Float32Array {
    if (!this.obs) throw new Error('call reset() first');
    return this.obs;
  }

  private pilotAction(id: string): Float32Array {
    const obs = this.requireEpisode();
    return this.pilot(id).act(obs, this.frame());
  }

  private episodeInfo() {
    const spec = this.env.building!;
    return {
      maxSteps: this.maxSteps,
      speedH: this.ctx!.speedH,
      dynamics: this.ctx!.dynamics,
      floors: spec.floors.length,
      rooms: spec.floors.reduce((n, f) => n + f.rooms.length, 0),
      reachableVoxels: spec.reachableVoxels,
      // What a bench pilot's reset() is told (BenchContext; frontierfly.pilot.Context).
      context: { ...this.ctx! },
    };
  }

  /** The imported building's task and flight for a reset with `building: true`. */
  private buildingFlight(h: Header, seed: number) {
    if (!this.building) throw new Error('import a building first (the building command)');
    const lighting = (h.lighting ?? 'day') as LightingPreset;
    if (!LIGHTING_PRESETS.includes(lighting)) throw new Error(`lighting must be one of ${LIGHTING_PRESETS.join(', ')}`);
    const dynamics = h.dynamics ?? 'kinematic';
    if (dynamics !== 'kinematic' && dynamics !== 'quad') throw new Error('dynamics must be "kinematic" or "quad"');
    return { task: buildingTask({ lighting, dynamics }), run: buildingRuns(this.building, 1, seed)[0]! };
  }

  /** Import a floor plan sent as one or more files (a map.yaml and its image). */
  private async importPlan(h: Header, payload: Buffer): Promise<Record<string, unknown>> {
    const names = h.names;
    const sizes = h.sizes;
    if (!Array.isArray(names) || !Array.isArray(sizes) || names.length !== sizes.length || names.length === 0 || names.length > 4) throw new Error('building needs names and sizes for 1 to 4 files');
    const files = [];
    let at = 0;
    for (let i = 0; i < names.length; i++) {
      const size = sizes[i];
      if (typeof names[i] !== 'string' || typeof size !== 'number' || !Number.isInteger(size) || size < 0 || at + size > payload.byteLength) throw new Error('building: file sizes do not match the bytes sent');
      files.push({ name: names[i] as string, bytes: new Uint8Array(payload.subarray(at, at + size)) });
      at += size;
    }
    if (h.format !== undefined && h.format !== null && !BUILDING_FORMATS.includes(h.format as BuildingFormat)) throw new Error(`format must be one of ${BUILDING_FORMATS.join(', ')}`);
    const imported = await importBuilding(files, {
      ...(typeof h.format === 'string' ? { format: h.format as BuildingFormat } : {}),
      ...(h.resolution !== undefined && h.resolution !== null ? { resolution: num(h, 'resolution', 0.05) } : {}),
      ...(h.doorWidth !== undefined && h.doorWidth !== null ? { doorWidth: num(h, 'doorWidth', 0.9) } : {}),
    });
    const check = checkBuilding(imported.plan);
    this.building = check.ok ? imported.plan : null;
    return { id: imported.plan.id, format: imported.format, flyable: check.ok, problems: check.problems, warnings: imported.warnings, summary: check.summary, plan: imported.plan };
  }

  /** Commands that may wait (an image to decode); everything else answers at once. */
  async handleAsync(h: Header, payload: Buffer): Promise<[Record<string, unknown>, Uint8Array?]> {
    if (h.cmd === 'building') return [await this.importPlan(h, payload)];
    return this.handle(h, payload);
  }

  handle(h: Header, payload: Buffer): [Record<string, unknown>, Uint8Array?] {
    switch (h.cmd) {
      case 'hello':
        return [
          {
            protocol: PROTOCOL,
            obsVersion: OBS_VERSION,
            obsDim: OBS_DIM,
            obs: OBS,
            floorHeight: FLOOR_HEIGHT,
            actDim: ACT_DIM,
            benchVersion: BENCH_VERSION,
            tasks: BENCH_TASKS,
            hardVersion: HARD_VERSION,
            tracks: trackInfo(),
            seeds: BENCH_SEEDS,
            lighting: LIGHTING_PRESETS,
            pilots: [...Object.keys(BASELINES), 'policy', 'guarded'],
            drones: Object.keys(DRONES),
          },
        ];
      case 'reset': {
        const seed = num(h, 'seed', 0);
        if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('seed must be an integer in [0, 2^32)');
        const mine = h.building === true ? this.buildingFlight(h, seed) : null;
        const task = mine ? mine.task : taskFrom(h);
        if (task.plans && !mine) throw new Error('the apartments task flies fixed plans: use bench_reset');
        const drone = droneFrom(h);
        const base = mine ? mine.run : { seed };
        const run = drone ? { ...base, drone } : base;
        const { spec, envSeed, cfg } = benchEpisodeSetup(task, run);
        if (h.maxSteps !== undefined && h.maxSteps !== null) cfg.maxSteps = num(h, 'maxSteps', cfg.maxSteps);
        this.bench = null;
        this.drift = null;
        this.meter = null;
        const obs = this.env.reset(spec, envSeed, cfg);
        this.startEpisode(obs, benchContext(task, run, cfg));
        return [{ info: { task: task.id, seed, ...(mine ? { building: this.building!.id } : {}), ...(drone ? { drone: drone.id } : {}), ...this.episodeInfo() } }, f32(obs)];
      }
      case 'bench_reset': {
        if (h.building === true) {
          const seed = num(h, 'seed', 1);
          if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('seed must be an integer in [0, 2^32)');
          const flight = this.buildingFlight(h, seed);
          const drone = droneFrom(h);
          const run = drone ? { ...flight.run, drone } : flight.run;
          this.bench = new BenchEpisodeRecorder(this.env, flight.task, run);
          this.drift = null;
          this.meter = null;
          this.startEpisode(this.bench.obs, this.bench.ctx);
          return [{ info: { task: flight.task.id, building: this.building!.id, seed, ...(drone ? { drone: drone.id } : {}), ...this.episodeInfo() } }, f32(this.bench.obs)];
        }
        const track = findTrack(h.track);
        const { task, index: ti } = track ? findTrackTask(track, h.task) : findTask(h.task);
        const split = h.split as BenchSplit;
        if (split !== 'dev' && split !== 'test') throw new Error('split must be "dev" or "test"');
        const runs = track ? trackRuns(track, split, ti) : benchRuns(split, ti, task.plans ? plans() : undefined);
        const i = num(h, 'index', 0);
        if (!Number.isInteger(i) || i < 0 || i >= runs.length) throw new Error(`index must be in [0, ${runs.length})`);
        const drone = droneFrom(h);
        const run = drone ? { ...runs[i]!, drone } : runs[i]!;
        this.bench = new BenchEpisodeRecorder(this.env, task, run);
        this.drift = task.drift ? new DriftFrames(this.env, run.seed, task.lighting !== 'day', task.faults ?? null, task.driftProfile) : null;
        this.meter = task.integrity && this.drift ? new IntegrityMeter() : null;
        this.startEpisode(this.bench.obs, this.bench.ctx);
        const info = { task: task.id, ...(track ? { track } : {}), split, index: i, flights: runs.length, seed: run.seed, ...(run.plan ? { plan: run.plan.record.id } : {}), ...(drone ? { drone: drone.id } : {}), ...this.episodeInfo() };
        return [{ info }, f32(this.bench.obs)];
      }
      case 'step': {
        this.requireEpisode();
        // The estimator takes this step's sensor update even when nobody reads the frame.
        if (this.drift) this.frame();
        let action: Float32Array;
        let level = 0;
        if (typeof h.pilot === 'string') {
          action = this.pilotAction(h.pilot);
          level = this.pilot(h.pilot).protectionLevel?.() ?? 0;
        } else {
          if (h.protectionLevel !== undefined && h.protectionLevel !== null) {
            // Infinity (no trust in the pose) does not survive JSON, so a negative level means it.
            const v = h.protectionLevel;
            if (typeof v !== 'number' || Number.isNaN(v)) throw new Error('protectionLevel must be a number');
            level = v < 0 ? Infinity : v;
          }
          if (payload.byteLength !== ACT_DIM * 4) throw new Error(`step needs ${ACT_DIM} float32 actions`);
          action = new Float32Array(ACT_DIM);
          for (let k = 0; k < ACT_DIM; k++) {
            const v = payload.readFloatLE(k * 4);
            // NaN would poison the dynamics; reject it like any bad input.
            if (!Number.isFinite(v)) throw new Error('action must be finite');
            action[k] = Math.max(-1, Math.min(1, v));
          }
        }
        if (this.meter) this.meter.step(this.drift!.error(), level);
        const s: StepResult = this.env.step(action);
        this.frameNow = null;
        this.steps += 1;
        this.obs = s.obs;
        // Gymnasium: truncated = cut short (stall limit or out of time), terminated = an end state (covered, crashed, left the building).
        const truncated = !s.info.success && (s.truncated || this.steps >= this.maxSteps);
        const terminated = s.done && !truncated;
        const info: Record<string, unknown> = {
          coverage: s.info.coverage,
          collisions: s.info.collisions,
          floor: s.info.floor,
          newRoom: s.info.newRoom,
          newFloor: s.info.newFloor,
          success: s.info.success,
          energyWh: s.info.energyWh,
        };
        if (h.pilot !== undefined) info.action = Array.from(action);
        let over = terminated || truncated;
        if (this.bench) {
          over = this.bench.record(s) || over;
          if (over) {
            const ep = this.bench.finish();
            info.episode = this.drift ? { ...ep, drift: this.drift.stats(), ...(this.meter ? { integrity: this.meter.stats(this.bench.ctx.maxSteps) } : {}) } : ep;
            this.bench = null;
            this.drift = null;
            this.meter = null;
          }
        }
        if (over) this.obs = null;
        return [{ reward: s.reward, terminated, truncated: truncated || (over && !terminated), info }, f32(s.obs)];
      }
      case 'act':
        if (typeof h.pilot !== 'string') throw new Error('act needs a pilot id');
        return [{}, f32(this.pilotAction(h.pilot))];
      case 'frame': {
        const f = this.frame();
        // exact: the frame as a bench pilot gets it (frontierfly.pilot.SensorFrame): lidar in float64, the
        // occupied grid, and which optional fields the task provides. Without it, the older sensor_frame() layout.
        if (h.exact) {
          const lidar64 = Float64Array.from(f.lidar);
          const grids = [f.seen, f.visited, ...(f.occupied ? [f.occupied] : [])];
          const out = new Uint8Array(lidar64.byteLength + grids.reduce((a, g) => a + g.byteLength, 0));
          out.set(new Uint8Array(lidar64.buffer), 0);
          let at = lidar64.byteLength;
          for (const g of grids) {
            out.set(g, at);
            at += g.byteLength;
          }
          const head = {
            vw: f.vw,
            vd: f.vd,
            floors: f.floors,
            floorHeight: f.floorHeight,
            pos: Array.from(f.pos),
            yaw: f.yaw,
            alt: f.alt,
            lidarRays: lidar64.length,
            occupied: f.occupied !== undefined,
            ...(f.vel ? { vel: Array.from(f.vel) } : {}),
            ...(f.person !== undefined ? { person: f.person } : {}),
            // JSON has no Infinity: the sigmas go as strings when they are not finite.
            ...(f.health ? { health: { ok: f.health.ok, state: f.health.state, sigmaM: String(f.health.sigmaM), sigmaMapM: String(f.health.sigmaMapM), sigmaYawRad: String(f.health.sigmaYawRad) } } : {}),
          };
          return [head, out];
        }
        const lidar = Float32Array.from(f.lidar);
        const head = {
          vw: f.vw,
          vd: f.vd,
          floors: f.floors,
          floorHeight: f.floorHeight,
          pos: Array.from(f.pos),
          yaw: f.yaw,
          alt: f.alt,
          vel: f.vel,
          lidarRays: lidar.length,
          estimated: this.drift !== null,
          ...(f.person !== undefined ? { person: f.person } : {}),
          ...(f.health ? { health: f.health } : {}),
        };
        const out = new Uint8Array(lidar.byteLength + f.seen.byteLength + f.visited.byteLength);
        out.set(new Uint8Array(lidar.buffer), 0);
        out.set(f.seen, lidar.byteLength);
        out.set(f.visited, lidar.byteLength + f.seen.byteLength);
        return [head, out];
      }
      case 'summarize': {
        const track = findTrack(h.track);
        return [{ summary: track ? summarize(h.episodes as BenchEpisode[], trackTasks(track)) : summarize(h.episodes as BenchEpisode[]) }];
      }
      default:
        throw new Error(`unknown command "${h.cmd}"`);
    }
  }
}

function f32(a: Float32Array): Uint8Array {
  return new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
}

function send(head: Record<string, unknown>, payload?: Uint8Array): void {
  const json = Buffer.from(JSON.stringify(head));
  const body = payload ?? new Uint8Array(0);
  const frame = Buffer.allocUnsafe(8 + json.length + body.byteLength);
  frame.writeUInt32LE(4 + json.length + body.byteLength, 0);
  frame.writeUInt32LE(json.length, 4);
  json.copy(frame, 8);
  frame.set(body, 8 + json.length);
  process.stdout.write(frame);
}

async function main(): Promise<void> {
  // Anything the sim logs must not corrupt the protocol stream.
  console.log = console.info = console.warn = console.debug = (...args: unknown[]) => process.stderr.write(`${args.join(' ')}\n`);
  const session = new Session();
  await session.init();
  let buf: Buffer = Buffer.alloc(0);
  // Requests are answered one at a time, in order, even when one of them waits (an image to decode).
  let queue: Promise<void> = Promise.resolve();
  const answer = async (header: Header, payload: Buffer) => {
    try {
      const [head, out] = await session.handleAsync(header, payload);
      send({ ok: true, ...head }, out);
    } catch (err) {
      send({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  };
  process.stdin.on('data', (chunk: Buffer) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 4) {
      const total = buf.readUInt32LE(0);
      if (buf.length < 4 + total) break;
      const jsonLen = buf.readUInt32LE(4);
      const header = JSON.parse(buf.subarray(8, 8 + jsonLen).toString('utf8')) as Header;
      const payload = Buffer.from(buf.subarray(8 + jsonLen, 4 + total));
      buf = buf.subarray(4 + total);
      queue = queue.then(() => (header.cmd === 'close' ? process.exit(0) : answer(header, payload)));
    }
  });
  process.stdin.on('end', () => void queue.then(() => process.exit(0)));
}

void main();
