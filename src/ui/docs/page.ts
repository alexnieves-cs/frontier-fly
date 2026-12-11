// The docs site's page script. The page itself is static HTML written at build time
// (scripts/docs-site/build.ts): this adds the shared header and footer, the search box, the version switch,
// copy buttons on code blocks and the folding sidebar on phones. With scripts off the page still reads.
import { siteFooter, siteHeader } from '../siteNav';
import { highlight, prepareIndex, queryWords, search, type SearchEntry, type SearchIndexJson } from './search';

interface VersionInfo {
  id: string;
  label: string;
  home: string;
  slugs: string[];
}

/** URLs in the page are relative to the site root, which <base href> points at. */
function siteUrl(path: string): string {
  return new URL(path, document.baseURI).href;
}

function pageUrl(version: VersionInfo, slug: string): string {
  if (slug === 'index') return version.home;
  return version.id === 'main' ? `docs/${slug}.html` : `docs/${version.id}/${slug}.html`;
}

export function startDocs(root: HTMLElement): void {
  const shell = root.querySelector<HTMLElement>('.docs-shell');
  if (!shell) throw new Error('docs page has no .docs-shell');
  shell.insertAdjacentHTML('beforebegin', siteHeader('docs', { page: 'Docs', heading: false }));
  shell.insertAdjacentHTML('afterend', siteFooter());
  wireContents(root);
  wireVersions(shell);
  wireSearch(shell);
  addCopyButtons(root);
  root.dataset.ready = '1';
}

/** On phones the sidebar folds behind a button at the top of the page. */
function wireContents(root: HTMLElement): void {
  const toggle = root.querySelector<HTMLButtonElement>('[data-docs-contents]');
  const sidebar = root.querySelector<HTMLElement>('#docs-sidebar');
  if (!toggle || !sidebar) return;
  root.classList.add('docs-js');
  toggle.addEventListener('click', () => {
    const open = sidebar.classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(open));
    if (open) sidebar.querySelector<HTMLInputElement>('#docs-search')?.focus();
  });
}

/** Switching version keeps the page when that version has it, else opens the version's home. */
function wireVersions(shell: HTMLElement): void {
  const select = shell.querySelector<HTMLSelectElement>('[data-docs-version-select]');
  if (!select) return;
  const slug = shell.dataset.docsSlug ?? 'index';
  select.addEventListener('change', async () => {
    const id = select.value;
    let target = id === 'main' ? 'docs.html' : `docs/${id}/index.html`;
    try {
      const res = await fetch(siteUrl('docs/versions.json'));
      const versions = (await res.json()) as VersionInfo[];
      const v = versions.find((x) => x.id === id);
      if (v) target = pageUrl(v, v.slugs.includes(slug) ? slug : 'index');
    } catch {
      /* the version's home is a fine answer */
    }
    location.href = siteUrl(target);
  });
}

function wireSearch(shell: HTMLElement): void {
  const input = shell.querySelector<HTMLInputElement>('#docs-search');
  const panel = shell.querySelector<HTMLElement>('#docs-results');
  const nav = shell.querySelector<HTMLElement>('.docs-nav');
  if (!input || !panel || !nav) return;
  const list = panel.querySelector('ul')!;
  const status = panel.querySelector<HTMLElement>('.docs-results-count')!;
  let entries: SearchEntry[] | null = null;
  let failed = false;
  let loading: Promise<void> | null = null;
  const load = () =>
    (loading ??= fetch(siteUrl(shell.dataset.docsSearch ?? 'docs/search.json'))
      .then((r) => {
        if (!r.ok) throw new Error(`search index: HTTP ${r.status}`);
        return r.json() as Promise<SearchIndexJson>;
      })
      .then((json) => {
        entries = prepareIndex(json);
      })
      .catch(() => {
        failed = true;
      }));

  const render = () => {
    const q = input.value.trim();
    if (!q) {
      panel.hidden = true;
      nav.hidden = false;
      return;
    }
    panel.hidden = false;
    nav.hidden = true;
    if (failed) {
      status.textContent = 'Search is unavailable: the index did not load. The pages are listed under Contents.';
      list.innerHTML = '';
      return;
    }
    if (!entries) {
      status.textContent = 'Loading the search index…';
      void load().then(render);
      return;
    }
    const words = queryWords(q);
    const results = search(entries, q);
    status.textContent = results.length ? `${results.length === 12 ? 'Top 12' : results.length} result${results.length === 1 ? '' : 's'} for “${q}”` : `No results for “${q}”`;
    list.innerHTML = results
      .map(
        (r) =>
          `<li><a href="${escapeAttr(r.entry.url)}"><span class="docs-result-title">${highlight(r.entry.heading || r.entry.page, words)}</span>` +
          `${r.entry.heading ? `<span class="docs-result-page">${highlight(r.entry.page, words)}</span>` : ''}` +
          `<span class="docs-result-text">${highlight(r.snippet, words)}</span></a></li>`,
      )
      .join('');
  };

  input.addEventListener('focus', () => void load(), { once: true });
  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      input.value = '';
      render();
    } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      const first = list.querySelector<HTMLAnchorElement>('a');
      if (!first) return;
      e.preventDefault();
      if (e.key === 'Enter') first.click();
      else first.focus();
    }
  });
  list.addEventListener('keydown', (e) => {
    const links = [...list.querySelectorAll<HTMLAnchorElement>('a')];
    const i = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (e.key === 'ArrowDown' && i < links.length - 1) {
      e.preventDefault();
      links[i + 1]!.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      (i > 0 ? links[i - 1]! : input).focus();
    } else if (e.key === 'Escape') {
      input.focus();
    }
  });
  // "/" jumps to search from anywhere on the page, as on GitHub.
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return;
    e.preventDefault();
    const sidebar = shell.querySelector<HTMLElement>('#docs-sidebar');
    if (sidebar && getComputedStyle(input).visibility === 'hidden') sidebar.classList.add('open');
    input.focus();
  });
  const q = new URLSearchParams(location.search).get('q');
  if (q) {
    input.value = q;
    render();
  }
}

function escapeAttr(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function addCopyButtons(root: HTMLElement): void {
  if (!navigator.clipboard) return;
  for (const pre of root.querySelectorAll<HTMLElement>('.doc pre.doc-code')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'docs-copy';
    button.textContent = 'Copy';
    button.setAttribute('aria-label', 'Copy this code');
    button.addEventListener('click', () => {
      void navigator.clipboard.writeText(pre.querySelector('code')?.textContent ?? '').then(
        () => {
          button.textContent = 'Copied';
          setTimeout(() => (button.textContent = 'Copy'), 1500);
        },
        () => {
          button.textContent = 'Copy failed';
        },
      );
    });
    pre.append(button);
  }
}
