/**
 * The CI gate: a team's pilot flies a sweep on every pull request, and the build fails when it got worse.
 *
 * A gate compares the candidate's flights with a baseline's, flight by flight: the same config, task, seed
 * and plan flown both ways. Every flight is deterministic, so a change that does not change how the drone
 * flies scores a difference of exactly zero, and any difference the gate reports comes from the change, not
 * from noise in the run. What it cannot remove is seed sampling: a few dozen seeds are a sample of the
 * buildings a planner meets, which is why the gate also reports a 95% bootstrap interval on the difference.
 *
 * The baseline is usually the same pilot at the pull request's base commit (the Action flies both); it can
 * also be another pilot in the same sweep (a floor: "never fall more than 2 points behind the reference
 * planner") or flights saved from an earlier sweep. docs/GATE.md is the guide; the rules are the `gate`
 * block of the experiment file (src/sweep/experiment.schema.json).
 *
 * Pure: no file system, no clock. scripts/sweep/gate.ts flies the sweeps and writes the outputs.
 */
import { SAFE_COLLISIONS } from '../bench/tasks';
import { flightScore, scoreLabel, type SweepFlight, type SweepTrack } from './experiment';
import { stratified, type Stat } from './report';

/** The gate block of an experiment file. Every field is optional. */
export interface GateRules {
  /** The pilot under test, as the experiment's `pilots` lists it. Default: the first pilot file, else the first pilot. */
  pilot?: string;
  /** What it is compared with: `base` (the same pilot at the base commit), another pilot of the experiment, a flights.jsonl file or sweep folder, or `none`. Default `base`. */
  against?: string;
  /** Largest drop in score allowed, on the 0 to 1 scale (0.02 = 2 points). Default 0.02. */
  maxDrop?: number;
  /** Largest drop allowed on any one task. Default: no per-task limit. */
  maxTaskDrop?: number;
  /** More crashed flights than the baseline allowed. Default 0. */
  maxCrashRise?: number;
  /** Lowest score the candidate may have, whatever the baseline. Default: none. */
  minScore?: number;
  /** Most crashed flights the candidate may have, as a share of its flights (0 to 1). Default: none. */
  maxCrashRate?: number;
}

/** The limits a gate applies when the experiment file and the command line set none. */
export const GATE_DEFAULTS = { maxDrop: 0.02, maxCrashRise: 0 } as const;

/** The numeric rules, after defaults. */
export interface GateLimits {
  maxDrop: number;
  maxCrashRise: number;
  maxTaskDrop?: number;
  minScore?: number;
  maxCrashRate?: number;
}

export function gateLimits(rules: GateRules = {}): GateLimits {
  const out: GateLimits = { maxDrop: rules.maxDrop ?? GATE_DEFAULTS.maxDrop, maxCrashRise: rules.maxCrashRise ?? GATE_DEFAULTS.maxCrashRise };
  if (rules.maxTaskDrop !== undefined) out.maxTaskDrop = rules.maxTaskDrop;
  if (rules.minScore !== undefined) out.minScore = rules.minScore;
  if (rules.maxCrashRate !== undefined) out.maxCrashRate = rules.maxCrashRate;
  return out;
}

export type GateCheckId = 'drop' | 'task-drop' | 'crash-rise' | 'min-score' | 'crash-rate';

/** One rule applied to one config (and, for task-drop, one task). */
export interface GateCheck {
  id: GateCheckId;
  config: string;
  task?: string;
  ok: boolean;
  /** What was measured: a score difference, a score, a count of crashes or a crash share. */
  value: number;
  limit: number;
  message: string;
}

/** One flight that scored differently, for the "biggest changes" list. */
export interface GateFlightChange {
  config: string;
  task: string;
  seed: number;
  plan?: string;
  candidate: number;
  baseline: number;
  candidateCrashed: boolean;
  baselineCrashed: boolean;
}

/** The candidate against its baseline on one config. */
export interface GateRow {
  config: string;
  candidate: Stat;
  candidateCrashed: number;
  candidateSafe: number;
  flights: number;
  baseline?: Stat;
  baselineCrashed?: number;
  /** Paired flights: the same task, seed and plan flown both ways. */
  pairs: number;
  diff?: Stat;
  better: number;
  worse: number;
  /** Mean paired difference per task. */
  taskDiffs: Record<string, number>;
  /** Candidate flights the baseline did not fly (a changed experiment, or a first run). */
  unpaired: number;
}

