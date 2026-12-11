// Re-score submitted FrontierBench entries from their code and check the committed result.
// CI runs this on every pull request that touches bench/entries/. An entry's pilot is pilot.ts
// (TypeScript) or pilot.py (Python); both run in the sandbox (sandbox.ts) on the same flights.
//
// An entry whose result.json names a twin ("twin": "baseline:<id>") is the same pilot written in
// another language: its re-score must also match that baseline's committed result, flight for flight.
// Twins check the pilot interface across languages; they are not listed on the leaderboard.
//
//   npm run bench:verify                       # every entry
//   npm run bench:verify -- bench/entries/example
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH_VERSION } from '../../src/bench/tasks';
import { createEnv } from '../../src/sim/env';
import { flyAll, loadPilot, mismatches, summarize } from './lib';

const args = process.argv.slice(2).filter((a) => a !== '--');
const dirs = args.length ? args : readdirSync('bench/entries').map((d) => join('bench/entries', d));
const env = await createEnv();
// Until every entry has been judged, an early exit (a crash, a pilot that throws or hangs) is a failure.
process.exitCode = 1;
let failed = 0;
for (const dir of dirs) {
  const resultPath = join(dir, 'result.json');
  const pilots = ['pilot.ts', 'pilot.py'].map((f) => join(dir, f)).filter((f) => existsSync(f));
  // A team-track-only entry (team.ts) is verified by bench:team -- --verify.
  if (!existsSync(resultPath) && !pilots.length && existsSync(join(dir, 'team.ts'))) continue;
  if (!existsSync(resultPath) || pilots.length !== 1) {
    console.log(`${dir}: needs result.json and one pilot, pilot.ts or pilot.py`);
    failed += 1;
    continue;
  }
  const pilotPath = pilots[0]!;
  const claimed = JSON.parse(readFileSync(resultPath, 'utf8')) as { bench: number; split: string; score: number; name?: string; baseline?: boolean; twin?: unknown } & Record<string, unknown>;
  const { make } = await loadPilot(pilotPath);
  const pilot = await make();
  // The pilot runs in a worker thread (sandbox.ts), so it cannot reach this env or the scorer.
  const episodes = flyAll(env, pilot, 'test');
  await pilot.close?.();
  const got = summarize(episodes);
  // Flights are deterministic, so a re-score matches to rounding. The leaderboard prints more than
  // the score (per-task coverage, footprint, the share of flights that touched nothing, the name),
  // so every summary field has to match, and an entry may not call itself a baseline.
  const diffs = [
    ...(claimed.bench === BENCH_VERSION ? [] : ['bench']),
    ...(claimed.split === 'test' ? [] : ['split']),
    ...(claimed.baseline ? ['baseline (entries are never baselines)'] : []),
    ...(claimed.name === pilot.name ? [] : ['name']),
    ...mismatches(got, claimed),
    ...twinMismatches(claimed.twin, got, episodes),
  ];
  const ok = diffs.length === 0;
  console.log(`${dir}: claimed ${(claimed.score * 100).toFixed(2)}%, re-scored ${(got.score * 100).toFixed(2)}% ${ok ? 'ok' : `MISMATCH in ${diffs.join(', ')}`}`);
  if (!ok) failed += 1;
}
env.dispose();
process.exitCode = failed ? 1 : 0;

/** Where a twin entry's re-score differs from its baseline's committed result (none when it names no twin). */
function twinMismatches(twin: unknown, got: ReturnType<typeof summarize>, episodes: unknown[]): string[] {
  if (twin === undefined) return [];
  const id = typeof twin === 'string' && /^baseline:[a-z-]+$/.test(twin) ? twin.slice('baseline:'.length) : '';
  const path = join('bench/results', `${id}.json`);
  if (!id || !existsSync(path)) return [`twin (${String(twin)} is not a committed baseline result)`];
  const base = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  if (base.bench !== BENCH_VERSION || base.split !== 'test') return [`twin (${path} is not a current test-split result)`];
  // Flight by flight too: the same pilot in two languages must fly the same flights, not just average the same.
  const flights = Array.isArray(base.episodes) ? base.episodes : [];
  const flightDiffs = episodes.length === flights.length ? mismatches(episodes, flights, 'episodes') : ['episodes (count)'];
  return [...mismatches(got, base), ...flightDiffs].map((d) => `twin ${id}: ${d}`);
}
