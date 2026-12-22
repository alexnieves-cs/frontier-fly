// The docs site: every Markdown page under docs/ (plus the README, changelog, contributing guide, the Python
// package's README and the API report) rendered into the site's own look, with an API reference generated from
// the code, a search index and a version switch. vite.config.ts runs it after the site is built
// (scripts/docs-site/plugin.ts); tests/unit/docsSite.test.ts builds it in memory and checks every link.
//
// A new page needs nothing here: a Markdown file added under docs/ is a page on the next build, placed in the
// sidebar where docs/README.md lists it (or under "More" until it does).
//
// URLs. The docs home is docs.html at the site root, every other page docs/<slug>.html, and a release's copy
// docs/<tag>/<slug>.html (its home docs/<tag>/index.html). Each page carries <base href> pointing at the site
// root, so the shared nav's ./index.html links and the site's assets work from any depth, and every link this
// file writes is relative to the site root.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, posix } from 'node:path';
import { Marked, type Token, type Tokens } from 'marked';
import { pythonPage, typescriptPages, type GeneratedPage } from './apiReference';
import { escapeHtml, renderMarkdown, type Heading, type Section } from './markdown';

export const REPO_URL = 'https://github.com/alexnieves-cs/frontier-fly';
export const SITE_URL = 'https://alexnieves-cs.github.io/frontier-fly/';

/** Where release copies of the docs are checked out (scripts/docs-site/fetch-versions.mjs). */
export const VERSIONS_DIR = '.docs-versions';

/** Repository files outside docs/ that are pages too, with their slugs. */
const ROOT_PAGES: Record<string, string> = {
  'README.md': 'readme',
  'CHANGELOG.md': 'changelog',
  'CONTRIBUTING.md': 'contributing',
  'SECURITY.md': 'security',
  'ROADMAP.md': 'roadmap',
  'CREDITS.md': 'credits',
  'python/README.md': 'python',
  'api/frontier-fly.api.md': 'api-report',
};

export interface DocsVersion {
  /** `main`, or a release tag such as `v1.4.0`. */
  id: string;
  label: string;
  /** The tree the pages are read from. */
  root: string;
  /** Git ref for "view source" links. */
  ref: string;
  latest: boolean;
}

export interface DocPage {
  slug: string;
  /** Repository path of the source (a virtual one for generated pages). */
  path: string;
  title: string;
  html: string;
  headings: Heading[];
  sections: Section[];
  generated: boolean;
}

export interface BuiltVersion {
  version: DocsVersion;
  pages: DocPage[];
  sidebar: SidebarGroup[];
}

export interface SidebarGroup {
  title: string;
  items: { slug: string; label: string; sub?: string }[];
}

export interface DocsSite {
  versions: BuiltVersion[];
  /** Output files relative to the site root: HTML pages, search indexes, versions.json and images. */
  files: Map<string, string | Buffer>;
  warnings: string[];
}

export interface BuildOptions {
  /** The repository root (the main version). */
  root: string;
  /** Release copies; defaults to the tags checked out under VERSIONS_DIR. */
  versions?: DocsVersion[];
  /** The built docs.html: its <head> and assets wrap every page. Omit for the bare page bodies (tests). */
  template?: string;
  /** Generate the API reference from the code (TypeScript compiler, Python 3). Default true. */
  reference?: boolean;
  /** Fail instead of warning when the Python reference cannot be built. */
  strict?: boolean;
}

const semver = (id: string) => id.slice(1).split('.').map(Number);

/** The main version plus every release copy under VERSIONS_DIR, newest first. */
export function discoverVersions(root: string): DocsVersion[] {
  const main: DocsVersion = { id: 'main', label: 'main (development)', root, ref: 'main', latest: true };
  const dir = join(root, VERSIONS_DIR);
  if (!existsSync(dir)) return [main];
  const tags = readdirSync(dir)
    .filter((d) => /^v\d+\.\d+\.\d+$/.test(d) && existsSync(join(dir, d, 'docs')))
    .sort((a, b) => {
      const [x, y] = [semver(a), semver(b)];
      return y[0]! - x[0]! || y[1]! - x[1]! || y[2]! - x[2]!;
    });
  return [main, ...tags.map((t, i) => ({ id: t, label: i === 0 ? `${t} (latest release)` : t, root: join(dir, t), ref: t, latest: false }))];
}

/** The page URL relative to the site root. */
export function pageUrl(version: DocsVersion, slug: string): string {
  if (version.latest) return slug === 'index' ? 'docs.html' : `docs/${slug}.html`;
  return `docs/${version.id}/${slug}.html`;
}

