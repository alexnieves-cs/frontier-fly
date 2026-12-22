// Breaking points of the built-in pilots (src/lab/breaking.ts), sharded by pilot, condition and half of the measuring
// seeds. Both halves fly the same scout, which is cheap, so neither waits for the other.
//
//   gh workflow run study -f study=breaking-study -f out=docs/breaking-points.json -f shards=16
//   node scripts/study/parallel.mjs breaking-study docs/breaking-points.json [--pilots planner-view,yamauchi]
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { BASELINES } from '../../src/bench/baselines';
import { DEFAULT_DRONE } from '../../src/drone';
import { DIALS, breakingKey, breakingLog, buildBreakingReport, dialFlight, MEASURE_SEED, nextFlights, type BreakingReport, type FlownUnit } from '../../src/lab/breaking';
import { flyLabFlight } from '../../src/lab/flight';
import { createEnv } from '../../src/sim/env';

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1]!;
};
const PILOTS = arg('pilots', 'planner-view,info-gain,yamauchi,heuristic').split(',');
const setup = { drone: DEFAULT_DRONE, seconds: 120 };
const VERSION = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

type Line = FlownUnit & { pilot: string };

if (process.argv.includes('--shard')) {
  const [shard, of, out] = [Number(arg('shard', '0')), Number(arg('of', '1')), arg('out', 'breaking.jsonl')];
  writeFileSync(out, '');
  const env = await createEnv();
  const mine = PILOTS.flatMap((pilot) => DIALS.flatMap((dial) => [0, 1].map((half) => ({ pilot, dial, half })))).filter((_, i) => i % of === shard);
  for (const { pilot, dial, half } of mine) {
    const t0 = Date.now();
    const log = breakingLog([]);
    const p = BASELINES[pilot]!();
    const next = () => nextFlights([dial], log).filter((u) => u.seed < MEASURE_SEED || u.seed % 2 === half);
    for (let units = next(); units.length; units = next()) {
      for (const u of units) {
        const f = dialFlight(u, u.seed, setup);
        const flight = flyLabFlight(env, f.condition, u.seed, p, f.setup).flight;
        log.set(breakingKey(u), flight);
        appendFileSync(out, `${JSON.stringify({ pilot, ...u, flight } satisfies Line)}\n`);
      }
    }
    console.log(`shard ${shard}: ${pilot} ${dial.id} half ${half}, ${log.size} flights in ${Math.round((Date.now() - t0) / 1000)} s`);
  }
  env.dispose();
} else {
  const files = process.argv.slice(process.argv.indexOf('--merge') + 1).filter((a) => a.endsWith('.jsonl'));
  const lines = files.flatMap((f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line));
  const reports: BreakingReport[] = PILOTS.map((pilot) => buildBreakingReport({
    frontierFly: VERSION, subject: { kind: 'built-in', id: pilot, name: BASELINES[pilot]!().name }, ...setup, log: breakingLog(lines.filter((l) => l.pilot === pilot)),
  }));
  for (const r of reports) if (r.points.length !== DIALS.length) throw new Error(`${r.subject.id}: ${r.points.length} of ${DIALS.length} dials finished`);
  writeFileSync(arg('out', 'docs/breaking-points.json'), `${JSON.stringify(reports, null, 1)}\n`);
  for (const r of reports) console.log(`\n${r.subject.name}\n${r.points.map((p) => `  ${p.label}: ${p.summary}`).join('\n')}`);
}
