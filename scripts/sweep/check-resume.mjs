// Proves a sweep survives a hard stop: run an experiment straight through, run it again killed with SIGKILL
// part way, resume it, and check the two output folders hold the same report, summary and flight table,
// byte for byte. CI runs it on examples/sweeps/smoke.json; docs/SWEEPS.md records the 1,000-flight run.
//
//   node scripts/sweep/check-resume.mjs examples/sweeps/smoke.json [--kill-at 15] [--jobs 4]
import { spawn } from 'node:child_process';
import console from 'node:console';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { clearInterval, setInterval } from 'node:timers';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--') && !/^\d+$/.test(a));
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? Number(args[i + 1]) : dflt;
};
if (!file) {
  console.error('usage: node scripts/sweep/check-resume.mjs <experiment.json> [--kill-at n] [--jobs n]');
  process.exit(2);
}
const killAt = opt('--kill-at', 15);
const jobs = opt('--jobs', 0);
const dir = mkdtempSync(join(tmpdir(), 'sweep-resume-'));
const outA = join(dir, 'a');
const outB = join(dir, 'b');

const lines = (path) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).length : 0);

function sweep(out, { killAfter } = {}) {
  return new Promise((resolve, reject) => {
    const argv = ['vite-node', 'scripts/sweep/cli.ts', '--', file, '--out', out, ...(jobs ? ['--jobs', String(jobs)] : [])];
    const child = spawn('npx', argv, { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
    let timer;
    if (killAfter) {
      timer = setInterval(() => {
        const n = lines(join(out, 'flights.jsonl'));
        if (n >= killAfter) {
          clearInterval(timer);
          console.log(`check-resume: ${n} flights in the journal; killing the sweep with SIGKILL`);
          process.kill(-child.pid, 'SIGKILL');
        }
      }, 50);
    }
    child.on('exit', (code, signal) => {
      clearInterval(timer);
      if (killAfter) return signal === 'SIGKILL' ? resolve() : reject(new Error(`the sweep finished (exit ${code}) before it could be killed; lower --kill-at`));
      return code === 0 ? resolve() : reject(new Error(`sweep exited ${code ?? signal}`));
    });
  });
}

await sweep(outA);
await sweep(outB, { killAfter: killAt });
const killed = lines(join(outB, 'flights.jsonl'));
await sweep(outB);
let same = true;
for (const f of ['report.html', 'summary.json', 'flights.csv']) {
  const a = readFileSync(join(outA, f));
  const b = readFileSync(join(outB, f));
  const ok = a.equals(b);
  same &&= ok;
  console.log(`check-resume: ${f} ${ok ? 'identical' : 'DIFFERENT'} (${a.length} bytes)`);
}
console.log(`check-resume: killed at ${killed} of ${lines(join(outA, 'flights.jsonl'))} flights, resumed, ${same ? 'same outputs' : 'outputs differ'}`);
process.exit(same ? 0 : 1);
