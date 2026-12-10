import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The adoption kit: four pages for people deciding whether frontier-fly fits their work.
const ROOT = resolve(__dirname, '../..');
const PAGES = ['INTENDED_USE.md', 'FAQ.md', 'COMPARISON.md', 'TEAM_BRIEF.md'];
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/** Relative Markdown link targets in a page, without their #anchors. */
function relativeLinks(text: string): string[] {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((m) => m[1])
    .filter((href) => !/^(https?:|mailto:|#)/.test(href))
    .map((href) => href.split('#')[0]);
}

describe('adoption kit', () => {
  it('has all four pages, linked from the docs index and the README', () => {
    const index = read('docs/README.md');
    const readme = read('README.md');
    for (const page of PAGES) {
      expect(existsSync(join(ROOT, 'docs', page)), page).toBe(true);
      expect(index, `docs/README.md links ${page}`).toContain(`](${page})`);
      expect(readme, `README.md links ${page}`).toContain(`](docs/${page})`);
    }
  });

  it('links only to files that exist', () => {
    for (const page of PAGES) {
      for (const href of relativeLinks(read(`docs/${page}`))) {
        expect(existsSync(resolve(dirname(join(ROOT, 'docs', page)), href)), `${page} -> ${href}`).toBe(true);
      }
    }
  });

  it('backs every claim about another simulator with a dated source', () => {
    const text = read('docs/COMPARISON.md');
    const [body, sources] = text.split('\n## Sources\n');
    expect(sources, 'COMPARISON.md has a Sources section').toBeDefined();

    // Each source row: id, an https link, and the date it was read (not in the future).
    const rows = [...sources.matchAll(/^\| (S\d+) \| \[[^\]]+\]\((https:\/\/[^)]+)\) \| (\d{4}-\d{2}-\d{2}) \|/gm)];
    const listed = new Set(rows.map((r) => r[1]));
    expect(listed.size).toBe(rows.length);
    expect(rows.length).toBeGreaterThan(0);
    for (const [, id, , checked] of rows) {
      expect(Number.isNaN(Date.parse(checked)), id).toBe(false);
      expect(Date.parse(checked) <= Date.now(), `${id} checked ${checked}`).toBe(true);
    }

    // Every citation in the body is listed, and every listed source is cited.
    const cited = new Set([...body.matchAll(/\[(S\d+)\]/g)].map((m) => m[1]));
    for (const id of cited) expect(listed.has(id), `${id} is cited but not listed`).toBe(true);
    for (const id of listed) expect(cited.has(id), `${id} is listed but never cited`).toBe(true);

    // Every other simulator's row in the table cites at least one source.
    const table = body.split('\n## At a glance\n')[1].split('\n## ')[0];
    const simRows = table.split('\n').filter((l) => /^\| \*\*/.test(l) && !l.startsWith('| **frontier-fly**'));
    expect(simRows.length).toBeGreaterThanOrEqual(5);
    for (const row of simRows) expect(row, row.slice(0, 40)).toMatch(/\[S\d+\]/);
  });

  it('keeps the team brief on the README proof numbers', () => {
    const block = (text: string) => text.split('<!-- generated:proof:start -->')[1].split('<!-- generated:proof:end -->')[0];
    const brief = block(read('docs/TEAM_BRIEF.md'));
    const readme = block(read('README.md'));
    const numbers = (text: string) => [...text.matchAll(/\d[\d,.]*%?/g)].map((m) => m[0]);
    expect(numbers(brief)).toEqual(numbers(readme));
  });
});
