import { beforeAll, describe, expect, it } from 'vitest';
import { DriftFrames, type SensorFaults } from '../../src/bench/drift';
import { DRIFT_TASKS, SENSOR_TASKS, trackRuns } from '../../src/bench/hard';
import { benchEpisodeSetup } from '../../src/bench/run';
import * as C from '../../src/shared/constants';
import { createEnv, type ExplorerEnv } from '../../src/sim/env';
import { initPhysics } from '../../src/sim/world';

// The drift track's sensor frame (src/bench/drift.ts) on its own, without a pilot: hover in a dev building
// and check what the frame hands a pilot, how sensor faults show up in it, and what it reports afterwards.

beforeAll(async () => {
  await initPhysics();
});

const task = DRIFT_TASKS.find((t) => t.id === 'drift-quad')!;
const run = trackRuns('drift', 'dev', DRIFT_TASKS.indexOf(task))[0]!;

async function hoverEnv(): Promise<{ env: ExplorerEnv; obs: Float32Array }> {
  const env = await createEnv();
  const { spec, envSeed, cfg } = benchEpisodeSetup(task, run);
  const obs = env.reset(spec, envSeed, cfg);
  return { env, obs };
}

/** Flies `steps` hover steps and returns the last frame's lidar and the frames' count of dead rays. */
function hover(env: ExplorerEnv, obs0: Float32Array, frames: DriftFrames, steps: number) {
  const hold = new Float32Array(C.ACT_DIM);
  let obs = obs0;
  let frame = frames.frame(obs, true);
  const deadPerStep: number[] = [];
  for (let i = 0; i < steps; i++) {
    obs = env.step(hold).obs;
    frame = frames.frame(obs);
    let dead = 0;
    for (let r = 0; r < C.LIDAR_H; r++) if (frame.lidar[r] === C.LIDAR_MAX && obs[C.OBS.lidar + r]! * C.LIDAR_MAX < C.LIDAR_MAX - 1e-6) dead += 1;
    deadPerStep.push(dead);
  }
  return { frame, obs, deadPerStep };
}

describe('drift frame', () => {
  it('hands the pilot the estimate, close to but not on the true pose, with its own maps', async () => {
    const { env, obs } = await hoverEnv();
    const frames = new DriftFrames(env, run.seed, false);
    const { frame } = hover(env, obs, frames, 60);
    const s = env.snapshot();
    const err = Math.hypot(frame.pos[0] - s.pos[0], frame.pos[1] - s.pos[1]);
    expect(err).toBeGreaterThan(0);
    expect(err).toBeLessThan(0.6);
    expect(frames.error()).toBeCloseTo(err, 9);
    expect(frame.seen).not.toBe(env.seenGrid);
    expect(frame.visited).not.toBe(env.visitedGrid);
    expect(frame.seen.some((v) => v > 0)).toBe(true);
    expect(frame.visited.some((v) => v > 0)).toBe(true);
    expect(frame.health?.features?.length).toBeGreaterThan(0);
    const st = frames.stats();
    expect(st.mean).toBeGreaterThan(0);
    expect(st.max).toBeGreaterThanOrEqual(st.mean);
    expect(st.final).toBeCloseTo(err, 9);
    expect(st.lostTicks).toBe(0);
    expect(st.loop).toBeUndefined();
    env.dispose();
  });

  it('is the same flight for the same seed, and a different take-off error for another', async () => {
    const a = await hoverEnv();
    const fa = new DriftFrames(a.env, run.seed, false);
    const ra = hover(a.env, a.obs, fa, 20).frame.pos;
    a.env.dispose();
    const b = await hoverEnv();
    const fb = new DriftFrames(b.env, run.seed, false);
    const rb = hover(b.env, b.obs, fb, 20).frame.pos;
    b.env.dispose();
    expect(rb).toEqual(ra);
    const c = await hoverEnv();
    const fc = new DriftFrames(c.env, run.seed + 1, false);
    const first = fc.frame(c.obs, true).pos;
    expect(first).not.toEqual(fb.frame(b.obs, true).pos);
    c.env.dispose();
  });

  it('a sparse lidar keeps one ray in k, and only those', async () => {
    const { env, obs } = await hoverEnv();
    const frames = new DriftFrames(env, run.seed, false, { lidarKeep: 4 });
    const { frame } = hover(env, obs, frames, 5);
    for (let r = 0; r < C.LIDAR_H; r++) if (r % 4 !== 0) expect(frame.lidar[r]).toBe(C.LIDAR_MAX);
    const kept = Array.from({ length: C.LIDAR_H / 4 }, (_, j) => frame.lidar[j * 4]!);
    expect(kept.some((v) => v < C.LIDAR_MAX)).toBe(true);
    env.dispose();
  });

  it('a dead sector blanks one contiguous arc of the stated width', async () => {
    const { env, obs } = await hoverEnv();
    const width = Math.PI / 2;
    const frames = new DriftFrames(env, run.seed, false, { lidarSector: width });
    const { frame, obs: last } = hover(env, obs, frames, 5);
    const dead = Array.from({ length: C.LIDAR_H }, (_, r) => frame.lidar[r] === C.LIDAR_MAX && last[C.OBS.lidar + r]! * C.LIDAR_MAX < C.LIDAR_MAX - 1e-6);
    // Every ray the fault blanked lies on one arc a quarter of the ring wide (plus one ray for the edges).
    // Rays already at full range inside the arc cannot show, so check the span, not the count.
    const span = Math.ceil((width / (2 * Math.PI)) * C.LIDAR_H) + 1;
    expect(dead.some(Boolean)).toBe(true);
    const fits = Array.from({ length: C.LIDAR_H }, (_, s0) => dead.every((d, r) => !d || (r - s0 + C.LIDAR_H) % C.LIDAR_H < span));
    expect(fits.some(Boolean)).toBe(true);
    env.dispose();
  });

  it('faults with a start time leave the sensors whole until then', async () => {
    const { env, obs } = await hoverEnv();
    // Fail between 1 and 1.5 s: the first 20 steps (1 s) are always clean.
    const faults: SensorFaults = { lidarKeep: 2, flowDead: true, failAt: [1, 1.5] };
    const frames = new DriftFrames(env, run.seed, false, faults);
    const { deadPerStep } = hover(env, obs, frames, 40);
    expect(deadPerStep.slice(0, 19).every((d) => d === 0)).toBe(true);
    expect(deadPerStep.slice(-5).every((d) => d > 0)).toBe(true);
    env.dispose();
  });

  it('the degraded-sensor tasks carry the faults the frame understands', () => {
    for (const t of SENSOR_TASKS) {
      expect(t.drift).toBe(true);
      expect(t.faults).toBeDefined();
      const f = t.faults!;
      expect(!!(f.lidarSector || f.lidarKeep || f.flowDead)).toBe(true);
      if (f.failAt) expect(f.failAt[0]).toBeLessThan(f.failAt[1]);
    }
  });

  it('loop shadow flies on the estimator and reports the graph beside it', async () => {
    const { env, obs } = await hoverEnv();
    const frames = new DriftFrames(env, run.seed, false, null, { loop: {}, loopShadow: true });
    hover(env, obs, frames, 40);
    const st = frames.stats();
    expect(st.loop).toBeDefined();
    expect(st.loop!.keyframes).toBeGreaterThan(0);
    expect(st.other).toBeDefined();
    expect(st.other!.mean).toBeGreaterThanOrEqual(0);
    env.dispose();
  });
});
