import { describe, expect, it } from 'vitest';
import { INTEGRITY, IntegrityMeter, MONITORS } from '../../src/bench/integrity';
import { conformalOffset, ERR_EPS, flightLoss, IntegrityNet, learnedMonitor, levelFromLog, OFFSET_GRID, type IntegrityModelFile } from '../../src/bench/integrityModel';
import { defaultEstimatorOptions, PoseEstimator } from '../../src/loc/estimator';
import { IntegrityFeatures, INTEGRITY_FEATURE_COUNT, INTEGRITY_FEATURES } from '../../src/loc/integrity';
import type { LocFrame } from '../../src/loc/types';

const STEPS = INTEGRITY.ttaS * 20;

describe('integrity meter', () => {
  it('counts a confident bad pose as misleading only after the time to alert', () => {
    const m = new IntegrityMeter();
    for (let i = 0; i < STEPS + 10; i++) m.step(3, 0);
    const s = m.stats();
    expect(s.availability).toBe(1);
    expect(s.hmiRate).toBeCloseTo(10 / (STEPS + 10));
    expect(s.score).toBeCloseTo(1 - INTEGRITY.hmiWeight * s.hmiRate);
    expect(s.caught).toBe(0);
  });

  it('charges an honest "not sure" only its availability, and the unflown budget as unavailable', () => {
    const m = new IntegrityMeter();
    for (let i = 0; i < 100; i++) m.step(i < 50 ? 0.1 : 3, i < 50 ? 0.5 : Infinity);
    const s = m.stats(200);
    expect(s.availability).toBeCloseTo(50 / 200);
    expect(s.hmiRate).toBe(0);
    expect(s.caught).toBe(1);
    expect(s.badShare).toBeCloseTo(0.5);
  });

  it('reads NaN as a claim of 0', () => {
    const m = new IntegrityMeter();
    m.step(0.1, NaN);
    expect(m.stats().availability).toBe(1);
  });

  it('builds the 1σ monitors from the estimator health', () => {
    const h = { ok: true, sigmaM: 0.4, sigmaMapM: 0.3, sigmaYawRad: 0.01, state: 'tracking' as const };
    expect(MONITORS.sigma!.make(2)(h)).toBeCloseTo(0.8);
    expect(MONITORS['sigma-health']!.make(1)({ ...h, state: 'degraded' })).toBe(Infinity);
    expect(MONITORS.always!.make(0)(undefined)).toBe(0);
  });
});

describe('conformal risk control', () => {
  it('turns a log quantile into a level and back', () => {
    expect(levelFromLog(Math.log(1 + ERR_EPS))).toBeCloseTo(1);
    expect(levelFromLog(-10)).toBe(0);
  });

  it('scores a flight loss that never grows with the offset', () => {
    const err = [0.1, 2, 3, 0.2, 5];
    const q = err.map(() => Math.log(0.5));
    let prev = Infinity;
    for (const c of [-1, 0, 0.5, 1, 1.5, 2, 3]) {
      const h = flightLoss(q, err, 10, c, 'hazard');
      const m = flightLoss(q, err, 10, c, 'cover');
      expect(h).toBeLessThanOrEqual(prev);
      expect(h).toBeLessThanOrEqual(m + 1e-12);
      prev = h;
    }
    // At offset 0 the level is 0.45 m: three steps are over the alert limit and confident; the budget is 10.
    expect(flightLoss(q, err, 10, 0, 'hazard')).toBeCloseTo(0.3);
  });

  it('picks the smallest offset whose adjusted risk is within alpha', () => {
    // 99 flights: each is lost (error 3 m) on one step in ten, and its level is exp(q + c) - eps with q = log(1).
    const flights = Array.from({ length: 99 }, (_, k) => Array.from({ length: 10 }, (_, i) => (i === k % 10 ? 3 : 0.1)));
    const q = flights.map((f) => f.map(() => 0));
    const losses = (c: number) => flights.map((f, i) => flightLoss(q[i]!, f, 10, c, 'hazard'));
    const r = conformalOffset(losses, OFFSET_GRID, 0.05);
    expect(Number.isFinite(r.offset)).toBe(true);
    const at = losses(r.offset);
    expect((at.reduce((a, b) => a + b, 0) + 1) / (at.length + 1)).toBeLessThanOrEqual(0.05);
    // One grid step lower fails: the pick is the smallest that passes. Level exp(c) - eps must cross 1.5 m.
    const below = losses(r.offset - 0.01);
    expect((below.reduce((a, b) => a + b, 0) + 1) / (below.length + 1)).toBeGreaterThan(0.05);
    expect(levelFromLog(r.offset)).toBeGreaterThan(INTEGRITY.alertLimit);
  });

  it('gives up (infinite offset) when alpha is below what n flights can certify', () => {
    const r = conformalOffset(() => [0, 0, 0], OFFSET_GRID, 0.1);
    expect(r.offset).toBe(Infinity);
  });
});

