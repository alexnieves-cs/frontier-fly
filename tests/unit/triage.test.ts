import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { areasFor, issueActions, labelSync, loadConfig, patternRegex, pullActions } from '../../scripts/triage/triage.mjs';

const ROOT = resolve(__dirname, '../..');
const config = loadConfig();
const user = { login: 'someone', type: 'User' };

describe('triage config', () => {
  it('lists a label for every area, the triage label and the first-contribution label', () => {
    const names = new Set(config.labels.map((l) => l.name));
    for (const a of config.areas) expect(names.has(a.label), a.label).toBe(true);
    expect(names.has(config.triageLabel)).toBe(true);
    expect(names.has(config.firstContributionLabel)).toBe(true);
    for (const l of config.labels) {
      expect(l.color, l.name).toMatch(/^[0-9a-f]{6}$/);
      expect(l.description.length, l.name).toBeLessThanOrEqual(100);
    }
  });

  it('labels every issue template applies', () => {
    const names = new Set(config.labels.map((l) => l.name));
    for (const t of ['bug_report.yml', 'feature_request.yml', 'benchmark_report.yml']) {
      const labels = /^labels: \[([^\]]*)\]/m.exec(readFileSync(join(ROOT, '.github/ISSUE_TEMPLATE', t), 'utf8'))![1];
      for (const l of labels.split(',').map((s) => s.trim())) expect(names.has(l), `${t}: ${l}`).toBe(true);
    }
  });

  it('names only folders and files that exist', () => {
    for (const a of config.areas) {
      for (const p of a.paths.filter((p) => !p.includes('*'))) expect(existsSync(join(ROOT, p)), p).toBe(true);
    }
  });

  it('is explained in CONTRIBUTING.md', () => {
    const contributing = readFileSync(join(ROOT, 'CONTRIBUTING.md'), 'utf8');
    for (const l of [config.triageLabel, 'good first issue', 'help wanted']) expect(contributing).toContain(`\`${l}\``);
  });
});

describe('path patterns', () => {
  it('matches folders, one-level globs and any-depth globs', () => {
    expect(patternRegex('src/sim/').test('src/sim/dynamics/dr.ts')).toBe(true);
    expect(patternRegex('src/sim/').test('src/simx/a.ts')).toBe(false);
    expect(patternRegex('*.html').test('sim.html')).toBe(true);
    expect(patternRegex('*.html').test('docs/x.html')).toBe(false);
    expect(patternRegex('**/*.md').test('README.md')).toBe(true);
    expect(patternRegex('**/*.md').test('docs/cards/a.md')).toBe(true);
    expect(patternRegex('scripts/train-*').test('scripts/train-ppo.ts')).toBe(true);
    expect(patternRegex('action.yml').test('action.yml')).toBe(true);
    expect(patternRegex('action.yml').test('x/action.yml')).toBe(false);
  });

  it('gives a pull request the areas it touches, in config order', () => {
    expect(areasFor(['src/sim/sensors.ts', 'docs/ADD_A_SENSOR.md', 'python/frontierfly/pilot.py'], config)).toEqual([
      'area: simulator',
      'area: python',
      'area: docs',
    ]);
    expect(areasFor(['package-lock.json'], config)).toEqual([]);
  });
});

describe('issues', () => {
  const issue = (over = {}) => ({ number: 1, user, author_association: 'NONE', labels: [] as { name: string }[], ...over });

  it('marks a new issue from outside for triage, but not a maintainer’s or a bot’s', () => {
    expect(issueActions({ action: 'opened', issue: issue({ labels: [{ name: 'bug' }] }) }, config)).toEqual({ add: ['needs-triage'], remove: [] });
    expect(issueActions({ action: 'opened', issue: issue({ author_association: 'OWNER' }) }, config).add).toEqual([]);
    expect(issueActions({ action: 'opened', issue: issue({ user: { login: 'github-actions[bot]', type: 'Bot' } }) }, config).add).toEqual([]);
  });

  it('takes the mark off when a maintainer labels, assigns or closes', () => {
    const marked = issue({ labels: [{ name: 'needs-triage' }, { name: 'bug' }] });
    expect(issueActions({ action: 'labeled', issue: marked, label: { name: 'area: site' }, sender: user }, config, true).remove).toEqual(['needs-triage']);
    expect(issueActions({ action: 'assigned', issue: marked, sender: user }, config, true).remove).toEqual(['needs-triage']);
    expect(issueActions({ action: 'closed', issue: marked, sender: user }, config).remove).toEqual(['needs-triage']);
  });

  it('keeps the mark for a template label, the mark itself, or someone who cannot triage', () => {
    const marked = issue({ labels: [{ name: 'needs-triage' }, { name: 'bug' }] });
    expect(issueActions({ action: 'labeled', issue: marked, label: { name: 'bug' }, sender: user }, config, true).remove).toEqual([]);
    expect(issueActions({ action: 'labeled', issue: marked, label: { name: 'needs-triage' }, sender: user }, config, true).remove).toEqual([]);
    expect(issueActions({ action: 'labeled', issue: marked, label: { name: 'area: site' }, sender: user }, config, false).remove).toEqual([]);
  });
});

describe('pull requests', () => {
  const pr = (over = {}) => ({ number: 2, user, author_association: 'CONTRIBUTOR', labels: [] as { name: string }[], ...over });

  it('adds missing area labels only', () => {
    const r = pullActions({ action: 'synchronize', pull_request: pr({ labels: [{ name: 'area: docs' }] }) }, ['docs/FAQ.md', '.github/workflows/ci.yml'], config);
    expect(r).toEqual({ add: ['area: ci'], comment: null });
  });

  it('welcomes a first-time contributor once', () => {
    const first = pr({ author_association: 'FIRST_TIME_CONTRIBUTOR' });
    const opened = pullActions({ action: 'opened', pull_request: first }, ['README.md'], config);
    expect(opened.add).toEqual(['area: docs', 'first contribution']);
    expect(opened.comment).toContain('@someone');
    expect(pullActions({ action: 'synchronize', pull_request: first }, ['README.md'], config).comment).toBeNull();
    // The scheduled sweep passes 'opened' every time; the label it added stops a second welcome.
    const welcomed = pr({ author_association: 'FIRST_TIME_CONTRIBUTOR', labels: [{ name: 'area: docs' }, { name: 'first contribution' }] });
    expect(pullActions({ action: 'opened', pull_request: welcomed }, ['README.md'], config)).toEqual({ add: [], comment: null });
  });
});

describe('label sync', () => {
  it('creates missing labels and updates ones that differ, matching names case-insensitively', () => {
    const wanted = [
      { name: 'bug', color: 'd73a4a', description: 'Something does not work as documented' },
      { name: 'good first issue', color: '7057ff', description: 'Small' },
      { name: 'area: site', color: 'bfd4f2', description: 'Pages' },
    ];
    const existing = [
      { name: 'bug', color: 'd73a4a', description: 'Something does not work as documented' },
      { name: 'Good First Issue', color: '7057ff', description: 'Small' },
    ];
    const { create, update } = labelSync(existing, wanted);
    expect(create.map((l) => l.name)).toEqual(['area: site']);
    expect(update).toEqual([{ ...wanted[1], current: 'Good First Issue' }]);
  });
});

describe('triage workflow', () => {
  const wf = readFileSync(join(ROOT, '.github/workflows/triage.yml'), 'utf8');
  it('does not use pull_request_target, which GitHub blocks in public repositories by default', () => {
    expect(wf).not.toMatch(/^\s*pull_request_target:/m);
    expect(wf).toMatch(/^\s*schedule:/m);
  });
});
