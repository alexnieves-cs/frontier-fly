/**
 * Collects PX4 and ArduPilot flight check reports into docs/autopilot-flight-check.json
 * and the results table in docs/AUTOPILOTS.md.
 *
 *   npx vite-node scripts/px4/report.ts -- [--sih DIR] [--bridge DIR] [--browser DIR]
 *       [--ardupilot DIR] [--ardupilot-bridge DIR] [--write]
 *   npx vite-node scripts/px4/report.ts -- --check
 *
 * Each DIR is an OUT_DIR from run-check.sh or run-browser-check.sh. For the
 * runs on frontier-fly's physics, the sim's own true track (<id>.truth.json,
 * from `frontier-fly autopilot`) is compared with the autopilot's position
 * estimate, which says how well its estimator converged on the simulated
 * sensors. --write replaces the rows of the runs given and keeps the others.
 * --check (CI) only verifies that the table matches the committed JSON.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const JSON_PATH = 'docs/autopilot-flight-check.json';
const DOC_PATH = 'docs/AUTOPILOTS.md';
const START = '<!-- autopilot-results:start -->';
const END = '<!-- autopilot-results:end -->';

interface Check {
  id: string;
  ok: boolean;
  value: unknown;
  p95?: number;
}

interface FlightReport {
  autopilot?: 'px4' | 'ardupilot';
  id: string;
  label: string | null;
  ok: boolean;
  checks: Check[];
  flightSec: number;
  estimatedSec: number;
  waypoints: number;
  armedAtBootSec: number;
  track: [number, number, number, number][];
}

interface Truth {
  track: [number, number, number, number, number][];
  minTreeClearanceM: number | null;
  touchdownSpeedMps: number;
}

export interface Row {
  run: Run;
  id: string;
  label: string;
  ok: boolean;
  failed: string[];
  waypoints: string;
  routeMaxM: number;
  routeP95M: number;
  altErrM: number;
  fenceMarginM: number | null;
  landM: number;
  flightSec: number;
  estimatedSec: number;
  /** The autopilot's estimate against the sim's true position (runs on frontier-fly's physics only). */
  estErrP95M: number | null;
  estErrMaxM: number | null;
  minTreeClearanceM: number | null;
}

function value(r: FlightReport, id: string): Check | undefined {
  return r.checks.find((c) => c.id === id);
}

const RUNS = ['sih', 'bridge', 'browser', 'ardupilot', 'ardupilot-bridge'] as const;
type Run = (typeof RUNS)[number];

function estimateError(r: FlightReport, truth: Truth): { p95: number; max: number } | null {
  // PX4's clock is the sim's sensor clock, which starts at 1 s (src/px4/session.ts). ArduPilot's clock
  // advances only by the physics steps frontier-fly sends it, from 0.
  const clockStart = r.autopilot === 'ardupilot' ? 0 : 1;
  const t = truth.track;
  if (t.length < 2) return null;
  const errs: number[] = [];
  for (const [rel, e, n] of r.track) {
    const simT = rel + r.armedAtBootSec - clockStart;
    const i = t.findIndex((row) => row[0] >= simT);
    if (i <= 0) continue;
    const a = t[i - 1]!;
    const b = t[i]!;
    const k = (simT - a[0]) / Math.max(1e-6, b[0] - a[0]);
    const te = a[1] + (b[1] - a[1]) * k;
    const tn = a[2] + (b[2] - a[2]) * k;
    errs.push(Math.hypot(e - te, n - tn));
  }
  if (!errs.length) return null;
  errs.sort((x, y) => x - y);
  return { p95: errs[Math.floor(0.95 * (errs.length - 1))]!, max: errs[errs.length - 1]! };
}

function collect(dir: string, run: Row['run']): Row[] {
  const rows: Row[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.truth.json')).sort()) {
    const r = JSON.parse(readFileSync(join(dir, file), 'utf8')) as FlightReport;
    if (!r.checks) continue;
    const truthFile = join(dir, file.replace(/\.json$/u, '.truth.json'));
    const truth = existsSync(truthFile) ? (JSON.parse(readFileSync(truthFile, 'utf8')) as Truth) : null;
    const est = truth ? estimateError(r, truth) : null;
    const route = value(r, 'route');
    rows.push({
      run,
      id: r.id,
      label: r.label ?? r.id,
      ok: r.ok,
      failed: r.checks.filter((c) => !c.ok).map((c) => c.id),
      waypoints: String(value(r, 'waypoints')?.value ?? ''),
      routeMaxM: Number(route?.value ?? NaN),
      routeP95M: Number(route?.p95 ?? NaN),
      altErrM: Number(value(r, 'altitude')?.value ?? NaN),
      fenceMarginM: (value(r, 'fence')?.value as number | null) ?? null,
      landM: Number(value(r, 'landed')?.value ?? NaN),
      flightSec: r.flightSec,
      estimatedSec: r.estimatedSec,
      estErrP95M: est ? +est.p95.toFixed(2) : null,
      estErrMaxM: est ? +est.max.toFixed(2) : null,
      minTreeClearanceM: truth?.minTreeClearanceM ?? null,
    });
  }
  return rows;
}

