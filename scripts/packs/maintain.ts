// Maintainer tools for the shipped scenario packs (docs/PACKS.md, "How the ranges were chosen"):
//
//   npm run pack:calibrate -- <pack> [--bar yamauchi] [--safety-bar planner-view] [--count 20] [--write]
//       fly the two bar pilots on each scenario's calibration block (its own block less 20,000; seed ledger,
//       C6) and print the pass ranges packRanges gives; --write puts them in the pack file
//   npm run pack:reference -- <pack> --pilots planner-view,yamauchi,random-walk [--write]
//       fly reference pilots ONCE on the pack's own seeds and record what they scored; never sets a range
//   npm run pack:lock [-- --check]
//       record (or check) the sha256 of every shipped pack's version in packs/versions.json
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILT_IN_PACKS, CALIBRATION_OFFSET, packRanges, scoreScenario, type Pack } from '../../src/packs/pack';
import { flyScenario, loadPack, packHash, packPath, scenarioTasks } from './run';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const VERSION = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
const log = (s: string) => process.stderr.write(`${s}\n`);
const args = process.argv.slice(2).filter((a) => a !== '--');
const mode = args.shift();
const flag = (name: string) => args.includes(name);
const opt = (name: string, dflt?: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};

const writePack = (file: string, pack: Pack) => writeFileSync(file, `${JSON.stringify(pack, null, 2)}\n`);
const pct = (x: number) => `${(100 * x).toFixed(1)}%`;

async function calibrate(name: string): Promise<void> {
  const file = packPath(name);
  const pack = loadPack(file);
  const bar = opt('--bar', 'yamauchi')!;
  const safety = opt('--safety-bar', 'planner-view')!;
  const count = Number(opt('--count', '20'));
  for (const s of pack.scenarios) {
    const seeds = { base: s.seeds.base - CALIBRATION_OFFSET, count };
    const fly = (pilot: string) => flyScenario(pack, file, s, pilot, join('packs-out', 'calibration', pack.name, pilot, s.id), { seeds, log: (l) => log(`  ${l}`) });
    const r = packRanges(s.track, scenarioTasks(s), await fly(bar), await fly(safety), s.seeds.count);
    log(`${s.id}: ${bar} ${pct(r.barScore)} -> minScore ${r.minScore}; ${safety} crashes ${pct(r.barCrashRate)} -> maxCrashRate ${r.maxCrashRate}`);
    if (flag('--write')) s.pass = { minScore: r.minScore, maxCrashRate: r.maxCrashRate };
  }
  if (flag('--write')) writePack(file, pack);
}

async function reference(name: string): Promise<void> {
  const file = packPath(name);
  const pack = loadPack(file);
  const pilots = (opt('--pilots') ?? 'planner-view').split(',');
  pack.reference ??= {};
  for (const pilot of pilots) {
    const scenarios: NonNullable<Pack['reference']>[string]['scenarios'] = {};
    for (const s of pack.scenarios) {
      const flights = await flyScenario(pack, file, s, pilot, join('packs-out', 'reference', pack.name, pilot, s.id), { log: (l) => log(`  ${l}`) });
      const r = scoreScenario(s, scenarioTasks(s), flights);
      scenarios[s.id] = { score: Number(r.score.mean.toFixed(4)), crashRate: Number(r.crashRate.toFixed(4)), flights: r.flights, pass: r.ok };
      log(`${pilot} ${s.id}: ${pct(r.score.mean)}, crashes ${pct(r.crashRate)} ${r.ok ? 'pass' : 'FAIL'}`);
    }
    pack.reference[pilot] = { frontierFly: VERSION, pass: Object.values(scenarios).every((x) => x.pass), scenarios };
  }
  if (flag('--write')) writePack(file, pack);
}

function lock(): void {
  const path = join(ROOT, 'packs', 'versions.json');
  const versions = JSON.parse(readFileSync(path, 'utf8')) as Record<string, Record<string, string>>;
  const problems: string[] = [];
  for (const name of BUILT_IN_PACKS) {
    const pack = loadPack(packPath(name));
    const hash = packHash(pack);
    const have = versions[name]?.[pack.version];
    if (have === hash) continue;
    if (flag('--check')) problems.push(have ? `${name}@${pack.version} changed after it was published: bump its version` : `${name}@${pack.version} is not in packs/versions.json: run npm run pack:lock`);
    else if (have) problems.push(`${name}@${pack.version} changed after it was published: bump its version, then run npm run pack:lock`);
    else (versions[name] ??= {})[pack.version] = hash;
  }
  if (problems.length) {
    log(problems.join('\n'));
    process.exitCode = 1;
    return;
  }
  if (!flag('--check')) writeFileSync(path, `${JSON.stringify(versions, null, 2)}\n`);
}

if (mode === 'calibrate') for (const p of args.filter((a) => !a.startsWith('--') && !/^\d+$/.test(a) && a !== opt('--bar') && a !== opt('--safety-bar'))) await calibrate(p);
else if (mode === 'reference') for (const p of args.filter((a) => !a.startsWith('--') && a !== opt('--pilots'))) await reference(p);
else if (mode === 'lock') lock();
else {
  log('usage: maintain.ts calibrate|reference|lock ...');
  process.exitCode = 2;
}
