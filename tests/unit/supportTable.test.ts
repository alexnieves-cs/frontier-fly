import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// docs/SUPPORT.md promises only what CI runs. These tests read the workflows and the package manifests and fail
// when the support tables and CI disagree, in either direction.
const ROOT = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const support = read('docs/SUPPORT.md');
const ci = read('.github/workflows/ci.yml');
const pkg = JSON.parse(read('package.json')) as { engines: { node: string }; scripts: Record<string, string> };

/** The rows of the first Markdown table after a heading, as arrays of trimmed cells (header row dropped). */
function table(heading: string): string[][] {
  const start = support.indexOf(`\n${heading}\n`);
  expect(start, `SUPPORT.md has "${heading}"`).toBeGreaterThan(-1);
  const lines = support.slice(start + heading.length + 2).split('\n');
  const first = lines.findIndex((l) => l.startsWith('|'));
  const rows: string[][] = [];
  for (const line of lines.slice(first)) {
    if (!line.startsWith('|')) break;
    rows.push(line.slice(1, -1).split('|').map((c) => c.trim()));
  }
  return rows.slice(2);
}

/** The code spans in a string, in order. */
const spans = (s: string) => [...s.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
/** The first code span of each row's first cell. */
const firstColumn = (rows: string[][]) => rows.map((r) => spans(r[0])[0]);
/** The values of a one-line YAML list (`key: [a, 'b']`) everywhere it appears in ci.yml. */
function yamlLists(key: string): string[] {
  return [...ci.matchAll(new RegExp(`^\\s*${key}: \\[([^\\]]*)\\]`, 'gm'))].flatMap((m) =>
    m[1].split(',').map((v) => v.trim().replace(/^'|'$/g, '')),
  );
}
/** Every literal `key: value` in ci.yml (not `${{ }}` expressions). */
function yamlScalars(key: string): string[] {
  return [...ci.matchAll(new RegExp(`^\\s*${key}: '?([^'\\s$]+)'?\\s*$`, 'gm'))].map((m) => m[1]);
}
const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

describe('docs/SUPPORT.md matches CI', () => {
  it('lists exactly the Node.js versions CI runs', () => {
    const ciNodes = sorted([...yamlScalars('node-version'), ...yamlLists('node'), ...yamlLists('node-version')]);
    expect(sorted(firstColumn(table('### Node.js (the CLI, the SDK, the benchmark tools and building the site)')))).toEqual(ciNodes);
    // The oldest tested version is the one package.json asks for, and .nvmrc pins it.
    expect(pkg.engines.node).toBe(`>=${ciNodes[0]}`);
    expect(support).toContain(`Node \`${pkg.engines.node}\``);
    expect(read('.nvmrc').trim()).toBe(ciNodes[0]);
  });

  it('lists exactly the Python versions CI runs', () => {
    const ciPythons = sorted([...yamlScalars('python-version'), ...yamlLists('python')]);
    expect(sorted(firstColumn(table('### Python (the `frontierfly` package)')))).toEqual(ciPythons);
    const requires = /requires-python = "([^"]+)"/.exec(read('python/pyproject.toml'))![1];
    expect(requires).toBe(`>=${ciPythons[0]}`);
    expect(support).toContain(`Python \`${requires}\``);
  });

  it('lists exactly the platforms the same-flight check runs on', () => {
    const rows = table('### Operating systems (the CLI and the benchmark)');
    expect(sorted(rows.flatMap((r) => r.slice(1).flatMap(spans)))).toEqual(sorted(yamlLists('os')));
  });

  it('lists exactly the browser projects CI runs', () => {
    const rows = table('### Browsers (the site)');
    const listed = rows.flatMap((r) => spans(r[1])).filter((s) => s !== 'newest-browsers');
    // Pull-request e2e: package.json's test:e2e projects (minus the two that are not a browser of their own),
    // and the browser matrix's --project flags.
    const e2e = [...pkg.scripts['test:e2e'].matchAll(/--project=(\S+)/g)].map((m) => m[1]);
    const matrix = [...ci.matchAll(/--project=([\w-]+)/g)].map((m) => m[1]);
    expect(ci).toContain('npm run test:e2e');
    expect(sorted(listed)).toEqual(sorted([...e2e.filter((p) => p !== 'outdoor' && p !== 'tour'), ...matrix]));
    expect(read('.github/workflows/health.yml')).toContain('newest-browsers');
  });

  it('names the Docker platforms and autopilot versions CI builds', () => {
    const platforms = /platforms: (\S+)/.exec(read('.github/workflows/docker.yml'))![1].split(',');
    for (const p of platforms) expect(support).toContain(`\`${p}\``);
    const px4 = read('.github/workflows/px4.yml');
    const rows = table('### Autopilots in the loop (simulation only)');
    expect(rows.map((r) => spans(r[1])[0])).toEqual([
      /PX4_VERSION: (\S+)/.exec(px4)![1],
      /ARDUPILOT_VERSION: (\S+)/.exec(px4)![1],
    ]);
  });

  it('is linked from the README, the docs index, CONTRIBUTING and SECURITY', () => {
    expect(read('README.md')).toContain('](docs/SUPPORT.md)');
    expect(read('docs/README.md')).toContain('](SUPPORT.md)');
    expect(read('CONTRIBUTING.md')).toContain('](docs/SUPPORT.md)');
    expect(read('SECURITY.md')).toContain('](docs/SUPPORT.md)');
  });
});
