/**
 * Sweeps: one experiment file (src/sweep/experiment.schema.json) names seeds, configs and pilots, and every
 * pilot flies every config on every task and seed. scripts/sweep/run.ts runs the flights in parallel and
 * writes each one to a journal as it lands, so a stopped sweep resumes where it stopped; report.ts turns the
 * flights into a self-contained HTML report that depends on nothing but the experiment and its flights.
 *
 * This file holds the parts that need no file system: checking an experiment, the key that names a flight,
 * and the number a flight scores on its track. docs/SWEEPS.md is the guide.
 */
import experimentSchemaJson from './experiment.schema.json';
import { validateJsonSchema, type JsonSchema } from '../mission/schemaValidate';
import type { FlightRecord } from '../formats/flights';
import type { GateRules } from './gate';

/** Version of the experiment file format (src/sweep/experiment.schema.json). */
export const EXPERIMENT_SCHEMA_VERSION = 1;
export const experimentSchema = experimentSchemaJson as unknown as JsonSchema;

/** The tracks a sweep can fly: the scoreboard's, and `v3` for the legacy FrontierBench tasks. */
export const SWEEP_TRACKS = ['hard', 'return', 'drift', 'sensor', 'drift-hard', 'overwatch', 'integrity', 'dynamic', 'v3'] as const;
export type SweepTrack = (typeof SWEEP_TRACKS)[number];

export interface SweepSeeds {
  split?: 'dev' | 'test';
  limit?: number;
  base?: number;
  count?: number;
  plans?: 'dev' | 'eval';
}

export interface SweepConfig {
  name: string;
  label?: string;
  drone?: string;
  set?: Record<string, unknown>;
}

export interface Experiment {
  $schema?: string;
  schemaVersion: 1;
  name: string;
  title?: string;
  description?: string;
  track?: SweepTrack;
  tasks?: string[];
  seeds: SweepSeeds;
  pilots: string[];
  configs?: SweepConfig[];
  /** Rules for the CI gate (docs/GATE.md); a plain sweep ignores them. */
  gate?: GateRules;
}

export interface ExperimentIssue {
  path: string;
  message: string;
}

export type ExperimentValidation = { ok: true; experiment: Experiment; issues: [] } | { ok: false; issues: ExperimentIssue[] };

/** The config a sweep flies when the file names none: the default airframe, as the leaderboard flies it. */
export const DEFAULT_CONFIG: SweepConfig = { name: 'default', label: 'Default airframe' };

/** Rules the schema cannot say. */
function ruleIssues(e: Experiment): ExperimentIssue[] {
  const out: ExperimentIssue[] = [];
  const s = e.seeds;
  const block = s.base !== undefined || s.count !== undefined;
  if (block && s.split !== undefined) out.push({ path: 'seeds', message: 'Give either a split (with an optional limit) or a seed block (base and count), not both.' });
  else if (block && (s.base === undefined || s.count === undefined)) out.push({ path: 'seeds', message: 'A seed block needs both base and count.' });
  else if (!block && s.split === undefined) out.push({ path: 'seeds', message: 'Name a split ("dev" or "test") or a seed block of your own (base and count).' });
  if (block && s.limit !== undefined) out.push({ path: 'seeds.limit', message: 'limit goes with a split; a seed block already says how many flights (count).' });
  if (s.plans !== undefined && !(block && (e.track ?? 'hard') === 'v3')) out.push({ path: 'seeds.plans', message: 'plans only applies to a v3 seed block (the real-plan task).' });
  const dup = <T>(xs: readonly T[]) => xs.find((x, i) => xs.indexOf(x) !== i);
  const p = dup(e.pilots);
  if (p !== undefined) out.push({ path: 'pilots', message: `Lists ${p} twice.` });
  const c = dup((e.configs ?? []).map((x) => x.name));
  if (c !== undefined) out.push({ path: 'configs', message: `Two configs are named ${c}.` });
  const t = dup(e.tasks ?? []);
  if (t !== undefined) out.push({ path: 'tasks', message: `Lists ${t} twice.` });
  if (e.gate?.pilot !== undefined && !e.pilots.includes(e.gate.pilot)) out.push({ path: 'gate.pilot', message: `${e.gate.pilot} is not one of the experiment's pilots.` });
  return out;
}

/** Check a parsed experiment file. Returns the experiment, or every issue with the field it is about. */
export function validateExperiment(data: unknown): ExperimentValidation {
  const issues = validateJsonSchema(data, experimentSchema).map((i) => ({ path: i.path, message: i.message }));
  if (issues.length) return { ok: false, issues };
  const experiment = data as Experiment;
  const rules = ruleIssues(experiment);
  if (rules.length) return { ok: false, issues: rules };
  return { ok: true, experiment, issues: [] };
}

/** The configs an experiment flies (the default airframe when it names none). */
export function experimentConfigs(e: Experiment): SweepConfig[] {
  return e.configs?.length ? e.configs : [DEFAULT_CONFIG];
}

/** The split tag a sweep's flights carry: the split's name, or `block-<base>` for a seed block of its own. */
export function seedsTag(s: SweepSeeds): string {
  return s.split ?? `block-${s.base}`;
}

/** What names one flight of a sweep: pilot, config, task, seed and plan. The journal and the report key on it. */
export function flightKey(r: { pilot: string; config?: unknown; task: string; seed: number; plan?: unknown }): string {
  return [r.pilot, String(r.config ?? ''), r.task, String(r.seed), String(r.plan ?? '')].join('|');
}

/** A sweep's flight record: a standard flight record (docs/FORMATS.md) with the config it flew. */
export type SweepFlight = FlightRecord & { config: string };

/** The number one flight scores on its track: what the camera saw on the scoreboard, flown coverage on v3. */
export function flightScore(track: SweepTrack, r: Record<string, unknown>): number {
  const get = (path: string): number => {
    const v = path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), r);
    return typeof v === 'number' ? v : 0;
  };
  if (track === 'v3') return get('coverage');
  if (track === 'overwatch') return get('watch.score');
  if (track === 'integrity') return get('integrity.score');
  return get('camera.footprint');
}

/** What the track's score is called. */
export function scoreLabel(track: SweepTrack): string {
  if (track === 'v3') return 'flown coverage';
  if (track === 'overwatch') return 'overwatch score';
  if (track === 'integrity') return 'integrity score';
  return 'camera score';
}

/** What a sweep writes into its output folder (docs/SWEEPS.md). */
export const SWEEP_OUTPUTS = ['report.html', 'summary.json', 'flights.csv', 'flights.jsonl', 'sweep.json'] as const;
