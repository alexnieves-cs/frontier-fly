import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHECKS, issueTitle, openBody, plan } from '../../scripts/health/issues.mjs';
import { classify, extractLinks } from '../../scripts/health/links.mjs';
import { breakingPart, heldBack, staleMajors } from '../../scripts/health/freshness.mjs';

describe('health issues', () => {
  it('opens an issue on a new failure, comments on a repeat, closes on recovery, ignores skips', () => {
    const open = { [issueTitle('links')]: 7, [issueTitle('px4')]: 9 };
    const actions = plan(
      { 'live-site': 'failure', links: 'failure', px4: 'success', scoreboard: 'success', dependencies: 'skipped', 'published-image': 'cancelled' },
      open,
    );
    expect(actions).toEqual([
      { kind: 'open', check: 'live-site', title: 'Health check failing: live-site' },
      { kind: 'comment', check: 'links', number: 7 },
      { kind: 'close', check: 'px4', number: 9 },
    ]);
  });

  it('leaves an open issue alone when its check was skipped (the daily runs skip the weekly checks)', () => {
    expect(plan({ px4: 'skipped' }, { [issueTitle('px4')]: 3 })).toEqual([]);
  });

  it('describes every check the workflow reports', () => {
    const workflow = readFileSync('.github/workflows/health.yml', 'utf8');
    const reported = [...workflow.matchAll(/"([a-z0-9-]+)": "\$\{\{ needs\.\1\.result \}\}"/g)].map((m) => m[1]);
    expect(reported.sort()).toEqual(Object.keys(CHECKS).sort());
    for (const check of reported) {
      expect(openBody(check, 'https://run')).toContain(CHECKS[check]);
      expect(readFileSync('docs/HEALTH.md', 'utf8')).toContain(`\`${check}\``);
    }
  });
});

describe('link check', () => {
  it('finds Markdown and HTML links but not code', () => {
    const text = [
      'See [the guide](docs/GUIDE.md#start) and ![shot](docs/media/a.png "A shot").',
      '<a href="https://example.org/x">x</a> <img src="logo.svg"> <https://alexnieves-cs.github.io/frontier-fly/>',
      '`[not](a-link.md)`',
      '```',
      '[also not](b.md)',
      '```',
      '[ref]: https://threejs.org',
    ].join('\n');
    expect(extractLinks(text)).toEqual([
      'docs/GUIDE.md#start',
      'docs/media/a.png',
      'https://example.org/x',
      'logo.svg',
      'https://alexnieves-cs.github.io/frontier-fly/',
      'https://threejs.org',
    ]);
  });

  it('resolves relative links from the linking file and skips what cannot be checked', () => {
    expect(classify('../src/sim/env.ts#L3', 'docs/GUIDE.md')).toEqual({ kind: 'local', path: 'src/sim/env.ts' });
    expect(classify('/CREDITS.md', 'docs/GUIDE.md')).toEqual({ kind: 'local', path: 'CREDITS.md' });
    expect(classify('https://threejs.org/#x', 'README.md')).toEqual({ kind: 'web', url: 'https://threejs.org/' });
    for (const link of ['#top', 'mailto:a@b.c', 'http://localhost:5173/', 'https://example.com/x']) {
      expect(classify(link, 'README.md').kind).toBe('skip');
    }
  });

  it('finds no broken local link in the repository', async () => {
    const { execFileSync } = await import('node:child_process');
    const { existsSync } = await import('node:fs');
    const files = execFileSync('git', ['ls-files', '*.md'], { encoding: 'utf8' })
      .split('\n')
      .filter((f) => f && !f.endsWith('.template.md'));
    const broken = files.flatMap((file) =>
      extractLinks(readFileSync(file, 'utf8'))
        .map((link) => ({ link, c: classify(link, file) }))
        .filter(({ c }) => c.kind === 'local' && !existsSync(c.path))
        .map(({ link }) => `${file}: ${link}`),
    );
    expect(broken).toEqual([]);
  });
});

describe('dependency freshness', () => {
  it('treats a 0.x minor as the breaking part', () => {
    expect(breakingPart('0.170.0')).toBe('0.170');
    expect(breakingPart('^6.0.3')).toBe('6');
  });

  it('flags a major left behind unless dependabot.yml holds it back', () => {
    const held = heldBack(readFileSync('.github/dependabot.yml', 'utf8'));
    expect(held.get('three')).toContain('version-update:semver-minor');
    const stale = staleMajors(
      {
        three: { current: '0.170.0', latest: '0.187.0' },
        typescript: { current: '6.0.3', latest: '7.0.2' },
        vite: { current: '7.1.0', latest: '8.4.2' },
        vitest: { current: '4.1.0', latest: '4.2.0' },
      },
      held,
    );
    expect(stale.map((s) => s.name)).toEqual(['vite']);
  });
});