export interface GateVerdict {
  pass: boolean;
  track: SweepTrack;
  scoreLabel: string;
  pilot: string;
  /** What the candidate was compared with, in words; null when nothing was. */
  against: string | null;
  limits: GateLimits;
  rows: GateRow[];
  checks: GateCheck[];
  /** The flights whose score changed most, worst first (at most 10). */
  changes: GateFlightChange[];
  notes: string[];
}

export interface GateInput {
  track: SweepTrack;
  /** Task ids in the track's order. */
  tasks: readonly string[];
  /** Config names in the experiment's order. */
  configs: readonly string[];
  pilot: string;
  candidate: readonly SweepFlight[];
  /** The baseline's flights, or null when there is nothing to compare with. Their pilot is ignored: they pair by config, task, seed and plan. */
  baseline: readonly SweepFlight[] | null;
  /** What the baseline is, in words (`main at 1a2b3c4`, `planner`). */
  against: string | null;
  rules?: GateRules;
  notes?: readonly string[];
}

const pairKey = (f: { config?: unknown; task: string; seed: number; plan?: unknown }) => `${String(f.config ?? '')}|${f.task}|${f.seed}|${String(f.plan ?? '')}`;
const pts = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)}`;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** Compare the candidate's flights with the baseline's under the rules. Deterministic: the same flights give the same verdict. */
export function evaluateGate(input: GateInput): GateVerdict {
  const { track, tasks, configs } = input;
  const limits = gateLimits(input.rules);
  const score = (f: SweepFlight) => flightScore(track, f as unknown as Record<string, unknown>);
  const notes = [...(input.notes ?? [])];
  const base = input.baseline ? new Map(input.baseline.map((f) => [pairKey(f), f])) : null;
  const rows: GateRow[] = [];
  const checks: GateCheck[] = [];
  const changes: GateFlightChange[] = [];
  const byTask = (fs: readonly SweepFlight[], v: (f: SweepFlight) => number) => tasks.map((t) => fs.filter((f) => f.task === t).map(v));

  for (const config of configs) {
    const cand = input.candidate.filter((f) => f.config === config);
    if (!cand.length) continue;
    const row: GateRow = {
      config,
      candidate: stratified(byTask(cand, score), `gate|candidate|${config}`),
      candidateCrashed: cand.filter((f) => f.crashed === true).length,
      candidateSafe: cand.filter((f) => typeof f.collisions === 'number' && f.collisions <= SAFE_COLLISIONS).length,
      flights: cand.length,
      pairs: 0,
      better: 0,
      worse: 0,
      taskDiffs: {},
      unpaired: 0,
    };
    if (base) {
      const paired: SweepFlight[] = [];
      const twins: SweepFlight[] = [];
      for (const f of cand) {
        const b = base.get(pairKey(f));
        if (!b) {
          row.unpaired++;
          continue;
        }
        paired.push(f);
        twins.push(b);
      }
      row.pairs = paired.length;
      if (paired.length) {
        const diffs = paired.map((f, i) => score(f) - score(twins[i]!));
        row.better = diffs.filter((d) => d > 1e-9).length;
        row.worse = diffs.filter((d) => d < -1e-9).length;
        row.baseline = stratified(byTask(twins, score), `gate|baseline|${config}`);
        row.baselineCrashed = twins.filter((f) => f.crashed === true).length;
        const diffByTask = tasks.map((t) => diffs.filter((_, i) => paired[i]!.task === t));
        row.diff = stratified(diffByTask, `gate|diff|${config}`);
        tasks.forEach((t, i) => {
          const d = diffByTask[i]!;
          if (d.length) row.taskDiffs[t] = d.reduce((a, b) => a + b, 0) / d.length;
        });
        paired.forEach((f, i) => {
          const b = twins[i]!;
          if (Math.abs(diffs[i]!) > 1e-9 || (f.crashed === true) !== (b.crashed === true)) {
            changes.push({ config, task: f.task, seed: f.seed, ...(f.plan === undefined || f.plan === null ? {} : { plan: String(f.plan) }), candidate: score(f), baseline: score(b), candidateCrashed: f.crashed === true, baselineCrashed: b.crashed === true });
          }
        });
      }
      if (row.unpaired) notes.push(`${config}: ${row.unpaired} of ${row.flights} flights have no twin in the baseline (the experiment changed, or the baseline is partial); the comparison uses the ${row.pairs} that do.`);
    }
    rows.push(row);

    // Rules against the baseline: they need paired flights.
    if (row.diff && row.baseline && row.baselineCrashed !== undefined) {
      const drop = row.diff.mean;
      checks.push({ id: 'drop', config, ok: drop >= -limits.maxDrop - 1e-12, value: drop, limit: -limits.maxDrop, message: `score ${pts(drop)} pts against the baseline (95% interval ${pts(row.diff.ci[0])} to ${pts(row.diff.ci[1])}); allowed down to ${pts(-limits.maxDrop)}` });
      if (limits.maxTaskDrop !== undefined) {
        for (const t of tasks) {
          const d = row.taskDiffs[t];
          if (d === undefined) continue;
          checks.push({ id: 'task-drop', config, task: t, ok: d >= -limits.maxTaskDrop - 1e-12, value: d, limit: -limits.maxTaskDrop, message: `${t}: ${pts(d)} pts; allowed down to ${pts(-limits.maxTaskDrop)}` });
        }
      }
      const pairedCrashes = changes.filter((c) => c.config === config);
      const rise = pairedCrashes.filter((c) => c.candidateCrashed).length - pairedCrashes.filter((c) => c.baselineCrashed).length;
      checks.push({ id: 'crash-rise', config, ok: rise <= limits.maxCrashRise, value: rise, limit: limits.maxCrashRise, message: `${rise > 0 ? `${rise} more` : rise < 0 ? `${-rise} fewer` : 'no more'} crashed flight${Math.abs(rise) === 1 ? '' : 's'} than the baseline on the same flights; ${limits.maxCrashRise} more allowed` });
    }
    // Rules on the candidate alone.
    if (limits.minScore !== undefined) {
      const s = row.candidate.mean;
      checks.push({ id: 'min-score', config, ok: s >= limits.minScore - 1e-12, value: s, limit: limits.minScore, message: `score ${pct(s)}; at least ${pct(limits.minScore)} needed` });
    }
    if (limits.maxCrashRate !== undefined) {
      const rate = row.candidateCrashed / row.flights;
      checks.push({ id: 'crash-rate', config, ok: rate <= limits.maxCrashRate + 1e-12, value: rate, limit: limits.maxCrashRate, message: `${row.candidateCrashed} of ${row.flights} flights crashed (${pct(rate)}); at most ${pct(limits.maxCrashRate)} allowed` });
    }
  }
  if (!input.candidate.length) notes.push('The candidate flew no flights.');
  if (base && rows.every((r) => r.pairs === 0) && input.candidate.length) notes.push('The baseline has none of these flights, so nothing was compared with it: only the rules on the candidate alone (minScore, maxCrashRate) applied.');
  if (!base && !input.notes?.length) notes.push(input.against === null ? 'No baseline: only the rules on the candidate alone (minScore, maxCrashRate) applied.' : `No baseline flights for ${input.against}: only the rules on the candidate alone applied.`);
  changes.sort((a, b) => a.candidate - a.baseline - (b.candidate - b.baseline) || Number(b.candidateCrashed) - Number(a.candidateCrashed) || (pairKey({ ...a, config: a.config }) < pairKey({ ...b, config: b.config }) ? -1 : 1));
  return { pass: checks.every((c) => c.ok) && input.candidate.length > 0, track, scoreLabel: scoreLabel(track), pilot: input.pilot, against: input.against, limits, rows, checks, changes: changes.slice(0, 10), notes };
}

const mdEsc = (s: string) => s.replace(/[|\\`*_<>[\]]/g, (c) => `\\${c}`);

