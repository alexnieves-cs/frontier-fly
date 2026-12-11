// The headless CLI (scripts/cli): option parsing, and that its flights are the bench's flights.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseArgs, UsageError } from '../../scripts/cli/args';
import { main } from '../../scripts/cli/frontier-fly';
import { flightRecords, parseFlightsCsv, parseFlightsJsonl, type FlightSource } from '../../src/formats/flights';
import { flightFailures, parseJunit } from '../../src/formats/junit';
import { readFlightLog } from '../../src/formats/mcap';

describe('parseArgs', () => {
  const known = { seed: 'int', out: 'value', log: 'flag' } as const;

  it('reads values, = values, ints and flags', () => {
    const a = parseArgs(['--seed', '42', '--out=x.json', '--log'], known);
    expect(a.int('seed')).toBe(42);
    expect(a.string('out')).toBe('x.json');
    expect(a.flag('log')).toBe(true);
    expect(a.string('missing')).toBeUndefined();
  });

  it('rejects typos, missing values, bad ints and stray words before anything runs', () => {
    expect(() => parseArgs(['--sed', '1'], known)).toThrow(UsageError);
    expect(() => parseArgs(['--seed'], known)).toThrow(/needs a value/);
    expect(() => parseArgs(['--seed', '--log'], known)).toThrow(/needs a value/);
    expect(() => parseArgs(['--seed', '4.5'], known)).toThrow(/whole number/);
    expect(() => parseArgs(['cabin'], known)).toThrow(/unexpected argument/);
    expect(() => parseArgs(['--log=yes'], known)).toThrow(/takes no value/);
  });
});

