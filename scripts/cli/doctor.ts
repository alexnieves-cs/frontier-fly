// `frontier-fly doctor`: checks this machine can run every command, one line per check, each failure
// with the fix. It ends by flying one published FrontierBench flight and comparing it to the committed
// result, so a pass means this machine flies the same flights as the leaderboard, not only that it starts.
//
// CI runs it on the bundle (job cli in ci.yml) and inside the Docker image (docker.yml).
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { BASELINES } from '../../src/bench/baselines';
import { runBenchEpisode } from '../../src/bench/run';
import { BENCH_TASKS, benchRuns } from '../../src/bench/tasks';
import { parsePlanSet } from '../../src/plans';
import { parseCheckpoint, SHIPPED_POLICY_URL } from '../../src/rl/checkpoint';
import { createEnv } from '../../src/sim/env';
import { MIN_NODE_MAJOR, nodeMajor } from './errors';
import { REFERENCE_FLIGHT_FILE, REFERENCE_RESULTS, referenceFromResults, type ReferenceFlight } from './referenceFlight.mjs';

export const PLAN_SET_FILE = 'plans/swiss-dwellings.json';

export type CheckStatus = 'ok' | 'warn' | 'fail';
export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  /** What to do about a warn or fail. */
  fix?: string;
}
export interface DoctorReport {
  frontierFly: string;
  ok: boolean;
  checks: Check[];
}

/** The reference flight from the copy beside the bundle's data files, or from the committed results in a checkout. */
export function loadReferenceFlight(assets: string, cwd = process.cwd()): ReferenceFlight | null {
  const beside = join(assets, REFERENCE_FLIGHT_FILE);
  if (existsSync(beside)) return JSON.parse(readFileSync(beside, 'utf8')) as ReferenceFlight;
  const results = join(cwd, REFERENCE_RESULTS);
  if (!existsSync(results)) return null;
  return referenceFromResults(JSON.parse(readFileSync(results, 'utf8')) as Parameters<typeof referenceFromResults>[0]);
}

const REINSTALL = 'Reinstall: pull the Docker image again, or in a checkout run npm ci && npm run build:cli; or point --assets at the folder holding checkpoints/ and plans/.';

async function attempt(id: string, label: string, body: () => Promise<Omit<Check, 'id' | 'label'>> | Omit<Check, 'id' | 'label'>, fix: string): Promise<Check> {
  try {
    return { id, label, ...(await body()) };
  } catch (e) {
    return { id, label, status: 'fail', detail: e instanceof Error ? e.message : String(e), fix };
  }
}

export interface DoctorOptions {
  version: string;
  /** Where checkpoints/ and plans/ live, as every command resolves it. */
  assets: string;
  /** Folder output files land in (default: the working directory). */
  outDir?: string;
  nodeVersion?: string;
}

