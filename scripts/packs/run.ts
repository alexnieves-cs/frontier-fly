// Scenario packs: fly a pilot through every scenario of a pack and say whether it passed.
//
//   npm run pack -- smoke --pilot planner-view
//   npm run pack -- hazards --pilot ../my-planner/pilot.ts --summary verdict.md
//   npm run pack -- my-pack.json --pilot my_pilot.py
//
// Each scenario is a sweep (scripts/sweep/run.ts) in <out>/<scenario>/, so a stopped run resumes and every
// scenario has its own HTML report. The verdict goes to <out>/verdict.json, summary.md and junit.xml. Exit
// codes follow the CLI's: 0 the pack passed, 1 it failed (or a flight could not finish), 2 a usage problem
// (nothing flew). docs/PACKS.md is the guide; src/packs/pack.ts holds the rules.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HARD_TRACKS, trackTasks, type HardTrack } from '../../src/bench/hard';
import { BENCH_TASKS } from '../../src/bench/tasks';
import { DRONES } from '../../src/drone';
import { BUILT_IN_PACKS, packJunit, packMarkdown, packVerdict, scenarioExperiment, scoreScenario, validatePack, type Pack, type PackScenario, type PackVerdict, type ScenarioResult } from '../../src/packs/pack';
import type { SweepFlight } from '../../src/sweep/experiment';
import { readJournal, runSweep } from '../sweep/run';
import { ExperimentError } from '../sweep/units';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const VERSION = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
const PILOT_FILE = /\.(ts|mts|js|mjs|py)$/;

export const PACK_USAGE = `usage: npm run pack -- <pack> --pilot <pilot> [options]

  <pack>              a built-in pack (${BUILT_IN_PACKS.join(', ')}) or a pack file
  --pilot <pilot>     a built-in pilot id (frontier-fly list) or a pilot file (pilot.ts or pilot.py)
  --only <ids>        fly only these scenarios (comma-separated); the verdict covers only them
  --out <dir>         where flights, reports and the verdict go (default packs-out/<pack>/<pilot>)
  --jobs <n>          flights at once (default: one per core)
  --fresh             throw away flights already in --out and fly again
  --summary <file>    append the Markdown verdict here (default: $GITHUB_STEP_SUMMARY when set)
  --list              list the built-in packs and their scenarios, fly nothing`;

export interface PackOptions {
  pilot: string;
  only?: readonly string[];
  out?: string;
  jobs?: number;
  fresh?: boolean;
  summary?: string;
  log?: (line: string) => void;
}

export interface PackOutcome {
  verdict: PackVerdict;
  out: string;
  markdown: string;
}

/** Find a pack: a built-in name (packs/<name>.json) or a file. */
export function packPath(nameOrFile: string): string {
  if ((BUILT_IN_PACKS as readonly string[]).includes(nameOrFile)) return join(ROOT, 'packs', `${nameOrFile}.json`);
  if (existsSync(nameOrFile)) return resolve(nameOrFile);
  throw new ExperimentError(`"${nameOrFile}" is neither a built-in pack nor a file.`, `Built-in packs: ${BUILT_IN_PACKS.join(', ')}. A pack file follows src/packs/pack.schema.json (docs/PACKS.md).`);
}

/** Read and check a pack file. */
export function loadPack(file: string): Pack {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new ExperimentError(`cannot read pack ${file}: ${(e as Error).message}.`, 'A pack is a JSON file that follows src/packs/pack.schema.json.');
  }
  const v = validatePack(data);
  if (!v.ok) throw new ExperimentError(`${file} is not a valid pack:\n${v.issues.map((i) => `  ${i.path || '(file)'}: ${i.message}`).join('\n')}`, 'Fix the fields named above: src/packs/pack.schema.json lists every field and docs/PACKS.md explains them.');
  return v.pack;
}

/** The hash a pack version is locked to (packs/versions.json): the file without its reference block, so recording reference flights changes no version. */
export function packHash(pack: Pack): string {
  const rest: Partial<Pack> = { ...pack };
  delete rest.reference;
  delete rest.$schema;
  return createHash('sha256').update(JSON.stringify(rest)).digest('hex');
}

/** The tasks a scenario flies, in the track's order. */
export function scenarioTasks(s: PackScenario): string[] {
  const all = s.track === 'v3' ? BENCH_TASKS : HARD_TRACKS.includes(s.track as HardTrack) ? trackTasks(s.track as HardTrack) : [];
  return all.filter((t) => !s.tasks || s.tasks.includes(t.id)).map((t) => t.id);
}

