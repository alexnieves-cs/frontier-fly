import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HARD_TRACKS, trackRuns, type HardTrack } from '../../src/bench/hard';
import { BUILT_IN_PACKS, CALIBRATION_OFFSET, packJunit, packMarkdown, packRanges, packVerdict, scenarioExperiment, scoreScenario, validatePack, type Pack, type PackScenario } from '../../src/packs/pack';
import type { SweepFlight } from '../../src/sweep/experiment';
import { parseJunit } from '../../src/formats/junit';
import { loadPack, packHash, packPath, runPack, scenarioTasks } from '../../scripts/packs/run';
import { resolveExperiment } from '../../scripts/sweep/units';

const packs = BUILT_IN_PACKS.map((name) => loadPack(packPath(name)));

/** The seed ledger's C6 claim: calibration 320001-339999, pack seeds 340001-359999; pack p, scenario s at + 5000 p + 1000 s. */
const PACK_SEEDS = { from: 340001, to: 359999 };

function flight(task: string, seed: number, footprint: number, crashed = false): SweepFlight {
  return { pilot: 'p', config: 'default', task, seed, split: 'block', crashed, collisions: crashed ? 1 : 0, camera: { footprint } } as unknown as SweepFlight;
}

const scenario: PackScenario = { id: 'two', label: 'Two tasks', track: 'hard', tasks: ['sprint', 'quad-dark'], seeds: { base: 900001, count: 2 }, pass: { minScore: 0.5, maxCrashRate: 0.25 } };

describe('shipped packs', () => {
  it('are valid pack files, named for their file, in the order the docs list them', () => {
    expect(packs.map((p) => p.name)).toEqual(['smoke', 'hazards', 'drift', 'faults']);
    for (const name of BUILT_IN_PACKS) expect(validatePack(JSON.parse(readFileSync(`packs/${name}.json`, 'utf8'))).issues).toEqual([]);
  });

  it('are locked to their version: a changed pack needs a new version (npm run pack:lock)', () => {
    const versions = JSON.parse(readFileSync('packs/versions.json', 'utf8')) as Record<string, Record<string, string>>;
    for (const p of packs) expect(versions[p.name]?.[p.version], `${p.name}@${p.version}`).toBe(packHash(p));
  });

  it('fly only the seed blocks reserved for them in the ledger, one block per scenario, clear of every scoreboard split', () => {
    const used = new Map<number, string>();
    const splits: { from: number; to: number }[] = [];
    for (const track of HARD_TRACKS) {
      for (const split of ['dev', 'test'] as const) for (let i = 0; i < 5; i++) for (const r of trackRuns(track, split, i)) splits.push({ from: r.seed, to: r.seed });
    }
    packs.forEach((p, pi) => {
      p.scenarios.forEach((s, si) => {
        expect(s.seeds.base, `${p.name}/${s.id}`).toBe(PACK_SEEDS.from + 5000 * pi + 1000 * si);
        const tasks = scenarioTasks(s);
        expect(tasks.length).toBe(s.tasks?.length ?? tasks.length);
        expect(HARD_TRACKS.includes(s.track as HardTrack)).toBe(true);
        const r = resolveExperiment(writeExp(scenarioExperiment(p, s, 'planner')), 'test');
        for (const u of r.units) {
          expect(u.seed).toBeGreaterThanOrEqual(PACK_SEEDS.from);
          expect(u.seed).toBeLessThanOrEqual(PACK_SEEDS.to);
          expect(u.seed - CALIBRATION_OFFSET).toBeGreaterThanOrEqual(320001);
          expect(used.get(u.seed), `seed ${u.seed}`).toBeUndefined();
          used.set(u.seed, `${p.name}/${s.id}`);
        }
        expect(r.units.length).toBe(tasks.length * s.seeds.count);
      });
    });
    for (const s of splits) expect(used.has(s.from)).toBe(false);
  });

  it('have pass ranges a reference pilot met on the pack seeds, and record which frontier-fly flew them', () => {
    for (const p of packs) {
      for (const s of p.scenarios) {
        expect(s.pass.minScore).toBeDefined();
        expect(s.pass.maxCrashRate).toBeDefined();
      }
      const ref = p.reference?.['planner-view'];
      expect(ref, p.name).toBeDefined();
      expect(Object.keys(ref!.scenarios)).toEqual(p.scenarios.map((s) => s.id));
    }
  });
});

