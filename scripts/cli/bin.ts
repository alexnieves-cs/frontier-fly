// Entry point of the headless CLI: `npm run cli -- <command>`, or dist-cli/frontier-fly.mjs once bundled.
import { classify, formatError, wantsJsonErrors } from './errors';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { main } from './frontier-fly';
import { serve, type LabWorkerData } from '../lab/fly';

// `frontier-fly plan | head` closes stdout early; that is the reader's choice, not an error.
process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EPIPE') process.exit(process.exitCode ?? 0);
  throw e;
});

// Bundled, the crash test's worker threads run this same file (scripts/lab/run.ts).
const lab = !isMainThread && (workerData as LabWorkerData | null)?.labWorker === true;
if (lab) void serve(parentPort!, workerData as LabWorkerData);
else run(process.argv.slice(2));

function run(argv: readonly string[]): void {
  main(argv).then(
    (code) => {
      process.exitCode = code;
    },
    // main() reports its own errors; this only catches one thrown while reporting.
    (e: unknown) => {
      const report = classify(e);
      process.stderr.write(formatError(report, wantsJsonErrors(argv), 'unknown', e instanceof Error ? e.stack : undefined));
      process.exitCode = report.exitCode;
    },
  );
}
