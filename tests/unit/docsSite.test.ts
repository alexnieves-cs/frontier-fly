import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { docstringMarkdown } from '../../scripts/docs-site/apiReference';
import { buildDocsSite, discoverVersions, pageUrl, slugForPath, sourcePaths, wrap, type DocsSite, type DocsVersion } from '../../scripts/docs-site/build';
import { renderMarkdown, slugify } from '../../scripts/docs-site/markdown';
import { withCsp } from '../../scripts/security/csp.mjs';
import { highlight, prepareIndex, queryWords, search, type SearchIndexJson } from '../../src/ui/docs/search';

// The docs site (scripts/docs-site/): every Markdown page under docs/ becomes a site page, every link on it
// lands on a page and a heading that exist, and the API reference covers the whole public surface.

const ROOT = process.cwd();
/** Files the Pages build writes next to the pages (the report PDF, the licence list, the SBOM). */
const BUILT_FILES = ['frontier-fly-report.pdf', 'THIRD_PARTY_LICENSES.txt', 'sbom.spdx.json'];
const MAIN: DocsVersion = discoverVersions(ROOT)[0]!;

let site: DocsSite;
beforeAll(() => {
  site = buildDocsSite({ root: ROOT, versions: [MAIN], strict: true });
}, 60_000);

function pagesByUrl(s: DocsSite): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const b of s.versions) for (const p of b.pages) out.set(pageUrl(b.version, p.slug), new Set(p.headings.map((h) => h.id)));
  return out;
}

/** Links and images on every page that point inside the site but at nothing. */
function brokenLinks(s: DocsSite): string[] {
  const pages = pagesByUrl(s);
  const bad: string[] = [];
  for (const b of s.versions)
    for (const p of b.pages)
      for (const m of p.html.matchAll(/(?:href|src)="([^"]+)"/g)) {
        const href = m[1]!.replace(/&amp;/g, '&');
        if (/^(https?:|mailto:|data:)/.test(href)) continue;
        const [withQuery = '', anchor] = href.split('#');
        const path = withQuery.split('?')[0]!;
        if (!path.startsWith('docs')) {
          // The site's own pages and files, served next to the docs.
          if (!existsSync(path) && !existsSync(join('public', path)) && !BUILT_FILES.includes(path)) bad.push(`${p.path}: ${href} is not a site file`);
        } else if (path.startsWith('docs/media/')) {
          if (!s.files.has(path)) bad.push(`${p.path}: image ${href} not written`);
        } else if (!pages.has(path)) bad.push(`${p.path}: ${href} is not a page`);
        else if (anchor && !pages.get(path)!.has(decodeURIComponent(anchor))) bad.push(`${p.path}: ${href} has no such heading`);
      }
  return bad;
}

