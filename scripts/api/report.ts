// Writes api/frontier-fly.api.md, the record of everything frontier-fly promises to keep working
// (docs/API.md): the TypeScript entry points, the command line, the Python package and the file formats.
//
//   npm run api:report            rewrite the report
//   npm run api:report -- --check exit 1 if the committed report is out of date (CI's api job)
//
// The report is one line per declaration and one per member, so `git diff` shows exactly what changed and
// scripts/api/compat.mjs can tell an addition from a breaking change.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { classify, formatError, type ErrorKind } from '../cli/errors';
import { cliSurface } from '../cli/frontier-fly';
import { UsageError } from '../cli/args';
import { blankMission, missionToHash, MISSION_SCHEMA_VERSION } from '../../src/mission';
import { ACT_DIM, OBS_DIM, OBS_VERSION } from '../../src/shared/constants';
import { BENCH_VERSION } from '../../src/bench/tasks';
import { HARD_VERSION } from '../../src/bench/hard';
import { DRONES, DRONE_SCHEMA_VERSION } from '../../src/drone';
import { EXPERIMENT_SCHEMA_VERSION, SWEEP_OUTPUTS } from '../../src/sweep/experiment';
import { BUILT_IN_PACKS, PACK_SCHEMA_VERSION } from '../../src/packs/pack';
import { SHIPPED_CHECKPOINT_PATH, SHIPPED_POLICY_PATH } from '../../src/rl/checkpoint';
import { FLIGHT_COLUMNS, FLIGHT_FORMAT_VERSION } from '../../src/formats/flights';
import { FLIGHT_LOG_CHANNELS, FLIGHT_LOG_VERSION } from '../../src/formats/mcap';
import { tsSurface, TS_ENTRY_POINTS } from './typescript';
import { REPORT_PATH, renderReport, schemaLines, type ReportSection } from './lib';

const ROOT = join(import.meta.dirname, '..', '..');

/** Every kind of CLI error, so the report lists them all (a missing one is a type error here). */
const ERROR_KINDS: Record<ErrorKind, true> = { usage: true, environment: true, failure: true, internal: true };

function cliLines(): string[] {
  const cli = cliSurface();
  const lines: string[] = [];
  const opt = (name: string, kind: string) => `  --${name}${kind === 'flag' ? '' : kind === 'int' ? ' <n>' : ' <value>'}`;
  lines.push('global frontier-fly');
  for (const [name, kind] of Object.entries(cli.global).sort()) lines.push(opt(name, kind));
  lines.push('  --version');
  for (const [command, spec] of Object.entries(cli.commands).sort(([a], [b]) => (a < b ? -1 : 1))) {
    lines.push(`command ${command}`);
    for (const [name, kind] of Object.entries(spec.options).sort()) lines.push(opt(name, kind));
    for (const [name, values] of Object.entries(spec.values).sort()) for (const v of [...values].sort()) lines.push(`  --${name} ${v}`);
  }
  lines.push('exit-codes frontier-fly');
  for (const [name, code] of Object.entries(cli.exitCodes).sort((a, b) => a[1] - b[1])) lines.push(`  ${code} ${name}`);
  lines.push('env frontier-fly');
  for (const v of [...cli.env].sort()) lines.push(`  ${v}`);
  // The --json-errors line: its fields, read from a real error so the report follows the code.
  const sample = JSON.parse(formatError({ ...classify(new UsageError('x')), code: 'ENOENT' }, true, '0.0.0', 'stack')) as { error: Record<string, unknown> };
  lines.push('json-error frontier-fly');
  for (const key of Object.keys(sample.error).sort()) lines.push(`  error.${key}${key === 'code' || key === 'stack' ? '?' : ''}`);
  for (const kind of Object.keys(ERROR_KINDS).sort()) lines.push(`  error.kind ${kind}`);
  return lines;
}

function pythonLines(): { stable: string[]; experimental: string[] } {
  const script = join(ROOT, 'scripts', 'api', 'python_surface.py');
  let out: string;
  try {
    out = execFileSync(process.env.PYTHON ?? 'python3', ['-I', script, join(ROOT, 'python', 'frontierfly')], { encoding: 'utf8' });
  } catch (e) {
    throw new Error(`could not read the Python package's surface (${(e as Error).message.split('\n')[0]}). Install Python 3.10+ or set PYTHON to its path.`, { cause: e });
  }
  return JSON.parse(out) as { stable: string[]; experimental: string[] };
}

