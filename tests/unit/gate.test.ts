import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseJunit } from '../../src/formats/junit';
import { validateExperiment, type SweepFlight } from '../../src/sweep/experiment';
import { evaluateGate, gateJunit, gateLimits, gateMarkdown, GATE_DEFAULTS } from '../../src/sweep/gate';
import { defaultGatePilot, runGate } from '../../scripts/sweep/gate';
import { resolveExperiment } from '../../scripts/sweep/units';

/** A flight with just what the gate reads. */
function flight(task: string, seed: number, footprint: number, extra: Partial<SweepFlight> = {}): SweepFlight {
  return { pilot: 'mine', config: 'default', task, seed, track: 'hard', split: 'dev', crashed: false, collisions: 0, camera: { footprint }, ...extra } as unknown as SweepFlight;
}

const tasks = ['sprint', 'large'];
const base = [flight('sprint', 1, 0.5), flight('sprint', 2, 0.6), flight('large', 101, 0.4), flight('large', 102, 0.3)];
const gate = (candidate: SweepFlight[], baseline: SweepFlight[] | null, rules = {}) => evaluateGate({ track: 'hard', tasks, configs: ['default'], pilot: 'mine', candidate, baseline, against: baseline ? 'main' : null, rules });

describe('gate rules', () => {
  it('passes a change that flies the same, with a difference of exactly zero', () => {
    const v = gate(base.map((f) => ({ ...f, pilot: 'other' })), base);
    expect(v.pass).toBe(true);
    expect(v.rows[0]!.diff).toEqual({ mean: 0, ci: [0, 0], n: 4 });
    expect(v.rows[0]).toMatchObject({ pairs: 4, better: 0, worse: 0, unpaired: 0 });
    expect(v.changes).toEqual([]);
    expect(v.checks.map((c) => c.id)).toEqual(['drop', 'crash-rise']);
  });

  it('fails a drop larger than maxDrop and lists the flights that fell most', () => {
    const worse = base.map((f) => ({ ...f, camera: { footprint: (f as unknown as { camera: { footprint: number } }).camera.footprint - 0.05 } }) as SweepFlight);
    const v = gate(worse, base);
    expect(v.pass).toBe(false);
    expect(v.rows[0]!.diff!.mean).toBeCloseTo(-0.05, 12);
    expect(v.checks.find((c) => c.id === 'drop')).toMatchObject({ ok: false, limit: -GATE_DEFAULTS.maxDrop });
    expect(v.changes).toHaveLength(4);
    expect(gate(worse, base, { maxDrop: 0.06 }).pass).toBe(true);
  });

  it('scores the drop as the mean of task means, as the scoreboard does', () => {
    // One task falls 0.3 on one of its two flights: that task's mean falls 0.15, the score half of that.
    const v = gate([flight('sprint', 1, 0.2), flight('sprint', 2, 0.6), flight('large', 101, 0.4), flight('large', 102, 0.3)], base, { maxTaskDrop: 0.1 });
    expect(v.rows[0]!.diff!.mean).toBeCloseTo(-0.075, 12);
    expect(v.rows[0]!.taskDiffs.sprint).toBeCloseTo(-0.15, 12);
    expect(v.checks.filter((c) => !c.ok).map((c) => `${c.id} ${c.task ?? ''}`)).toEqual(['drop ', 'task-drop sprint']);
  });

  it('counts crashes on the same flights, and allows maxCrashRise more', () => {
    const crashy = base.map((f, i) => (i === 0 ? { ...f, crashed: true } : f));
    expect(gate(crashy, base).checks.find((c) => c.id === 'crash-rise')).toMatchObject({ ok: false, value: 1 });
    expect(gate(crashy, base, { maxCrashRise: 1 }).pass).toBe(true);
    // A crash the baseline also had is not a new one.
    expect(gate(crashy, crashy).pass).toBe(true);
  });

  it('applies the rules on the candidate alone with no baseline, and says so', () => {
    const v = gate(base, null, { minScore: 0.5, maxCrashRate: 0 });
    expect(v.checks.map((c) => `${c.id} ${c.ok}`)).toEqual(['min-score false', 'crash-rate true']);
    expect(v.notes.join(' ')).toMatch(/No baseline/);
    expect(gate(base, null).pass).toBe(true);
    expect(gate([], null).pass).toBe(false);
  });

  it('compares only the flights both sides flew, and says how many it could not', () => {
    const v = gate([...base, flight('large', 103, 0.9)], base.slice(0, 3));
    expect(v.rows[0]).toMatchObject({ pairs: 3, unpaired: 2 });
    expect(v.notes.join(' ')).toMatch(/2 of 5 flights have no twin/);
    expect(gate(base, [flight('sprint', 99, 0.1)]).notes.join(' ')).toMatch(/none of these flights/);
  });

  it('fills defaults without inventing limits', () => {
    expect(gateLimits()).toEqual({ maxDrop: 0.02, maxCrashRise: 0 });
    expect(gateLimits({ minScore: 0.4 })).toEqual({ maxDrop: 0.02, maxCrashRise: 0, minScore: 0.4 });
  });

  it('writes Markdown for the job summary and JUnit for test views', () => {
    const v = gate([flight('sprint', 1, 0.1, { crashed: true }), ...base.slice(1)], base);
    const md = gateMarkdown(v, { command: 'npm run gate -- x.json' });
    expect(md).toMatch(/^## ❌ FrontierFly gate failed: mine/);
    expect(md).toContain('| default | sprint | 1 | 50.0% | 10.0% crashed | −40.0 pts |');
    expect(md).toContain('Reproduce: `npm run gate -- x.json`');
    const report = parseJunit(gateJunit(v));
    expect(report).toMatchObject({ name: 'FrontierFly gate', tests: 2, failures: 2 });
    expect(report.suites[0]!.cases.map((c) => [c.name, c.failure?.type])).toEqual([
      ['drop default', 'below-threshold'],
      ['crash-rise default', 'crash'],
    ]);
    expect(report.suites[0]!.properties.verdict).toBe('fail');
  });
});

describe('gate block', () => {
  it('is checked with the experiment and stays out of the resume hash', () => {
    const e = { schemaVersion: 1, name: 'g', seeds: { split: 'dev' }, pilots: ['planner', 'p.ts'] };
    expect(validateExperiment({ ...e, gate: { maxDrop: 0.03, against: 'base' } }).issues).toEqual([]);
    expect(validateExperiment({ ...e, gate: { maxDrop: 2 } }).issues.map((i) => i.path)).toEqual(['gate.maxDrop']);
    expect(validateExperiment({ ...e, gate: { pilot: 'q.ts' } }).issues.map((i) => i.path)).toEqual(['gate.pilot']);
    expect(validateExperiment({ ...e, gate: { surprise: 1 } }).issues.map((i) => i.path)).toEqual(['gate.surprise']);
    const dir = mkdtempSync(join(tmpdir(), 'gate-hash-'));
    const plain = { ...e, pilots: ['planner'] };
    writeFileSync(join(dir, 'a.json'), JSON.stringify(plain));
    writeFileSync(join(dir, 'b.json'), JSON.stringify({ ...plain, gate: { maxDrop: 0.05 } }));
    expect(resolveExperiment(join(dir, 'b.json'), 't').hash).toBe(resolveExperiment(join(dir, 'a.json'), 't').hash);
  });

  it('tests the first pilot file unless told otherwise', () => {
    const e = { schemaVersion: 1 as const, name: 'g', seeds: { split: 'dev' as const }, pilots: ['planner', 'mine.py', 'theirs.ts'] };
    expect(defaultGatePilot(e)).toBe('mine.py');
    expect(defaultGatePilot({ ...e, pilots: ['planner', 'nbvp'] })).toBe('planner');
    expect(defaultGatePilot({ ...e, gate: { pilot: 'theirs.ts' } })).toBe('theirs.ts');
  });
});

describe('a team repository gated end to end', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Team', '-c', 'user.email=team@example.com', ...args], { encoding: 'utf8' });

  it('passes a change that flies the same, fails one that flies worse, and passes a first run with no baseline', async () => {
    // The sample outside-style repository: its pilot imports frontier-fly by package name.
    const team = mkdtempSync(join(tmpdir(), 'gate-team-'));
    cpSync(resolve('tests/fixtures/gate-team'), team, { recursive: true });
    git(team, 'init', '-q', '-b', 'main');
    git(team, 'add', '-A');
    git(team, 'commit', '-qm', 'Our planner');
    const exp = join(team, 'frontier-fly', 'experiment.json');
    const quiet = () => {};
    const out = join(team, '.gate');
    const summary = join(team, 'summary.md');

    // A refactor that flies the same: every flight scores what it scored at main.
    writeFileSync(join(team, 'planner', 'pilot.ts'), `${readFileSync(join(team, 'planner', 'pilot.ts'), 'utf8')}// tidied\n`);
    const same = await runGate(exp, { baseRef: 'main', out, log: quiet, summary });
    expect(same.verdict.pass).toBe(true);
    expect(same.verdict.against).toMatch(/^main \([0-9a-f]{7}\)$/);
    expect(same.verdict.rows[0]).toMatchObject({ flights: 3, pairs: 3, better: 0, worse: 0 });
    expect(same.verdict.rows[0]!.diff!.mean).toBe(0);
    expect(readFileSync(summary, 'utf8')).toMatch(/✅ FrontierFly gate passed/);

    // Cruising at 0.5 m/s instead of 1.6 sees less of each building in the 30 s sprint.
    git(team, 'checkout', '-q', '--', 'planner/pilot.ts');
    git(team, 'checkout', '-qb', 'slower');
    writeFileSync(join(team, 'planner', 'tuning.ts'), 'export const CRUISE_MPS = 0.5;\n');
    git(team, 'commit', '-qam', 'Cruise slower');
    const worse = await runGate(exp, { baseRef: 'main', out, log: quiet });
    expect(worse.verdict.pass).toBe(false);
    expect(worse.verdict.rows[0]!.diff!.mean).toBeLessThan(-0.02);
    expect(worse.verdict.rows[0]!.worse).toBe(3);
    expect(readFileSync(join(out, 'gate.md'), 'utf8')).toMatch(/❌ FrontierFly gate failed/);
    expect(JSON.parse(readFileSync(join(out, 'gate.json'), 'utf8'))).toMatchObject({ pass: false, experiment: 'team-planner' });
    // The base checkout is cleaned up.
    expect(git(team, 'worktree', 'list').trim().split('\n')).toHaveLength(1);

    // Before the experiment file existed there is nothing to compare with: the first pull request passes.
    git(team, 'checkout', '-q', '--orphan', 'empty');
    git(team, 'rm', '-rqf', '.');
    git(team, 'commit', '-q', '--allow-empty', '-m', 'empty');
    git(team, 'checkout', '-q', 'slower');
    const fresh = await runGate(exp, { baseRef: 'empty', out, log: quiet });
    expect(fresh.verdict).toMatchObject({ pass: true, rows: [{ pairs: 0 }] });
    expect(fresh.verdict.notes.join(' ')).toMatch(/did not exist/);
  }, 240_000);
});
