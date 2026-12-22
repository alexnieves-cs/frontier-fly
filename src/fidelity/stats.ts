/** Small, plain statistics for the fidelity checks (scripts/fidelity). Offline analysis only: never on a flight path. */

export function mean(a: readonly number[]): number {
  let s = 0;
  for (const v of a) s += v;
  return a.length ? s / a.length : NaN;
}

export function std(a: readonly number[]): number {
  const m = mean(a);
  let s = 0;
  for (const v of a) s += (v - m) * (v - m);
  return a.length ? Math.sqrt(s / a.length) : NaN;
}

export function rms(a: readonly number[]): number {
  let s = 0;
  for (const v of a) s += v * v;
  return a.length ? Math.sqrt(s / a.length) : NaN;
}

/** Linear-interpolated quantile, q in 0..1. */
export function quantile(a: readonly number[], q: number): number {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const i = Math.min(Math.max(q, 0), 1) * (s.length - 1);
  const lo = Math.floor(i);
  const hi = Math.min(lo + 1, s.length - 1);
  return s[lo]! + (s[hi]! - s[lo]!) * (i - lo);
}

export function median(a: readonly number[]): number {
  return quantile(a, 0.5);
}

/** 1.4826 x the median absolute deviation: a standard deviation that a few wild samples cannot move. */
export function robustStd(a: readonly number[]): number {
  const m = median(a);
  return 1.4826 * median(a.map((v) => Math.abs(v - m)));
}

/** Index of the last element of sorted `t` that is <= x, or -1. */
export function lastAtOrBefore(t: ArrayLike<number>, x: number): number {
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid]! <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** Linear interpolation of v(t) at x, held at both ends. */
export function interp(t: ArrayLike<number>, v: ArrayLike<number>, x: number): number {
  const i = lastAtOrBefore(t, x);
  if (i < 0) return v[0]!;
  if (i >= t.length - 1) return v[t.length - 1]!;
  const f = (x - t[i]!) / (t[i + 1]! - t[i]!);
  return v[i]! + (v[i + 1]! - v[i]!) * f;
}

/** Angles made continuous (no 2 pi jumps). */
export function unwrap(a: readonly number[]): number[] {
  const out: number[] = [];
  let off = 0;
  for (let i = 0; i < a.length; i++) {
    if (i > 0) {
      const d = a[i]! - a[i - 1]!;
      if (d > Math.PI) off -= 2 * Math.PI;
      else if (d < -Math.PI) off += 2 * Math.PI;
    }
    out.push(a[i]! + off);
  }
  return out;
}

export function wrapPi(a: number): number {
  return a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
}

/** Slope of the least-squares line through the origin. */
export function slopeThroughZero(x: readonly number[], y: readonly number[]): number {
  let xy = 0;
  let xx = 0;
  for (let i = 0; i < x.length; i++) {
    xy += x[i]! * y[i]!;
    xx += x[i]! * x[i]!;
  }
  return xy / xx;
}

/** Percentile bootstrap interval of a statistic over independent units (flights), with a caller's uniform source. */
export function bootstrap<T>(units: readonly T[], stat: (u: T[]) => number, uniform: () => number, reps = 1000, level = 0.95): [number, number] {
  const out: number[] = [];
  for (let r = 0; r < reps; r++) {
    const pick: T[] = [];
    for (let i = 0; i < units.length; i++) pick.push(units[Math.min(units.length - 1, Math.floor(uniform() * units.length))]!);
    const v = stat(pick);
    if (Number.isFinite(v)) out.push(v);
  }
  return [quantile(out, (1 - level) / 2), quantile(out, (1 + level) / 2)];
}