function formatLines(): string[] {
  const json = (path: string) => JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as unknown;
  return [
    'format mission-file',
    `  schemaVersion ${MISSION_SCHEMA_VERSION}`,
    ...schemaLines(json('src/mission/mission.schema.json')).map((l) => `  ${l}`),
    'format mission-link',
    // The share link of a fixed mission: any change to the encoding changes this line.
    `  #${missionToHash(blankMission(1))}`,
    'format qgc-plan',
    ...schemaLines(json('src/mission/export/qgc-plan.schema.json')).map((l) => `  ${l}`),
    'format checkpoint',
    `  obsVersion ${OBS_VERSION}`,
    `  obsDim ${OBS_DIM}`,
    `  actDim ${ACT_DIM}`,
    `  file ${SHIPPED_CHECKPOINT_PATH}`,
    `  file ${SHIPPED_POLICY_PATH}`,
    'format bench-results',
    `  BENCH_VERSION ${BENCH_VERSION}`,
    `  HARD_VERSION ${HARD_VERSION}`,
    ...schemaLines(json('src/formats/bench-result.schema.json')).map((l) => `  ${l}`),
    'format flight-table',
    `  version ${FLIGHT_FORMAT_VERSION}`,
    ...schemaLines(json('src/formats/flight.schema.json')).map((l) => `  ${l}`),
    `  csv columns ${FLIGHT_COLUMNS.join(',')}`,
    'format junit-report',
    ...junitLines().map((l) => `  ${l}`),
  ];
}

/** The JUnit report's shape, read from src/formats/junit.xsd: each element with its attributes and children, and the failure reasons. */
function junitLines(): string[] {
  const xsd = readFileSync(join(ROOT, 'src/formats/junit.xsd'), 'utf8');
  const lines: string[] = [];
  const stack: string[] = [];
  const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
  for (const [tag] of xsd.matchAll(/<\/?xs:(?:element|attribute)\b[^>]*>/g)) {
    if (tag.startsWith('</xs:element')) {
      stack.pop();
      continue;
    }
    const closed = tag.endsWith('/>');
    const parent = stack[stack.length - 1];
    if (tag.startsWith('<xs:attribute')) {
      lines.push(`${parent}@${attr(tag, 'name')} ${attr(tag, 'type') ?? ''}${attr(tag, 'use') === 'required' ? ' (required)' : ''}`);
      continue;
    }
    const name = attr(tag, 'name') ?? attr(tag, 'ref')!;
    const occurs = [attr(tag, 'minOccurs') === '0' ? 'optional' : '', attr(tag, 'maxOccurs') === 'unbounded' ? 'many' : ''].filter(Boolean).join(' ');
    lines.push(parent ? `${parent} > ${name}${occurs ? ` (${occurs})` : ''}${attr(tag, 'type') ? ` ${attr(tag, 'type')}` : ''}` : `element ${name}`);
    if (!closed && attr(tag, 'name')) stack.push(name);
  }
  const reasons = /<xs:pattern value="\(([^)]+)\)/.exec(xsd);
  if (reasons) lines.push(`failure reasons ${reasons[1]!.split('|').join(', ')}`);
  return lines;
}

/** Formats that may still change in a minor release: the drone file (src/drone, docs/DRONES.md), MCAP flight logs, sweep experiment files (docs/SWEEPS.md) and scenario packs (docs/PACKS.md). */
function experimentalFormatLines(): string[] {
  const json = (path: string) => JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as unknown;
  return [
    'format drone-file',
    `  schemaVersion ${DRONE_SCHEMA_VERSION}`,
    ...schemaLines(json('drones/drone.schema.json')).map((l) => `  ${l}`),
    `  built-in ${Object.keys(DRONES).join(', ')}`,
    'format flight-log (MCAP)',
    `  version ${FLIGHT_LOG_VERSION}`,
    ...Object.entries(FLIGHT_LOG_CHANNELS).map(([topic, schema]) => `  channel ${topic} ${schema} json`),
    'format sweep-experiment',
    `  schemaVersion ${EXPERIMENT_SCHEMA_VERSION}`,
    ...schemaLines(json('src/sweep/experiment.schema.json')).map((l) => `  ${l}`),
    `  outputs ${SWEEP_OUTPUTS.join(', ')}`,
    'format scenario-pack',
    `  schemaVersion ${PACK_SCHEMA_VERSION}`,
    ...schemaLines(json('src/packs/pack.schema.json')).map((l) => `  ${l}`),
    `  built-in ${BUILT_IN_PACKS.map((n) => `${n}@${(json(`packs/${n}.json`) as { version: string }).version}`).join(', ')}`,
  ];
}

