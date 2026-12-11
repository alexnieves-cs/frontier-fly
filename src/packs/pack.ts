/**
 * Scenario packs: named, versioned acceptance tests for someone else's autonomy code. A pack is a list of
 * scenarios (packs/*.json, src/packs/pack.schema.json); each flies the pilot on its own fixed seed block of one
 * track, with an optional drone change (a fault, wind), and passes when the pilot's score and crash share
 * fall inside the scenario's pass range. The pack passes when every scenario does.
 *
 * Every flight is deterministic, so the same pilot on the same pack version scores the same numbers on any
 * machine. Pass ranges are chosen on calibration seeds that the pack never flies (packRanges below), so a
 * pack's own seeds stay a clean sample. docs/PACKS.md is the guide.
 *
 * Pure: no file system, no clock. scripts/packs/run.ts flies the scenarios with the sweep runner and writes
 * the outputs.
 */
import packSchemaJson from './pack.schema.json';
import { validateJsonSchema, type JsonSchema } from '../mission/schemaValidate';
import { flightScore, scoreLabel, type Experiment, type SweepFlight, type SweepTrack } from '../sweep/experiment';
import { stratified, type Stat } from '../sweep/report';

/** Version of the pack file format (src/packs/pack.schema.json). */
export const PACK_SCHEMA_VERSION = 1;
export const packSchema = packSchemaJson as unknown as JsonSchema;

/** The packs this repository ships, in packs/<name>.json. */
export const BUILT_IN_PACKS = ['smoke', 'hazards', 'drift', 'faults'] as const;

export interface PackPass {
  minScore?: number;
  maxCrashRate?: number;
}

export interface PackScenario {
  id: string;
  label: string;
  why?: string;
  track: SweepTrack;
  tasks?: string[];
  seeds: { base: number; count: number };
  drone?: string;
  set?: Record<string, unknown>;
  pass: PackPass;
}

export interface PackReferenceScenario {
  score: number;
  crashRate: number;
  flights: number;
  pass?: boolean;
}

export interface PackReference {
  label?: string;
  frontierFly: string;
  pass?: boolean;
  scenarios: Record<string, PackReferenceScenario>;
}

export interface Pack {
  $schema?: string;
  schemaVersion: 1;
  name: string;
  version: string;
  title: string;
  description?: string;
  ranges?: string;
  scenarios: PackScenario[];
  reference?: Record<string, PackReference>;
}

export interface PackIssue {
  path: string;
  message: string;
}

export type PackValidation = { ok: true; pack: Pack; issues: [] } | { ok: false; issues: PackIssue[] };

/** Rules the schema cannot say. */
function ruleIssues(p: Pack): PackIssue[] {
  const out: PackIssue[] = [];
  const seen = new Set<string>();
  p.scenarios.forEach((s, i) => {
    if (seen.has(s.id)) out.push({ path: `scenarios[${i}].id`, message: `Two scenarios are named ${s.id}.` });
    seen.add(s.id);
    if (s.pass.minScore === undefined && s.pass.maxCrashRate === undefined) out.push({ path: `scenarios[${i}].pass`, message: 'Give minScore, maxCrashRate or both.' });
    if (s.tasks && new Set(s.tasks).size !== s.tasks.length) out.push({ path: `scenarios[${i}].tasks`, message: 'Lists a task twice.' });
  });
  for (const [pilot, ref] of Object.entries(p.reference ?? {})) {
    for (const id of Object.keys(ref.scenarios ?? {})) if (!seen.has(id)) out.push({ path: `reference.${pilot}.scenarios.${id}`, message: `The pack has no scenario ${id}.` });
  }
  return out;
}

/** Check a parsed pack file. Returns the pack, or every issue with the field it is about. */
export function validatePack(data: unknown): PackValidation {
  const issues = validateJsonSchema(data, packSchema).map((i) => ({ path: i.path, message: i.message }));
  if (issues.length) return { ok: false, issues };
  const pack = data as Pack;
  const rules = ruleIssues(pack);
  if (rules.length) return { ok: false, issues: rules };
  return { ok: true, pack, issues: [] };
}

