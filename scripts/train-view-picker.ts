// The learned explorer (docs/LEARNED_EXPLORER.md): the view-first planner flies, a small learned network picks
// its next goal among the candidate viewpoints, trained with decision-level PPO on the score FrontierBench Hard
// actually counts (the forward camera footprint; zero for a return flight that does not come home; time the lost
// person is in view on overwatch).
//
//   npm run train:view -- --mode eval --picker rule --set practice
//   npm run train:view -- --mode ppo --iters 200 --out-dir /tmp/view-picker
//   npm run train:view -- --mode eval --picker /tmp/view-picker/best.json --set practice
//
// Seeds (roadmap/next-wave-tracks.md): training flights draw buildings 186001-186999 for any task; every
// checkpoint choice uses the practice block 187001+ (task i: 187001 + 50 i, 20 flights). The report-only block
// 188001+ and the scoreboard's test splits are flown with npm run bench:hard after the picker is frozen.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { trackTasks, type HardTrack } from '../src/bench/hard';
import { RNG } from '../src/shared/rng';
import { initMlp, ruleWeights, type MlpWeights } from '../src/sim/picker';
import { NodeRolloutPool } from '../src/train/nodePool';
import { buildDecisions, initCritic, PickerLearner, PPO_PICKER_DEFAULTS, type PpoPickerConfig } from '../src/train/pickerPpo';
import type { ViewEpisode, ViewEpisodeResult, ViewSpec } from '../src/train/viewPickerJob';

const args = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const num = (name: string, d: number) => Number(arg(name) ?? d);

/**
 * Tracks the learner trains and is selected on: by default the true-pose ones; --tracks adds the own-pose ones
 * (drift, sensor). Task i of the list keeps its practice seeds whatever comes after it, so the default list is a
 * prefix of the full one. At most 20 tasks fit the practice block 187001-188000.
 */
export const TRAIN_TRACKS = (arg('tracks') ?? 'hard,return,overwatch').split(',') as HardTrack[];
const ORDER: HardTrack[] = ['hard', 'return', 'overwatch', 'drift', 'sensor'];
if (TRAIN_TRACKS.some((t, i) => t !== ORDER[i])) throw new Error(`--tracks must be a prefix of ${ORDER.join(',')}`);
export const TRAIN_TASKS: { track: HardTrack; task: string }[] = TRAIN_TRACKS.flatMap((track) => trackTasks(track).map((t) => ({ track, task: t.id })));
export const TRAIN_SEEDS = [186001, 186999] as const;
export const PRACTICE_BASE = 187001;

/**
 * The practice block: task i flies PRACTICE_BASE + 50 i + j, offset <= j < offset + count (j < 50). Training runs
 * pick checkpoints on j < 20; choosing among finished runs uses j = 20-49 (--practice-offset 20 --practice-count 30),
 * so that choice is not the maximum of noisy scores it was already picked on.
 */
export function practiceSet(count = num('practice-count', 20), offset = num('practice-offset', 0)): ViewEpisode[] {
  if (offset + count > 50) throw new Error('the practice block holds 50 flights per task');
  return TRAIN_TASKS.flatMap(({ track, task }, i) => Array.from({ length: count }, (_, j) => ({ track, task, seed: PRACTICE_BASE + 50 * i + offset + j })));
}

export function trainBatch(rng: RNG, perTask: number): ViewEpisode[] {
  return TRAIN_TASKS.flatMap(({ track, task }) =>
    Array.from({ length: perTask }, () => ({ track, task, seed: TRAIN_SEEDS[0] + Math.floor(rng.next() * (TRAIN_SEEDS[1] - TRAIN_SEEDS[0] + 1)) })),
  );
}

export interface Summary {
  n: number;
  /** Mean over the tracks of each track's score (mean over its tasks of the per-task mean), as the scoreboard scores a row. */
  score: number;
  tracks: Record<string, number>;
  crashes: number;
  /** score − 0.1 × crash rate: what checkpoint choices maximize. */
  pick: number;
}

export function summarize(rs: ViewEpisodeResult[]): Summary {
  const byTask = new Map<string, number[]>();
  for (const r of rs) {
    const k = `${r.track}/${r.task}`;
    if (!byTask.has(k)) byTask.set(k, []);
    byTask.get(k)!.push(r.score);
  }
  const tracks: Record<string, number> = {};
  for (const track of new Set(rs.map((r) => r.track))) {
    const ms = [...byTask].filter(([k]) => k.startsWith(`${track}/`)).map(([, v]) => v.reduce((a, b) => a + b, 0) / v.length);
    tracks[track] = ms.reduce((a, b) => a + b, 0) / ms.length;
  }
  const tv = Object.values(tracks);
  const score = tv.reduce((a, b) => a + b, 0) / tv.length;
  const crashes = rs.filter((r) => r.crashed).length;
  return { n: rs.length, score, tracks, crashes, pick: score - (0.1 * crashes) / rs.length };
}

const fmt = (s: Summary) =>
  `${(s.score * 100).toFixed(1)}% (${Object.entries(s.tracks)
    .map(([k, v]) => `${k} ${(v * 100).toFixed(1)}`)
    .join(', ')}) crashes ${s.crashes}/${s.n}`;

