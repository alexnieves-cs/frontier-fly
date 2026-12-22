import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts', 'tests/perf/**/*.test.ts', 'tests/fuzz/**/*.test.ts', 'tests/blind/**/*.test.ts'],
    testTimeout: 180_000,
    hookTimeout: 180_000,
    fileParallelism: false,
    // Used by `npm run test:coverage` only; plain `npm test` does not instrument.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text-summary', 'json-summary'],
      reportsDirectory: 'coverage',
      // A floor about one point under the 2026-12-10 numbers (lines 78.8, statements 77.2,
      // functions 74.6, branches 71.4) so coverage can only rise. Raise it when it does.
      // The page and 3D scene code is covered by the DOM tests (tests/helpers/fakeDom.ts).
      thresholds: {
        lines: 77,
        statements: 76,
        functions: 73,
        branches: 70,
        // The library other people build on holds a higher floor of its own, so a drop there
        // cannot hide behind page tests. Each is about 1.5 points under its 2026-12-10 number.
        'src/mission/**': { lines: 91 },
        'src/sim/**': { lines: 90 },
        'src/bench/**': { lines: 88 },
        'src/gen/**': { lines: 93 },
        'src/loc/**': { lines: 96 },
        'src/team/**': { lines: 96 },
        'src/plans/**': { lines: 99 },
        'src/ros/**': { lines: 90 },
      },
    },
  },
});