describe('docs site', () => {
  it('makes a page of every Markdown file under docs/ and the project files, with its title', () => {
    const slugs = new Set(site.versions[0]!.pages.map((p) => p.slug));
    for (const path of sourcePaths(ROOT)) expect(slugs, path).toContain(slugForPath(path));
    for (const slug of ['index', 'guide', 'api', 'pilots', 'drones', 'cards', 'cards-indoor-policy', 'readme', 'changelog', 'python', 'api-report']) expect(slugs).toContain(slug);
    const guide = site.versions[0]!.pages.find((p) => p.slug === 'guide')!;
    expect(guide.title).toBe('Project guide');
    expect(site.files.has('docs.html')).toBe(true);
    expect(site.files.has('docs/guide.html')).toBe(true);
  });

  it('has no link to a missing page, heading or image', () => {
    expect(brokenLinks(site)).toEqual([]);
  });

  it('keeps links to files that are not pages on GitHub, at the version being read', () => {
    const page = site.versions[0]!.pages.find((p) => p.slug === 'learned_explorer')!;
    expect(page.html).toContain('href="https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/learned-explorer.json"');
  });

  it('lists every page docs/README.md lists, in its groups and order', () => {
    const groups = site.versions[0]!.sidebar.map((g) => g.title);
    expect(groups.slice(0, 5)).toEqual(['Overview', 'Start here', 'Tutorials', 'Reference', 'Research']);
    expect(groups).toContain('API reference');
    const start = site.versions[0]!.sidebar.find((g) => g.title === 'Start here')!.items.map((i) => i.slug);
    expect(start.slice(0, 5)).toEqual(['crash_test', 'breaking_points', 'blind_test', 'pilots', 'drones']);
    const listed = new Set(site.versions[0]!.sidebar.flatMap((g) => g.items.map((i) => i.slug)));
    for (const p of site.versions[0]!.pages) expect(listed, p.slug).toContain(p.slug);
  });

  it('documents every export in the API report, TypeScript and Python', () => {
    const report = readFileSync('api/frontier-fly.api.md', 'utf8');
    const html = (slug: string) => site.versions[0]!.pages.find((p) => p.slug === slug)!.html;
    for (const [, specifier, body] of report.matchAll(/^## TypeScript `([^`]+)` \([a-z]+\)\n\n[^\n]*\n\n```text\n([\s\S]*?)```/gm)) {
      const page = html(`api-${specifier!.replace(/\//g, '-')}`);
      for (const line of body!.split('\n').filter((l) => l && !l.startsWith(' '))) {
        const name = line.replace(/ \/\/ @deprecated$/, '').match(/^(?:function|class|interface|type|enum|const|let)\s+([\w$]+)/)?.[1];
        if (name) expect(page, `${specifier} ${name}`).toContain(`<code>${name}</code></h3>`);
      }
    }
    const py = html('api-python');
    for (const name of ['frontierfly.make()', 'frontierfly.env.FrontierFlyEnv', 'frontierfly.pilot.Pilot', 'frontierfly.bench.evaluate()', 'frontierfly.pilot.load_pilot()']) expect(py).toContain(`<code>${name}</code>`);
    // Docstrings become Markdown: an Args section is a list, ``code`` is code.
    expect(py).toMatch(/<li><code>task<\/code>: a FrontierBench task id/);
  });

  it('writes a search index with an entry per section, and search ranks the page about a thing first', () => {
    const json = JSON.parse(site.files.get('docs/search.json') as string) as SearchIndexJson;
    expect(json.version).toBe('main');
    expect(json.sections.length).toBeGreaterThan(300);
    const entries = prepareIndex(json);
    expect(search(entries, 'drone file')[0]!.entry.url).toMatch(/^docs\/drones\.html/);
    expect(search(entries, 'pilot interface')[0]!.entry.url).toMatch(/^docs\/pilots\.html/);
    expect(search(entries, 'BenchPilot').some((r) => r.entry.url.startsWith('docs/api-frontier-fly.html#benchpilot'))).toBe(true);
    expect(search(entries, 'zzzz-no-such-word')).toEqual([]);
  });

  it('wraps each page in the built page: base at the site root, CSP first, no inline script', () => {
    const template = withCsp(readFileSync('docs.html', 'utf8'));
    const b = site.versions[0]!;
    const guide = b.pages.find((p) => p.slug === 'guide')!;
    const html = wrap(template, b.version, guide, '<div class="docs-shell"></div>');
    expect(html).toMatch(/<head>\s*<meta charset="UTF-8" \/>\s*<meta http-equiv="Content-Security-Policy"[^>]*>\s*<base href="\.\.\/" \/>/);
    expect(html).toContain('<title>Project guide — frontier-fly docs</title>');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    const home = wrap(template, b.version, b.pages.find((p) => p.slug === 'index')!, '');
    expect(home).toContain('<base href="./" />');
  });
});

describe('docs site versions', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'docs-site-'));
    const tag = join(dir, '.docs-versions', 'v9.8.0');
    mkdirSync(join(tag, 'docs'), { recursive: true });
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'README.md'), '# Documentation\n\n## Start here\n\n| Page | What |\n| --- | --- |\n| [GUIDE.md](GUIDE.md) | The guide |\n');
    writeFileSync(join(dir, 'docs', 'GUIDE.md'), '# Guide\n\nSee [the new page](NEW_THING.md#how-it-works).\n');
    writeFileSync(join(dir, 'docs', 'NEW_THING.md'), '# A new thing\n\n## How it works\n\nIt works.\n');
    writeFileSync(join(tag, 'docs', 'GUIDE.md'), '# Old guide\n\nOld words.\n');
    mkdirSync(join(dir, '.docs-versions', 'v9.10.1', 'docs'), { recursive: true });
    writeFileSync(join(dir, '.docs-versions', 'v9.10.1', 'docs', 'GUIDE.md'), '# Newer guide\n');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('finds release copies newest first, and serves each under its tag', () => {
    const versions = discoverVersions(dir);
    expect(versions.map((v) => v.id)).toEqual(['main', 'v9.10.1', 'v9.8.0']);
    expect(versions[1]!.label).toBe('v9.10.1 (latest release)');
    const s = buildDocsSite({ root: dir, reference: false });
    expect([...s.files.keys()]).toEqual(expect.arrayContaining(['docs.html', 'docs/guide.html', 'docs/new_thing.html', 'docs/v9.8.0/guide.html', 'docs/v9.8.0/index.html', 'docs/v9.8.0/search.json']));
    const old = s.files.get('docs/v9.8.0/guide.html') as string;
    expect(old).toContain('These are the docs for v9.8.0, an older release.');
    expect(old).toContain('<option value="v9.8.0" selected>');
    expect(old).toContain('href="docs/guide.html">Read the docs for main</a>');
    const index = JSON.parse(s.files.get('docs/versions.json') as string) as { id: string; slugs: string[] }[];
    expect(index.map((v) => v.id)).toEqual(['main', 'v9.10.1', 'v9.8.0']);
    expect(index[0]!.slugs).toContain('new_thing');
    expect(index[2]!.slugs).not.toContain('new_thing');
    expect(brokenLinks(s)).toEqual([]);
  });

  it('puts a page docs/README.md does not list yet under More, so new docs appear on their own', () => {
    const s = buildDocsSite({ root: dir, versions: discoverVersions(dir).slice(0, 1), reference: false });
    const more = s.versions[0]!.sidebar.find((g) => g.title === 'More')!;
    expect(more.items.map((i) => i.slug)).toEqual(['new_thing']);
    expect(s.versions[0]!.pages.find((p) => p.slug === 'guide')!.html).toContain('href="docs/new_thing.html#how-it-works"');
  });
});

