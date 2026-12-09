import { beforeAll, describe, expect, it } from 'vitest';
import { BASELINES, viewPilot } from '../../src/bench/baselines';
import { HARD_TASKS, RETURN_TASKS } from '../../src/bench/hard';
import { runBenchEpisode } from '../../src/bench/run';
import { RNG } from '../../src/shared/rng';
import { createEnv } from '../../src/sim/env';
import { initMlp, MlpPicker, mlpScore, padMlp, PICK_BASE_DIM, PICK_DIM, PICK_FEATURES } from '../../src/sim/picker';
import { initPhysics } from '../../src/sim/world';
import { flyViewEpisode } from '../../src/train/viewPickerJob';

beforeAll(async () => {
  await initPhysics();
});

describe('learned explorer (docs/LEARNED_EXPLORER.md)', () => {
  it('pads 18-feature picker weights without changing a score', () => {
    const r = new RNG(3, 'pad');
    const narrow = initMlp(8, () => r.next(), Array.from({ length: PICK_BASE_DIM }, () => r.next() - 0.5));
    narrow.lin = narrow.lin.slice(0, PICK_BASE_DIM);
    narrow.w1 = Array.from({ length: 8 * PICK_BASE_DIM }, () => r.next() - 0.5);
    narrow.w2 = Array.from({ length: 8 }, () => r.next() - 0.5);
    const wide = padMlp(narrow);
    expect(wide.lin).toHaveLength(PICK_DIM);
    const x = Float32Array.from({ length: PICK_DIM }, () => r.next());
    // The narrow net never sees the view features; the padded one gives them zero weight.
    let s = 0;
    const h = new Float64Array(8);
    for (let d = 0; d < PICK_BASE_DIM; d++) s += narrow.lin[d]! * x[d]!;
    for (let j = 0; j < 8; j++) {
      let a = narrow.b1[j]!;
      for (let d = 0; d < PICK_BASE_DIM; d++) a += narrow.w1[j * PICK_BASE_DIM + d]! * x[d]!;
      s += narrow.w2[j]! * Math.tanh(a);
    }
    expect(mlpScore(wide, x, 0, h)).toBe(s);
    expect(PICK_FEATURES.slice(PICK_BASE_DIM)).toEqual(['viewNear', 'camNear', 'phase', 'homeCand', 'homeNow', 'returnTask']);
  });

  it('starts as exactly the view-first planner: a picker with the rule as its linear part flies the same flight', async () => {
    const env = await createEnv();
    const task = HARD_TASKS.find((t) => t.id === 'sprint')!;
    const r = new RNG(1, 'init');
    const rule = runBenchEpisode(env, task, { seed: 187001 }, BASELINES['planner-view']!());
    const learned = runBenchEpisode(env, task, { seed: 187001 }, viewPilot('init', () => new MlpPicker(initMlp(16, () => r.next()), 0)));
    expect(learned.camera!.footprint).toBe(rule.camera!.footprint);
    expect(learned.steps).toBe(rule.steps);
    env.dispose();
  });

  it('records one decision per choice with the running camera score, and prices a return flight that is not home', () => {
    const r = new RNG(2, 'rec');
    const res = flyViewEpisode({ track: 'return', task: RETURN_TASKS[3]!.id, seed: 186001 }, { kind: 'mlp', weights: initMlp(8, () => r.next()), temperature: 1, record: true }, r);
    const t = res.trace!;
    expect(t.steps.length).toBeGreaterThan(5);
    for (let i = 1; i < t.steps.length; i++) expect(t.coverage[i]!).toBeGreaterThanOrEqual(t.coverage[i - 1]!);
    expect(res.penalty).toBeCloseTo(res.returned ? 0 : res.progress, 9);
    expect(res.score).toBeCloseTo(res.progress - res.penalty, 9);
  });

  it('flies the frozen picker as a bench pilot', async () => {
    const env = await createEnv();
    const e = runBenchEpisode(env, HARD_TASKS.find((t) => t.id === 'sprint')!, { seed: 187002 }, BASELINES['learned-view']!());
    expect(e.camera!.footprint).toBeGreaterThan(0.3);
    env.dispose();
  });
});
