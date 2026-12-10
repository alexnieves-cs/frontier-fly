/**
 * A learned integrity monitor with a stated guarantee (FrontierBench Hard's integrity track,
 * docs/INTEGRITY.md section 4).
 *
 * The network: a small MLP from the estimator's internals (loc/integrity.ts INTEGRITY_FEATURES) to a
 * high quantile of log(error + ERR_EPS), trained with the pinball loss on the train block. Its output
 * q(x) becomes a protection level PL = exp(q(x) + c) - ERR_EPS, where the offset c is set by
 * conformal risk control (Angelopoulos, Bates, Fisch, Lei & Schuster 2024) on a separate calibration
 * block of flights:
 *
 *   a flight's loss L_i(c) is the share of its step budget that is hazardous at offset c (true error
 *   over the alert limit while PL is within it). L_i is in [0, 1] and never grows with c. With n
 *   calibration flights, c = the smallest offset on the grid with (n R_n(c) + 1) / (n + 1) <= alpha,
 *   R_n the mean loss. If the calibration flights and a new flight are exchangeable (drawn the same
 *   way from the same task mix), the new flight's expected hazardous share is at most alpha, whatever
 *   the network learned. The network only decides how much availability that costs.
 *
 * The guarantee is marginal over the task mix and over flights, not per flight or per task, and it
 * holds for the pilot and estimator the calibration flights were flown with.
 */
import { INTEGRITY } from './integrity';
import { INTEGRITY_FEATURE_COUNT, INTEGRITY_FEATURES } from '../loc/integrity';
import type { PoseHealth } from '../loc/types';
import * as fdlibm from '../shared/fdlibm';

/** Added to the error before the log, m: keeps the target finite on a near-perfect pose. */
export const ERR_EPS = 0.05;

export interface IntegrityModelFile {
  format: 'integrity-mlp/1';
  features: readonly string[];
  /** Input standardization. */
  mean: number[];
  std: number[];
  /** Layer weights, row-major [out][in], and biases; tanh between layers, linear output (1 unit). */
  layers: Array<{ w: number[]; b: number[]; out: number; in: number }>;
  /** The quantile the network was trained to predict. */
  tau: number;
  /** Conformal offset added to the network's output, and what it was calibrated for. */
  calibration: { offset: number; alpha: number; loss: 'hazard' | 'cover'; flights: number; seeds: string; risk: number };
  /** Provenance: training block and settings. */
  trained: { seeds: string; samples: number; epochs: number; hidden: number[] };
}

/** The network's raw output for one feature vector: a predicted quantile of log(error + ERR_EPS). */
export class IntegrityNet {
  private readonly bufs: Float64Array[];

  constructor(readonly file: Pick<IntegrityModelFile, 'features' | 'mean' | 'std' | 'layers'>) {
    if (file.features.length !== INTEGRITY_FEATURE_COUNT || file.features.some((f, i) => f !== INTEGRITY_FEATURES[i])) {
      throw new Error('integrity model: feature list does not match loc/integrity.ts');
    }
    this.bufs = [new Float64Array(INTEGRITY_FEATURE_COUNT), ...file.layers.map((l) => new Float64Array(l.out))];
  }

  predict(x: ArrayLike<number>): number {
    const f = this.file;
    const z = this.bufs[0]!;
    for (let i = 0; i < z.length; i++) z[i] = (x[i]! - f.mean[i]!) / f.std[i]!;
    let a = z;
    for (let li = 0; li < f.layers.length; li++) {
      const l = f.layers[li]!;
      const o = this.bufs[li + 1]!;
      const last = li === f.layers.length - 1;
      for (let r = 0; r < l.out; r++) {
        let s = l.b[r]!;
        const row = r * l.in;
        for (let c = 0; c < l.in; c++) s += l.w[row + c]! * a[c]!;
        o[r] = last ? s : fdlibm.tanh(s);
      }
      a = o;
    }
    return a[0]!;
  }
}

/** Protection level from a (calibrated) log-error quantile. */
export function levelFromLog(q: number): number {
  return Math.max(0, fdlibm.exp(q) - ERR_EPS);
}

/** The learned monitor as an IntegrityMonitor: no features (not a drift frame) means no claim. */
export function learnedMonitor(file: IntegrityModelFile): (h: PoseHealth | undefined) => number {
  const net = new IntegrityNet(file);
  const c = file.calibration.offset;
  return (h) => (h?.features ? levelFromLog(net.predict(h.features) + c) : 0);
}

/**
 * One flight's loss at offset c, for conformal risk control. `q` is the network's output per step
 * (log scale), `err` the true error per step, `budget` the task's step budget (a crash leaves the rest
 * unflown, which is neither hazardous nor covered). 'hazard': share of the budget with error over the
 * alert limit while PL is within it. 'cover': share with error over PL.
 */
export function flightLoss(q: ArrayLike<number>, err: ArrayLike<number>, budget: number, c: number, loss: 'hazard' | 'cover'): number {
  const n = Math.max(1, budget, err.length);
  let bad = 0;
  for (let i = 0; i < err.length; i++) {
    const pl = levelFromLog(q[i]! + c);
    if (loss === 'cover' ? err[i]! > pl : err[i]! > INTEGRITY.alertLimit && pl <= INTEGRITY.alertLimit) bad += 1;
  }
  return bad / n;
}

/**
 * Conformal risk control over flights: the smallest offset on `grid` (ascending) whose adjusted
 * calibration risk (n R + B) / (n + 1) is at most alpha, B = 1 the loss bound. Each flight's loss must
 * not grow with the offset (true for both losses above). Returns Infinity when no offset qualifies.
 */
export function conformalOffset(losses: (c: number) => number[], grid: readonly number[], alpha: number): { offset: number; risk: number } {
  // The adjusted risk only falls as c rises: bisect the grid.
  let lo = 0;
  let hi = grid.length - 1;
  const ok = (i: number) => {
    const ls = losses(grid[i]!);
    const n = ls.length;
    const r = ls.reduce((a, b) => a + b, 0);
    return { pass: (r + 1) / (n + 1) <= alpha, risk: r / Math.max(1, n) };
  };
  const top = ok(hi);
  if (!top.pass) return { offset: Infinity, risk: top.risk };
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ok(mid).pass) hi = mid;
    else lo = mid + 1;
  }
  return { offset: grid[lo]!, risk: ok(lo).risk };
}

/** Offsets the calibration searches, log scale: PL multiplied by e^-3 .. e^6 in steps of 1%. */
export const OFFSET_GRID: readonly number[] = Array.from({ length: 901 }, (_, i) => Math.round(-300 + i) / 100);
