// The sweep runner: every pilot flies every config on every task and seed of one experiment file, in
// parallel, and the result is a self-contained HTML report.
//
//   npm run sweep -- examples/sweeps/smoke.json
//   npm run sweep -- examples/sweeps/pilots-by-drone.json --jobs 8
//   npm run sweep -- my-experiment.json --out sweeps/try-2 --fresh
//
// Each flight is appended to <out>/flights.jsonl the moment it lands, so a sweep that is stopped (Ctrl-C,
// a closed laptop, a killed CI job) picks up where it stopped when the same command runs again. The
// report depends only on the experiment and its flights, so a resumed sweep writes the same report,
// byte for byte, as one that ran straight through. docs/SWEEPS.md is the guide.
import { closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { flightsToCsv } from '../../src/formats/flights';
import { flightKey, type SweepFlight } from '../../src/sweep/experiment';
import { renderSweepReport, summarizeSweep, type SweepReportMeta } from '../../src/sweep/report';
import { ExperimentError, resolveExperiment, type ResolvedExperiment, type SweepUnit } from './units';
import type { WorkerSetup } from './fly';

const VERSION = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export interface SweepOptions {
  out?: string;
  jobs?: number;
  /** Throw away earlier flights in the output folder and start again. */
  fresh?: boolean;
  /** Fly nothing: write the report from the flights already in the journal. */
  reportOnly?: boolean;
  /** Stop after this many new flights, as a stop would (for tests and demos of resuming). */
  stopAfter?: number;
  /** Fly only these of the experiment's pilots (the gate flies the pilot under test, not every pilot). */
  pilots?: readonly string[];
  /** Start over, instead of stopping, when the output folder holds flights of a different experiment (the gate reuses its folders). */
  replaceStale?: boolean;
  log?: (line: string) => void;
}

export interface SweepOutcome {
  out: string;
  flown: number;
  done: number;
  total: number;
  complete: boolean;
  stopped: boolean;
  report: string;
}

/** The parts of a journal that parse: a line cut short by a hard stop is dropped and cut off the file. */
export function readJournal(path: string): SweepFlight[] {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8');
  const end = text.lastIndexOf('\n') + 1;
  if (end < text.length) {
    // The last write was cut short: keep everything up to the last whole line.
    const fd = openSync(path, 'r+');
    try {
      ftruncateSync(fd, Buffer.byteLength(text.slice(0, end)));
    } finally {
      closeSync(fd);
    }
  }
  const out: SweepFlight[] = [];
  for (const line of text.slice(0, end).split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as SweepFlight);
    } catch {
      // A damaged line: that flight flies again.
    }
  }
  return out;
}

const STATE = 'sweep.json';
const JOURNAL = 'flights.jsonl';

/** The command that runs this sweep again, as it was given. The report shows it without --out, so it reads the same wherever the flights were written. */
function commandFor(file: string, out?: string): string {
  return `npm run sweep -- ${file}${out === undefined ? '' : ` --out ${out}`}`;
}

/** Write the report, the summary JSON and the flight table from the flights in hand. */
function writeOutputs(r: ResolvedExperiment, out: string, flights: readonly SweepFlight[], command: string): string {
  const order = new Map(r.units.map((u, i) => [u.key, i]));
  const sorted = [...flights].sort((a, b) => order.get(flightKey(a))! - order.get(flightKey(b))!);
  const meta: SweepReportMeta = { experimentHash: r.hash, version: VERSION, tasks: r.tasks.map((t) => t.id), expected: r.units.length, command };
  const report = join(out, 'report.html');
  writeFileSync(report, renderSweepReport(r.experiment, sorted, meta));
  writeFileSync(join(out, 'summary.json'), `${JSON.stringify(summarizeSweep(r.experiment, sorted, meta), null, 2)}\n`);
  writeFileSync(join(out, 'flights.csv'), flightsToCsv(sorted));
  return report;
}