/** The slug of a Markdown file, or null when it is not a page. */
export function slugForPath(path: string): string | null {
  if (path in ROOT_PAGES) return ROOT_PAGES[path]!;
  const m = path.match(/^docs\/(.+)\.md$/);
  if (!m) return null;
  const parts = m[1]!.split('/');
  if (parts[parts.length - 1] === 'README') parts.pop();
  if (!parts.length) return 'index';
  return parts.join('-').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
}

function walk(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    if (statSync(full).isDirectory()) out.push(...walk(full, r));
    else if (name.endsWith('.md')) out.push(r);
  }
  return out;
}

/** Every Markdown source of a version: repository paths. */
export function sourcePaths(root: string): string[] {
  const docs = existsSync(join(root, 'docs')) ? walk(join(root, 'docs')).map((p) => `docs/${p}`) : [];
  return [...docs, ...Object.keys(ROOT_PAGES).filter((p) => existsSync(join(root, p)))];
}

const isExternal = (href: string) => /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//');

/** Builds the whole docs site. */
export function buildDocsSite(opts: BuildOptions): DocsSite {
  const versions = opts.versions ?? discoverVersions(opts.root);
  const files = new Map<string, string | Buffer>();
  const warnings: string[] = [];
  const media = new Map<string, string>();
  const built = versions.map((v) => buildVersion(v, opts, files, media, warnings));

  const index = built.map((b) => ({ id: b.version.id, label: b.version.label, home: pageUrl(b.version, 'index'), slugs: b.pages.map((p) => p.slug) }));
  files.set('docs/versions.json', JSON.stringify(index));
  for (const b of built) {
    files.set(searchUrl(b.version), JSON.stringify(searchIndex(b)));
    for (const page of b.pages) {
      const body = renderPage(b, page, built);
      const html = opts.template ? wrap(opts.template, b.version, page, body) : body;
      files.set(pageUrl(b.version, page.slug), html);
      // /docs/ and /docs/<tag>/ land on the version's home.
      if (page.slug === 'index' && b.version.latest) files.set('docs/index.html', redirect('../docs.html'));
    }
  }
  return { versions: built, files, warnings };
}

function searchUrl(v: DocsVersion): string {
  return v.latest ? 'docs/search.json' : `docs/${v.id}/search.json`;
}