function tinyModel(): IntegrityModelFile {
  const F = INTEGRITY_FEATURE_COUNT;
  return {
    format: 'integrity-mlp/1',
    features: [...INTEGRITY_FEATURES],
    mean: Array(F).fill(0),
    std: Array(F).fill(1),
    layers: [
      { w: Array.from({ length: 2 * F }, (_, i) => (i === 0 ? 1 : 0)), b: [0, 0], out: 2, in: F },
      { w: [2, 0], b: [0.5], out: 1, in: 2 },
    ],
    tau: 0.9,
    calibration: { offset: 0.25, alpha: 0.01, loss: 'hazard', flights: 0, seeds: '', risk: 0 },
    trained: { seeds: '', samples: 0, epochs: 0, hidden: [2] },
  };
}

describe('learned monitor', () => {
  it('runs the network forward: tanh hidden layers, linear output', () => {
    const x = new Float32Array(INTEGRITY_FEATURE_COUNT);
    x[0] = 0.3;
    const net = new IntegrityNet(tinyModel());
    expect(net.predict(x)).toBeCloseTo(0.5 + 2 * Math.tanh(0.3), 6);
  });

  it('adds the conformal offset and claims nothing without features', () => {
    const mon = learnedMonitor(tinyModel());
    const x = new Float32Array(INTEGRITY_FEATURE_COUNT);
    const h = { ok: true, sigmaM: 0.1, sigmaMapM: 0.1, sigmaYawRad: 0.01, state: 'tracking' as const };
    expect(mon({ ...h, features: x })).toBeCloseTo(Math.exp(0.5 + 0.25) - ERR_EPS, 6);
    expect(mon(h)).toBe(0);
  });

  it('refuses a model whose feature list does not match', () => {
    const m = tinyModel();
    m.features = [...m.features].reverse();
    expect(() => new IntegrityNet(m)).toThrow(/feature list/);
  });
});

describe('integrity features', () => {
  const frame = (flow: boolean): LocFrame => ({
    imu: { dt: 0.05, gyro: [0, 0, 0], accel: [0, 0, 0] },
    flow: flow ? { vel: [0, 0], quality: 0.9 } : null,
    scan: null,
    alt: { down: 1, baro: 1 },
  });

  it('tracks how long the flow sensor has been silent, from the frames alone', () => {
    const est = new PoseEstimator(defaultEstimatorOptions({ x0: -2, y0: -2, x1: 20, y1: 20 }, 1, 3));
    est.reset([5, 5, 1], 0);
    const feat = new IntegrityFeatures();
    const idx = INTEGRITY_FEATURES.indexOf('logSinceFlowS');
    let x = feat.update(est, frame(true), 0.05);
    expect(x[idx]).toBe(0);
    for (let i = 0; i < 40; i++) x = feat.update(est, frame(false), 0.05);
    expect(x[idx]).toBeCloseTo(Math.log1p(2), 5);
    expect(x.length).toBe(INTEGRITY_FEATURE_COUNT);
    expect([...x].every(Number.isFinite)).toBe(true);
  });
});
