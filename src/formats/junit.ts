// FrontierBench flights as a JUnit XML test report, the format CI systems (GitHub Actions reporters,
// GitLab, Jenkins, Azure Pipelines, CircleCI, Buildkite) already show (docs/FORMATS.md).
//
// One <testsuite> per task and one <testcase> per flight. A flight fails when it crashed, when a return task's
// drone did not get home, or when its score is under the `failBelow` threshold the caller sets. The XML is
// specified by src/formats/junit.xsd, and parseJunit reads it back for the round-trip test and for tools that
// want the verdicts without an XML library.
import { flightRecords, type FlightRecord, type FlightSource } from './flights';

/** Simulated seconds per flight step (POLICY_DT): a test case's `time` is the flight's simulated duration. */
const STEP_SEC = 1 / 20;

/** Why a flight failed. */
export type FlightFailure = 'crash' | 'no-return' | 'below-threshold';

export interface JunitOptions {
  /** A flight whose score is under this (0 to 1) fails. Leave out to fail on crashes and missed returns only. */
  failBelow?: number;
  /** Shown as the report's name; default `FrontierBench <track>`. */
  name?: string;
  /** Extra <properties> on every suite, such as the commit or the frontier-fly version. */
  properties?: Record<string, string | number | boolean>;
}

/**
 * The number a flight is ranked by on its track (as `frontier-fly bench` and the scoreboard rank pilots): the
 * person-in-view share on overwatch, the integrity score on integrity, what the camera saw on the other
 * scoreboard tracks, and flown coverage on the legacy and team benches.
 */
export function flightScore(record: FlightRecord): number {
  if (record.watch) return record.watch.score;
  if (record.integrity) return record.integrity.score;
  if (record.camera) return record.camera.footprint;
  return record.coverage ?? 0;
}

/** The reasons a flight fails, empty when it passes. */
export function flightFailures(record: FlightRecord, failBelow?: number): FlightFailure[] {
  const out: FlightFailure[] = [];
  if (record.crashed) out.push('crash');
  if (record.returned === false) out.push('no-return');
  if (failBelow !== undefined && flightScore(record) < failBelow) out.push('below-threshold');
  return out;
}

function esc(s: string): string {
  // XML 1.0 cannot carry most control characters at all; drop them rather than write an invalid file.
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function unesc(s: string): string {
  return s.replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-fA-F]+));/g, (_m, name: string, dec?: string, hex?: string) => {
    if (dec) return String.fromCodePoint(Number(dec));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    return ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' } as Record<string, string>)[name]!;
  });
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

function summaryLine(r: FlightRecord): string {
  const parts = [`score ${flightScore(r)}`];
  if (r.coverage !== undefined) parts.push(`coverage ${r.coverage}`);
  if (r.collisions !== undefined) parts.push(`collisions ${r.collisions}`);
  if (r.energyWh !== undefined) parts.push(`energyWh ${r.energyWh}`);
  if (r.steps !== undefined) parts.push(`steps ${r.steps}`);
  return parts.join(', ');
}

function failureMessage(r: FlightRecord, reasons: FlightFailure[], failBelow?: number): string {
  return reasons
    .map((why) => (why === 'crash' ? 'crashed (a contact faster than the crash speed ended the flight)' : why === 'no-return' ? 'did not end within the home radius' : `score ${pct(flightScore(r))} is under ${pct(failBelow!)}`))
    .join('; ');
}

/** A result's flights as one JUnit XML report. */
export function resultToJunit(result: FlightSource, options: JunitOptions = {}): string {
  return flightsToJunit(flightRecords(result), options);
}

