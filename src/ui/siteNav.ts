/**
 * The one list of site pages and the one site header. Every page renders its navigation from here, so the
 * pages, their order, their names and the header look stay the same across the site.
 */
import './theme.css';

export const REPO_URL = 'https://github.com/alexnieves-cs/frontier-fly';

/** Who built the project, shown in the nav, on the homepage's About section and in the footer. */
export const AUTHOR = {
  name: 'Alex Nieves',
  github: 'https://github.com/alexnieves-cs',
  site: 'https://alexnieves.me',
} as const;

export type SitePage = 'home' | 'lab' | 'results' | 'how' | 'film' | 'demo' | 'race' | 'team' | 'duo' | 'atlas' | 'sim' | 'build' | 'outdoor' | 'mission' | 'px4' | 'swarm' | 'docs';

/**
 * Named for what a visitor does there. The bar leads with the crash test, then its results and the docs. Everything
 * that shows the built-in autopilot sits in one "Demos" menu (`group: 'demos'`); `gap` puts a divider above a page.
 */
const PAGES: ReadonlyArray<{ id: SitePage; href: string; label: string; title: string; group?: 'demos'; gap?: boolean }> = [
  { id: 'home', href: './index.html', label: 'Home', title: 'What frontier-fly is, and its results' },
  { id: 'lab', href: './lab.html', label: 'Crash test', title: 'Test a pilot, a drone and a building, and get a report of where it fails' },
  { id: 'results', href: './results.html', label: 'Results', title: 'How each pilot did in buildings nobody had seen' },
  { id: 'film', href: './film.html', label: 'Watch a mission', title: 'A full mission, replayed in 3D', group: 'demos' },
  { id: 'race', href: './race.html', label: 'Race', title: 'Four pilots search the same building live', group: 'demos' },
  { id: 'demo', href: './demo.html', label: 'Missions', title: 'Run a woods-to-building rescue mission', group: 'demos' },
  { id: 'team', href: './team.html', label: 'Team', title: 'Several drones search one building together', group: 'demos' },
  { id: 'duo', href: './duo.html', label: 'Two ways in', title: 'Two drones search a cabin, each taking its own way in', group: 'demos' },
  { id: 'sim', href: './sim.html', label: 'Fly indoors', title: 'Fly or train the indoor drone yourself', group: 'demos', gap: true },
  { id: 'build', href: './build.html', label: 'Your building', title: 'Load or draw a floor plan and fly the drone through it', group: 'demos' },
  { id: 'outdoor', href: './outdoor.html', label: 'Fly outdoors', title: 'Fly the procedural forest site', group: 'demos' },
  { id: 'mission', href: './mission.html', label: 'Plan', title: 'Plan a mission and export it', group: 'demos' },
  { id: 'px4', href: './px4.html', label: 'PX4', title: 'PX4 SITL flies this simulator', group: 'demos' },
  { id: 'swarm', href: './swarm.html', label: 'Swarm', title: 'Four PX4 drones search one building, replayed in 3D', group: 'demos' },
  { id: 'how', href: './how.html', label: 'How it works', title: 'The built-in autopilot explained in seven steps', group: 'demos', gap: true },
  { id: 'atlas', href: './atlas.html', label: 'Safety', title: 'How often the built-in autopilot fails, how, and the flights to prove it', group: 'demos' },
  { id: 'docs', href: './docs.html', label: 'Docs', title: 'Guides, results, and the TypeScript and Python API reference' },
];

/** Which site page a path shows (`/frontier-fly/` and `/frontier-fly/race.html` alike), or null for an unknown page. */
export function currentSitePage(pathname: string = location.pathname): SitePage | null {
  const file = pathname.split('/').pop() || 'index.html';
  return PAGES.find((p) => p.href === `./${file}`)?.id ?? null;
}

let menuIds = 0;

type Page = (typeof PAGES)[number];

/**
 * Home, Crash test, Results, Docs, GitHub and Demos, with `aria-current` on the page being shown. On narrow screens
 * (theme.css) the Demos pages are listed inline in the folded page list, under their own small label.
 */
export function siteNavLinks(current: SitePage): string {
  const link = (p: Page) =>
    `${p.gap ? '<span class="site-nav-gap" aria-hidden="true"></span>' : ''}` +
    `<a href="${p.href}" title="${p.title}"${p.id === current ? ' aria-current="page"' : ''}>${p.label}</a>`;
  const demos = PAGES.filter((p) => p.group === 'demos');
  const id = `site-demos-${++menuIds}`;
  const page = (id: SitePage) => link(PAGES.find((p) => p.id === id)!);
  return [
    page('home'),
    page('lab'),
    page('results'),
    page('docs'),
    `<a href="${REPO_URL}" rel="noopener" title="The source code">GitHub</a>`,
    `<span class="site-group">` +
      `<button type="button" class="site-group-toggle${demos.some((p) => p.id === current) ? ' has-current' : ''}" aria-expanded="false" aria-controls="${id}" data-site-group>Demos</button>` +
      `<span class="site-group-menu" id="${id}"><span class="site-group-label" aria-hidden="true">Demos</span>${demos.map(link).join('')}</span>` +
      `</span>`,
  ].join('');
}

