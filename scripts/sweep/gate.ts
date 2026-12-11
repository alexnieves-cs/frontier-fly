// The CI gate: fly a team's pilot, fly its baseline, compare them flight by flight, and fail when it got
// worse. The GitHub Action (action.yml) and the reusable workflow (.github/workflows/gate.yml) run this;
// so can anyone, from a frontier-fly checkout:
//
//   npm run gate -- ../my-planner/frontier-fly/experiment.json --base-ref origin/main
//   npm run gate -- ../my-planner/frontier-fly/experiment.json --against planner --min-score 0.5
//
// Exit codes follow the CLI's (scripts/cli/errors.ts): 0 the gate passed, 1 it failed (or a flight could not
// finish), 2 a usage problem (nothing flew). docs/GATE.md is the guide; src/sweep/gate.ts holds the rules.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { evaluateGate, gateJunit, gateMarkdown, type GateRules, type GateVerdict } from '../../src/sweep/gate';
import { experimentConfigs, type Experiment, type SweepFlight } from '../../src/sweep/experiment';
import { readJournal, runSweep } from './run';
import { ExperimentError, resolveExperiment } from './units';

const VERSION = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export const GATE_USAGE = `usage: npm run gate -- <experiment.json> [options]

  --pilot <pilot>          the pilot under test (default: the gate block's, else the first pilot file)
  --against <what>         base | <a pilot of the experiment> | <flights.jsonl or sweep folder> | none
  --base-ref <ref>         with --against base: the commit to compare with (a branch, tag or sha of the
                           repository that holds the experiment file); fetched if it is not there
  --base-label <text>      how the summary names the baseline (default: the ref and its short sha)
  --max-drop <x>           largest score drop allowed, 0 to 1 (default 0.02 = 2 points)
  --max-task-drop <x>      largest drop allowed on any one task
  --max-crash-rise <n>     more crashed flights than the baseline allowed (default 0)
  --min-score <x>          lowest score allowed, whatever the baseline
  --max-crash-rate <x>     largest share of crashed flights allowed
  --out <dir>              where flights, reports and the verdict go (default sweeps/<name>-gate)
  --jobs <n>               flights at once (default: one per core)
  --summary <file>         append the Markdown verdict here (default: $GITHUB_STEP_SUMMARY when set)`;

export interface GateOptions {
  pilot?: string;
  against?: string;
  baseRef?: string;
  baseLabel?: string;
  rules?: GateRules;
  out?: string;
  jobs?: number;
  summary?: string;
  log?: (line: string) => void;
}

export interface GateOutcome {
  verdict: GateVerdict;
  out: string;
  markdown: string;
}

const PILOT_FILE = /\.(ts|mts|js|mjs|py)$/;