/** Flight records (one run's or several runs') as one JUnit XML report; suites are pilot, track and task. */
export function flightsToJunit(records: readonly FlightRecord[], options: JunitOptions = {}): string {
  const { failBelow } = options;
  if (failBelow !== undefined && !(failBelow >= 0 && failBelow <= 1)) throw new Error(`failBelow must be between 0 and 1, not ${failBelow}`);
  const groups = new Map<string, FlightRecord[]>();
  for (const r of records) {
    const key = `${r.pilot}\u0000${r.track}\u0000${r.task}`;
    const g = groups.get(key);
    if (g) g.push(r);
    else groups.set(key, [r]);
  }
  const time = (r: FlightRecord) => (r.steps ?? 0) * STEP_SEC;
  const fmtTime = (t: number) => t.toFixed(2);
  const tracks = [...new Set(records.map((r) => r.track))];
  const name = options.name ?? `FrontierBench ${tracks.join(', ') || 'results'}`;
  let failures = 0;
  let total = 0;
  const suites: string[] = [];
  for (const flights of groups.values()) {
    const first = flights[0]!;
    const rows: string[] = [];
    let suiteFailures = 0;
    let suiteTime = 0;
    for (const r of flights) {
      const reasons = flightFailures(r, failBelow);
      const t = time(r);
      suiteTime += t;
      const caseName = `seed ${r.seed}${r.plan ? ` (${r.plan})` : ''}`;
      const open = `    <testcase name="${esc(caseName)}" classname="${esc(`frontierbench.${r.track}.${r.task}`)}" time="${fmtTime(t)}">`;
      const out = `      <system-out>${esc(summaryLine(r))}</system-out>`;
      if (reasons.length) {
        suiteFailures++;
        rows.push(open, `      <failure type="${reasons.join(' ')}" message="${esc(failureMessage(r, reasons, failBelow))}"/>`, out, '    </testcase>');
      } else rows.push(open, out, '    </testcase>');
    }
    failures += suiteFailures;
    total += flights.length;
    const meanScore = flights.reduce((a, r) => a + flightScore(r), 0) / flights.length;
    const props: [string, string][] = [
      ['pilot', first.pilot],
      ['track', first.track],
      ['split', first.split],
      ['task', first.task],
      ['meanScore', String(meanScore)],
      ...(failBelow === undefined ? [] : ([['failBelow', String(failBelow)]] as [string, string][])),
      ...Object.entries(options.properties ?? {}).map(([k, v]) => [k, String(v)] as [string, string]),
    ];
    suites.push(
      `  <testsuite name="${esc(`${first.pilot} / ${first.track} / ${first.task}`)}" tests="${flights.length}" failures="${suiteFailures}" errors="0" skipped="0" time="${fmtTime(suiteTime)}">`,
      '    <properties>',
      ...props.map(([k, v]) => `      <property name="${esc(k)}" value="${esc(v)}"/>`),
      '    </properties>',
      ...rows,
      '  </testsuite>',
    );
  }
  const totalTime = records.reduce((a, r) => a + time(r), 0);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${esc(name)}" tests="${total}" failures="${failures}" errors="0" skipped="0" time="${fmtTime(totalTime)}">`,
    ...suites,
    '</testsuites>',
    '',
  ].join('\n');
}

/** One test case as parseJunit reads it. */
export interface JunitCase {
  name: string;
  classname: string;
  time: number;
  failure?: { type: string; message: string };
  systemOut?: string;
}

/** One suite as parseJunit reads it. */
export interface JunitSuite {
  name: string;
  tests: number;
  failures: number;
  time: number;
  properties: Record<string, string>;
  cases: JunitCase[];
}

/** A JUnit report as parseJunit reads it. */
export interface JunitReport {
  name: string;
  tests: number;
  failures: number;
  time: number;
  suites: JunitSuite[];
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([A-Za-z_:][-\w.:]*)\s*=\s*"([^"]*)"/g)) out[m[1]!] = unesc(m[2]!);
  return out;
}

/**
 * Read a JUnit report written by resultToJunit back: suites, their properties and every case with its
 * verdict. Handles the subset of JUnit XML this module writes (src/formats/junit.xsd), not every dialect.
 */
export function parseJunit(xml: string): JunitReport {
  const root = /<testsuites\b([^>]*)>/.exec(xml);
  if (!root) throw new Error('not a JUnit report: no <testsuites> element');
  const r = attrs(root[1]!);
  const suites: JunitSuite[] = [];
  for (const m of xml.matchAll(/<testsuite\b([^>]*)>([\s\S]*?)<\/testsuite>/g)) {
    const a = attrs(m[1]!);
    const body = m[2]!;
    const properties: Record<string, string> = {};
    for (const p of body.matchAll(/<property\b([^>]*)\/>/g)) {
      const pa = attrs(p[1]!);
      if (pa.name !== undefined) properties[pa.name] = pa.value ?? '';
    }
    const cases: JunitCase[] = [];
    for (const c of body.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
      const ca = attrs(c[1]!);
      const inner = c[2] ?? '';
      const f = /<failure\b([^>]*?)\/?>/.exec(inner);
      const so = /<system-out>([\s\S]*?)<\/system-out>/.exec(inner);
      const fa = f ? attrs(f[1]!) : null;
      cases.push({
        name: ca.name ?? '',
        classname: ca.classname ?? '',
        time: Number(ca.time ?? 0),
        ...(fa ? { failure: { type: fa.type ?? '', message: fa.message ?? '' } } : {}),
        ...(so ? { systemOut: unesc(so[1]!) } : {}),
      });
    }
    suites.push({ name: a.name ?? '', tests: Number(a.tests ?? cases.length), failures: Number(a.failures ?? 0), time: Number(a.time ?? 0), properties, cases });
  }
  return { name: r.name ?? '', tests: Number(r.tests ?? 0), failures: Number(r.failures ?? 0), time: Number(r.time ?? 0), suites };
}
