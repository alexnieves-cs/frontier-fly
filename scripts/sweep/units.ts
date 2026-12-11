// A sweep's flights, one unit each, and the experiment resolved against the file system: drone files read
// and checked, pilot files found, and the hash a resume checks (src/sweep/experiment.ts has the format).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { BASELINES } from '../../src/bench/baselines';
import { HARD_VERSION, trackRuns, trackTasks, type HardTrack } from '../../src/bench/hard';
import { BENCH_TASKS, BENCH_VERSION, benchRuns, type BenchRun, type BenchTask } from '../../src/bench/tasks';
import { DRONES, validateDrone, type DroneConfig } from '../../src/drone';
import { experimentConfigs, flightKey, seedsTag, validateExperiment, type Experiment, type SweepTrack } from '../../src/sweep/experiment';
import { blockRuns, loadPlanSet } from '../bench/lib';

/** A problem with the experiment, its drone files or its pilot files: nothing has flown. */
export class ExperimentError extends Error {
  constructor(
    message: string,
    readonly hint: string,
  ) {
    super(message);
    this.name = 'ExperimentError';
  }
}

/** One flight of the sweep. */
export interface SweepUnit {
  key: string;
  pilot: string;
  config: string;
  task: string;
  taskIndex: number;
  seed: number;
  plan?: string;
}

export interface ResolvedExperiment {
  file: string;
  experiment: Experiment;
  track: SweepTrack;
  tasks: readonly BenchTask[];
  /** The drone each config flies, or null for the default airframe flown as the leaderboard flies it. */
  drones: Record<string, DroneConfig | null>;
  /** Where each pilot loads from: its own id for a built-in pilot, an absolute path for a pilot file. */
  pilots: Record<string, string>;
  units: SweepUnit[];
  hash: string;
  /** Version tag a result file carries: `{ hard: n, track }` or `{ bench: n }`. */
  resultTag: { hard: number; track: string } | { bench: number };
  split: string;
}

const BUILT_IN_PILOTS = () => [...Object.keys(BASELINES), 'policy', 'guarded'];
const SCHEMA_HINT = 'Fix the fields named above: src/sweep/experiment.schema.json lists every field and docs/SWEEPS.md explains them.';

function isPlainObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** `set` laid over a drone: objects merge field by field, anything else replaces. */
export function mergeDeep(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(patch)) return structuredClone(patch);
  const out: Record<string, unknown> = structuredClone(base);
  for (const [k, v] of Object.entries(patch)) out[k] = k in out ? mergeDeep(out[k], v) : structuredClone(v);
  return out;
}