/** The pilot as a pack names it in results: `<name>@<version>`. */
export function packId(p: Pick<Pack, 'name' | 'version'>): string {
  return `${p.name}@${p.version}`;
}

/**
 * The sweep experiment one scenario flies: the pilot on the scenario's seed block, with the scenario's drone
 * change as the one config. `pilot` and `drone` are passed through as given (the runner makes paths absolute).
 */
export function scenarioExperiment(p: Pack, s: PackScenario, pilot: string, opts: { seeds?: { base: number; count: number }; drone?: string } = {}): Experiment {
  const drone = opts.drone ?? s.drone;
  const changed = drone !== undefined || s.set !== undefined;
  return {
    schemaVersion: 1,
    name: `${p.name}-${s.id}`.slice(0, 64),
    title: `${p.title}: ${s.label}`,
    description: `Scenario ${s.id} of pack ${packId(p)}.${s.why ? ` ${s.why}` : ''}`,
    track: s.track,
    ...(s.tasks ? { tasks: [...s.tasks] } : {}),
    seeds: { ...(opts.seeds ?? s.seeds) },
    pilots: [pilot],
    ...(changed ? { configs: [{ name: s.id, label: s.label, ...(drone !== undefined ? { drone } : {}), ...(s.set !== undefined ? { set: structuredClone(s.set) } : {}) }] } : {}),
  };
}

/** Where the calibration flights of a scenario come from: the block 20,000 below its own (seed ledger, C6). */
export const CALIBRATION_OFFSET = 20000;

export interface ScenarioResult {
  id: string;
  label: string;
  track: SweepTrack;
  flights: number;
  expected: number;
  score: Stat;
  crashed: number;
  crashRate: number;
  /** Mean flight score per task, by task id. */
  tasks: Record<string, number>;
  pass: PackPass;
  checks: PackCheck[];
  ok: boolean;
}

export type PackCheckId = 'complete' | 'min-score' | 'crash-rate';

export interface PackCheck {
  id: PackCheckId;
  ok: boolean;
  value: number;
  limit: number;
  message: string;
}

