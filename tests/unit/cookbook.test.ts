import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs module, no types
import { COOKBOOK_ORDER, anchor, cookbookMarkdown, recipes } from '../../scripts/docs/cookbook.mjs';

// The cookbook (docs/COOKBOOK.md from python/cookbook/), and the promise that CI runs every recipe in it.
const ROOT = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const DIR = 'python/cookbook';
const files = readdirSync(join(ROOT, DIR)).filter((f) => (f.endsWith('.py') && f !== 'run.py') || f.endsWith('.ipynb'));

describe('cookbook', () => {
  it('the page is generated from the recipes and up to date', () => {
    expect(read('docs/COOKBOOK.md')).toBe(cookbookMarkdown(ROOT));
  });

  it('lists every recipe once, in the declared order, each with a title, a Needs line and code', () => {
    const all = recipes(ROOT) as { stem: string; title: string; needs: string; blocks: { code?: string }[] }[];
    expect(all.map((r) => r.stem).sort()).toEqual(files.map((f) => f.replace(/\.(py|ipynb)$/, '')).sort());
    expect([...COOKBOOK_ORDER].sort(), 'COOKBOOK_ORDER names exactly the recipes').toEqual(all.map((r) => r.stem).sort());
    const titles = new Set<string>();
    for (const r of all) {
      expect(r.title.length, r.stem).toBeGreaterThan(5);
      expect(titles.has(anchor(r.title)), `${r.stem}: a unique heading`).toBe(false);
      titles.add(anchor(r.title));
      expect(r.needs, r.stem).toMatch(/pip install|nothing beyond/);
      expect(r.blocks.some((b) => b.code), r.stem).toBe(true);
    }
  });

  it('every recipe has a quick mode, and notebooks are committed without outputs', () => {
    for (const f of files) {
      const text = read(`${DIR}/${f}`);
      expect(text, `${f} reads FRONTIERFLY_QUICK`).toContain('FRONTIERFLY_QUICK');
      if (f.endsWith('.ipynb')) {
        for (const cell of JSON.parse(text).cells) {
          if (cell.cell_type === 'code') expect(cell.outputs, `${f}: outputs cleared`).toEqual([]);
        }
      }
    }
  });

  it('the runner runs every example in python/examples too', () => {
    const runner = read(`${DIR}/run.py`);
    for (const f of readdirSync(join(ROOT, 'python/examples')).filter((x) => x.endsWith('.py'))) {
      expect(runner, `run.py's EXAMPLES has ${f}`).toContain(`"${f}":`);
    }
  });

  it('CI runs the cookbook on pull requests that touch the Python package, with pinned libraries', () => {
    const wf = read('.github/workflows/cookbook.yml');
    for (const path of ['python/**', 'scripts/py/**', 'src/**']) expect(wf).toContain(`'${path}'`);
    expect(wf).toContain('python python/cookbook/run.py');
    expect(wf).toContain('pip install -r python/cookbook/requirements.txt');
    const pins = read(`${DIR}/requirements.txt`)
      .split('\n')
      .filter((l) => l.trim() && !l.startsWith('#'));
    for (const line of pins) expect(line, 'pinned exactly').toMatch(/^[\w.[\],-]+==[\w.]+$/);
    // Every library a recipe's Needs line names is pinned there.
    for (const r of recipes(ROOT) as { stem: string; needs: string }[]) {
      for (const m of r.needs.matchAll(/`pip install ([^`]+)`/g)) {
        for (const pkg of m[1].replace(/"/g, '').split(/\s+/)) {
          const name = pkg.replace(/\[.*\]$/, '').toLowerCase();
          expect(pins.some((l) => l.toLowerCase().startsWith(`${name}==`) || l.toLowerCase().startsWith(`${name}[`)), `${r.stem}: ${name} pinned`).toBe(true);
        }
      }
    }
    expect(read('.github/dependabot.yml')).toContain('directory: /python/cookbook');
  });

  it('is linked from the docs index and the Python README', () => {
    expect(read('docs/README.md')).toContain('](COOKBOOK.md)');
    expect(read('python/README.md')).toContain('docs/COOKBOOK.md');
    expect(existsSync(join(ROOT, 'docs/COOKBOOK.md'))).toBe(true);
  });
});
