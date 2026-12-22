// The fuzzers' fixed budget. Every suite draws from one seed and runs a set number of cases, so a CI run is
// repeatable: the same seed finds the same inputs, and a failure prints the seed and path that replay it.
//
//   npm run test:fuzz                       the CI budget
//   FUZZ_RUNS=20000 npm run test:fuzz       a longer local hunt
//   FUZZ_SEED=123 npm run test:fuzz         a different stream
import * as fc from 'fast-check';

export const FUZZ_SEED = Number(process.env.FUZZ_SEED ?? 20261210);
export const FUZZ_RUNS = Number(process.env.FUZZ_RUNS ?? 400);

/** fast-check parameters for one property: the shared seed, `scale` times the base budget. */
export function budget(scale = 1): fc.Parameters<unknown> {
  return { seed: FUZZ_SEED, numRuns: Math.max(1, Math.round(FUZZ_RUNS * scale)), endOnFailure: true };
}

/** Text a person, a paste or a crafted link might produce: plain, unicode, and the numeric edge cases. */
export const edgyText = fc.oneof(
  fc.string({ maxLength: 40 }),
  fc.string({ unit: 'grapheme', maxLength: 20 }),
  fc.constantFrom('', ' ', '0', '-0', '1', '-1', '1.5', '1e3', '1e400', 'NaN', 'Infinity', '-Infinity', '0x10', '4294967295', '4294967296', '9007199254740993', ' 42 ', '42abc', '__proto__', 'constructor', '%00', '<script>', 'javascript:alert(1)'),
  fc.integer().map(String),
  fc.double().map(String),
);

/** A query string built from known keys (and some unknown ones) with edgy values. */
export function queryString(keys: readonly string[]): fc.Arbitrary<string> {
  const key = fc.oneof(fc.constantFrom(...keys), fc.string({ maxLength: 8 }));
  return fc.array(fc.tuple(key, edgyText), { maxLength: 8 }).map((pairs) => `?${new URLSearchParams(pairs).toString()}`);
}

/** Bytes of a valid file with a few of them flipped, cut short or extended. */
export function mutatedBytes(seed: Uint8Array): fc.Arbitrary<Uint8Array> {
  const flip = fc.tuple(fc.nat({ max: Math.max(0, seed.length - 1) }), fc.integer({ min: 0, max: 255 }));
  return fc.oneof(
    fc.array(flip, { minLength: 1, maxLength: 8 }).map((flips) => {
      const out = seed.slice();
      for (const [i, b] of flips) out[i] = b;
      return out;
    }),
    fc.nat({ max: seed.length }).map((n) => seed.slice(0, n)),
    fc.uint8Array({ maxLength: 64 }).map((tail) => {
      const out = new Uint8Array(seed.length + tail.length);
      out.set(seed);
      out.set(tail, seed.length);
      return out;
    }),
  );
}

/** A JSON value with one leaf, array or object somewhere inside replaced by something hostile. */
export function mutatedJson(seed: unknown): fc.Arbitrary<unknown> {
  const hostile = fc.oneof(
    fc.jsonValue({ maxDepth: 2 }),
    fc.constantFrom(null, -1, 0, 1e308, -1e308, 1e-320, 2 ** 31, 2 ** 53, '', 'x', [], {}, [[]], [1e9, 1e9, -1e9, -1e9, 1e9, -1e9]),
  );
  const paths: (string | number)[][] = [];
  const walk = (v: unknown, path: (string | number)[], depth: number) => {
    paths.push(path);
    if (depth > 6 || paths.length > 4000) return;
    if (Array.isArray(v)) v.slice(0, 6).forEach((x, i) => walk(x, [...path, i], depth + 1));
    else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk((v as Record<string, unknown>)[k], [...path, k], depth + 1);
  };
  walk(seed, [], 0);
  return fc.tuple(fc.constantFrom(...paths), hostile, fc.boolean()).map(([path, value, drop]) => {
    const copy = structuredClone(seed) as unknown;
    if (path.length === 0) return value;
    let parent = copy as Record<string | number, unknown>;
    for (const k of path.slice(0, -1)) parent = parent[k] as Record<string | number, unknown>;
    const last = path[path.length - 1]!;
    if (drop && !Array.isArray(parent)) delete parent[last];
    else parent[last] = value;
    return copy;
  });
}