/** The verdict as GitHub-flavoured Markdown, for the job summary or a pull request comment. */
export function gateMarkdown(v: GateVerdict, opts: { reportHint?: string; command?: string } = {}): string {
  const out: string[] = [];
  const failed = v.checks.filter((c) => !c.ok);
  out.push(`## ${v.pass ? '✅' : '❌'} FrontierFly gate ${v.pass ? 'passed' : 'failed'}: ${mdEsc(v.pilot)}`);
  out.push('');
  out.push(`${v.track} track, ${v.scoreLabel}. ${v.against ? `Compared with **${mdEsc(v.against)}**, flight by flight (same config, task, seed and plan).` : 'No baseline.'}`);
  if (failed.length) {
    out.push('');
    for (const c of failed) out.push(`- **${c.config}${c.task ? ` / ${c.task}` : ''}**: ${mdEsc(c.message)}`);
  }
  out.push('');
  out.push('| Config | Score | Baseline | Difference | 95% interval | Better / worse | Crashed |');
  out.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const r of v.rows) {
    const crashed = r.baselineCrashed === undefined ? `${r.candidateCrashed}/${r.flights}` : `${r.candidateCrashed}/${r.flights} (was ${r.baselineCrashed})`;
    out.push(`| ${mdEsc(r.config)} | ${pct(r.candidate.mean)} | ${r.baseline ? pct(r.baseline.mean) : '–'} | ${r.diff ? `${pts(r.diff.mean)} pts` : '–'} | ${r.diff ? `${pts(r.diff.ci[0])} to ${pts(r.diff.ci[1])}` : '–'} | ${r.pairs ? `${r.better} / ${r.worse} of ${r.pairs}` : '–'} | ${crashed} |`);
  }
  if (v.checks.length) {
    out.push('');
    out.push('<details><summary>Every rule</summary>');
    out.push('');
    for (const c of v.checks) out.push(`- ${c.ok ? '✅' : '❌'} \`${c.id}\` ${mdEsc(c.config)}${c.task ? ` / ${mdEsc(c.task)}` : ''}: ${mdEsc(c.message)}`);
    out.push('');
    out.push('</details>');
  }
  if (v.changes.length) {
    out.push('');
    out.push('<details><summary>Flights that changed most</summary>');
    out.push('');
    out.push('| Config | Task | Seed | Baseline | Now | Change |');
    out.push('| --- | --- | ---: | ---: | ---: | ---: |');
    for (const c of v.changes) out.push(`| ${mdEsc(c.config)} | ${mdEsc(c.task)}${c.plan ? ` (${mdEsc(c.plan)})` : ''} | ${c.seed} | ${pct(c.baseline)}${c.baselineCrashed ? ' crashed' : ''} | ${pct(c.candidate)}${c.candidateCrashed ? ' crashed' : ''} | ${pts(c.candidate - c.baseline)} pts |`);
    out.push('');
    out.push('</details>');
  }
  for (const n of v.notes) out.push('', `> ${mdEsc(n)}`);
  if (opts.reportHint) out.push('', opts.reportHint);
  if (opts.command) out.push('', `Reproduce: \`${opts.command}\` from a frontier-fly checkout. Every flight is deterministic.`);
  out.push('');
  return out.join('\n');
}

