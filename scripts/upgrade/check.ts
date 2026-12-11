// Upgrade check (docs/UPGRADING.md): re-runs, on today's code, every command that wrote a golden file of an
// older release, and requires the same output. Result JSON must match field for field (apart from wall-clock
// fields the manifest names), and every other file byte for byte. Then it reads the old result files with
// `convert`, as someone moving their 1.x results to the 2.x tables would.
//
//   npm run upgrade:check                    # every release under tests/fixtures/v*/
//   npm run upgrade:check -- --no-python     # skip the Python command (needs `npm run build:py` and numpy + gymnasium)
//
// Exit code 0 when everything matches, 1 when something differs.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

interface Command {
  files: string[];
  run?: string[];
  python?: string[];
  /** Top-level JSON fields that measure the machine (wall-clock seconds), not the flight. */
  ignore?: string[];
}
interface Manifest {
  release: string;
  commands: Command[];
}

const root = resolve(import.meta.dirname, '../..');
const noPython = process.argv.includes('--no-python');
const fixtures = join(root, 'tests/fixtures');
const releases = readdirSync(fixtures).filter((d) => /^v\d+\.\d+\.\d+$/.test(d) && existsSync(join(fixtures, d, 'manifest.json')));

const cli = (args: string[]) =>
  spawnSync(process.execPath, [join(root, 'node_modules/vite-node/dist/cli.mjs'), join(root, 'scripts/cli/bin.ts'), '--', ...args], {
    cwd: root,
    encoding: 'utf8',
  });

/** First difference between two JSON values, as a path, or null when they are equal. */
function jsonDiff(a: unknown, b: unknown, path = '$'): string | null {
  if (isDeepStrictEqual(a, b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      const d = jsonDiff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
      if (d) return d;
    }
  }
  return `${path}: ${JSON.stringify(a)?.slice(0, 80)} then, ${JSON.stringify(b)?.slice(0, 80)} now`;
}

let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`  DIFFERS ${msg}`);
};

for (const release of releases) {
  const dir = join(fixtures, release);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Manifest;
  const out = mkdtempSync(join(tmpdir(), `upgrade-${release}-`));
  console.error(`${release}: re-running ${manifest.commands.length} commands of ${manifest.release} in ${out}`);
  for (const c of manifest.commands) {
    const fill = (args: string[]) => args.map((a) => (/^\{.+\}$/.test(a) ? join(out, a.slice(1, -1)) : a));
    for (const f of c.files) mkdirSync(dirname(join(out, f)), { recursive: true });
    let res;
    if (c.python) {
      if (noPython) {
        console.error(`  skipped python ${c.python.join(' ')}`);
        continue;
      }
      res = spawnSync('python3', fill(c.python), { cwd: join(root, 'python'), encoding: 'utf8' });
    } else {
      res = cli(fill(c.run!));
    }
    const label = (c.run ?? ['python', ...c.python!]).filter((a) => !a.startsWith('{')).join(' ');
    if (res.status !== 0) {
      fail(`${label}: exit ${res.status}\n${res.stderr}`);
      continue;
    }
    for (const f of c.files) {
      const then = readFileSync(join(dir, f), 'utf8');
      const now = readFileSync(join(out, f), 'utf8');
      if (f.endsWith('.json')) {
        const [a, b] = [JSON.parse(then), JSON.parse(now)] as Record<string, unknown>[];
        for (const k of c.ignore ?? []) {
          delete a![k];
          delete b![k];
        }
        const d = jsonDiff(a, b);
        if (d) fail(`${f}: ${d}`);
        else console.error(`  same    ${f}`);
      } else if (then !== now) fail(`${f}: the text differs`);
      else console.error(`  same    ${f}`);
    }
  }
  // Old result files convert to today's flight tables and JUnit report.
  const results = readdirSync(join(dir, 'results'))
    .filter((f) => /^(bench|python)-.*\.json$/.test(f))
    .map((f) => join(dir, 'results', f));
  const conv = cli(['convert', '--in', results.join(','), '--csv', join(out, 'flights.csv'), '--jsonl', join(out, 'flights.jsonl'), '--junit', join(out, 'report.xml')]);
  if (conv.status !== 0) fail(`convert of ${results.length} result files: exit ${conv.status}\n${conv.stderr}`);
  else console.error(`  read    ${results.length} result files with convert`);
}

if (!releases.length) {
  console.error('no golden files found under tests/fixtures/v*/manifest.json');
  process.exit(1);
}
console.error(failures ? `${failures} difference(s): see docs/UPGRADING.md` : 'every old output is reproduced and every old file reads');
process.exit(failures ? 1 : 0);
