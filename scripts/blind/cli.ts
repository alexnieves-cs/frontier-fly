// The blind test (docs/BLIND_TEST.md).
//
//   npm run blind -- image                          build the container image pilots fly in (needs Docker)
//   npm run blind -- check [folder...]              read entries and say what is wrong with them; runs nothing
//   npm run blind -- try <folder> [--buildings 3]   fly an entry as a round would, in public practice buildings
//   npm run blind -- verify [--round 1] [--entry yamauchi] [--sample 20]   fly a published round again and compare
//
// The three steps of a round, run by .github/workflows/blind-round.yml:
//   draw --out draw.json; fly --draw draw.json --entry <id> --out <dir>/entry-<id>; publish --draw draw.json --in <dir>
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { version } from '../../package.json';
import { byResult, ENTRY_ID, ROUND_BUILDINGS, ROUND_FORMAT, ROUND_SEED, roundIssues, rowOf, type BlindEntry, type BlindRound, type PilotFailure, type RoundList } from '../../src/blind/round';
import { DEFAULT_DRONE, DRONES } from '../../src/drone';
import { buildLabReport, CONDITIONS, crashTestId, CRASH_TEST_SEED, parseLabReport, reportDocument, reportMarkdown, unitKey, type LabReport, type LabUnit } from '../../src/lab';
import { SEED_KEY } from '../../src/shared/constants';
import { buildImage } from './container';
import { allEntries, ENTRIES_DIR, EntryError, readEntry } from './entries';
import { flyBlind, roundUnits, type BlindRun } from './run';

const OUT = 'public/blind';
const SECONDS = 120;
/** Replays kept per entry and round: a round's reports live in the repository. */
const REPLAYS = 12;

interface Draw {
  round: number;
  key: string;
  drawn: string;
  commit: string;
  entries: string[];
}

class Usage extends Error {}

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' }, in: { type: 'string' }, draw: { type: 'string' }, entry: { type: 'string' }, round: { type: 'string' }, sample: { type: 'string' },
    buildings: { type: 'string' }, jobs: { type: 'string' }, 'node-image': { type: 'string' },
  },
});
const [command, ...rest] = positionals;
const say = (s: string): void => console.log(s);

function int(name: 'round' | 'sample' | 'buildings' | 'jobs', max: number): number | undefined {
  const v = opt[name];
  if (v === undefined) return undefined;
  if (!/^[1-9][0-9]{0,5}$/.test(v) || Number(v) > max) throw new Usage(`--${name} must be from 1 to ${max}`);
  return Number(v);
}

function need(name: 'out' | 'in' | 'draw' | 'entry'): string {
  const v = opt[name];
  if (!v) throw new Usage(`${command} needs --${name}`);
  return v;
}

const rounds = (): number[] => (existsSync(OUT) ? readdirSync(OUT) : []).flatMap((n) => /^round-([1-9][0-9]*)$/.exec(n)?.[1] ?? []).map(Number).sort((a, b) => a - b);
const roundDir = (n: number): string => join(OUT, `round-${n}`);

function readDraw(path: string): Draw {
  const d = JSON.parse(readFileSync(path, 'utf8')) as Draw;
  if (!Number.isInteger(d.round) || d.round < 1 || !SEED_KEY.test(d.key) || !/^[0-9a-f]{40}$/.test(d.commit) || !Array.isArray(d.entries) || !d.entries.every((e) => ENTRY_ID.test(e))) throw new Usage(`${path} is not a draw`);
  return d;
}

const head = (): string => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

function reportOf(entry: BlindEntry, run: BlindRun, seeds: { base: number; count: number; key?: string }, date: string, replays = REPLAYS): LabReport {
  const builtIn = /^builtin:(.+)$/.exec(entry.pilot)?.[1];
  return buildLabReport({
    frontierFly: version, drone: DEFAULT_DRONE, seconds: SECONDS, ...seeds, date, flown: run.flown, replays,
    subject: { ...(builtIn ? { kind: 'built-in', id: builtIn } : { kind: 'file', id: entry.pilot, sha256: entry.sha256 }), name: entry.name },
  });
}

/** Failures in the order of the test, whatever order they landed in. */
function sorted(failures: readonly PilotFailure[]): PilotFailure[] {
  const at = (f: PilotFailure) => CONDITIONS.findIndex((c) => c.id === f.condition) * 1e6 + f.seed;
  return [...failures].sort((a, b) => at(a) - at(b));
}

function readRound(n: number): { round: BlindRound; reports: Map<string, LabReport> } {
  const dir = roundDir(n);
  const round = JSON.parse(readFileSync(join(dir, 'round.json'), 'utf8')) as BlindRound;
  const reports = new Map(round.entries.filter((e) => ENTRY_ID.test(e.id)).map((e) => [e.id, parseLabReport(readFileSync(join(dir, `${e.id}.json`), 'utf8'))]));
  return { round, reports };
}