let dir: string | undefined;
function writeExp(e: object): string {
  dir ??= mkdtempSync(join(tmpdir(), 'packs-test-'));
  const file = join(dir, `${(e as { name: string }).name}.json`);
  writeFileSync(file, JSON.stringify(e));
  return file;
}

describe('pack files', () => {
  const pack: Pack = { schemaVersion: 1, name: 'try', version: '1.0.0', title: 'Try', scenarios: [scenario] };

  it('names every problem with the field it is in', () => {
    const bad = (p: unknown) => {
      const v = validatePack(p);
      return v.ok ? [] : v.issues.map((i) => i.path);
    };
    expect(bad(pack)).toEqual([]);
    expect(bad({ ...pack, version: '1.0' })).toEqual(['version']);
    expect(bad({ ...pack, scenarios: [scenario, scenario] })).toEqual(['scenarios[1].id']);
    expect(bad({ ...pack, scenarios: [{ ...scenario, pass: {} }] })).toEqual(['scenarios[0].pass']);
    expect(bad({ ...pack, scenarios: [{ ...scenario, tasks: ['sprint', 'sprint'] }] })).toEqual(['scenarios[0].tasks']);
    expect(bad({ ...pack, reference: { x: { frontierFly: '1', scenarios: { nope: { score: 1, crashRate: 0, flights: 1 } } } } })).toEqual(['reference.x.scenarios.nope']);
    expect(bad({ ...pack, scenarios: [{ ...scenario, seeds: { base: 1 } }] }).length).toBeGreaterThan(0);
  });

  it('turns a scenario into a sweep experiment: its seeds, its tasks, its drone change as the one config', () => {
    expect(scenarioExperiment(pack, scenario, 'my.ts')).toMatchObject({ name: 'try-two', track: 'hard', tasks: ['sprint', 'quad-dark'], seeds: { base: 900001, count: 2 }, pilots: ['my.ts'] });
    expect(scenarioExperiment(pack, scenario, 'p').configs).toBeUndefined();
    const windy = { ...scenario, set: { world: { windMps: 3 } } };
    expect(scenarioExperiment(pack, windy, 'p').configs).toEqual([{ name: 'two', label: 'Two tasks', set: { world: { windMps: 3 } } }]);
    expect(scenarioExperiment(pack, scenario, 'p', { seeds: { base: 5, count: 1 } }).seeds).toEqual({ base: 5, count: 1 });
  });
});