function readJson(path: string, what: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new ExperimentError(`cannot read ${what} ${path}: ${(e as Error).message}.`, 'Check the path; paths in an experiment file are relative to the file.');
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new ExperimentError(`${path} is not JSON: ${(e as Error).message}.`, SCHEMA_HINT);
  }
}

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/** Read an experiment file and check everything it names. Throws ExperimentError with a fix when something is wrong. */
export function resolveExperiment(file: string, version: string, opts: { pilots?: readonly string[] } = {}): ResolvedExperiment {
  const data = readJson(file, 'experiment file');
  const v = validateExperiment(data);
  if (!v.ok) throw new ExperimentError(`${file} is not a valid experiment:\n${v.issues.map((i) => `  ${i.path || '(file)'}: ${i.message}`).join('\n')}`, SCHEMA_HINT);
  // The gate block changes no flight, so it stays out of the hash: retuning a limit keeps the flights already flown.
  const flown: Experiment = { ...v.experiment };
  delete flown.gate;
  const e: Experiment = opts.pilots ? { ...flown, pilots: flown.pilots.filter((p) => opts.pilots!.includes(p)) } : flown;
  if (opts.pilots && !e.pilots.length) throw new ExperimentError(`${file} has none of the pilots ${opts.pilots.join(', ')}.`, 'Name a pilot the experiment lists.');
  const dir = dirname(resolve(file));
  const local = (p: string) => (isAbsolute(p) ? p : resolve(dir, p));
  const track: SweepTrack = e.track ?? 'hard';
  const all = track === 'v3' ? BENCH_TASKS : trackTasks(track as HardTrack);
  for (const t of e.tasks ?? []) if (!all.some((x) => x.id === t)) throw new ExperimentError(`${file}: the ${track} track has no task "${t}".`, `Its tasks: ${all.map((x) => x.id).join(', ')}.`);
  const tasks = e.tasks?.length ? all.filter((t) => e.tasks!.includes(t.id)) : all;

  const drones: Record<string, DroneConfig | null> = {};
  const droneFiles: Record<string, unknown> = {};
  for (const c of experimentConfigs(e)) {
    let base: DroneConfig | null = null;
    if (c.drone !== undefined) {
      if (Object.hasOwn(DRONES, c.drone)) base = DRONES[c.drone]!;
      else {
        const path = local(c.drone);
        if (!existsSync(path)) throw new ExperimentError(`${file}: config ${c.name} names drone "${c.drone}", which is neither a built-in drone nor a file.`, `Built-in drones: ${Object.keys(DRONES).join(', ')}; a drone file's path is relative to the experiment file.`);
        const d = validateDrone(readJson(path, 'drone file'));
        if (!d.ok) throw new ExperimentError(`${path} (config ${c.name}) is not a valid drone file:\n${d.issues.map((i) => `  ${i.path || '(file)'}: ${i.message}`).join('\n')}`, 'drones/drone.schema.json has every field and its range; docs/DRONES.md explains them.');
        base = d.drone;
      }
    }
    if (c.set !== undefined) {
      // A changed drone flies under the config's name, so its flights never pass for the file it started from.
      const merged = mergeDeep(base ?? DRONES['frontier-ducted'], { ...c.set, id: c.name });
      const d = validateDrone(merged);
      if (!d.ok) throw new ExperimentError(`${file}: config ${c.name}'s "set" makes an invalid drone:\n${d.issues.map((i) => `  ${i.path || '(file)'}: ${i.message}`).join('\n')}`, 'drones/drone.schema.json has every field and its range; docs/DRONES.md explains them.');
      base = d.drone;
    }
    drones[c.name] = base;
    droneFiles[c.name] = base;
  }

  const pilots: Record<string, string> = {};
  const pilotFiles: Record<string, string> = {};
  for (const p of e.pilots) {
    if (BUILT_IN_PILOTS().includes(p)) {
      pilots[p] = p;
      continue;
    }
    const path = local(p);
    if (!/\.(ts|mts|js|mjs|py)$/.test(p) || !existsSync(path)) throw new ExperimentError(`${file}: pilot "${p}" is neither a built-in pilot nor a pilot file.`, `Built-in pilots: ${BUILT_IN_PILOTS().join(', ')}. A pilot file (pilot.ts or pilot.py, docs/PILOTS.md) is given relative to the experiment file.`);
    pilots[p] = path;
    pilotFiles[p] = sha256(readFileSync(path));
  }

  const plans = tasks.some((t) => t.plans) ? loadPlanSet() : undefined;
  const runsOf = (ti: number): BenchRun[] => {
    const s = e.seeds;
    if (track === 'v3') return s.split ? benchRuns(s.split, ti, plans).slice(0, s.limit) : blockRuns({ base: s.base!, count: s.count!, plans: s.plans ?? 'dev' }, ti);
    return trackRuns(track as HardTrack, s.split ?? { base: s.base!, count: s.count! }, ti).slice(0, s.limit);
  };
  const units: SweepUnit[] = [];
  const configs = experimentConfigs(e).map((c) => c.name);
  const runsByTask = tasks.map((t) => runsOf(all.indexOf(t)));
  for (const pilot of e.pilots) {
    for (const config of configs) {
      tasks.forEach((task, i) => {
        for (const run of runsByTask[i]!) {
          const plan = run.plan?.record.id;
          const unit: SweepUnit = { key: '', pilot, config, task: task.id, taskIndex: all.indexOf(task), seed: run.seed, ...(plan === undefined ? {} : { plan }) };
          unit.key = flightKey(unit);
          units.push(unit);
        }
      });
    }
  }
  const hash = sha256(JSON.stringify({ experiment: e, drones: droneFiles, pilotFiles, version }));
  const resultTag = track === 'v3' ? { bench: BENCH_VERSION } : { hard: HARD_VERSION, track };
  return { file, experiment: e, track, tasks, drones, pilots, units, hash, resultTag, split: seedsTag(e.seeds) };
}