async function tryEntry(): Promise<number> {
  const dir = rest[0];
  if (!dir) throw new Usage('try needs an entry folder, such as blind/entries/my-pilot');
  const entry = readEntry(dir);
  const seeds = { base: CRASH_TEST_SEED, count: int('buildings', 30) ?? 3 };
  say(`Flying ${entry.name}: ${seeds.count * CONDITIONS.length} practice flights, each in its own container.`);
  const run = await flyBlind({ pilot: entry.pilot, dir, drone: DEFAULT_DRONE, seconds: SECONDS, where: 'container', show: !process.env.CI }, roundUnits(seeds.count, seeds.base), { jobs: int('jobs', 64), log: say });
  const report = reportOf(entry, run, seeds, new Date().toISOString().slice(0, 10), 24);
  const out = opt.out ?? 'blind-try';
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'report.html'), reportDocument(report));
  writeFileSync(join(out, 'report.json'), JSON.stringify(report));
  say(`\n${reportMarkdown(report)}\nWrote ${join(out, 'report.html')}. These are public practice buildings; a round draws new ones.`);
  if (!run.failures.length) return 0;
  say(`\nThe pilot stopped answering in ${run.failures.length} of ${run.flown.length} flights. The drone hovers from there on. The first reasons:`);
  for (const f of sorted(run.failures).slice(0, 5)) say(`  ${f.condition}, seed ${f.seed}: ${f.why}`);
  return 1;
}

function check(): number {
  const dirs = rest.length ? rest : readdirSync(ENTRIES_DIR).filter((n) => !n.startsWith('.')).map((n) => join(ENTRIES_DIR, n));
  let bad = 0;
  for (const d of dirs) {
    try {
      const e = readEntry(d);
      say(`${d}: ok, ${e.name} by ${e.team} (${e.pilot})`);
    } catch (e) {
      if (!(e instanceof EntryError)) throw e;
      say(e.message);
      bad++;
    }
  }
  return bad ? 1 : 0;
}

function draw(): number {
  const out = need('out');
  if (execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()) throw new Usage('the checkout has changes; a round flies a commit');
  // The order matters: the entries are read from a commit first, and only then does the key exist.
  const entries = allEntries().map((e) => e.id);
  const d: Draw = { round: (rounds().at(-1) ?? 0) + 1, commit: head(), entries, key: randomBytes(32).toString('hex'), drawn: new Date().toISOString() };
  writeFileSync(out, JSON.stringify(d));
  say(`Round ${d.round}: ${entries.length} entries at ${d.commit}, key drawn ${d.drawn}.`);
  return 0;
}

async function fly(): Promise<number> {
  const d = readDraw(need('draw'));
  const id = need('entry');
  const out = need('out');
  if (!d.entries.includes(id)) throw new Usage(`${id} is not in this round`);
  if (head() !== d.commit) throw new Usage(`this checkout is not ${d.commit}`);
  const dir = join(ENTRIES_DIR, id);
  const entry = readEntry(dir);
  const seeds = { base: ROUND_SEED, count: ROUND_BUILDINGS, key: d.key };
  say(`Round ${d.round}, ${entry.name}: ${ROUND_BUILDINGS * CONDITIONS.length} flights.`);
  const run = await flyBlind({ pilot: entry.pilot, dir, drone: DEFAULT_DRONE, seconds: SECONDS, key: d.key, where: 'container' }, roundUnits(seeds.count, seeds.base), { jobs: int('jobs', 64), log: say });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `${id}.json`), JSON.stringify(reportOf(entry, run, seeds, d.drawn.slice(0, 10))));
  writeFileSync(join(out, `${id}.failures.json`), JSON.stringify(sorted(run.failures)));
  say(`${run.flown.filter((f) => f.flight.crashed).length} crashed; the pilot stopped answering in ${run.failures.length}.`);
  return 0;
}