describe('frontier-fly CLI', () => {
  let stdout: string[];
  let stderr: string[];
  beforeEach(() => {
    stdout = [];
    stderr = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => (stdout.push(String(s)), true));
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => (stderr.push(String(s)), true));
  });
  afterEach(() => vi.restoreAllMocks());

  it('exits 2 with a message on a usage error', async () => {
    expect(await main(['mission', '--scenario', 'moon-base'])).toBe(2);
    expect(stderr.join('')).toMatch(/unknown scenario "moon-base"/);
    expect(await main(['teleport'])).toBe(2);
    expect(await main([])).toBe(2);
    expect(await main(['--help'])).toBe(0);
    expect(stdout.join('')).toMatch(/Usage: frontier-fly <command>/);
  });

  it('flies the cabin mission to the expected outcome and writes its files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-cli-'));
    const code = await main(['mission', '--scenario', 'cabin-day', '--pilot', 'sensor', '--json', join(dir, 'm.json'), '--track', join(dir, 't.csv')]);
    expect(code).toBe(0);
    expect(stdout.join('')).toMatch(/Outcome: found \(as expected\)/);
    const json = JSON.parse(readFileSync(join(dir, 'm.json'), 'utf8')) as { seed: number; asExpected: boolean; report: { outcome: string } };
    expect(json).toMatchObject({ seed: 20, asExpected: true, report: { outcome: 'found' } });
    const csv = readFileSync(join(dir, 't.csv'), 'utf8').trim().split('\n');
    expect(csv[0]).toBe('t,x,y,z,phase');
    expect(csv.length).toBeGreaterThan(100);
  });

  it('scores the same flights as bench:score (bench/results)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-cli-'));
    const out = join(dir, 'b.json');
    expect(await main(['bench', '--pilot', 'planner', '--split', 'test', '--tasks', 'room,hard', '--limit', '2', '--out', out])).toBe(0);
    const ours = (JSON.parse(readFileSync(out, 'utf8')) as { partial: boolean; episodes: { task: string; seed: number }[] });
    expect(ours.partial).toBe(true);
    const published = (JSON.parse(readFileSync('bench/results/planner.json', 'utf8')) as { episodes: { task: string; seed: number }[] }).episodes;
    expect(ours.episodes).toHaveLength(4);
    for (const e of ours.episodes) expect(e).toEqual(published.find((p) => p.task === e.task && p.seed === e.seed));
  });

  it('scores a scoreboard track on the same flights as bench:hard (bench/results/hard)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-cli-'));
    const out = join(dir, 'h.json');
    expect(await main(['bench', '--track', 'hard', '--pilot', 'planner-view', '--split', 'test', '--tasks', 'sprint', '--limit', '2', '--out', out])).toBe(0);
    type Ep = { task: string; seed: number; coverage: number; camera: { footprint: number } };
    const ours = JSON.parse(readFileSync(out, 'utf8')) as { hard: number; partial: boolean; episodes: Ep[] };
    expect(ours).toMatchObject({ hard: 1, partial: true });
    const published = (JSON.parse(readFileSync('bench/results/hard/planner-view.json', 'utf8')) as { episodes: Ep[] }).episodes;
    expect(ours.episodes).toHaveLength(2);
    for (const e of ours.episodes) {
      const p = published.find((x) => x.task === e.task && x.seed === e.seed)!;
      expect([e.coverage, e.camera.footprint]).toEqual([p.coverage, p.camera.footprint]);
    }
    expect(await main(['bench', '--track', 'nope'])).toBe(2);
  });

  it('writes the standard outputs: CSV, JSON Lines, JUnit and one MCAP log per flight, without changing a flight', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-cli-'));
    const f = (n: string) => join(dir, n);
    const args = ['bench', '--track', 'hard', '--pilot', 'planner-view', '--split', 'test', '--tasks', 'sprint', '--limit', '2'];
    expect(await main([...args, '--out', f('h.json'), '--csv', f('h.csv'), '--jsonl', f('h.jsonl'), '--junit', f('h.xml'), '--fail-below', '0.99', '--mcap', f('logs/run')])).toBe(0);
    const result = JSON.parse(readFileSync(f('h.json'), 'utf8')) as FlightSource;
    const records = flightRecords(result);
    expect(parseFlightsCsv(readFileSync(f('h.csv'), 'utf8'))).toStrictEqual(records);
    expect(parseFlightsJsonl(readFileSync(f('h.jsonl'), 'utf8'))).toStrictEqual(records);
    const junit = parseJunit(readFileSync(f('h.xml'), 'utf8'));
    expect(junit.tests).toBe(2);
    expect(junit.failures).toBe(records.filter((r) => flightFailures(r, 0.99).length).length);
    expect(junit.suites[0]!.properties.failBelow).toBe('0.99');
    const logs = readdirSync(f('logs/run')).sort();
    expect(logs).toEqual(records.map((r) => `hard-sprint-${r.seed}.mcap`).sort());
    const log = await readFlightLog(readFileSync(join(f('logs/run'), logs[0]!)));
    expect(log.metadata['frontier-fly']).toMatchObject({ kind: 'bench-flight', track: 'hard', split: 'test', source: 'baseline:planner-view' });
    // Recording a log changes nothing about the flights.
    expect(await main([...args, '--out', f('plain.json')])).toBe(0);
    expect((JSON.parse(readFileSync(f('plain.json'), 'utf8')) as FlightSource).episodes).toStrictEqual(result.episodes);
    expect(await main([...args, '--fail-below', '60'])).toBe(2);
    expect(await main([...args, '--fail-below', 'half'])).toBe(2);
  });

  it('convert turns committed results into one table, a report or CSV on stdout', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-cli-'));
    const files = ['bench/results/hard/planner-view.json', 'bench/results/hard/nbvp.json'];
    expect(await main(['convert', '--in', files.join(','), '--jsonl', join(dir, 'all.jsonl'), '--junit', join(dir, 'all.xml')])).toBe(0);
    const records = files.flatMap((p) => flightRecords(JSON.parse(readFileSync(p, 'utf8')) as FlightSource));
    expect(parseFlightsJsonl(readFileSync(join(dir, 'all.jsonl'), 'utf8'))).toStrictEqual(records);
    expect(parseJunit(readFileSync(join(dir, 'all.xml'), 'utf8')).suites.map((s) => s.properties.pilot)).toContain('baseline:nbvp');
    stdout = [];
    expect(await main(['convert', '--in', files[0]!])).toBe(0);
    expect(parseFlightsCsv(stdout.join(''))).toStrictEqual(records.filter((r) => r.pilot === 'baseline:planner-view'));
    writeFileSync(join(dir, 'bad.json'), '{"name": "not a result", "episodes": []}');
    writeFileSync(join(dir, 'broken.json'), '{');
    expect(await main(['convert'])).toBe(2);
    expect(await main(['convert', '--in', join(dir, 'missing.json')])).toBe(2);
    expect(await main(['convert', '--in', join(dir, 'bad.json')])).toBe(2);
    expect(stderr.join('')).toMatch(/not a FrontierBench result/);
    expect(await main(['convert', '--in', join(dir, 'broken.json')])).toBe(2);
  });

  it('writes a mission flight log', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-cli-'));
    expect(await main(['mission', '--scenario', 'cabin-day', '--pilot', 'sensor', '--mcap', join(dir, 'm.mcap')])).toBe(0);
    const log = await readFlightLog(readFileSync(join(dir, 'm.mcap')));
    expect(log.metadata['frontier-fly']).toMatchObject({ kind: 'mission', scenario: 'cabin-day', pilot: 'sensor' });
    expect(log.messages.some((m) => m.topic === '/scene')).toBe(true);
  });

  it('exports a QGroundControl plan', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-cli-'));
    expect(await main(['plan', '--seed', '4242', '--out', join(dir, 'w.plan')])).toBe(0);
    const plan = JSON.parse(readFileSync(join(dir, 'w.plan'), 'utf8')) as { fileType: string; mission: { items: unknown[] } };
    expect(plan.fileType).toBe('Plan');
    expect(plan.mission.items.length).toBeGreaterThan(3);
  });
});
