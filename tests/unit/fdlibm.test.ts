// The portable math port (src/shared/fdlibm.ts): the same bits as V8's Math on x64, and on every processor.
import { describe, expect, it } from 'vitest';
import * as fdlibm from '../../src/shared/fdlibm';
import { RNG } from '../../src/shared/rng';
import { mathHashes, mathValues } from '../../scripts/determinism/math';
import fingerprints from '../fixtures/platform-fingerprints.json';

const same = (a: number, b: number) => Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b));

/** Inputs that reach every branch: specials, tiny, huge (the long argument reduction), random bit patterns. */
function inputs(n: number): number[] {
  const rng = new RNG(5, 'fdlibm-test');
  const words = new Uint32Array(2);
  const bits = new Float64Array(words.buffer);
  const xs = [0, -0, 1, -1, 0.5, -0.5, 2, Infinity, -Infinity, NaN, Math.PI, -Math.PI, Math.PI / 2, Math.PI / 4, 1e-300, 5e-324, -5e-324, 709.78, -745.1, 1e22, 2 ** 60, 2 ** -60];
  while (xs.length < n) {
    const r = rng.next();
    if (r < 0.4) xs.push(rng.range(-10, 10));
    else if (r < 0.55) xs.push(rng.range(-1e-6, 1e-6));
    else if (r < 0.7) xs.push(rng.range(-1e6, 1e6));
    else if (r < 0.8) xs.push(rng.range(-1e300, 1e300));
    else {
      words[0] = (rng.next() * 2 ** 32) >>> 0;
      words[1] = (rng.next() * 2 ** 32) >>> 0;
      xs.push(bits[0]!);
    }
  }
  return xs;
}

/** One unit in the last place of x (an upper bound), 0 for 0 and non-finite x. */
const ulp = (x: number) => (x === 0 || !Number.isFinite(x) ? 0 : Math.abs(x) * 2 ** -52);

const UNARY = ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'tanh', 'exp', 'expm1', 'log', 'log1p', 'log10', 'atanh'] as const;

describe('portable math (fdlibm port)', () => {
  it('gives the committed bits, which CI checks on every platform', () => {
    expect(mathHashes(mathValues('fdlibm'))).toEqual(fingerprints.fdlibm);
  });

  it('is within one unit in the last place of Math, on any processor', () => {
    for (const x of inputs(5000)) {
      for (const f of UNARY) {
        const a = x % (f === 'asin' || f === 'acos' || f === 'atanh' ? 1 : Infinity);
        const got = fdlibm[f](a);
        const want = Math[f](a);
        if (!same(got, want) && !(Math.abs(got - want) <= ulp(want))) expect({ f, x: a, got }).toEqual({ f, x: a, got: want });
      }
    }
  });

  // V8 compiles the same fdlibm source for Math; on x64 nothing fuses its arithmetic, so the port must match bit for
  // bit. (On ARM, Linux and macOS builds fuse multiplies and adds, and Math is what differs.) Since V8 14 (Node 26)
  // Math.pow is no longer fdlibm's: it rounds some results differently (pow(0.5, -0.5) is now Math.SQRT2, one ulp
  // above fdlibm's), so there pow is held to within one ulp instead of bit for bit. The simulator calls fdlibm.pow, so flights do not move
  // (the same-flight check runs under Node 26 too).
  const v8Major = Number(process.versions.v8.split('.')[0]);
  const v8PowIsFdlibm = v8Major < 14;
  it.runIf(process.arch === 'x64')('matches V8 Math bit for bit on x64', () => {
    const xs = inputs(60000);
    for (const f of UNARY) {
      for (const x0 of xs) {
        const x = f === 'asin' || f === 'acos' || f === 'atanh' ? x0 % 1 : x0;
        if (!same(fdlibm[f](x), Math[f](x))) expect({ f, x, got: fdlibm[f](x) }).toEqual({ f, x, got: Math[f](x) });
      }
    }
    for (let i = 0; i + 1 < xs.length; i++) {
      const [x, y] = [xs[i]!, xs[i + 1]!];
      if (!same(fdlibm.atan2(x, y), Math.atan2(x, y))) expect({ x, y, got: fdlibm.atan2(x, y) }).toEqual({ x, y, got: Math.atan2(x, y) });
      for (const [b, e] of [[x, y], [Math.abs(x) % 100, y % 20], [-Math.floor(Math.abs(x) % 50), Math.floor(y % 30)]] as const) {
        const [got, want] = [fdlibm.pow(b, e), Math.pow(b, e)];
        if (!v8PowIsFdlibm && Math.abs(got - want) <= ulp(want)) continue;
        if (!same(got, want)) expect({ b, e, got: fdlibm.pow(b, e) }).toEqual({ b, e, got: Math.pow(b, e) });
      }
    }
  });
});