/** The page links, folded behind a "Pages" button on narrow screens (see theme.css). */
export function siteNav(current: SitePage): string {
  const id = `site-nav-${++menuIds}`;
  return `<div class="site-menu">
    <button type="button" class="site-menu-toggle" aria-expanded="false" aria-controls="${id}" data-site-menu>Pages</button>
    <nav class="site-nav" id="${id}" aria-label="Pages">${siteNavLinks(current)}</nav>
  </div>`;
}

export interface SiteHeaderOptions {
  /** The page's name beside the wordmark. Rendered as the page's h1 unless `heading` is false. */
  page?: string;
  heading?: boolean;
  /** Page controls placed between the brand and the menu. */
  slot?: string;
  /** Put the controls on their own row under the brand and menu, for pages with many of them. */
  slotRow?: boolean;
  className?: string;
}

/** The shared header: logo and wordmark (linking home), page name, page controls, menu. */
export function siteHeader(current: SitePage, opts: SiteHeaderOptions = {}): string {
  const tag = opts.heading === false ? 'span' : 'h1';
  const page = opts.page ? `<${tag} class="site-page">${opts.page}</${tag}>` : '';
  const slot = opts.slot ? `<div class="site-slot">${opts.slot}</div>` : '';
  const classes = ['site-header', opts.slotRow ? 'slot-row' : '', opts.className ?? ''].filter(Boolean).join(' ');
  return `<header class="${classes}">
    <a class="site-brand" href="./index.html"><span class="site-mark" aria-hidden="true"></span><span class="site-word">frontier-fly</span></a>
    ${page}${slot}${siteNav(current)}
  </header>`;
}

/**
 * The shared footer for the scrolling pages: who built it, what it is for, and where the source and report live.
 * Full-screen tools (the sims, the film, the editor) have no room for one and leave it out.
 */
export function siteFooter(): string {
  return `<footer class="site-footer">
    <span>frontier-fly · built by <a href="${AUTHOR.site}" rel="noopener">${AUTHOR.name}</a> · civilian search, inspection and confirm-clear only · MIT</span>
    <span class="site-footer-links">
      <a href="./index.html#about">About</a>
      <a href="./docs/report.html">Research report</a>
      <a href="./docs.html">Docs</a>
      <a href="${REPO_URL}" rel="noopener">Source</a>
    </span>
  </footer>`;
}

/** True when the visitor asked the system for less motion. */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function closeMenus(except?: Element): void {
  for (const menu of document.querySelectorAll('.site-menu.open')) {
    if (menu === except) continue;
    menu.classList.remove('open');
    menu.querySelector('[data-site-menu]')?.setAttribute('aria-expanded', 'false');
  }
}

function closeGroups(except?: Element): void {
  for (const group of document.querySelectorAll('.site-group.open')) {
    if (group === except) continue;
    group.classList.remove('open');
    group.querySelector('[data-site-group]')?.setAttribute('aria-expanded', 'false');
  }
}

// One listener for every page's menu, so pages render the markup and nothing else.
if (typeof document !== 'undefined') {
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const groupToggle = target?.closest('[data-site-group]');
    if (groupToggle) {
      const group = groupToggle.closest('.site-group');
      if (!group) return;
      const open = !group.classList.contains('open');
      closeGroups(group);
      group.classList.toggle('open', open);
      groupToggle.setAttribute('aria-expanded', String(open));
      if (open) group.querySelector<HTMLElement>('.site-group-menu a')?.focus();
      return;
    }
    if (!target?.closest('.site-group')) closeGroups();
    const toggle = target?.closest('[data-site-menu]');
    if (toggle) {
      const menu = toggle.closest('.site-menu');
      if (!menu) return;
      const open = !menu.classList.contains('open');
      closeMenus(menu);
      menu.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', String(open));
      if (open) menu.querySelector<HTMLElement>('.site-nav a')?.focus();
      return;
    }
    if (!target?.closest('.site-menu')) closeMenus();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const group = document.querySelector('.site-group.open');
    if (group) {
      closeGroups();
      group.querySelector<HTMLElement>('[data-site-group]')?.focus();
      return;
    }
    const open = document.querySelector('.site-menu.open');
    if (!open) return;
    closeMenus();
    open.querySelector<HTMLElement>('[data-site-menu]')?.focus();
  });
}

// The guided tour (src/ui/tour) loads only on a page whose URL carries ?tour.
if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('tour')) {
  void import('./tour').then((m) => m.resumeTour(currentSitePage()));
}
