// Command line of the sweep runner: npm run sweep -- <experiment.json> [options]. run.ts does the work.
import { ExperimentError } from './units';
import { runSweep, type SweepOptions } from './run';

const USAGE = `usage: npm run sweep -- <experiment.json> [--out <dir>] [--jobs <n>] [--fresh] [--report-only]

  --out <dir>     where the journal, report and tables go (default sweeps/<name>/)
  --jobs <n>      flights at once (default: one per core)
  --fresh         throw away the flights already in --out and start again
  --report-only   fly nothing; write the report from the flights already flown
  --stop-after <n> stop after n new flights, as Ctrl-C would (to try resuming)`;

function parseCli(argv: string[]): { file: string; opts: SweepOptions } {
  const opts: SweepOptions = {};
  let file: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new ExperimentError(`${a} needs a value.`, USAGE);
      return v;
    };
    const int = () => {
      const v = Number(value());
      if (!Number.isInteger(v) || v < 1) throw new ExperimentError(`${a} needs a whole number of at least 1.`, USAGE);
      return v;
    };
    if (a === '--out') opts.out = value();
    else if (a === '--jobs') opts.jobs = int();
    else if (a === '--stop-after') opts.stopAfter = int();
    else if (a === '--fresh') opts.fresh = true;
    else if (a === '--report-only') opts.reportOnly = true;
    else if (a === '--help' || a === '-h') throw new ExperimentError('', USAGE);
    else if (a.startsWith('--')) throw new ExperimentError(`unknown option ${a}.`, USAGE);
    else if (file === undefined) file = a;
    else throw new ExperimentError(`one experiment file at a time (got ${file} and ${a}).`, USAGE);
  }
  if (!file) throw new ExperimentError('name an experiment file.', USAGE);
  return { file, opts };
}

try {
  const { file, opts } = parseCli(process.argv.slice(2).filter((a) => a !== '--'));
  const outcome = await runSweep(file, opts);
  process.exitCode = outcome.complete ? 0 : outcome.stopped ? 130 : 0;
} catch (e) {
  if (e instanceof ExperimentError) {
    process.stderr.write(e.message ? `sweep: ${e.message}\n  next: ${e.hint}\n` : `${e.hint}\n`);
    process.exitCode = e.message ? 2 : 0;
  } else {
    process.stderr.write(`sweep: ${(e as Error).message}\n  next: the flights that landed are saved; fix the problem and run the same command to resume.\n`);
    process.exitCode = 1;
  }
}
