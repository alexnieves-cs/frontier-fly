// @vitest-environment happy-dom
// The docs page script (src/ui/docs/page.ts) on a page the docs site builder wrote: the shared header and
// footer, search over the page's index, the version switch and the folding contents on phones.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDocsSite, type DocsSite } from '../../scripts/docs-site/build';
import { startDocs } from '../../src/ui/docs/page';
import { openPage, type PageHarness } from '../helpers/fakeDom';

let dir: string;
let site: DocsSite;
let page: PageHarness;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'docs-page-'));
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'README.md'), '# Documentation\n\n## Start here\n\n| Page | What |\n| --- | --- |\n| [GUIDE.md](GUIDE.md) | The guide |\n| [DRONES.md](DRONES.md) | Drones |\n');
  writeFileSync(join(dir, 'docs', 'GUIDE.md'), '# Project guide\n\nHow to run it.\n\n## Install\n\n```bash\nnpm ci\n```\n\n## Train\n\nTrain a policy.\n');
  writeFileSync(join(dir, 'docs', 'DRONES.md'), '# Bring your own drone\n\nA drone file describes the airframe.\n\n## Faults\n\nStanding faults in a drone file.\n');
  const old = join(dir, '.docs-versions', 'v1.0.0', 'docs');
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'GUIDE.md'), '# Old guide\n');
  site = buildDocsSite({ root: dir, reference: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const node = page.root.querySelector<T>(sel);
  if (!node) throw new Error(`no element ${sel}`);
  return node;
};

async function open(path: string, size?: { width: number; height: number }, files: Record<string, string> = {}): Promise<void> {
  for (const [k, v] of site.files) if (k.endsWith('.json')) files[`/${k}`] ??= v as string;
  page = await openPage(`http://localhost/${path}`, { body: `<div id="app" data-ready="0">${site.files.get(path.split('?')[0]!)}</div>`, files, size });
  const base = document.createElement('base');
  base.href = `http://localhost/`;
  document.head.append(base);
}

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(() => Promise.resolve()) } });
});

describe('docs page', () => {
  it('adds the shared header and footer, and marks the page ready', async () => {
    await open('docs/guide.html');
    startDocs(page.root);
    expect(page.root.dataset['ready']).toBe('1');
    expect($('.site-header').textContent).toContain('frontier-fly');
    expect($('.site-nav a[href="./docs.html"]').textContent).toBe('Docs');
    expect($('.site-footer').textContent).toContain('MIT');
    expect($('.docs-nav a[aria-current="page"]').textContent).toBe('Project guide');
  });

  it('searches the index as you type, with the arrow keys and Escape', async () => {
    await open('docs/guide.html');
    startDocs(page.root);
    const input = $<HTMLInputElement>('#docs-search');
    input.dispatchEvent(new Event('focus'));
    input.value = 'drone fi';
    input.dispatchEvent(new Event('input'));
    await page.until(() => !!page.root.querySelector('#docs-results li a'));
    expect($('#docs-results').hidden).toBe(false);
    expect($('.docs-nav').hidden).toBe(true);
    const links = [...page.root.querySelectorAll<HTMLAnchorElement>('#docs-results li a')];
    expect(links[0]!.getAttribute('href')).toBe('docs/drones.html');
    expect(links[0]!.innerHTML).toContain('<mark>');
    expect($('.docs-results-count').textContent).toBe('2 results for “drone fi”');

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(links[0]);
    links[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(links[1]);
    links[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(document.activeElement).toBe(links[0]);
    links[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(document.activeElement).toBe(input);

    input.value = 'nothing-like-this';
    input.dispatchEvent(new Event('input'));
    expect($('.docs-results-count').textContent).toBe('No results for “nothing-like-this”');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(input.value).toBe('');
    expect($('#docs-results').hidden).toBe(true);
    expect($('.docs-nav').hidden).toBe(false);
  });

  it('says so when the search index does not load', async () => {
    await open('docs/guide.html', undefined, { '/docs/search.json': 'not json' });
    startDocs(page.root);
    const input = $<HTMLInputElement>('#docs-search');
    input.value = 'drone';
    input.dispatchEvent(new Event('input'));
    await page.until(() => /unavailable/.test($('.docs-results-count').textContent ?? ''));
    expect(page.root.querySelectorAll('#docs-results li')).toHaveLength(0);
  });

  it('jumps to search on "/" and opens a query from ?q=', async () => {
    await open('docs/guide.html');
    startDocs(page.root);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
    expect(document.activeElement === $('#docs-search')).toBe(true);

    await open('docs/guide.html?q=faults');
    startDocs(page.root);
    await page.until(() => !!page.root.querySelector('#docs-results li a'));
    expect($('#docs-results li a').getAttribute('href')).toBe('docs/drones.html#faults');
  });

  it('switches version to the same page when that version has it, else to its home', async () => {
    await open('docs/drones.html');
    startDocs(page.root);
    const select = $<HTMLSelectElement>('[data-docs-version-select]');
    expect([...select.options].map((o) => o.value)).toEqual(['main', 'v1.0.0']);
    const go = vi.fn();
    const loc = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...loc, search: '', set href(v: string) { go(v); } } });
    try {
      select.value = 'v1.0.0';
      select.dispatchEvent(new Event('change'));
      await page.until(() => go.mock.calls.length > 0);
      expect(go).toHaveBeenCalledWith('http://localhost/docs/v1.0.0/index.html');
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: loc });
    }
  });

  it('copies a code block, and folds the contents behind a button', async () => {
    await open('docs/guide.html', { width: 390, height: 844 });
    startDocs(page.root);
    const copy = $<HTMLButtonElement>('.doc pre .docs-copy');
    copy.click();
    await page.until(() => copy.textContent === 'Copied');
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('npm ci');
    expect(page.root.classList.contains('docs-js')).toBe(true);
    const toggle = $<HTMLButtonElement>('[data-docs-contents]');
    toggle.click();
    expect($('#docs-sidebar').classList.contains('open')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });
});