/** Run (or resume) one experiment. Throws ExperimentError when the experiment or the output folder is wrong. */
export async function runSweep(file: string, opts: SweepOptions = {}): Promise<SweepOutcome> {
  const log = opts.log ?? ((s: string) => process.stderr.write(`${s}\n`));
  const r = resolveExperiment(file, VERSION, opts.pilots ? { pilots: opts.pilots } : {});
  const defaultOut = join('sweeps', r.experiment.name);
  const out = opts.out ?? defaultOut;
  const command = commandFor(file);
  const resume = commandFor(file, opts.out);
  if (existsSync(out) && !statSync(out).isDirectory()) throw new ExperimentError(`${out} is a file, not a folder.`, 'Pass --out with a folder for the sweep.');
  mkdirSync(out, { recursive: true });
  const release = lock(out);
  try {
    return await sweepIn(r, file, out, command, resume, opts, log);
  } finally {
    release();
  }
}

/** A killed process nobody has reaped yet (Linux; containers often have no init to reap it). */
function zombie(pid: number): boolean {
  try {
    return /^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
}

/** Take the output folder for this process: two sweeps writing one journal would fly flights twice. A lock left by a killed sweep is taken over. */
function lock(out: string): () => void {
  const path = join(out, 'sweep.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, String(process.pid), { flag: 'wx' });
      return () => rmSync(path, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const pid = Number(readFileSync(path, 'utf8'));
      let alive: boolean;
      try {
        alive = Number.isInteger(pid) && pid > 0 && pid !== process.pid && process.kill(pid, 0) && !zombie(pid);
      } catch {
        alive = false;
      }
      if (alive) throw new ExperimentError(`another sweep (process ${pid}) is writing to ${out}.`, 'Wait for it to finish, stop it, or pass --out with another folder.');
      rmSync(path, { force: true });
    }
  }
  throw new ExperimentError(`cannot lock ${out}.`, 'Remove sweep.lock there if no sweep is running.');
}

async function sweepIn(r: ResolvedExperiment, file: string, out: string, command: string, resume: string, opts: SweepOptions, log: (line: string) => void): Promise<SweepOutcome> {
  const statePath = join(out, STATE);
  const journal = join(out, JOURNAL);
  if (opts.fresh) rmSync(journal, { force: true });
  else if (existsSync(statePath)) {
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as { experimentHash?: string };
    if (state.experimentHash !== r.hash && existsSync(journal) && opts.replaceStale) rmSync(journal, { force: true });
    else if (state.experimentHash !== r.hash && existsSync(journal)) {
      throw new ExperimentError(`${out} holds flights of a different experiment (or of a changed drone file, pilot file or frontier-fly version), so they cannot be resumed.`, 'Run again with --fresh to start over there, or pass --out with a new folder.');
    }
  }
  writeFileSync(statePath, `${JSON.stringify({ name: r.experiment.name, experiment: relative(out, resolve(file)), experimentHash: r.hash, frontierFly: VERSION, flights: r.units.length }, null, 2)}\n`);

  const wanted = new Set(r.units.map((u) => u.key));
  const done = new Map<string, SweepFlight>();
  for (const f of readJournal(journal)) {
    const k = flightKey(f);
    if (wanted.has(k)) done.set(k, f);
  }
  const todo = opts.reportOnly ? [] : r.units.filter((u) => !done.has(u.key));
  log(`${r.experiment.name}: ${r.units.length} flights (${r.experiment.pilots.length} pilots x ${Object.keys(r.drones).length} configs x ${r.tasks.length} tasks), ${done.size} already flown${todo.length ? `, ${todo.length} to fly` : ''}.`);
  if (r.experiment.seeds.split === 'test') log('Note: these are the test split\'s seeds. Report on them; tune on dev or on a seed block of your own.');

  let flown = 0;
  let stopped = false;
  if (todo.length) {
    const jobs = Math.max(1, Math.min(opts.jobs ?? availableParallelism(), todo.length));
    const outcome = await fly(r, todo, jobs, (record) => {
      appendFileSync(journal, `${JSON.stringify(record)}\n`);
      done.set(flightKey(record), record);
      flown++;
    }, opts.stopAfter, log);
    stopped = outcome.stopped;
    if (outcome.error) {
      writeOutputs(r, out, [...done.values()], command);
      throw new Error(`flight ${outcome.error.key} failed: ${outcome.error.message}`);
    }
  }
  const report = writeOutputs(r, out, [...done.values()], command);
  const complete = done.size === r.units.length;
  log(complete ? `Done: ${report}` : `Stopped after ${done.size} of ${r.units.length} flights. Run ${resume} again to resume. Partial report: ${report}`);
  return { out, flown, done: done.size, total: r.units.length, complete, stopped, report };
}

interface FlyOutcome {
  stopped: boolean;
  error?: { key: string; message: string };
}

/** Fly the units on `jobs` worker threads, handing each idle worker the next unit. Stops cleanly on SIGINT or SIGTERM. */
function fly(r: ResolvedExperiment, todo: readonly SweepUnit[], jobs: number, land: (record: SweepFlight) => void, stopAfter: number | undefined, log: (s: string) => void): Promise<FlyOutcome> {
  return new Promise((resolveFly) => {
    const setup: WorkerSetup = { fly: fileURLToPath(new URL('./fly.ts', import.meta.url)), track: r.track, split: r.split, resultTag: r.resultTag, drones: r.drones, pilots: r.pilots };
    const workers: Worker[] = [];
    let next = 0;
    let landed = 0;
    let busy = 0;
    let finished = false;
    let stopping = false;
    let error: FlyOutcome['error'];
    const t0 = performance.now();
    let lastLog = t0;
    const finish = async () => {
      if (finished) return;
      finished = true;
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      await Promise.all(workers.map((w) => w.terminate()));
      resolveFly({ stopped: stopping && !error, ...(error ? { error } : {}) });
    };
    const onSignal = () => {
      if (stopping) return;
      stopping = true;
      log('Stopping: no new flights start; every flight that landed is saved.');
      void finish();
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    const dispatch = (w: Worker) => {
      if (stopping || error || next >= todo.length || (stopAfter !== undefined && next >= stopAfter)) {
        if (busy === 0) void finish();
        return;
      }
      busy++;
      w.postMessage({ type: 'fly', unit: todo[next++] });
    };
    for (let i = 0; i < jobs; i++) {
      const w = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: setup });
      workers.push(w);
      w.on('message', (msg: { type: 'ready' } | { type: 'flight'; key: string; record: SweepFlight } | { type: 'error'; key?: string; message: string }) => {
        if (finished) return;
        if (msg.type === 'ready') return dispatch(w);
        if (msg.type === 'error') {
          error ??= { key: msg.key ?? '(worker start-up)', message: msg.message };
          busy = Math.max(0, busy - 1);
          stopping = true;
          return void finish();
        }
        busy--;
        land(msg.record);
        landed++;
        const now = performance.now();
        if (now - lastLog > 5000 || landed === todo.length) {
          lastLog = now;
          const rate = landed / ((now - t0) / 1000);
          const left = (Math.min(todo.length, stopAfter ?? Infinity) - landed) / Math.max(rate, 1e-9);
          log(`  ${landed}/${todo.length} flights (${rate.toFixed(1)}/s${landed < todo.length ? `, about ${left < 90 ? `${Math.ceil(left)} s` : `${Math.ceil(left / 60)} min`} left` : ''})`);
        }
        dispatch(w);
      });
      w.on('error', (e: Error) => {
        error ??= { key: '(worker)', message: e.stack ?? e.message };
        stopping = true;
        void finish();
      });
    }
  });
}