export interface PackVerdict {
  pack: string;
  title: string;
  pilot: string;
  frontierFly: string;
  pass: boolean;
  scenarios: ScenarioResult[];
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;

/** Score one scenario's flights against its pass range. `tasks` is the track's task order, flown tasks only. */
export function scoreScenario(s: PackScenario, tasks: readonly string[], flights: readonly SweepFlight[]): ScenarioResult {
  const score = (f: SweepFlight) => flightScore(s.track, f as unknown as Record<string, unknown>);
  const groups = tasks.map((t) => flights.filter((f) => f.task === t).sort((a, b) => a.seed - b.seed).map(score));
  const stat = stratified(groups, `pack:${s.id}`);
  const perTask: Record<string, number> = {};
  tasks.forEach((t, i) => {
    const g = groups[i]!;
    if (g.length) perTask[t] = g.reduce((a, b) => a + b, 0) / g.length;
  });
  const crashed = flights.filter((f) => f.crashed === true).length;
  const crashRate = flights.length ? crashed / flights.length : 0;
  const expected = tasks.length * s.seeds.count;
  const checks: PackCheck[] = [];
  checks.push({ id: 'complete', ok: flights.length === expected, value: flights.length, limit: expected, message: flights.length === expected ? `all ${expected} flights flown` : `${flights.length} of ${expected} flights flown` });
  const label = scoreLabel(s.track);
  if (s.pass.minScore !== undefined) {
    const ok = stat.mean >= s.pass.minScore - 1e-12;
    checks.push({ id: 'min-score', ok, value: stat.mean, limit: s.pass.minScore, message: `${label} ${pct(stat.mean)} ${ok ? '>=' : '<'} ${pct(s.pass.minScore)}` });
  }
  if (s.pass.maxCrashRate !== undefined) {
    const ok = crashRate <= s.pass.maxCrashRate + 1e-12;
    checks.push({ id: 'crash-rate', ok, value: crashRate, limit: s.pass.maxCrashRate, message: `${crashed} of ${flights.length} flights crashed (${pct(crashRate)}) ${ok ? '<=' : '>'} ${pct(s.pass.maxCrashRate)}` });
  }
  return { id: s.id, label: s.label, track: s.track, flights: flights.length, expected, score: stat, crashed, crashRate, tasks: perTask, pass: { ...s.pass }, checks, ok: checks.every((c) => c.ok) };
}

/** The pack's verdict from each scenario's result: it passes when every scenario does. */
export function packVerdict(p: Pack, pilot: string, frontierFly: string, results: readonly ScenarioResult[]): PackVerdict {
  return { pack: packId(p), title: p.title, pilot, frontierFly, pass: results.length === p.scenarios.length && results.every((r) => r.ok), scenarios: [...results] };
}

function rangeText(pass: PackPass): string {
  const parts: string[] = [];
  if (pass.minScore !== undefined) parts.push(`score >= ${pct(pass.minScore)}`);
  if (pass.maxCrashRate !== undefined) parts.push(`crashes <= ${pct(pass.maxCrashRate)}`);
  return parts.join(', ');
}

const mdEsc = (s: string) => s.replace(/\|/g, '\\|');

/** The verdict as Markdown: a CI job summary, a pull request comment or a file to keep with the code. */
export function packMarkdown(v: PackVerdict, opts: { reportHint?: string; command?: string } = {}): string {
  const failed = v.scenarios.filter((s) => !s.ok).length;
  const lines = [
    `### ${v.pass ? 'PASS' : 'FAIL'}: scenario pack ${v.pack}`,
    '',
    `${mdEsc(v.title)}. Pilot \`${v.pilot}\`, frontier-fly ${v.frontierFly}. ${v.pass ? `All ${v.scenarios.length} scenarios inside their pass ranges.` : `${failed} of ${v.scenarios.length} scenarios outside their pass ranges.`}`,
    '',
    '| Scenario | Flights | Score (95% CI) | Crashed | Pass range | Result |',
    '| --- | ---: | ---: | ---: | --- | --- |',
    ...v.scenarios.map((s) => `| ${mdEsc(s.label)} (\`${s.id}\`) | ${s.flights}${s.flights === s.expected ? '' : ` of ${s.expected}`} | ${pct(s.score.mean)} (${pct(s.score.ci[0])} to ${pct(s.score.ci[1])}) | ${s.crashed} (${pct(s.crashRate)}) | ${rangeText(s.pass)} | ${s.ok ? 'pass' : `**fail**: ${s.checks.filter((c) => !c.ok).map((c) => c.message).join('; ')}`} |`),
    '',
  ];
  if (opts.reportHint) lines.push(opts.reportHint, '');
  if (opts.command) lines.push(`Run it again: \`${opts.command}\``, '');
  return lines.join('\n');
}

function xmlEsc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The verdict as a JUnit XML report (src/formats/junit.xsd): one test case per scenario and rule. Failure
 * types are the schema's own: `crash` for the crash rule, `below-threshold` for the score and completeness rules.
 */
export function packJunit(v: PackVerdict): string {
  const cases = v.scenarios.flatMap((s) => s.checks.map((c) => ({ s, c })));
  const failures = cases.filter((x) => !x.c.ok).length;
  const props: [string, string][] = [
    ['pack', v.pack],
    ['pilot', v.pilot],
    ['frontier-fly', v.frontierFly],
    ['verdict', v.pass ? 'pass' : 'fail'],
    ...v.scenarios.map((s) => [`score.${s.id}`, String(s.score.mean)] as [string, string]),
  ];
  const body = cases.flatMap(({ s, c }) => {
    const open = `    <testcase name="${xmlEsc(`${s.id} ${c.id}`)}" classname="${xmlEsc(`frontierfly.pack.${v.pack.split('@')[0]}`)}" time="0.00">`;
    const sysout = `      <system-out>${xmlEsc(c.message)}</system-out>`;
    return c.ok ? [open, sysout, '    </testcase>'] : [open, `      <failure type="${c.id === 'crash-rate' ? 'crash' : 'below-threshold'}" message="${xmlEsc(c.message)}"/>`, sysout, '    </testcase>'];
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="FrontierFly scenario pack" tests="${cases.length}" failures="${failures}" errors="0" skipped="0" time="0.00">`,
    `  <testsuite name="${xmlEsc(`${v.pack} / ${v.pilot}`)}" tests="${cases.length}" failures="${failures}" errors="0" skipped="0" time="0.00">`,
    '    <properties>',
    ...props.map(([k, val]) => `      <property name="${xmlEsc(k)}" value="${xmlEsc(val)}"/>`),
    '    </properties>',
    ...body,
    '  </testsuite>',
    '</testsuites>',
    '',
  ].join('\n');
}

/**
 * Pass ranges from calibration flights, by the rule every shipped pack uses (docs/PACKS.md). Two bars:
 *
 * - minScore, from the score bar (the nearest-frontier explorer, Yamauchi 1997): its calibration score, less
 *   two standard errors of a mean over the pack's own flights (stratified by task), rounded down to a whole
 *   point. A pilot exactly as good as the bar fails about one time in forty on a fresh seed block; a better one
 *   rarely does. Passing says "explores at least as well as classic frontier exploration".
 * - maxCrashRate, from the safety bar (the view-first planner): its calibration crash share plus two standard
 *   errors of a share over the pack's flights, rounded up to a whole point. A clean calibration counts as one
 *   crash in its flights, so one unlucky crash is not fatal on its own. Passing says "about as safe as the
 *   reference planner".
 *
 * `count` is the pack's seeds per task.
 */
export function packRanges(track: SweepTrack, tasks: readonly string[], scoreBar: readonly SweepFlight[], safetyBar: readonly SweepFlight[], count: number): Required<PackPass> & { barScore: number; barCrashRate: number } {
  const score = (f: SweepFlight) => flightScore(track, f as unknown as Record<string, unknown>);
  const groups = tasks.map((t) => scoreBar.filter((f) => f.task === t).map(score)).filter((g) => g.length);
  const T = groups.length;
  const mean = groups.reduce((a, g) => a + g.reduce((x, y) => x + y, 0) / g.length, 0) / Math.max(1, T);
  // Variance of a mean of task means, each task flown `count` times: (1 / T^2) sum s_t^2 / count.
  let v = 0;
  for (const g of groups) {
    const m = g.reduce((a, b) => a + b, 0) / g.length;
    const s2 = g.length > 1 ? g.reduce((a, b) => a + (b - m) ** 2, 0) / (g.length - 1) : 0;
    v += s2 / count;
  }
  const se = Math.sqrt(v) / Math.max(1, T);
  const minScore = Math.max(0, Math.floor(100 * (mean - 2 * se) + 1e-9) / 100);
  const n = safetyBar.length;
  const crashed = safetyBar.filter((f) => f.crashed === true).length;
  const rate = n ? crashed / n : 0;
  const p = Math.max(rate, n ? 1 / n : 0);
  const flights = tasks.length * count;
  const maxCrashRate = Math.min(1, Math.ceil(100 * (rate + 2 * Math.sqrt((p * (1 - p)) / Math.max(1, flights))) - 1e-9) / 100);
  return { minScore, maxCrashRate, barScore: mean, barCrashRate: rate };
}