const RUN_NAMES: Record<Run, string> = {
  sih: "PX4 on PX4's own simulator (SIH)",
  bridge: 'PX4 on frontier-fly physics, headless',
  browser: 'PX4 on the frontier-fly page in Chromium',
  ardupilot: "ArduPilot on ArduPilot's own simulator",
  'ardupilot-bridge': 'ArduPilot on frontier-fly physics, headless',
};

function fmt(n: number | null, digits = 1): string {
  return n === null || !Number.isFinite(n) ? '–' : n.toFixed(digits);
}

export function table(rows: Row[]): string {
  const lines = [
    '| Simulator | Plan | Result | Waypoints | Off route, max / p95 (m) | Height error (m) | Fence margin (m) | Landed from target (m) | Flight (s, plan estimate) | Autopilot estimate vs truth, p95 / max (m) | Closest tree (m) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const r of rows) {
    lines.push(
      `| ${RUN_NAMES[r.run]} | ${r.label} | ${r.ok ? 'pass' : `**fail** (${r.failed.join(', ')})`} | ${r.waypoints} | ` +
        `${fmt(r.routeMaxM, 2)} / ${fmt(r.routeP95M, 2)} | ${fmt(r.altErrM, 2)} | ${fmt(r.fenceMarginM, 2)} | ${fmt(r.landM, 2)} | ` +
        `${fmt(r.flightSec, 0)} (${fmt(r.estimatedSec, 0)}) | ` +
        `${r.estErrP95M === null ? '–' : `${fmt(r.estErrP95M, 2)} / ${fmt(r.estErrMaxM, 2)}`} | ${fmt(r.minTreeClearanceM, 1)} |`,
    );
  }
  return lines.join('\n');
}

function replaceBlock(doc: string, body: string): string {
  const a = doc.indexOf(START);
  const b = doc.indexOf(END);
  if (a < 0 || b < a) throw new Error(`${DOC_PATH} has no ${START} ... ${END} block`);
  return `${doc.slice(0, a + START.length)}\n${body}\n${doc.slice(b)}`;
}

if (args.includes('--check')) {
  const saved = JSON.parse(readFileSync(JSON_PATH, 'utf8')) as { rows: Row[] };
  const doc = readFileSync(DOC_PATH, 'utf8');
  if (replaceBlock(doc, table(saved.rows)) !== doc) {
    console.error(`${DOC_PATH} is out of date with ${JSON_PATH}: run scripts/px4/report.ts with --write`);
    process.exit(1);
  }
  console.log(`${DOC_PATH} matches ${JSON_PATH}`);
} else {
  const fresh: Row[] = [];
  const given = RUNS.filter((run) => opt(run) !== undefined);
  for (const run of given) {
    const dir = opt(run)!;
    if (existsSync(dir)) fresh.push(...collect(dir, run));
  }
  console.log(table(fresh));
  const failed = fresh.filter((r) => !r.ok);
  if (args.includes('--write')) {
    // Keep the committed rows of every run not flown this time, in the table's run order.
    const saved = existsSync(JSON_PATH) ? (JSON.parse(readFileSync(JSON_PATH, 'utf8')) as { rows: Row[] }).rows : [];
    const rows = RUNS.flatMap((run) => (given.includes(run) ? fresh : saved).filter((r) => r.run === run));
    const out = { generatedBy: 'scripts/px4/report.ts', px4: 'v1.15.4', ardupilot: 'Copter-4.5.7', rows };
    writeFileSync(JSON_PATH, `${JSON.stringify(out, null, 2)}\n`);
    writeFileSync(DOC_PATH, replaceBlock(readFileSync(DOC_PATH, 'utf8'), table(rows)));
    console.log(`wrote ${JSON_PATH} and the table in ${DOC_PATH}`);
  }
  const summary = opt('summary');
  if (summary) writeFileSync(summary, `${table(fresh)}\n`, { flag: 'a' });
  if (failed.length) process.exitCode = 1;
}
