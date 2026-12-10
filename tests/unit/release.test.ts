import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  VERSION_FILES,
  absoluteLinks,
  anchor,
  autoSummary,
  breakingGuard,
  cutChangelog,
  expectedAssets,
  nextVersion,
  releaseNotes,
  stagePlan,
  unwrap,
} from '../../scripts/release/lib.mjs';

// The text edits behind one-click releases (scripts/release, .github/workflows/release-pr.yml).
describe('release: next version', () => {
  it('bumps major, minor and patch', () => {
    expect(nextVersion('1.4.0', 'major')).toBe('2.0.0');
    expect(nextVersion('1.4.2', 'minor')).toBe('1.5.0');
    expect(nextVersion('1.4.2', 'patch')).toBe('1.4.3');
  });
  it('takes an explicit version only if it is higher', () => {
    expect(nextVersion('1.4.0', '1.10.0')).toBe('1.10.0');
    expect(() => nextVersion('1.4.0', '1.4.0')).toThrow(/not higher/);
    expect(() => nextVersion('1.4.0', '1.3.9')).toThrow(/not higher/);
    expect(() => nextVersion('1.4.0', 'v1.5')).toThrow(/major, minor, patch/);
  });
});

describe('release: version files', () => {
  it('rewrites every file the version test reads, and nothing else in them', () => {
    for (const f of VERSION_FILES) {
      const before = readFileSync(f.path, 'utf8');
      const after = f.set(before, '9.8.7', '2031-01-02');
      expect(after, f.path).toContain('9.8.7');
      const changed = after.split('\n').filter((l, i) => l !== before.split('\n')[i]);
      expect(changed.length, f.path).toBeLessThanOrEqual(2);
      expect(changed.every((l) => l.includes('9.8.7') || l.includes('2031-01-02')), f.path).toBe(true);
    }
  });
});

const LOG = `# Changelog

Intro.

## Unreleased

### Newer thing (2026-12-11)

- Did [a thing](docs/A.md) and
  wrapped a line.

### Older thing (2026-12-10)

- Another.

## 1.4.0 (2026-12-10)

Old summary.
`;