function xmlEsc(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The verdict as a JUnit XML report (src/formats/junit.xsd): one test case per rule and config, so CI test views
 * list each one. The case name carries the rule; the failure type is the schema's own (`crash` for the crash
 * rules, `below-threshold` for the score rules).
 */
export function gateJunit(v: GateVerdict): string {
  const failures = v.checks.filter((c) => !c.ok).length;
  const props: [string, string][] = [
    ['pilot', v.pilot],
    ['track', v.track],
    ['against', v.against ?? 'none'],
    ['verdict', v.pass ? 'pass' : 'fail'],
    ...v.rows.map((r) => [`score.${r.config}`, String(r.candidate.mean)] as [string, string]),
  ];
  const cases = v.checks.flatMap((c) => {
    const open = `    <testcase name="${xmlEsc(`${c.id} ${c.config}${c.task ? ` ${c.task}` : ''}`)}" classname="${xmlEsc(`frontierfly.gate.${v.track}`)}" time="0.00">`;
    const sysout = `      <system-out>${xmlEsc(c.message)}</system-out>`;
    return c.ok ? [open, sysout, '    </testcase>'] : [open, `      <failure type="${c.id === 'crash-rise' || c.id === 'crash-rate' ? 'crash' : 'below-threshold'}" message="${xmlEsc(c.message)}"/>`, sysout, '    </testcase>'];
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="FrontierFly gate" tests="${v.checks.length}" failures="${failures}" errors="0" skipped="0" time="0.00">`,
    `  <testsuite name="${xmlEsc(`gate / ${v.pilot}`)}" tests="${v.checks.length}" failures="${failures}" errors="0" skipped="0" time="0.00">`,
    '    <properties>',
    ...props.map(([k, val]) => `      <property name="${xmlEsc(k)}" value="${xmlEsc(val)}"/>`),
    '    </properties>',
    ...cases,
    '  </testsuite>',
    '</testsuites>',
    '',
  ].join('\n');
}