export async function runDoctor(opts: DoctorOptions): Promise<DoctorReport> {
  const checks: Check[] = [];
  const nodeVersion = opts.nodeVersion ?? process.versions.node;
  checks.push(
    nodeMajor(nodeVersion) >= MIN_NODE_MAJOR
      ? { id: 'node', label: 'Node.js', status: 'ok', detail: `v${nodeVersion} (needs ${MIN_NODE_MAJOR} or newer)` }
      : { id: 'node', label: 'Node.js', status: 'fail', detail: `v${nodeVersion} is too old (needs ${MIN_NODE_MAJOR} or newer)`, fix: `Install Node.js ${MIN_NODE_MAJOR} LTS from https://nodejs.org, or use the Docker image.` },
  );
  checks.push({ id: 'platform', label: 'Machine', status: 'ok', detail: `${platform()} ${arch()}, ${cpus().length} CPUs, ${(totalmem() / 2 ** 30).toFixed(1)} GB memory` });

  const wasmFix = 'Run Node without --jitless or --no-expose-wasm (check NODE_OPTIONS).';
  checks.push(
    await attempt(
      'webassembly',
      'WebAssembly',
      () => {
        if (typeof WebAssembly !== 'object') throw new Error('WebAssembly is not available in this Node');
        // The smallest valid module: the magic number and version 1.
        new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
        return { status: 'ok', detail: 'available (the physics engine needs it)' };
      },
      wasmFix,
    ),
  );

  const assets = resolve(opts.assets);
  const policyPath = join(assets, SHIPPED_POLICY_URL);
  const plansPath = join(assets, PLAN_SET_FILE);
  const missing = [policyPath, plansPath].filter((p) => !existsSync(p));
  checks.push(
    missing.length
      ? { id: 'assets', label: 'Data files', status: 'fail', detail: `missing ${missing.join(' and ')}`, fix: REINSTALL }
      : { id: 'assets', label: 'Data files', status: 'ok', detail: `in ${assets}` },
  );
  if (!missing.length) {
    checks.push(
      await attempt(
        'checkpoint',
        'Policy network',
        () => {
          const ck = parseCheckpoint(readFileSync(policyPath));
          return { status: 'ok', detail: `${SHIPPED_POLICY_URL}: ${ck.obsDim} inputs, ${ck.actDim} outputs, ${ck.hidden.join('x')} hidden` };
        },
        `${policyPath} is damaged. ${REINSTALL}`,
      ),
    );
    checks.push(
      await attempt(
        'plans',
        'Floor plans',
        () => {
          const set = parsePlanSet(JSON.parse(readFileSync(plansPath, 'utf8')));
          return { status: 'ok', detail: `${set.plans.length} real floor plans` };
        },
        `${plansPath} is damaged. ${REINSTALL}`,
      ),
    );
  }

  let env: Awaited<ReturnType<typeof createEnv>> | null = null;
  checks.push(
    await attempt(
      'physics',
      'Physics engine',
      async () => {
        const t0 = performance.now();
        env = await createEnv();
        return { status: 'ok', detail: `Rapier started in ${(performance.now() - t0).toFixed(0)} ms` };
      },
      `${wasmFix} If it still fails, report it with this output.`,
    ),
  );

  if (env) {
    const sim = env as Awaited<ReturnType<typeof createEnv>>;
    try {
      checks.push(
        await attempt(
          'flight',
          'Reference flight',
          () => {
            const ref = loadReferenceFlight(assets);
            if (!ref) return { status: 'warn', detail: `no ${REFERENCE_FLIGHT_FILE} beside the data files, so nothing to compare a flight with`, fix: REINSTALL };
            const ti = BENCH_TASKS.findIndex((t) => t.id === ref.task);
            const make = BASELINES[ref.pilot];
            if (ti < 0 || !make) throw new Error(`the reference names ${ref.pilot} on ${ref.task}, which this build does not have`);
            const run = benchRuns(ref.split, ti)[ref.run]!;
            const t0 = performance.now();
            const flown = runBenchEpisode(sim, BENCH_TASKS[ti]!, run, make());
            const ms = performance.now() - t0;
            const what = `${ref.pilot} on ${ref.task}, seed ${run.seed}`;
            if (JSON.stringify(flown) !== JSON.stringify(ref.episode)) {
              return {
                status: 'fail',
                detail: `${what} flew ${(flown.coverage * 100).toFixed(1)}% in ${flown.steps} steps; the published flight is ${(ref.episode.coverage * 100).toFixed(1)}% in ${ref.episode.steps}`,
                fix: `This machine flies different flights from the leaderboard. Please report it at https://github.com/alexnieves-cs/frontier-fly/issues/new with frontier-fly doctor --json.`,
              };
            }
            return { status: 'ok', detail: `${what}: ${(flown.coverage * 100).toFixed(1)}% in ${flown.steps} steps, identical to the published result (${ms.toFixed(0)} ms)` };
          },
          'Please report it at https://github.com/alexnieves-cs/frontier-fly/issues/new with frontier-fly doctor --json.',
        ),
      );
    } finally {
      sim.dispose();
    }
  }

  const outDir = resolve(opts.outDir ?? process.cwd());
  checks.push(
    await attempt(
      'output',
      'Output folder',
      () => {
        const probe = join(outDir, `.frontier-fly-doctor-${process.pid}`);
        writeFileSync(probe, '');
        rmSync(probe);
        return { status: 'ok', detail: `${outDir} is writable` };
      },
      'Commands still print to the terminal, but --out, --json, --report and --track need a folder you can write: cd to one, or in Docker mount it: -v "$PWD:/work" --user "$(id -u):$(id -g)".',
    ).then((c) => (c.status === 'fail' ? { ...c, status: 'warn' as const, detail: `${outDir} is not writable (${c.detail})` } : c)),
  );

  return { frontierFly: opts.version, ok: checks.every((c) => c.status !== 'fail'), checks };
}

export function doctorText(report: DoctorReport): string {
  const width = Math.max(...report.checks.map((c) => c.label.length));
  const lines = [`frontier-fly ${report.frontierFly} doctor`, ''];
  for (const c of report.checks) {
    lines.push(`  ${c.status.padEnd(4)}  ${c.label.padEnd(width)}  ${c.detail}`);
    if (c.fix && c.status !== 'ok') lines.push(`  ${''.padEnd(4)}  ${''.padEnd(width)}  fix: ${c.fix}`);
  }
  const fails = report.checks.filter((c) => c.status === 'fail').length;
  const warns = report.checks.filter((c) => c.status === 'warn').length;
  lines.push('');
  if (fails) lines.push(`${fails} of ${report.checks.length} checks failed: fix the lines marked fail, then run frontier-fly doctor again.`);
  else if (warns) lines.push(`Ready, with ${warns} warning${warns > 1 ? 's' : ''}: every command runs; see the lines marked warn.`);
  else lines.push(`All ${report.checks.length} checks passed: this machine can run every frontier-fly command.`);
  return lines.join('\n');
}