/** A file name for the pilot in the default output folder. */
function pilotSlug(pilot: string): string {
  const base = PILOT_FILE.test(pilot) ? pilot.replace(/^.*[\\/]/, '') : pilot;
  return base.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 64) || 'pilot';
}

/** Write one scenario's experiment file and fly it. Pilot and drone files become absolute paths, so the experiment can live in the output folder. */
export async function flyScenario(pack: Pack, packFile: string, s: PackScenario, pilot: string, dir: string, opts: { jobs?: number; fresh?: boolean; seeds?: { base: number; count: number }; log: (line: string) => void }): Promise<SweepFlight[]> {
  const packDir = dirname(packFile);
  const pilotRef = PILOT_FILE.test(pilot) ? resolve(pilot) : pilot;
  const drone = s.drone !== undefined && !Object.hasOwn(DRONES, s.drone) && !isAbsolute(s.drone) ? resolve(packDir, s.drone) : s.drone;
  const e = scenarioExperiment(pack, s, pilotRef, { ...(opts.seeds ? { seeds: opts.seeds } : {}), ...(drone !== undefined ? { drone } : {}) });
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'experiment.json');
  writeFileSync(file, `${JSON.stringify(e, null, 2)}\n`);
  const outcome = await runSweep(file, { out: dir, replaceStale: true, log: opts.log, ...(opts.jobs ? { jobs: opts.jobs } : {}), ...(opts.fresh ? { fresh: true } : {}) });
  if (!outcome.complete) throw new Error(`scenario ${s.id} stopped after ${outcome.done} of ${outcome.total} flights; run the same command again to resume.`);
  return readJournal(join(dir, 'flights.jsonl'));
}

/** Fly a pilot through a pack and write the verdict. Throws ExperimentError when the pack, the pilot or the options are wrong. */
export async function runPack(nameOrFile: string, opts: PackOptions): Promise<PackOutcome> {
  const log = opts.log ?? ((s: string) => process.stderr.write(`${s}\n`));
  const file = packPath(nameOrFile);
  const pack = loadPack(file);
  if (PILOT_FILE.test(opts.pilot) && !existsSync(opts.pilot)) throw new ExperimentError(`no pilot file ${opts.pilot}.`, 'Give a built-in pilot id (frontier-fly list) or the path of a pilot.ts or pilot.py (docs/PILOTS.md).');
  const unknown = (opts.only ?? []).filter((id) => !pack.scenarios.some((s) => s.id === id));
  if (unknown.length) throw new ExperimentError(`pack ${pack.name} has no scenario ${unknown.join(', ')}.`, `Its scenarios: ${pack.scenarios.map((s) => s.id).join(', ')}.`);
  const scenarios = opts.only?.length ? pack.scenarios.filter((s) => opts.only!.includes(s.id)) : pack.scenarios;
  const out = opts.out ?? join('packs-out', pack.name, pilotSlug(opts.pilot));
  mkdirSync(out, { recursive: true });
  log(`Pack ${pack.name}@${pack.version}: ${scenarios.length} scenarios, pilot ${opts.pilot}.`);
  const results: ScenarioResult[] = [];
  for (const s of scenarios) {
    log(`- ${s.id}: ${s.label}`);
    const flights = await flyScenario(pack, file, s, opts.pilot, join(out, s.id), { log: (l) => log(`  ${l}`), ...(opts.jobs ? { jobs: opts.jobs } : {}), ...(opts.fresh ? { fresh: true } : {}) });
    const r = scoreScenario(s, scenarioTasks(s), flights);
    results.push(r);
    log(`  ${r.ok ? 'pass' : 'FAIL'}: ${r.checks.map((c) => c.message).join('; ')}`);
  }
  const subset: Pack = scenarios === pack.scenarios ? pack : { ...pack, scenarios };
  const verdict = packVerdict(subset, opts.pilot, VERSION, results);
  const command = `npm run pack -- ${nameOrFile} --pilot ${opts.pilot}${opts.only?.length ? ` --only ${opts.only.join(',')}` : ''}`;
  const markdown = packMarkdown(verdict, { reportHint: `Each scenario's flights and HTML report are in ${out}/<scenario>/.`, command });
  writeFileSync(join(out, 'verdict.json'), `${JSON.stringify(verdict, null, 2)}\n`);
  writeFileSync(join(out, 'summary.md'), markdown);
  writeFileSync(join(out, 'junit.xml'), packJunit(verdict));
  const summary = opts.summary ?? process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `${markdown}\n`);
  log(`${verdict.pass ? 'PASS' : 'FAIL'}: ${pack.name}@${pack.version} (${results.filter((r) => r.ok).length} of ${results.length} scenarios in range). Verdict: ${join(out, 'summary.md')}`);
  return { verdict, out, markdown };
}