/**
 * A GitHub Action's interface (action.yml for docs/GATE.md, crash-test/action.yml for docs/CRASH_TEST.md): every input with its default, every output. Read
 * with a few lines instead of a YAML library: action.yml keeps to two-space keys under `inputs:` and `outputs:`.
 */
function actionLines(file: string): string[] {
  const lines = readFileSync(join(ROOT, file), 'utf8').split('\n');
  const out: string[] = [];
  let block: 'inputs' | 'outputs' | null = null;
  let current: { name: string; fields: Record<string, string> } | null = null;
  const flush = () => {
    if (!current || !block) return;
    const f = current.fields;
    if (block === 'inputs') out.push(`input ${current.name}${f.required === 'true' ? ' (required)' : ''}${f.default !== undefined && f.default !== "''" ? ` default ${f.default}` : ''}`);
    else out.push(`output ${current.name}`);
    current = null;
  };
  for (const line of lines) {
    const top = /^([a-z-]+):/.exec(line);
    if (top) {
      flush();
      block = top[1] === 'inputs' || top[1] === 'outputs' ? top[1] : null;
      continue;
    }
    if (!block) continue;
    const key = /^ {2}([a-z][a-z0-9-]*):\s*$/.exec(line);
    if (key) {
      flush();
      current = { name: key[1]!, fields: {} };
      continue;
    }
    const field = /^ {4}(required|default):\s*(.*)$/.exec(line);
    if (field && current) current.fields[field[1]!] = field[2]!.trim();
  }
  flush();
  return out.map((l) => `  ${l}`);
}

function actionsLines(): string[] {
  return ['action alexnieves-cs/frontier-fly (composite)', ...actionLines('action.yml'), 'action alexnieves-cs/frontier-fly/crash-test (composite)', ...actionLines('crash-test/action.yml'), 'reusable workflow .github/workflows/gate.yml (inputs as the action, plus frontier-fly-ref, runs-on, timeout-minutes)'];
}

export function buildReport(): { text: string; errors: string[] } {
  const ts = tsSurface(ROOT, TS_ENTRY_POINTS);
  const py = pythonLines();
  const sections: ReportSection[] = [
    ...ts.sections.map((s) => ({ title: `TypeScript \`${s.entry.specifier}\``, tier: s.entry.tier, source: s.entry.file, lines: s.lines })),
    { title: 'Command line `frontier-fly`', tier: 'stable', source: 'scripts/cli/frontier-fly.ts', lines: cliLines() },
    { title: 'Python `frontierfly`', tier: 'stable', source: 'python/frontierfly/', lines: py.stable },
    { title: 'Python `frontierfly`', tier: 'experimental', source: 'python/frontierfly/', lines: py.experimental },
    { title: 'File formats', tier: 'stable', source: 'src/mission/*.schema.json, src/formats/, src/shared/constants.ts', lines: formatLines() },
    { title: 'File formats', tier: 'experimental', source: 'drones/drone.schema.json, src/formats/mcap.ts, src/sweep/experiment.schema.json, src/packs/pack.schema.json', lines: experimentalFormatLines() },
    { title: 'GitHub Action', tier: 'experimental', source: 'action.yml, crash-test/action.yml, .github/workflows/gate.yml', lines: actionsLines() },
  ];
  return { text: renderReport(sections), errors: ts.errors };
}

function main(): number {
  const check = process.argv.includes('--check');
  const { text, errors } = buildReport();
  if (errors.length) {
    process.stderr.write(`api:report: the stable API names types it does not export:\n${errors.map((e) => `  ${e}`).join('\n')}\n  next: export them from src/api/index.ts too (docs/API.md, "Every type a stable export names").\n`);
    return 1;
  }
  const path = join(ROOT, REPORT_PATH);
  if (check) {
    let committed = '';
    try {
      committed = readFileSync(path, 'utf8');
    } catch {
      /* missing: out of date */
    }
    if (committed === text) {
      process.stdout.write(`${REPORT_PATH} is up to date.\n`);
      return 0;
    }
    writeFileSync(path, text);
    process.stderr.write(
      `api:report: ${REPORT_PATH} is out of date: the public API changed.\n  next: run npm run api:report, review the diff, and commit it; if a stable line was removed or changed, see docs/API.md, "Changing the API".\n`,
    );
    try {
      process.stderr.write(execFileSync('git', ['diff', '--no-color', '--', REPORT_PATH], { cwd: ROOT, encoding: 'utf8' }));
    } catch {
      /* no git: the message above is enough */
    }
    return 1;
  }
  writeFileSync(path, text);
  process.stdout.write(`wrote ${REPORT_PATH}\n`);
  return 0;
}

process.exitCode = main();
