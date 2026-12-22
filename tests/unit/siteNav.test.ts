import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { currentSitePage, siteNavLinks } from '../../src/ui/siteNav';

describe('site nav', () => {
  it('links every page at the repo root, and marks only the current one', () => {
    // embed.html is the embeddable player: it lives in other sites' iframes, not in the site's menus.
    const pages = readdirSync('.').filter((name) => name.endsWith('.html') && name !== 'embed.html');
    const html = siteNavLinks('race');
    for (const page of pages) expect(html).toContain(`href="./${page}"`);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/href="\.\/race\.html"[^>]*aria-current="page"/);
  });

  it('shows five items and a More menu on the bar: Home, Crash test, Watch, Try it, Scoreboard', () => {
    const html = siteNavLinks('home');
    // Top-level items: links and menu toggles outside the two menus.
    const top = html.replace(/<span class="site-group-menu"[\s\S]*?<\/span><\/span>/g, '');
    const labels = [...top.matchAll(/<(?:a [^>]*|button [^>]*)>([^<]+)<\/(?:a|button)>/g)].map((m) => m[1]);
    expect(labels).toEqual(['Home', 'Crash test', 'Watch', 'Try it', 'Scoreboard', 'More']);
    expect(html).toMatch(/aria-controls="site-more-\d+"[^>]*>More</);
    for (const name of ['How it works', 'Safety', 'Docs', 'About', 'GitHub']) expect(html).toContain(`>${name}</a>`);
  });

  it('names the page a path shows', () => {
    expect(currentSitePage('/frontier-fly/')).toBe('home');
    expect(currentSitePage('/frontier-fly/index.html')).toBe('home');
    expect(currentSitePage('/frontier-fly/race.html')).toBe('race');
    expect(currentSitePage('/film.html')).toBe('film');
    expect(currentSitePage('/frontier-fly/nope.html')).toBeNull();
  });
});
