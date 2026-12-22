// @vitest-environment happy-dom
// What people read and pass on: the report page, its replays, the downloaded file, the link, and their pilot files.
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { BASELINES } from '../../src/bench/baselines';
import { DEFAULT_DRONE, DRONES } from '../../src/drone';
import { kindnesses, RATES_NOTE } from '../../src/lab/trust';
import {
  CONDITIONS, LabReportError, buildLabReport, flyLabFlight, labUnits, parseLabReport, reportDocument, reportFromHash, reportHtml, reportMarkdown, reportText,
  reportToHash, conditionById, type LabReport,
} from '../../src/lab';
import type { BreakingReport } from '../../src/lab/breaking';
import { mountReplays } from '../../src/lab/player';
import { loadPilotFile, PilotFileError, STARTER_PILOT } from '../../src/lab/pilotFile';
import { CONDITION_LABELS, crashSpread, esc } from '../../src/lab/render';
import { createEnv } from '../../src/sim/env';
import { installCanvas } from '../helpers/fakeDom';

let report: LabReport;
beforeAll(async () => {
  installCanvas();
  const env = await createEnv();
  const flown = [365001, 365002].flatMap((seed) => ['calm', 'dark'].map((id) => flyLabFlight(env, conditionById(id)!, seed, BASELINES['random-walk']!(), { drone: DEFAULT_DRONE, seconds: 15 })));
  report = buildLabReport({ frontierFly: '9.9.9', subject: { kind: 'file', id: 'x.ts', name: 'Mine <b>&"' }, drone: DEFAULT_DRONE, building: { kind: 'generated' }, seconds: 15, count: 2, base: 365001, flown, date: '2026-12-22' });
});

