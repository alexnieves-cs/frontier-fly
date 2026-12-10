// Fixed samples of the math functions flights depend on, for scripts/determinism/check.ts and
// tests/unit/fdlibm.test.ts. Two implementations are sampled: the engine's Math (which differs between
// processors, see src/shared/fdlibm.ts) and the portable fdlibm port the simulator calls (which must not).
import { createHash } from 'node:crypto';
import * as fdlibm from '../../src/shared/fdlibm';
import { RNG } from '../../src/shared/rng';

export type MathImpl = 'Math' | 'fdlibm';

/** 20 000 inputs: edge values, then wide, near-zero and large ranges. */
export function mathInputs(): Float64Array {
  const rng = new RNG(20261210, 'math-fingerprint');
  const xs: number[] = [0, -0, 1, -1, 0.5, Math.PI, -Math.PI, Math.PI / 2, 1e-300, 1e300, 709.7, -745, Infinity, -Infinity, NaN];
  while (xs.length < 20000) {
    const r = rng.next();
    xs.push(r < 0.5 ? rng.range(-10, 10) : r < 0.8 ? rng.range(-1e-3, 1e-3) : rng.range(-1e4, 1e4));
  }
  return Float64Array.from(xs);
}

/** The functions fdlibm.ts ports. Math also gets the ones nothing in the simulator calls, as a wider diagnostic. */
const PORTED = ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'tanh', 'exp', 'expm1', 'log', 'log1p', 'log10', 'atanh'] as const;
const MATH_ONLY = ['sinh', 'cosh', 'log2', 'sqrt', 'cbrt', 'fround'] as const;

/** Each function over mathInputs (binary ones pair each input with another). */
export function mathValues(impl: MathImpl): Record<string, Float64Array> {
  const xs = mathInputs();
  const ys = xs.map((_, i) => xs[(i * 7919) % xs.length]!);
  const lib = (impl === 'Math' ? Math : fdlibm) as unknown as Record<string, (...a: number[]) => number>;
  const out: Record<string, Float64Array> = {};
  const names: readonly string[] = impl === 'Math' ? [...PORTED, ...MATH_ONLY] : PORTED;
  // The inverse functions see their whole domain: |x| <= 1 for asin, acos and atanh.
  const arg = (f: string, x: number) => (f === 'asin' || f === 'acos' || f === 'atanh' ? x % 1 : x);
  for (const f of names) out[f] = xs.map((x) => lib[f]!(arg(f, x)));
  out.atan2 = xs.map((x, i) => lib.atan2!(x, ys[i]!));
  out.pow = xs.map((x, i) => lib.pow!(Math.abs(x) % 50, ys[i]! % 8));
  if (impl === 'Math') {
    out.hypot = xs.map((x, i) => Math.hypot(x, ys[i]!));
    out.hypot3 = xs.map((x, i) => Math.hypot(x, ys[i]!, xs[(i * 31) % xs.length]!));
  }
  return out;
}

/**
 * A short hash per function. Every NaN hashes the same: x64 and ARM produce NaNs with different sign bits,
 * which no flight can observe (a NaN compares and propagates the same whatever its bits).
 */
export function mathHashes(values: Record<string, Float64Array>): Record<string, string> {
  const rows: Record<string, string> = {};
  for (const [f, vals] of Object.entries(values)) {
    const canon = new Float64Array(vals.length);
    for (let i = 0; i < vals.length; i++) canon[i] = Number.isNaN(vals[i]) ? 0x7ff8 : vals[i]!;
    rows[f] = createHash('sha256').update(Buffer.from(canon.buffer)).digest('hex').slice(0, 16);
  }
  return rows;
}