/** Fly every (spec, episode) pair over the workers, longest tasks spread first; results in input order. */
export async function fly(pool: NodeRolloutPool, workers: number, items: { spec: ViewSpec; episode: ViewEpisode }[], seed = 1): Promise<ViewEpisodeResult[]> {
  const per: number[][] = Array.from({ length: workers }, () => []);
  items.forEach((_, i) => per[i % workers]!.push(i));
  const parts = await Promise.all(per.map((list, w) => (list.length ? pool.runJob<ViewEpisodeResult[]>('viewEpisodes', { items: list.map((i) => items[i]!), seed: seed * 1000 + w }, w) : Promise.resolve([]))));
  const out = new Array<ViewEpisodeResult>(items.length);
  per.forEach((list, w) => list.forEach((i, k) => (out[i] = parts[w]![k]!)));
  return out;
}

async function ppo(pool: NodeRolloutPool, workers: number, outDir: string): Promise<void> {
  const seed = num('seed', 1);
  const rng = new RNG(seed, 'view-picker-ppo');
  const rand = () => rng.next();
  // Iteration 0 flies exactly like planner-view: the linear skip is the rule, the hidden layer's output starts at zero.
  let actor: MlpWeights = initMlp(num('hidden', 32), rand, Array.from(ruleWeights(), (v) => v * num('logit-scale', 1)));
  const init = arg('init');
  if (init) actor = (JSON.parse(readFileSync(init, 'utf8')) as { spec: { weights: MlpWeights } }).spec.weights;
  const critic = initCritic(num('critic-hidden', 32), rand);
  const cfg: PpoPickerConfig = {
    ...PPO_PICKER_DEFAULTS,
    lr: num('lr', PPO_PICKER_DEFAULTS.lr),
    entropy: num('entropy', PPO_PICKER_DEFAULTS.entropy),
    crashCost: num('crash-cost', PPO_PICKER_DEFAULTS.crashCost),
    epochs: num('epochs', PPO_PICKER_DEFAULTS.epochs),
    gamma: num('gamma', PPO_PICKER_DEFAULTS.gamma),
  };
  const learner = new PickerLearner(actor, critic, cfg, rand);
  const iters = num('iters', 200);
  const perTask = num('per-task', 4);
  const evalEvery = num('eval-every', 10);
  const warm = num('critic-warmup', 3);
  const temperature = num('temperature', 1);
  const practice = practiceSet();
  const log = join(outDir, 'log.jsonl');
  writeFileSync(log, '');
  let best = -Infinity;
  const evaluate = async (it: number) => {
    const spec: ViewSpec = { kind: 'mlp', weights: actor, temperature: 0 };
    const s = summarize(await fly(pool, workers, practice.map((episode) => ({ spec, episode }))));
    appendFileSync(log, JSON.stringify({ iter: it, practice: s }) + '\n');
    console.log(`iter ${it} practice ${fmt(s)}`);
    const out = JSON.stringify({ iter: it, practice: s, spec });
    if (s.pick > best) {
      best = s.pick;
      writeFileSync(join(outDir, 'best.json'), out);
    }
    writeFileSync(join(outDir, `iter-${it}.json`), out);
  };
  await evaluate(0);
  for (let it = 1; it <= iters; it++) {
    const t0 = Date.now();
    const spec: ViewSpec = { kind: 'mlp', weights: actor, temperature, record: true };
    const rs = await fly(pool, workers, trainBatch(rng, perTask).map((episode) => ({ spec, episode })), it);
    const d = buildDecisions(
      rs.map((r) => ({ coverage: r.progress, crashed: r.crashed, steps: r.steps, penalty: r.penalty, trace: r.trace })),
      critic,
      cfg,
    );
    const st = it <= warm ? learner.updateCriticOnly(d) : learner.update(d);
    const s = summarize(rs);
    console.log(`iter ${it} train ${fmt(s)} decisions ${d.m} kl ${st.kl.toFixed(4)} clip ${st.clipFrac.toFixed(3)} ent ${st.entropy.toFixed(3)} vloss ${st.vLoss.toFixed(2)} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    appendFileSync(log, JSON.stringify({ iter: it, train: s, decisions: d.m, ...st }) + '\n');
    if (it % evalEvery === 0 || it === iters) await evaluate(it);
  }
}

async function main(): Promise<void> {
  const mode = arg('mode') ?? 'eval';
  const workers = num('workers', Math.max(1, availableParallelism()));
  const pool = new NodeRolloutPool({ workers, envsPerWorker: 1, seed: 5, worldPool: { stages: [0], perStage: 1 }, jobModules: ['src/train/viewPickerJob.ts'], autoDagger: false });
  await pool.init();
  const outDir = arg('out-dir') ?? '/tmp/frontier-fly-view-picker';
  mkdirSync(outDir, { recursive: true });
  try {
    if (mode === 'eval') {
      const p = arg('picker') ?? 'rule';
      const spec: ViewSpec = p === 'rule' ? { kind: 'rule' } : (JSON.parse(readFileSync(p, 'utf8')) as { spec: ViewSpec }).spec;
      if (spec.kind === 'mlp') spec.temperature = 0;
      const set = arg('set') ?? 'practice';
      if (set !== 'practice') throw new Error('eval flies the practice block only; held-out blocks are flown with npm run bench:hard');
      const t0 = Date.now();
      const rs = await fly(pool, workers, practiceSet().map((episode) => ({ spec, episode })));
      const s = summarize(rs);
      console.log(`${p} [${set}] ${fmt(s)} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
      if (arg('out')) writeFileSync(arg('out')!, JSON.stringify({ picker: p, set, summary: s, episodes: rs.map((r) => ({ ...r, trace: undefined })) }, null, 1));
    } else if (mode === 'ppo') {
      await ppo(pool, workers, outDir);
    } else throw new Error(`unknown mode ${mode}`);
  } finally {
    await pool.close();
  }
}

await main();