function publish(): number {
  const d = readDraw(need('draw'));
  const from = need('in');
  const dir = roundDir(d.round);
  if (existsSync(dir)) throw new Usage(`${dir} is already published`);
  const reports = new Map<string, LabReport>();
  // Each entry's flights come only from the folder its own job uploaded, so one job cannot speak for another. Who
  // and what the entry is comes from the commit, and the reports are read and judged again.
  const entries = d.entries.map((id) => {
    const report = parseLabReport(readFileSync(join(from, `entry-${id}`, `${id}.json`), 'utf8'));
    const failures = (JSON.parse(readFileSync(join(from, `entry-${id}`, `${id}.failures.json`), 'utf8')) as PilotFailure[]).map((f) => ({ condition: String(f.condition), seed: Number(f.seed), why: String(f.why).slice(0, 200) }));
    reports.set(id, report);
    return rowOf(readEntry(join(ENTRIES_DIR, id)), report, failures);
  });
  const run = process.env.GITHUB_RUN_ID ? `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}/attempts/${process.env.GITHUB_RUN_ATTEMPT ?? 1}` : undefined;
  const round: BlindRound = {
    format: ROUND_FORMAT, schemaVersion: 1, round: d.round, test: crashTestId(), frontierFly: version, drawn: d.drawn, commit: d.commit, ...(run ? { run } : {}), key: d.key,
    drone: DEFAULT_DRONE.id, seconds: SECONDS, seeds: { base: ROUND_SEED, count: ROUND_BUILDINGS }, entries: entries.sort(byResult),
  };
  const issues = roundIssues(round, reports);
  if (issues.length) throw new Error(`The round does not hold together: ${issues.join(' ')}`);
  mkdirSync(dir, { recursive: true });
  for (const [id, r] of reports) writeFileSync(join(dir, `${id}.json`), JSON.stringify(r));
  writeFileSync(join(dir, 'round.json'), `${JSON.stringify(round, null, 1)}\n`);
  const list: RoundList = { format: 'frontier-fly/blind-rounds', rounds: rounds().reverse().map((n) => ({ round: n, drawn: readRound(n).round.drawn, entries: readRound(n).round.entries.length })) };
  writeFileSync(join(OUT, 'rounds.json'), `${JSON.stringify(list, null, 1)}\n`);
  say(`| Pilot | Team | Verdict | Crashed | Did not come back | Seen |\n| --- | --- | --- | --- | --- | --- |`);
  for (const e of round.entries) say(`| ${e.name.replace(/[|\\`<>[\]]/g, '')} | ${e.team.replace(/[|\\`<>[\]]/g, '')} | ${e.verdict} | ${e.crashed} of ${e.flights} | ${e.lost} | ${Math.round(100 * e.seen)}% |`);
  return 0;
}

/** Every k-th flight of a report, so a sample covers the conditions evenly. */
function sample(r: LabReport, n: number | undefined): LabUnit[] {
  const all = r.flights.map((f) => ({ condition: f.condition, seed: f.seed }));
  // 7 shares no factor with the ten conditions, so the picks walk through all of them.
  return n === undefined || n >= all.length ? all : Array.from({ length: n }, (_, i) => all[(i * (Math.floor(all.length / n / 10) * 10 + 7)) % all.length]!).filter((u, i, a) => a.indexOf(u) === i);
}

async function verify(): Promise<number> {
  const n = int('round', 9999) ?? rounds().at(-1);
  if (n === undefined) {
    say('No round has been published yet.');
    return 0;
  }
  const { round, reports } = readRound(n);
  const issues = roundIssues(round, reports);
  for (const i of issues) say(i);
  let bad = issues.length;
  const drone = DRONES[round.drone];
  if (!drone) throw new Usage(`this version has no drone ${round.drone}`);
  if (opt.entry !== undefined && !reports.has(opt.entry)) throw new Usage(`round ${n} has no entry ${opt.entry}`);
  for (const e of round.entries) {
    if (opt.entry !== undefined && e.id !== opt.entry) continue;
    const dir = join(ENTRIES_DIR, e.id);
    const here = e.pilot.startsWith('builtin:');
    if (!here && (!existsSync(dir) || readEntry(dir).sha256 !== e.sha256)) {
      say(`${e.id}: changed since round ${n}; check out ${round.commit} to fly it again.`);
      continue;
    }
    // A flight whose pilot stopped answering ended when it did for reasons outside the simulator, such as time.
    const stopped = new Set(e.failures.map(unitKey));
    const units = sample(reports.get(e.id)!, int('sample', 10_000)).filter((u) => !stopped.has(unitKey(u)));
    const want = new Map(reports.get(e.id)!.flights.map((f) => [unitKey(f), JSON.stringify(f)]));
    const run = units.length ? await flyBlind({ pilot: e.pilot, dir, drone, seconds: round.seconds, key: round.key, where: here ? 'here' : 'container' }, units, { jobs: int('jobs', 64) }) : { flown: [], failures: [] };
    const wrong = run.flown.filter((f) => want.get(unitKey(f.flight)) !== JSON.stringify(f.flight));
    say(`${e.id}: ${units.length - wrong.length} of ${units.length} flights match${wrong.length ? `; first that does not: ${unitKey(wrong[0]!.flight)}` : ''}.`);
    if (wrong.length) bad++;
  }
  return bad ? 1 : 0;
}

const commands: Record<string, () => number | Promise<number>> = {
  image: async () => (await buildImage(opt['node-image']), 0), check, try: tryEntry, draw, fly, publish, verify,
};
try {
  const run = command === undefined ? undefined : commands[command];
  if (!run) throw new Usage(`say what to do: ${Object.keys(commands).join(', ')} (docs/BLIND_TEST.md)`);
  process.exitCode = await run();
} catch (e) {
  if (!(e instanceof Usage) && !(e instanceof EntryError)) throw e;
  console.error(e.message);
  process.exitCode = 2;
}
