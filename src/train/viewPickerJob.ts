/**
 * Worker job for the learned explorer (scripts/train-view-picker.ts, docs/LEARNED_EXPLORER.md): fly
 * FrontierBench Hard tasks with the view-first planner (bench/baselines.ts viewPilot) whose goal choice
 * is made by a learned picker, and record each decision with the task's own running score: the camera
 * footprint on camera tasks, the time the lost person has been in view on overwatch tasks.
 * Registered through NodeRolloutPool `jobModules: ['src/train/viewPickerJob.ts']`.
 */
import { viewPilot } from '../bench/baselines';
import { trackTasks, type HardTrack } from '../bench/hard';
import { runBenchEpisode, type BenchEpisode } from '../bench/run';
import { RNG } from '../shared/rng';
import { ExplorerEnv } from '../sim/env';
import { MlpPicker, type MlpWeights } from '../sim/picker';
import type { JobFn } from './rolloutCore';

export interface ViewEpisode {
  track: HardTrack;
  /** Task id within the track. */
  task: string;
  seed: number;
}

/** `rule`: the view-first planner's own goal rule (planner-view); `mlp`: the learned picker. */
export type ViewSpec = { kind: 'rule' } | { kind: 'mlp'; weights: MlpWeights; temperature?: number; record?: boolean };

export interface ViewEpisodeResult extends ViewEpisode {
  /** The task's own per-flight score (camera footprint, zero for a return flight that did not come home; or the overwatch score). */
  score: number;
  /** The running signal at the end of the flight (what the rewards add up to before `penalty`). */
  progress: number;
  /** Score lost at the end beyond what the running signal says: a return flight that did not come home loses all it saw. */
  penalty: number;
  crashed: boolean;
  returned?: boolean;
  steps: number;
  /** With spec.record: per decision, the step, the running signal, the candidates and the choice (sim/picker.ts PickRecorder). */
  trace?: { steps: Int32Array; coverage: Float32Array; n: Int32Array; feats: Float32Array; chosen: Int32Array; logp: Float32Array };
}

export function episodeScore(task: { person?: boolean }, e: BenchEpisode): number {
  return task.person ? e.watch!.score : (e.camera?.footprint ?? e.coverage);
}

let env: ExplorerEnv | null = null;

export function flyViewEpisode(e: ViewEpisode, spec: ViewSpec, rng: RNG): ViewEpisodeResult {
  env ??= new ExplorerEnv();
  const task = trackTasks(e.track).find((t) => t.id === e.task);
  if (!task) throw new Error(`no task ${e.task} on track ${e.track}`);
  let picker: MlpPicker | null = null;
  if (spec.kind === 'mlp') {
    const rand = () => rng.next();
    picker = new MlpPicker(spec.weights, spec.temperature ?? 0, rand);
  }
  const recorder = picker && spec.kind === 'mlp' && spec.record ? picker.recorder() : null;
  // viewPilot calls the factory once at construction and once per reset; both get the same picker.
  const pilot = viewPilot('learned explorer (training)', picker ? () => picker! : null);
  const ep = runBenchEpisode(env, task, { seed: e.seed }, pilot, recorder ? (step, rec) => recorder.now(step, rec.progress()) : undefined);
  const score = episodeScore(task, ep);
  const progress = task.person ? ep.watch!.score : (ep.camera?.seen ?? ep.camera?.footprint ?? ep.coverage);
  return {
    ...e,
    score,
    progress,
    penalty: Math.max(0, progress - score),
    crashed: ep.crashed,
    ...(ep.returned === undefined ? {} : { returned: ep.returned }),
    steps: ep.steps,
    ...(recorder ? { trace: recorder.take() } : {}),
  };
}

export interface ViewEpisodesPayload {
  items: { spec: ViewSpec; episode: ViewEpisode }[];
  seed?: number;
}

const viewEpisodes: JobFn = (_ctx, raw) => {
  const p = raw as ViewEpisodesPayload;
  const rng = new RNG(p.seed ?? 1, 'view-picker');
  return p.items.map(({ spec, episode }) => flyViewEpisode(episode, spec, rng));
};

export const jobs: Record<string, JobFn> = { viewEpisodes };