/** The pilot a gate tests when nothing names one: the first pilot file, else the first pilot. */
export function defaultGatePilot(e: Experiment): string {
  return e.gate?.pilot ?? e.pilots.find((p) => PILOT_FILE.test(p)) ?? e.pilots[0]!;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Check the base commit out next to the gate's output, so its pilot and experiment files fly as they were. Null when the experiment file did not exist there yet. */
function baseTree(experimentFile: string, ref: string, into: string, log: (s: string) => void): { file: string | null; sha: string; cleanup: () => void } {
  const dir = dirname(resolve(experimentFile));
  let top: string;
  try {
    top = git(dir, ['rev-parse', '--show-toplevel']);
  } catch {
    throw new ExperimentError(`${experimentFile} is not in a git repository, so there is no base commit to compare with.`, 'Pass --against none, a pilot, or a flights file instead of base.');
  }
  let sha: string;
  try {
    sha = git(top, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  } catch {
    log(`Fetching ${ref} ...`);
    try {
      git(top, ['fetch', '--no-tags', '--depth=1', 'origin', ref]);
      sha = git(top, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}']);
    } catch (e) {
      throw new ExperimentError(`cannot find the base commit ${ref}: ${((e as { stderr?: string }).stderr ?? (e as Error).message).trim()}.`, 'Check --base-ref; in GitHub Actions the Action fetches the pull request base itself.');
    }
  }
  rmSync(into, { recursive: true, force: true });
  try {
    git(top, ['worktree', 'prune']);
  } catch {
    // Nothing to prune.
  }
  git(top, ['worktree', 'add', '--detach', '--force', into, sha]);
  const cleanup = () => {
    try {
      git(top, ['worktree', 'remove', '--force', into]);
    } catch {
      rmSync(into, { recursive: true, force: true });
    }
  };
  const there = join(into, relative(top, resolve(experimentFile)));
  return { file: existsSync(there) ? there : null, sha, cleanup };
}

function readFlights(path: string): SweepFlight[] {
  const file = existsSync(path) && statSync(path).isDirectory() ? join(path, 'flights.jsonl') : path;
  if (!existsSync(file)) throw new ExperimentError(`no flights at ${path}.`, 'Give a flights.jsonl file or a sweep folder (npm run sweep writes both), relative to the experiment file.');
  return readJournal(file);
}

/** Write the outputs GitHub Actions reads (verdict, score, ...) when it is the runner. */
function githubOutputs(v: GateVerdict, out: string): void {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const first = v.rows[0];
  const lines = [
    `verdict=${v.pass ? 'pass' : 'fail'}`,
    `score=${first ? first.candidate.mean : ''}`,
    `baseline-score=${first?.baseline ? first.baseline.mean : ''}`,
    `diff=${first?.diff ? first.diff.mean : ''}`,
    `out=${resolve(out)}`,
    `report=${resolve(out, 'candidate', 'report.html')}`,
  ];
  appendFileSync(file, `${lines.join('\n')}\n`);
}

/** Run the gate on one experiment file. Throws ExperimentError on a usage problem; returns the verdict otherwise. */
export async function runGate(file: string, opts: GateOptions = {}): Promise<GateOutcome> {
  const log = opts.log ?? ((s: string) => process.stderr.write(`${s}\n`));
  const r = resolveExperiment(file, VERSION);
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Experiment;
  const e: Experiment = { ...r.experiment, ...(raw.gate ? { gate: raw.gate } : {}) };
  const pilot = opts.pilot ?? defaultGatePilot(e);
  if (!e.pilots.includes(pilot)) throw new ExperimentError(`${pilot} is not one of ${file}'s pilots (${e.pilots.join(', ')}).`, 'Name a pilot the experiment lists, as it lists it.');
  const against = opts.against ?? e.gate?.against ?? 'base';
  const rules: GateRules = { ...e.gate, ...opts.rules };
  const out = opts.out ?? join('sweeps', `${e.name}-gate`);
  mkdirSync(out, { recursive: true });
  const jobs = opts.jobs ? { jobs: opts.jobs } : {};
  const notes: string[] = [];
  const configs = experimentConfigs(e).map((c) => c.name);
  const tasks = r.tasks.map((t) => t.id);

  let againstLabel: string | null = null;
  let baseline: SweepFlight[] | null = null;
  const versus = against !== 'base' && against !== 'none' && e.pilots.includes(against) ? against : null;
  if (versus === pilot) throw new ExperimentError(`the gate would compare ${pilot} with itself.`, 'Set --against (or gate.against) to another pilot, base, a flights file or none.');

  log(`Gate: ${pilot}${against === 'none' ? ' (no baseline)' : ` against ${against === 'base' ? (opts.baseRef ?? 'base') : against}`}`);
  const cand = await runSweep(file, { out: join(out, 'candidate'), pilots: versus ? [pilot, versus] : [pilot], replaceStale: true, log, ...jobs });
  if (!cand.complete) throw new Error('the candidate sweep stopped before every flight landed.');
  const flown = readJournal(join(out, 'candidate', 'flights.jsonl'));
  const candidate = flown.filter((f) => f.pilot === pilot);

  if (versus) {
    againstLabel = versus;
    baseline = flown.filter((f) => f.pilot === versus);
  } else if (against === 'base') {
    if (!opts.baseRef) notes.push('No base commit to compare with (pass --base-ref; the Action passes the pull request\'s base), so only the rules on the candidate alone applied.');
  }
  if (against === 'base' && opts.baseRef) {
    const tree = baseTree(file, opts.baseRef, resolve(out, 'base-tree'), log);
    againstLabel = opts.baseLabel ?? `${opts.baseRef} (${tree.sha.slice(0, 7)})`;
    try {
      if (!tree.file) notes.push(`The experiment file did not exist at ${againstLabel}, so there was nothing to compare with yet. Once this change merges, later pull requests are compared with it.`);
      else {
        let basePilot = pilot;
        try {
          const be = resolveExperiment(tree.file, VERSION).experiment;
          const rawBase = JSON.parse(readFileSync(tree.file, 'utf8')) as Experiment;
          if (!be.pilots.includes(pilot)) {
            basePilot = defaultGatePilot({ ...be, ...(rawBase.gate ? { gate: rawBase.gate } : {}) });
            notes.push(`${pilot} is not in the experiment at ${againstLabel}; compared with its ${basePilot} instead.`);
          }
          const res = await runSweep(tree.file, { out: join(out, 'baseline'), pilots: [basePilot], replaceStale: true, log, ...jobs });
          if (res.complete) baseline = readJournal(join(out, 'baseline', 'flights.jsonl')).filter((f) => f.pilot === basePilot);
          else notes.push('The baseline sweep stopped before every flight landed.');
        } catch (err) {
          notes.push(`The baseline at ${againstLabel} could not fly (${(err as Error).message.split('\n')[0]}), so only the rules on the candidate alone applied.`);
        }
      }
    } finally {
      tree.cleanup();
    }
  } else if (!versus && against !== 'none' && against !== 'base') {
    const path = isAbsolute(against) ? against : resolve(dirname(resolve(file)), against);
    if (!existsSync(path)) throw new ExperimentError(`--against ${against} is neither base, none, one of the experiment's pilots (${e.pilots.join(', ')}) nor a file.`, 'To compare with a built-in pilot such as planner, add it to the experiment\'s pilots; to compare with saved flights, give their flights.jsonl or sweep folder relative to the experiment file.');
    const all = readFlights(path);
    const mine = all.filter((f) => f.pilot === pilot);
    baseline = mine.length ? mine : all;
    againstLabel = relative(process.cwd(), path) || path;
  }

  const verdict = evaluateGate({ track: r.track, tasks, configs, pilot, candidate, baseline, against: againstLabel, rules, notes });
  const command = `npm run gate -- ${file}${opts.against ? ` --against ${opts.against}` : ''}${opts.baseRef ? ` --base-ref ${opts.baseRef}` : ''}`;
  const markdown = gateMarkdown(verdict, { reportHint: 'The full sweep report (report.html) is in the gate\'s output folder and, in GitHub Actions, in the job\'s artifacts.', command });
  writeFileSync(join(out, 'gate.json'), `${JSON.stringify({ frontierFly: VERSION, experiment: e.name, ...verdict }, null, 2)}\n`);
  writeFileSync(join(out, 'gate.md'), markdown);
  writeFileSync(join(out, 'gate.junit.xml'), gateJunit(verdict));
  const summary = opts.summary ?? process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, markdown);
  githubOutputs(verdict, out);
  return { verdict, out, markdown };
}

function parseCli(argv: string[]): { file: string; opts: GateOptions } {
  const opts: GateOptions = { rules: {} };
  const rules = opts.rules!;
  let file: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v === '') throw new ExperimentError(`${a} needs a value.`, GATE_USAGE);
      return v;
    };
    const share = () => {
      const v = Number(value());
      if (!(v >= 0 && v <= 1)) throw new ExperimentError(`${a} needs a number from 0 to 1 (0.02 is 2 points).`, GATE_USAGE);
      return v;
    };
    const count = (min: number) => {
      const v = Number(value());
      if (!Number.isInteger(v) || v < min) throw new ExperimentError(`${a} needs a whole number of at least ${min}.`, GATE_USAGE);
      return v;
    };
    if (a === '--pilot') opts.pilot = value();
    else if (a === '--against') opts.against = value();
    else if (a === '--base-ref') opts.baseRef = value();
    else if (a === '--base-label') opts.baseLabel = value();
    else if (a === '--out') opts.out = value();
    else if (a === '--jobs') opts.jobs = count(1);
    else if (a === '--summary') opts.summary = value();
    else if (a === '--max-drop') rules.maxDrop = share();
    else if (a === '--max-task-drop') rules.maxTaskDrop = share();
    else if (a === '--max-crash-rise') rules.maxCrashRise = count(0);
    else if (a === '--min-score') rules.minScore = share();
    else if (a === '--max-crash-rate') rules.maxCrashRate = share();
    else if (a === '--help' || a === '-h') throw new ExperimentError('', GATE_USAGE);
    else if (a.startsWith('--')) throw new ExperimentError(`unknown option ${a}.`, GATE_USAGE);
    else if (file === undefined) file = a;
    else throw new ExperimentError(`one experiment file at a time (got ${file} and ${a}).`, GATE_USAGE);
  }
  if (!file) throw new ExperimentError('name an experiment file.', GATE_USAGE);
  return { file, opts };
}

/** The command line: returns the exit code. */
export async function gateMain(argv: string[]): Promise<number> {
  try {
    const { file, opts } = parseCli(argv.filter((a) => a !== '--'));
    const { verdict, out } = await runGate(file, opts);
    process.stdout.write(`${verdict.pass ? 'PASS' : 'FAIL'}: ${verdict.checks.filter((c) => !c.ok).map((c) => `${c.config}${c.task ? `/${c.task}` : ''} ${c.message}`).join('; ') || 'every rule held'}\n`);
    process.stderr.write(`Verdict: ${join(out, 'gate.md')}\n`);
    return verdict.pass ? 0 : 1;
  } catch (e) {
    if (e instanceof ExperimentError) {
      process.stderr.write(e.message ? `gate: ${e.message}\n  next: ${e.hint}\n` : `${e.hint}\n`);
      return e.message ? 2 : 0;
    }
    process.stderr.write(`gate: ${(e as Error).message}\n  next: fix the problem and run the same command again; flights that landed are kept.\n`);
    return 1;
  }
}