describe('release: changelog cut', () => {
  it('dates the Unreleased section, opens an empty one, and writes a summary from its topics', () => {
    const out = cutChangelog(LOG, '1.5.0', '2026-12-12', '1.4.0');
    expect(out).toContain('## Unreleased\n\n## 1.5.0 (2026-12-12)\n\nWhat changed since 1.4.0, newest first: newer thing and older thing.\n\n### Newer thing');
    expect(out).toContain('## 1.4.0 (2026-12-10)\n\nOld summary.');
    expect(out.startsWith('# Changelog\n\nIntro.\n\n')).toBe(true);
  });
  it('keeps a summary the Unreleased section already has, and lets one be given', () => {
    const withIntro = LOG.replace('## Unreleased\n\n', '## Unreleased\n\nHand-written.\n\n');
    expect(cutChangelog(withIntro, '1.5.0', '2026-12-12', '1.4.0')).toContain('## 1.5.0 (2026-12-12)\n\nHand-written.\n\n### Newer');
    expect(cutChangelog(LOG, '1.5.0', '2026-12-12', '1.4.0', 'Given.')).toContain('## 1.5.0 (2026-12-12)\n\nGiven.\n\n### Newer');
  });
  it('refuses an empty Unreleased section or a version already there', () => {
    const empty = cutChangelog(LOG, '1.5.0', '2026-12-12', '1.4.0');
    expect(() => cutChangelog(empty, '1.6.0', '2026-12-13', '1.5.0')).toThrow(/empty/);
    expect(() => cutChangelog(LOG, '1.4.0', '2026-12-12', '1.3.0')).toThrow(/already has/);
  });
  it('lists three or more topics with semicolons', () => {
    expect(autoSummary('### A one\n\n### B two (2026-01-01)\n\n### C three', '1.0.0')).toBe(
      'What changed since 1.0.0, newest first: a one; b two; and c three.',
    );
  });
  it('cuts the real changelog', () => {
    const real = readFileSync('CHANGELOG.md', 'utf8');
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    const next = nextVersion(pkg.version, 'minor');
    if (!/## Unreleased\n\n(### |- |[^#])/.test(real)) return; // just after a release: nothing to cut
    const out = cutChangelog(real, next, '2031-01-02', pkg.version);
    expect(out).toContain(`## ${next} (2031-01-02)`);
    expect(out.length).toBeGreaterThan(real.length);
    expect(releaseNotes(out, next)).toContain(`/blob/v${next}/CHANGELOG.md#${next.replace(/\./g, '')}-2031-01-02`);
  });
});

describe('release: breaking changes need a major release', () => {
  const log = (unreleased: string) => `# Changelog\n\n## Unreleased\n\n${unreleased}\n## 1.5.0 (2026-12-10)\n\n### Breaking\n\n- old\n`;
  it('lets any release through when Unreleased lists no breaking change', () => {
    expect(breakingGuard(log('### API changes\n\n- `x`\n'), '1.5.0', '1.6.0')).toBeNull();
  });
  it('refuses a minor or patch release while Unreleased has a Breaking subsection', () => {
    const l = log('### Breaking\n\n- `BenchPilot`: changed.\n');
    expect(breakingGuard(l, '1.5.0', '1.6.0')).toMatch(/must be a major release \(major, or 2\.0\.0\)/);
    expect(breakingGuard(l, '2.0.0', '2.0.1')).toMatch(/3\.0\.0/);
    expect(breakingGuard(l, '1.5.0', '2.0.0')).toBeNull();
  });
});

describe('release: notes', () => {
  const cut = cutChangelog(LOG, '1.5.0', '2026-12-12', '1.4.0');
  const notes = releaseNotes(cut, '1.5.0');
  it('carries the summary, the topics, the files and a link to the changelog at the tag', () => {
    expect(notes).toMatch(/^What changed since 1\.4\.0/);
    expect(notes).toContain('## Newer thing (2026-12-11)');
    expect(notes).toContain('- Did [a thing](https://github.com/alexnieves-cs/frontier-fly/blob/v1.5.0/docs/A.md) and wrapped a line.');
    expect(notes).toContain('frontier-fly-cli-1.5.0.tar.gz');
    expect(notes).toContain('https://github.com/alexnieves-cs/frontier-fly/blob/v1.5.0/CHANGELOG.md#150-2026-12-12');
    expect(notes).not.toContain('Dry run');
    expect(releaseNotes(cut, '1.5.0', { dryRun: true })).toMatch(/^> \*\*Dry run\.\*\*/);
  });
  it('builds notes for every past release in the real changelog', () => {
    const real = readFileSync('CHANGELOG.md', 'utf8');
    for (const v of ['1.4.0', '1.2.0', '1.0.0']) expect(releaseNotes(real, v).length).toBeGreaterThan(200);
    expect(() => releaseNotes(real, '0.0.1')).toThrow(/no 0\.0\.1 section/);
  });
  it('joins wrapped lines but keeps lists, headings and tables apart', () => {
    expect(unwrap('a\nb\n\n- c\n  d\n- e\n\n| x |\n| y |\n### h\ntext')).toBe('a b\n\n- c d\n- e\n\n| x |\n| y |\n### h\ntext');
  });
  it('leaves absolute links and anchors alone', () => {
    expect(absoluteLinks('[a](https://x.y) [b](#c) [d](./e.md)', 'v1.0.0')).toBe(
      '[a](https://x.y) [b](#c) [d](https://github.com/alexnieves-cs/frontier-fly/blob/v1.0.0/e.md)',
    );
    expect(anchor('1.4.0 (2026-12-10)')).toBe('140-2026-12-10');
  });
});

describe('release: staged files', () => {
  it('names every file release.yml and pypi.yml would ship, and a checksum list', () => {
    const files = expectedAssets('1.5.0');
    expect(files).toContain('frontier-fly-report.pdf');
    expect(files).toContain('frontier-fly-cli-1.5.0.tar.gz');
    expect(files).toContain('frontierfly-1.5.0-py3-none-any.whl');
    expect(files).toContain('SHA256SUMS');
    expect(new Set(files).size).toBe(files.length);
  });
  it('the release workflow asks the staging rule on every push that could change a release', () => {
    const wf = readFileSync('.github/workflows/release-pr.yml', 'utf8');
    expect(wf).toContain('paths: [package.json, CHANGELOG.md]');
    expect(wf).toContain('node scripts/release/plan.mjs');
    expect(wf).toContain('BEFORE: ${{ github.event.before }}');
  });
  it('the release workflow names the tag whenever it edits a draft, and checks the draft carries it', () => {
    // GitHub swaps a draft's tag for a placeholder when an edit leaves tag_name out; publishing would then tag that.
    const wf = readFileSync('.github/workflows/release-pr.yml', 'utf8');
    const patch = wf.slice(wf.indexOf('if [ -n "$id" ]; then'), wf.indexOf('gh api -X PATCH'));
    expect(patch).toContain('tag_name: $tag');
    expect(wf).toContain('if [ "$tag" != "$TAG" ]');
  });
  it('the release workflow stages exactly these files', () => {
    const wf = readFileSync('.github/workflows/release-pr.yml', 'utf8');
    expect(wf).toContain('expectedAssets(process.env.VERSION)');
    for (const job of ['build-cli', 'build-python', 'build-report', 'stage']) expect(wf).toContain(`\n  ${job}:`);
  });
});

// A staged draft stays at the commit it was cut from (stagePlan; scripts/release/plan.mjs applies it).
describe('release: when a push stages the draft', () => {
  const cut = cutChangelog(LOG, '1.5.0', '2026-12-12', '1.4.0');
  const notes = releaseNotes(cut, '1.5.0');
  const staged = { version: '1.5.0', notes };
  it('stages when the push moves the version', () => {
    const plan = stagePlan({ version: '1.5.0', published: false, notes, before: { version: '1.4.0', notes: null } });
    expect(plan.stage).toBe(true);
    expect(plan.reason).toContain('from 1.4.0');
  });
  it('leaves the draft alone when a later push changes neither the version nor its notes', () => {
    const later = cut.replace('## Unreleased\n', '## Unreleased\n\n### Work for the next release\n\n- Not in 1.5.0.\n');
    expect(later).not.toBe(cut);
    expect(releaseNotes(later, '1.5.0')).toBe(notes);
    const plan = stagePlan({ version: '1.5.0', published: false, notes: releaseNotes(later, '1.5.0'), before: staged });
    expect(plan.stage).toBe(false);
    expect(plan.reason).toContain('stays at the commit it was cut from');
  });
  it('restages when the push changes that version\'s section of the changelog', () => {
    const fixed = cut.replace('### Newer thing', '### A fix before publishing\n\n- Fixed it.\n\n### Newer thing');
    const plan = stagePlan({ version: '1.5.0', published: false, notes: releaseNotes(fixed, '1.5.0'), before: staged });
    expect(plan.stage).toBe(true);
    expect(plan.reason).toContain('Restaging');
  });
  it('never stages a published version, or one with no changelog section', () => {
    expect(stagePlan({ version: '1.5.0', published: true, notes, before: { version: '1.4.0', notes: null } }).stage).toBe(false);
    const none = stagePlan({ version: '1.6.0', published: false, notes: null, before: staged });
    expect(none.stage).toBe(false);
    expect(none.warn).toBe(true);
  });
  it('stages when the commit before the push cannot be read', () => {
    expect(stagePlan({ version: '1.5.0', published: false, notes, before: null }).stage).toBe(true);
  });
});