describe('docs Markdown', () => {
  const opts = { link: (href: string) => ({ href: `L(${href})` }), image: (src: string) => `I(${src})` };

  it('gives headings the anchors GitHub gives them', () => {
    const seen = new Map<string, number>();
    expect(['Same seed, same flight', 'Before the student: a negative result', '`--track` and `--split`', 'Hello', 'Hello', 'Hello'].map((t) => slugify(t, seen))).toEqual([
      'same-seed-same-flight',
      'before-the-student-a-negative-result',
      '--track-and---split',
      'hello',
      'hello-1',
      'hello-2',
    ]);
  });

  it('routes links and images through the caller and escapes HTML the docs do not use', () => {
    const r = renderMarkdown('# T\n\n[a](GUIDE.md#x) ![p](media/a.png)\n\n<img src="media/b.gif" width="10"> <your-name> <script>x</script>\n', opts);
    expect(r.html).toContain('<a href="L(GUIDE.md#x)">a</a>');
    expect(r.html).toContain('<img src="I(media/a.png)" alt="p" loading="lazy">');
    expect(r.html).toContain('<img src="I(media/b.gif)" width="10" loading="lazy">');
    expect(r.html).toContain('&lt;your-name&gt;');
    expect(r.html).not.toContain('<script>');
  });

  it('cuts the text into sections for search', () => {
    const r = renderMarkdown('# Page\n\nIntro.\n\n## One\n\nFirst `code`.\n\n| a | b |\n| --- | --- |\n| c | d |\n\n### Two\n\nSecond.\n', opts);
    expect(r.sections.map((s) => [s.heading, s.id, s.text])).toEqual([
      ['Page', 'page', 'Intro.'],
      ['One', 'one', 'First code. a b c d'],
      ['Two', 'two', 'Second.'],
    ]);
  });

  it('turns a docstring into Markdown', () => {
    const md = docstringMarkdown('Do it.\n\nArgs:\n    task: a :class:`Task`, or\n        ``None``.\n    seed (int): the seed.\n\nRun::\n\n    python -m x\n\nDone.');
    expect(md).toContain('**Args**\n\n- `task`: a `Task`, or `None`.\n- `seed` *(int)*: the seed.');
    expect(md).toContain('Run:\n\n```\npython -m x\n```');
  });
});

describe('docs search', () => {
  const json: SearchIndexJson = {
    version: 'main',
    pages: [
      { t: 'Bring your own drone', u: 'docs/drones.html' },
      { t: 'Changelog', u: 'docs/changelog.html', w: 0.4 },
    ],
    sections: [
      { p: 0, h: '', a: '', x: 'A drone file describes the airframe.' },
      { p: 0, h: 'Faults', a: '#faults', x: 'Standing faults in a drone file.' },
      { p: 1, h: 'Bring your own drone', a: '#bring-your-own-drone', x: 'A drone file and more.' },
    ],
  };

  it('needs every word, takes the last as a prefix, and ranks titles and headings first', () => {
    const entries = prepareIndex(json);
    expect(search(entries, 'drone fi').map((r) => r.entry.url)).toEqual(['docs/drones.html', 'docs/drones.html#faults', 'docs/changelog.html#bring-your-own-drone']);
    expect(search(entries, 'faults')[0]!.entry.heading).toBe('Faults');
    expect(search(entries, 'drone banana')).toEqual([]);
    expect(queryWords('  `bench:score` --split OBS_DIM ')).toEqual(['bench:score', 'split', 'obs_dim']);
  });

  it('highlights matches and escapes the rest', () => {
    expect(highlight('a <b> drone', ['drone'])).toBe('a &lt;b&gt; <mark>drone</mark>');
  });
});
