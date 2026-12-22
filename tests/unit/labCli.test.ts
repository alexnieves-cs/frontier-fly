// `frontier-fly crash-test`: the whole journey from a terminal, on real worker threads.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { main } from '../../scripts/cli/frontier-fly';
import { parseLabReport } from '../../src/lab';

const dir = mkdtempSync(join(tmpdir(), 'crash-test-'));
const pilot = join(dir, 'ram.ts');
let out = '';
let err = '';
beforeAll(() => {
  writeFileSync(join(dir, 'speed.ts'), 'export const SPEED: number = 1;\n');
  writeFileSync(pilot, `import { SPEED } from './speed';\nexport default () => ({ name: 'Ram', reset() {}, act: () => Float32Array.of(SPEED, 0, 0, 0) });\n`);
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => ((out += String(s)), true));
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => ((err += String(s)), true));
});
afterAll(() => vi.restoreAllMocks());
const run = (...argv: string[]) => {
  out = err = '';
  return main(['crash-test', ...argv]);
};

describe('frontier-fly crash-test', () => {
  it('flies a pilot file through a building file, writes the report, and flies the report again', async () => {
    const at = join(dir, 'report');
    expect(await run('public/buildings/office.geojson', '--pilot', pilot, '--depth', 'quick', '--out', at)).toBe(1);
    const r = parseLabReport(readFileSync(join(at, 'report.json'), 'utf8'));
    expect(r.subject).toMatchObject({ kind: 'file', id: 'ram.ts', name: 'Ram' });
    expect(r.building.kind).toBe('brought');
    expect(r.verdict).toMatchObject({ verdict: 'not-ready', flights: 30, crashed: 30 });
    expect(readFileSync(join(at, 'summary.md'), 'utf8')).toContain('Not ready');
    expect(await run('--check', join(at, 'report.html'), '--pilot', pilot)).toBe(0);
    expect(out).toContain('All 30 flights match');
    writeFileSync(join(dir, 'speed.ts'), 'export const SPEED: number = 0.6;\n');
    expect(await run('--check', join(at, 'report.json'), '--pilot', pilot)).toBe(1);
    expect(out).toContain('do not match');
  });

  it('passes the step when only a report was asked for', async () => {
    expect(await run('public/buildings/office.geojson', '--pilot', pilot, '--depth', 'quick', '--require', 'none', '--out', join(dir, 'b'))).toBe(0);
  });

  it('adds how much of a condition the pilot takes', async () => {
    const at = join(dir, 'c');
    expect(await run('public/buildings/office.geojson', '--pilot', pilot, '--depth', 'quick', '--breaking', 'weak-motor', '--breaking-flights', '30', '--out', at)).toBe(1);
    const r = parseLabReport(readFileSync(join(at, 'report.json'), 'utf8'));
    expect(r.breaking).toMatchObject([{ id: 'weak-motor', status: 'already', levels: [{ level: 0, flights: 30, crashed: 30 }] }]);
    expect(r.flights).toHaveLength(30);
    expect(readFileSync(join(at, 'summary.md'), 'utf8')).toContain('| Weak motor | crashes too often without it | 25% |');
    expect(readFileSync(join(at, 'report.html'), 'utf8')).toContain('--depth quick --breaking weak-motor --breaking-flights 30');
  });

  it('says what is wrong before it flies anything', async () => {
    for (const [args, message] of [
      [[], /name the pilot/],
      [['--pilot', 'nope'], /no built-in pilot/],
      [['--pilot', 'heuristic', '--depth', 'deep'], /unknown depth/],
      [['--pilot', 'heuristic', '--require', 'all'], /unknown --require/],
      [['--pilot', 'heuristic', '--jobs', '0'], /--jobs/],
      [['--pilot', 'heuristic', '--breaking', 'calm'], /no condition "calm"/],
      [['--pilot', 'heuristic', '--breaking', 'all', '--breaking-flights', '5'], /30 to 899/],
      [['--check', join(dir, 'none.json')], /no such report/],
      [['--check', pilot], /report/],
    ] as const) {
      expect(await run(...args)).toBe(2);
      expect(err).toMatch(message);
    }
  });

  it('blames the machine, once, when it has no Python for a pilot.py', async () => {
    vi.stubEnv('FRONTIER_FLY_PYTHON', join(dir, 'no-python'));
    try {
      expect(await run('--pilot', 'tests/fixtures/pilots/echo.py', '--depth', 'quick', '--jobs', '2', '--out', join(dir, 'd'))).toBe(3);
      expect(err).toMatch(/could not start .*no-python/);
      expect(err).toMatch(/needs Python 3\.10\+ with numpy, gymnasium/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('names the flight a pilot broke on', async () => {
    const bad = join(dir, 'bad.ts');
    writeFileSync(bad, `export default () => ({ name: 'Bad', reset() {}, act: () => { throw new Error('boom'); } });\n`);
    expect(await run('--pilot', bad, '--depth', 'quick', '--jobs', '1', '--out', join(dir, 'c'))).not.toBe(0);
    expect(err).toMatch(/boom.*seed 360001/s);
  });
});