describe('the report page', () => {
  it('escapes everything that came from outside', () => {
    expect(esc(`<img src=x onerror="a">'&`)).not.toMatch(/[<>"']/);
    for (const html of [reportHtml(report), reportDocument(report)]) {
      expect(html).toContain('Mine &#60;b&#62;');
      expect(html).not.toContain('Mine <b>');
    }
  });

  it('escapes the counts too, for a caller who hands over a report nobody checked', () => {
    const bad = '<img src=x>' as unknown as number;
    const v = report.verdict;
    const html = reportHtml({ ...report, verdict: { ...v, flights: bad, crashed: bad, lost: bad, conditions: v.conditions.map((c) => ({ ...c, crashed: bad, lost: bad })), causes: v.causes.map((c) => ({ ...c, flights: bad })) } });
    expect(html).toContain('&#60;img src=x&#62;');
    expect(html).not.toContain('<img');
  });

  it('says it is a simulation and not a certificate, everywhere it can be read', () => {
    for (const text of [reportHtml(report), reportDocument(report), reportMarkdown(report)]) {
      expect(text).toMatch(/simulated/);
      expect(text).toMatch(/not a safety certificate/);
    }
  });

  it('says how far its rates go, and where the simulator is easy on the drone', () => {
    expect(reportMarkdown(report)).toContain(RATES_NOTE);
    expect(reportHtml(report)).toContain('battery.thrustLossAtEmpty');
    expect(kindnesses(DEFAULT_DRONE)).toHaveLength(2);
    expect(kindnesses(DRONES['crazyflie-21']!)).toEqual([]);
    expect(kindnesses({ ...DEFAULT_DRONE, airframe: { ...DEFAULT_DRONE.airframe, massKg: 3 } })[2]).toContain('3000 g');
  });

  it('downloads as one file that opens again as the same report, and cannot be broken out of', () => {
    const evil = { ...report, subject: { ...report.subject, name: '</script><script>alert(1)</script>' } };
    const doc = reportDocument(evil);
    expect(doc).not.toContain('<script>alert(1)');
    expect(parseLabReport(reportText(doc)).subject.name).toBe(evil.subject.name);
    expect(parseLabReport(reportText(reportDocument(report)))).toEqual(report);
    expect(doc).not.toMatch(/(src|href)="http(?!s:\/\/(alexnieves-cs\.github\.io|github\.com))/);
  });

  it('replays a flight, and the player needs nothing but its own source text', async () => {
    // As a downloaded report runs it: evaluated from text, with no imports in reach.
    const alone = new Function(`return (${mountReplays.toString()})`)() as typeof mountReplays;
    for (const mount of [mountReplays, alone]) {
      document.body.innerHTML = reportHtml(report);
      const root = document.querySelector<HTMLElement>('.lab-report')!;
      const player = mount(root, report, CONDITION_LABELS);
      const shown = report.replays[0]!;
      expect(await player.show(shown.condition, shown.seed)).toBe(true);
      expect(root.querySelector('[data-title]')!.textContent).toBeTruthy();
      expect(root.querySelector(`[data-flight="${shown.condition}:${shown.seed}"]`)?.getAttribute('aria-current')).toBe('true');
      expect(await player.show('calm', 1)).toBe(false);
      player.destroy();
    }
  });
});

describe('a report as a link', () => {
  it('comes back whole but for its replays, with the verdict worked out again', async () => {
    const back = await reportFromHash(`#${await reportToHash(report)}`);
    expect(back).toEqual({ ...report, replays: [], scenes: [] });
    expect(await reportFromHash('#section')).toBeNull();
  });

  it('carries breaking points, and works them out again whatever the file claims', async () => {
    const study = (JSON.parse(readFileSync('docs/breaking-points.json', 'utf8')) as BreakingReport[])[0]!;
    const full = buildLabReport({ frontierFly: '9.9.9', subject: report.subject, drone: DEFAULT_DRONE, seconds: 15, count: 2, base: 365001, flown: report.flights.map((flight) => ({ flight })), breaking: study.points });
    const back = await reportFromHash(`#${await reportToHash(full)}`);
    expect(back!.breaking).toEqual(study.points);
    expect(back!.verdict).toEqual(report.verdict);
    expect(reportMarkdown(full)).toContain('| Weak motor | holds to about 14.2% | 25% |');
    expect(reportDocument(full)).toContain('shown to break');
    expect(reportHtml(report)).not.toContain('data-limits');
    const forged = structuredClone(full);
    Object.assign(forged.breaking![0]!, { holdsTo: 99, summary: 'Certified <b>.' });
    expect(parseLabReport(JSON.stringify(forged)).breaking).toEqual(study.points);
    forged.breaking![0]!.levels[0]!.crashed = 99;
    expect(() => parseLabReport(JSON.stringify(forged))).toThrow(/do not match their seeds/);
    expect(() => parseLabReport(JSON.stringify({ ...full, breaking: [{ id: 'calm', levels: [] }] }))).toThrow(LabReportError);
  });

  it('refuses a damaged link, and one that unpacks to too much', async () => {
    await expect(reportFromHash('#t=abc')).rejects.toThrow(LabReportError);
    const zeros = new Response(new Blob([new Uint8Array(5 * 1024 * 1024)]).stream().pipeThrough(new CompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>));
    const bomb = Buffer.from(await zeros.arrayBuffer()).toString('base64url');
    await expect(reportFromHash(`#t=${bomb}`)).rejects.toThrow(/more than a report/);
  });
});

describe('the example on the page', () => {
  const example = parseLabReport(readFileSync('public/lab/example.json', 'utf8'));

  it('is a whole standard test, on the standard seeds', () => {
    expect(example.flights).toHaveLength(labUnits(10).length);
    expect(example.seeds.base).toBe(360001);
    expect(example.replays.length).toBeGreaterThan(2);
  });

  it('is what the simulator still does', async () => {
    const env = await createEnv();
    const fails = example.flights.filter((f) => f.crashed).slice(0, 2);
    for (const f of [example.flights[0]!, ...fails]) {
      const again = flyLabFlight(env, CONDITIONS.find((c) => c.id === f.condition)!, f.seed, BASELINES[example.subject.id]!(), { drone: example.drone, seconds: example.seconds });
      expect(again.flight).toEqual(f);
    }
  });
});

describe('a pilot file', () => {
  it('loads TypeScript, with the published API behind its imports', async () => {
    const p = await loadPilotFile(STARTER_PILOT, 'mine.ts');
    expect(p.name).toBe('My first pilot');
    const pilot = await p.make();
    expect(await p.make()).not.toBe(pilot);
    const env = await createEnv();
    const { flight } = flyLabFlight(env, conditionById('calm')!, 365001, pilot, { drone: DEFAULT_DRONE, seconds: 10 });
    expect(flight.crashed).toBe(false);
  });

  it('finds the files it imports when it is given a way to', async () => {
    const code = `import { V } from './v'; export default () => ({ name: V, reset() {}, act: () => new Float32Array(4) });`;
    const relative = vi.fn(() => ({ name: 'v.ts', code: `export const V: string = 'from v';` }));
    expect((await loadPilotFile(code, 'p.ts', { relative })).name).toBe('from v');
    await expect(loadPilotFile(code, 'p.ts')).rejects.toThrow(/one file/);
  });

  it.each([
    ['a Python file', 'x.py', '', /Python pilot/],
    ['a syntax error', 'x.ts', 'const = 1', /x\.ts/],
    ['another package', 'x.ts', `import fs from 'node:fs'; export default () => fs;`, /imports node:fs/],
    ['no default export', 'x.ts', 'export const a = 1;', /has no pilot/],
    ['a crash while loading', 'x.ts', `throw new Error('boom');`, /failed while loading: boom/],
    ['a pilot with no act', 'x.ts', 'export default () => ({ reset() {} });', /no act/],
    ['a pilot with no reset', 'x.ts', 'export default () => ({ act() {} });', /no reset/],
  ])('explains %s', async (_, name, code, message) => {
    const got = loadPilotFile(code, name);
    await expect(got).rejects.toThrow(PilotFileError);
    await expect(got).rejects.toThrow(message);
  });
});

describe('how far the crashes spread', () => {
  const flights = [1, 2, 3].flatMap((seed) => ['calm', 'dark'].map((condition) => ({ condition, seed, crashed: seed === 2 }))) as unknown as LabReport['flights'];
  it('counts buildings, not flights', () => {
    expect(crashSpread({ flights, building: { kind: 'generated' } })).toBe('in 1 of 3 buildings');
    expect(crashSpread({ flights: flights.filter((f) => !f.crashed), building: { kind: 'generated' } })).toBe('in none of 2 buildings');
    expect(crashSpread({ flights, building: { kind: 'brought' } as LabReport['building'] })).toBe('in 1 of 3 starts');
  });
});