describe('verdicts', () => {
  const tasks = ['sprint', 'quad-dark'];
  const good = [flight('sprint', 1, 0.8), flight('sprint', 2, 0.6), flight('quad-dark', 1, 0.5), flight('quad-dark', 2, 0.7)];

  it('passes a scenario inside its range and fails one outside, naming the rule', () => {
    const ok = scoreScenario(scenario, tasks, good);
    expect(ok.ok).toBe(true);
    expect(ok.score.mean).toBeCloseTo(0.65, 12);
    expect(ok.tasks).toEqual({ sprint: 0.7, 'quad-dark': 0.6 });
    const crashy = scoreScenario(scenario, tasks, [...good.slice(0, 2), flight('quad-dark', 1, 0.5, true), flight('quad-dark', 2, 0.7, true)]);
    expect(crashy.ok).toBe(false);
    expect(crashy.checks.filter((c) => !c.ok).map((c) => c.id)).toEqual(['crash-rate']);
    const low = scoreScenario(scenario, tasks, good.map((f) => ({ ...f, camera: { footprint: 0.2 } }) as SweepFlight));
    expect(low.checks.filter((c) => !c.ok).map((c) => c.id)).toEqual(['min-score']);
    const short = scoreScenario(scenario, tasks, good.slice(1));
    expect(short.checks.filter((c) => !c.ok).map((c) => c.id)).toEqual(['complete']);
  });

  it('passes a pack only when every scenario passes, and reports it as Markdown and JUnit', () => {
    const pack: Pack = { schemaVersion: 1, name: 'try', version: '2.1.0', title: 'Try', scenarios: [scenario, { ...scenario, id: 'again' }] };
    const pass = scoreScenario(scenario, tasks, good);
    const fail = scoreScenario({ ...scenario, id: 'again' }, tasks, good.map((f) => ({ ...f, camera: { footprint: 0.1 } }) as SweepFlight));
    const v = packVerdict(pack, 'my-pilot', '9.9.9', [pass, fail]);
    expect(v.pass).toBe(false);
    expect(v.pack).toBe('try@2.1.0');
    expect(packVerdict(pack, 'p', '1', [pass]).pass).toBe(false);
    expect(packVerdict(pack, 'p', '1', [pass, pass]).pass).toBe(true);
    const md = packMarkdown(v, { command: 'npm run pack -- try --pilot my-pilot' });
    expect(md).toContain('### FAIL: scenario pack try@2.1.0');
    expect(md).toContain('1 of 2 scenarios outside their pass ranges');
    expect(md).toContain('score >= 50.0%, crashes <= 25.0%');
    const j = parseJunit(packJunit(v));
    expect(j.tests).toBe(6);
    expect(j.failures).toBe(1);
  });

  it('chooses ranges by the documented rule: score bar less two standard errors, safety bar plus two', () => {
    const bar = [flight('sprint', 1, 0.6), flight('sprint', 2, 0.8), flight('quad-dark', 1, 0.6), flight('quad-dark', 2, 0.8)];
    const safety = [flight('sprint', 1, 0.9), flight('sprint', 2, 0.9), flight('quad-dark', 1, 0.9), flight('quad-dark', 2, 0.9, true)];
    const r = packRanges('hard', tasks, bar, safety, 2);
    // Each task: mean 0.7, sample variance 0.02; se of the mean of two task means over 2 flights each = sqrt(0.02) / 2.
    expect(r.barScore).toBeCloseTo(0.7, 12);
    expect(r.minScore).toBe(Math.floor(100 * (0.7 - Math.sqrt(0.02))) / 100);
    expect(r.barCrashRate).toBe(0.25);
    expect(r.maxCrashRate).toBe(Math.ceil(100 * (0.25 + 2 * Math.sqrt((0.25 * 0.75) / 4))) / 100);
    // A clean safety bar still allows for one crash's worth of sampling.
    expect(packRanges('hard', tasks, bar, bar, 10).maxCrashRate).toBe(Math.ceil(100 * 2 * Math.sqrt((0.25 * 0.75) / 20)) / 100);
  });
});

describe('npm run pack', () => {
  it('flies a pilot through a pack and writes the verdict, the summary and JUnit', async () => {
    const out = mkdtempSync(join(tmpdir(), 'pack-run-'));
    const file = join(out, 'tiny.json');
    const tiny: Pack = { schemaVersion: 1, name: 'tiny', version: '1.0.0', title: 'Tiny', scenarios: [{ id: 'one', label: 'One sprint', track: 'hard', tasks: ['sprint'], seeds: { base: 92001, count: 1 }, pass: { minScore: 0.01, maxCrashRate: 1 } }] };
    writeFileSync(file, JSON.stringify(tiny));
    const summary = join(out, 'summary-append.md');
    const { verdict } = await runPack(file, { pilot: 'planner', out: join(out, 'run'), jobs: 1, summary, log: () => {} });
    expect(verdict.pass).toBe(true);
    expect(verdict.scenarios[0]!.flights).toBe(1);
    expect(readFileSync(join(out, 'run', 'summary.md'), 'utf8')).toContain('PASS: scenario pack tiny@1.0.0');
    expect(readFileSync(summary, 'utf8')).toContain('PASS');
    expect(parseJunit(readFileSync(join(out, 'run', 'junit.xml'), 'utf8')).failures).toBe(0);
    expect(JSON.parse(readFileSync(join(out, 'run', 'verdict.json'), 'utf8')).pack).toBe('tiny@1.0.0');
    await expect(runPack(file, { pilot: 'planner', only: ['nope'], out: join(out, 'x'), log: () => {} })).rejects.toThrow(/no scenario nope/);
    await expect(runPack('no-such-pack', { pilot: 'planner', log: () => {} })).rejects.toThrow(/neither a built-in pack nor a file/);
  }, 60_000);
});
