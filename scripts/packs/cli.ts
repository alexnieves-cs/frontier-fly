// Command line of the scenario packs: npm run pack -- <pack> --pilot <pilot> [options]. run.ts does the work.
import { BUILT_IN_PACKS, packId } from '../../src/packs/pack';
import { ExperimentError } from '../sweep/units';
import { loadPack, packPath, PACK_USAGE, runPack, scenarioTasks, type PackOptions } from './run';

function list(): string {
  return BUILT_IN_PACKS.map((name) => {
    const p = loadPack(packPath(name));
    const flights = p.scenarios.reduce((a, s) => a + scenarioTasks(s).length * s.seeds.count, 0);
    return [`${packId(p)}  ${p.title} (${p.scenarios.length} scenarios, ${flights} flights)`, ...p.scenarios.map((s) => `  ${s.id.padEnd(16)} ${s.label}`)].join('\n');
  }).join('\n\n');
}

function parseCli(argv: string[]): { pack: string; opts: PackOptions } | 'list' {
  let pack: string | undefined;
  let pilot: string | undefined;
  const opts: Omit<PackOptions, 'pilot'> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new ExperimentError(`${a} needs a value.`, PACK_USAGE);
      return v;
    };
    if (a === '--pilot') pilot = value();
    else if (a === '--only') opts.only = value().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out') opts.out = value();
    else if (a === '--summary') opts.summary = value();
    else if (a === '--jobs') {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 1) throw new ExperimentError('--jobs needs a whole number of at least 1.', PACK_USAGE);
      opts.jobs = n;
    } else if (a === '--fresh') opts.fresh = true;
    else if (a === '--list') return 'list';
    else if (a === '--help' || a === '-h') throw new ExperimentError('', PACK_USAGE);
    else if (a.startsWith('--')) throw new ExperimentError(`unknown option ${a}.`, PACK_USAGE);
    else if (pack === undefined) pack = a;
    else throw new ExperimentError(`one pack at a time (got ${pack} and ${a}).`, PACK_USAGE);
  }
  if (!pack) throw new ExperimentError('name a pack.', PACK_USAGE);
  if (!pilot) throw new ExperimentError('name the pilot to test with --pilot.', PACK_USAGE);
  return { pack, opts: { ...opts, pilot } };
}

try {
  const parsed = parseCli(process.argv.slice(2).filter((a) => a !== '--'));
  if (parsed === 'list') process.stdout.write(`${list()}\n`);
  else {
    const { verdict, markdown } = await runPack(parsed.pack, parsed.opts);
    process.stdout.write(markdown);
    process.exitCode = verdict.pass ? 0 : 1;
  }
} catch (e) {
  if (e instanceof ExperimentError) {
    process.stderr.write(e.message ? `pack: ${e.message}\n  next: ${e.hint}\n` : `${e.hint}\n`);
    process.exitCode = e.message ? 2 : 0;
  } else {
    process.stderr.write(`pack: ${(e as Error).message}\n  next: the flights that landed are saved; fix the problem and run the same command to resume.\n`);
    process.exitCode = 1;
  }
}