function buildVersion(version: DocsVersion, opts: BuildOptions, files: Map<string, string | Buffer>, media: Map<string, string>, warnings: string[]): BuiltVersion {
  const paths = sourcePaths(version.root);
  const generated: GeneratedPage[] = [];
  if (opts.reference !== false) {
    try {
      generated.push(...typescriptPages(version.root));
    } catch (e) {
      warnings.push(`${version.id}: no TypeScript reference (${(e as Error).message.split('\n')[0]})`);
    }
    try {
      const py = pythonPage(version.root);
      if (py) generated.push(py);
    } catch (e) {
      const msg = `${version.id}: no Python reference (${(e as Error).message.split('\n')[0]}). Install Python 3.10+ or set PYTHON.`;
      if (opts.strict && version.latest) throw new Error(msg, { cause: e });
      warnings.push(msg);
    }
  }

  const slugByPath = new Map<string, string>();
  for (const p of paths) slugByPath.set(p, slugForPath(p)!);
  for (const g of generated) slugByPath.set(`virtual:${g.slug}`, g.slug);

  const link = (from: string, currentSlug: string) => (href: string) => {
    // The live site's own pages stay on whichever copy of the site is being read (a local preview too).
    if (href.startsWith(SITE_URL)) return { href: href.slice(SITE_URL.length) || 'index.html' };
    if (isExternal(href)) return { href, external: true };
    const [pathPart = '', hash] = href.split('#', 2) as [string, string | undefined];
    const anchor = hash ? `#${hash}` : '';
    if (!pathPart) return { href: `${pageUrl(version, currentSlug)}${anchor}` };
    let target = posix.normalize(posix.join(posix.dirname(from), pathPart.split('?')[0]!)).replace(/\/$/, '');
    if (target.startsWith('..')) return { href, external: true };
    if (target === '.') target = '';
    const slug = slugByPath.get(target) ?? slugByPath.get(`${target}/README.md`);
    if (slug) return { href: `${pageUrl(version, slug)}${anchor}` };
    // A site page (film.html, race.html): the live page next to the docs.
    if (/^[a-z][\w-]*\.html$/.test(target) && existsSync(join(version.root, target))) return { href: `${target}${anchor}` };
    const kind = extname(target) ? 'blob' : 'tree';
    return { href: `${REPO_URL}/${kind}/${version.ref}/${target}${anchor}`, external: true };
  };

  const image = (from: string) => (src: string) => {
    if (isExternal(src) && !src.startsWith('data:')) return null;
    if (src.startsWith('data:')) return src;
    const target = posix.normalize(posix.join(posix.dirname(from), src.split(/[?#]/)[0]!));
    const file = join(version.root, target);
    if (target.startsWith('..') || !existsSync(file)) return null;
    const bytes = readFileSync(file);
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 10);
    let url = media.get(hash);
    if (!url) {
      url = `docs/media/${hash}-${basename(target)}`;
      media.set(hash, url);
      files.set(url, bytes);
    }
    return url;
  };

  const mermaid = (from: string) => (code: string) =>
    `<figure class="doc-diagram"><figcaption>Diagram source (Mermaid). <a href="${escapeHtml(`${REPO_URL}/blob/${version.ref}/${from}`)}" rel="noopener">See it drawn on GitHub</a>.</figcaption><pre class="doc-code"><code class="language-mermaid">${escapeHtml(code)}</code></pre></figure>\n`;

  const pages: DocPage[] = [];
  const render = (slug: string, path: string, source: string, isGenerated: boolean) => {
    const r = renderMarkdown(source, { link: link(path, slug), image: image(path), mermaid: mermaid(path) });
    pages.push({ slug, path, title: r.title || basename(path, '.md'), html: r.html, headings: r.headings, sections: r.sections, generated: isGenerated });
  };
  for (const p of paths) render(slugByPath.get(p)!, p, readFileSync(join(version.root, p), 'utf8'), false);
  for (const g of generated) render(g.slug, g.path, g.markdown, true);
  if (!pages.some((p) => p.slug === 'index')) pages.push({ slug: 'index', path: 'docs/README.md', title: 'Documentation', html: '<h1>Documentation</h1>', headings: [], sections: [], generated: true });

  return { version, pages, sidebar: sidebar(version, pages, generated) };
}

/** Sidebar names where a page's own title is too long to scan. Anything else uses the title. */
const SHORT_LABELS: Record<string, string> = { report: 'Tech report', team_brief: 'One-page brief for teams', comparison: 'Comparison with other simulators', python: 'Python package' };

/**
 * A short sidebar label: the link text when it is a name, else the page's title, cut at its colon when long
 * ("Drift and integrity: what a bad pose costs, ..." is "Drift and integrity").
 */
function label(text: string, page: DocPage | undefined): string {
  const t = text.trim();
  if (t && !/(\.md|\/)$/i.test(t)) return t;
  if (page && SHORT_LABELS[page.slug]) return SHORT_LABELS[page.slug]!;
  const title = (page?.title ?? t).replace(/^(Model|Data) card: /, '');
  return title.length > 34 && title.includes(': ') ? title.slice(0, title.indexOf(': ')) : title;
}

/** The sidebar: the docs index's groups in its order, then the API reference, then everything else. */
function sidebar(version: DocsVersion, pages: DocPage[], generated: GeneratedPage[]): SidebarGroup[] {
  const bySlug = new Map(pages.map((p) => [p.slug, p]));
  const placed = new Set<string>();
  const groups: SidebarGroup[] = [];
  const add = (group: SidebarGroup, slug: string, text: string, sub?: string) => {
    if (!bySlug.has(slug) || placed.has(slug)) return;
    placed.add(slug);
    group.items.push({ slug, label: label(text, bySlug.get(slug)), ...(sub ? { sub } : {}) });
  };

  const overview: SidebarGroup = { title: 'Overview', items: [] };
  add(overview, 'index', 'Documentation home');
  add(overview, 'readme', 'Project README');
  add(overview, 'changelog', 'Changelog');
  groups.push(overview);

  const indexPath = join(version.root, 'docs', 'README.md');
  if (existsSync(indexPath)) {
    const tokens = new Marked({ gfm: true }).lexer(readFileSync(indexPath, 'utf8'));
    let group: SidebarGroup | null = null;
    let sub: string | undefined;
    for (const t of tokens) {
      if (t.type === 'heading' && (t as Tokens.Heading).depth === 2) {
        group = { title: (t as Tokens.Heading).text, items: [] };
        groups.push(group);
        sub = undefined;
      } else if (group && t.type === 'paragraph') {
        const inline = (t as Tokens.Paragraph).tokens;
        if (inline.length && inline[0]!.type === 'strong') sub = (inline[0] as Tokens.Strong).text.replace(/\?$/, '');
      } else if (group && t.type === 'table') {
        for (const row of (t as Tokens.Table).rows) {
          const first = row[0]?.tokens.find((x: Token) => x.type === 'link') as Tokens.Link | undefined;
          if (!first) continue;
          const target = posix.normalize(posix.join('docs', first.href.split('#')[0]!)).replace(/\/$/, '');
          const slug = slugForPath(target) ?? slugForPath(`${target}/README.md`);
          if (slug) add(group, slug, first.text, sub);
        }
      }
    }
  }

  const api: SidebarGroup = { title: 'API reference', items: [] };
  for (const g of generated) add(api, g.slug, g.label);
  add(api, 'api-report', 'API report (every line)');
  if (api.items.length) groups.push(api);

  const folders: [string, string][] = [
    ['docs/cards/', 'Model and data cards'],
    ['docs/history/', 'History'],
  ];
  for (const [prefix, title] of folders) {
    const g: SidebarGroup = { title, items: [] };
    for (const p of pages.filter((x) => x.path.startsWith(prefix)).sort((a, b) => (a.path.endsWith('README.md') ? -1 : b.path.endsWith('README.md') ? 1 : a.title.localeCompare(b.title)))) add(g, p.slug, p.path.endsWith('README.md') ? 'Overview' : `${p.path}`);
    if (g.items.length) groups.push(g);
  }
  const project: SidebarGroup = { title: 'Project', items: [] };
  add(project, 'contributing', 'Contributing');
  add(project, 'security', 'Security policy');
  add(project, 'credits', 'Credits');
  const more: SidebarGroup = { title: 'More', items: [] };
  for (const p of [...pages].sort((a, b) => a.title.localeCompare(b.title))) add(more, p.slug, p.title);
  for (const g of [project, more]) if (g.items.length) groups.push(g);
  return groups.filter((g) => g.items.length);
}

/** One search entry per section: page, heading, link, and its text (capped; the page has the rest). */
function searchIndex(b: BuiltVersion) {
  // Pages that mention everything in passing (the changelog, retired pages, the one-line report) rank lower,
  // so a search finds the page about a thing before the changelog entry that added it.
  const pages = b.pages.map((p) => ({ t: p.title, u: pageUrl(b.version, p.slug), ...(/^(changelog|history|api-report)/.test(p.slug) ? { w: 0.4 } : /^api-/.test(p.slug) ? { w: 0.75 } : {}) }));
  const sections: { p: number; h: string; a: string; x: string }[] = [];
  b.pages.forEach((p, i) => {
    for (const s of p.sections) {
      if (!s.heading && !s.text) continue;
      sections.push({ p: i, h: s.depth === 1 ? '' : s.heading, a: s.id && s.depth > 1 ? `#${s.id}` : '', x: s.text.slice(0, 1500) });
    }
  });
  return { version: b.version.id, pages, sections };
}

function renderSidebar(b: BuiltVersion, current: DocPage): string {
  return b.sidebar
    .map((g) => {
      let lastSub: string | undefined;
      const items = g.items
        .map((item) => {
          const head = item.sub && item.sub !== lastSub ? `<li class="docs-nav-sub" aria-hidden="true">${escapeHtml(item.sub)}</li>` : '';
          lastSub = item.sub;
          const here = item.slug === current.slug ? ' aria-current="page"' : '';
          return `${head}<li><a href="${pageUrl(b.version, item.slug)}"${here}>${escapeHtml(item.label)}</a></li>`;
        })
        .join('');
      return `<div class="docs-nav-group"><p class="docs-nav-title">${escapeHtml(g.title)}</p><ul>${items}</ul></div>`;
    })
    .join('');
}

function renderToc(b: BuiltVersion, page: DocPage): string {
  const hs = page.headings.filter((h) => h.depth === 2 || h.depth === 3);
  if (hs.length < 2) return '';
  const items = hs.map((h) => `<li class="toc-${h.depth}"><a href="${pageUrl(b.version, page.slug)}#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`).join('');
  return `<nav class="docs-toc" aria-label="On this page"><p class="docs-nav-title">On this page</p><ul>${items}</ul></nav>`;
}

/** The page body: version switch, search, sidebar, the document, its outline. */
export function renderPage(b: BuiltVersion, page: DocPage, all: BuiltVersion[]): string {
  const v = b.version;
  const options = all.map((o) => `<option value="${o.version.id}"${o.version.id === v.id ? ' selected' : ''}>${escapeHtml(o.version.label)}</option>`).join('');
  const newest = all.find((o) => !o.version.latest);
  const banner = v.latest
    ? ''
    : `<p class="docs-banner" role="note">These are the docs for ${escapeHtml(v.id)}${newest && newest.version.id === v.id ? ', the latest release' : ', an older release'}. <a href="${pageUrl(all[0]!.version, all[0]!.pages.some((p) => p.slug === page.slug) ? page.slug : 'index')}">Read the docs for main</a>.</p>`;
  const source = page.generated
    ? `Generated from the code at <a href="${REPO_URL}/tree/${v.ref}" rel="noopener">${escapeHtml(v.ref)}</a>.`
    : `<a href="${REPO_URL}/blob/${v.ref}/${page.path}" rel="noopener">View ${escapeHtml(page.path)} on GitHub</a>${v.latest ? ` · <a href="${REPO_URL}/edit/main/${page.path}" rel="noopener">Suggest an edit</a>` : ''}`;
  return `<div class="docs-shell" data-docs-version="${v.id}" data-docs-slug="${page.slug}" data-docs-search="${searchUrl(v)}">
  <button type="button" class="docs-contents-toggle" aria-controls="docs-sidebar" aria-expanded="false" data-docs-contents>Contents and search</button>
  <aside class="docs-sidebar" id="docs-sidebar" aria-label="Documentation">
    <div class="docs-tools">
      <div class="docs-search" role="search">
        <label class="sr-only" for="docs-search">Search the docs</label>
        <input type="search" id="docs-search" class="docs-search-input" placeholder="Search the docs" autocomplete="off" spellcheck="false" aria-controls="docs-results" aria-describedby="docs-search-hint">
        <kbd class="docs-search-key" aria-hidden="true">/</kbd>
        <span class="sr-only" id="docs-search-hint">Results appear as you type. Press the down arrow to move into them.</span>
      </div>
      <label class="docs-version"><span>Version</span><select id="docs-version" data-docs-version-select>${options}</select></label>
    </div>
    <div class="docs-results" id="docs-results" hidden><p class="docs-results-count" role="status" aria-live="polite"></p><ul></ul></div>
    <nav class="docs-nav" aria-label="Pages">${renderSidebar(b, page)}</nav>
  </aside>
  <main class="docs-main" id="main">
    ${banner}
    <article class="doc">${page.html}</article>
    <footer class="docs-source">${source}</footer>
  </main>
  ${renderToc(b, page)}
</div>`;
}

/** The page inside the built docs.html: its <base>, title and description, and the body in #app. */
export function wrap(template: string, v: DocsVersion, page: DocPage, body: string): string {
  const depth = pageUrl(v, page.slug).split('/').length - 1;
  const base = depth ? '../'.repeat(depth) : './';
  const title = `${page.slug === 'index' && v.latest ? 'Documentation' : page.title}${v.latest ? '' : ` (${v.id})`} — frontier-fly docs`;
  const first = page.sections.find((s) => s.text)?.text ?? '';
  const description = first.length > 180 ? `${first.slice(0, 177).replace(/\s+\S*$/, '')}...` : first;
  let html = template
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`)
    .replace(/(<meta name="description" content=")[^"]*(")/, `$1${escapeHtml(description || 'frontier-fly documentation')}$2`)
    .replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${escapeHtml(title)}$2`)
    .replace(/(<meta name="twitter:title" content=")[^"]*(")/, `$1${escapeHtml(title)}$2`);
  // <base> before anything with a URL: right after the charset and the CSP that the build puts first.
  const csp = html.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/);
  if (csp) html = html.replace(csp[0], `${csp[0]}\n    <base href="${base}" />`);
  else html = html.replace(/<head[^>]*>/, (h) => `${h}\n    <base href="${base}" />`);
  if (!v.latest || page.slug !== 'index') html = html.replace('</head>', `  <link rel="canonical" href="${SITE_URL}${pageUrl(v, page.slug)}" />\n  </head>`);
  const app = html.match(/<div id="app"[^>]*><\/div>/);
  if (!app) throw new Error('docs.html has no empty <div id="app">');
  return html.replace(app[0], `<div id="app" class="docs-app" data-ready="0">${body}</div>`);
}

function redirect(to: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="refresh" content="0; url=${to}" />
    <link rel="icon" type="image/svg+xml" href="../favicon.svg" />
    <link rel="canonical" href="${to}" />
    <title>frontier-fly docs</title>
  </head>
  <body><p><a href="${to}">frontier-fly documentation</a></p></body>
</html>
`;
}
