import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// The docs site (scripts/docs-site/build.ts): static pages under docs/, search, the version switch, the
// shared nav. a11y.spec.ts scans docs.html; this scans the API reference too, the page with the most tables.

test('search finds a page and opens it', async ({ page }) => {
  await page.goto('/docs.html');
  await expect(page.locator('#app[data-ready="1"]')).toBeAttached();
  await expect(page.locator('.site-header')).toBeVisible();
  await page.keyboard.press('/');
  await expect(page.locator('#docs-search')).toBeFocused();
  await page.keyboard.type('drone file');
  const results = page.locator('#docs-results li a');
  await expect(results.first()).toBeVisible();
  await expect(page.locator('.docs-nav')).toBeHidden();
  await expect(page.locator('#docs-results')).toContainText('Bring your own drone');
  await page.locator('#docs-results li a', { hasText: 'Bring your own drone' }).first().click();
  await expect(page).toHaveURL(/docs\/drones\.html/);
  await expect(page.locator('.doc h1')).toHaveText(/Bring your own drone/);
});

test('every sidebar link opens a page, and the outline jumps within it', async ({ page }) => {
  await page.goto('/docs/guide.html');
  await expect(page.locator('#app[data-ready="1"]')).toBeAttached();
  const hrefs = await page.locator('.docs-nav a').evaluateAll((links) => links.map((a) => (a as HTMLAnchorElement).href));
  expect(hrefs.length).toBeGreaterThan(40);
  for (const href of hrefs) {
    const res = await page.request.get(href);
    expect(res.status(), href).toBe(200);
  }
  await expect(page.locator('.docs-nav a[aria-current="page"]')).toHaveText('Project guide');
  const first = page.locator('.docs-toc a').first();
  const target = (await first.getAttribute('href'))!.split('#')[1]!;
  await first.click();
  await expect(page).toHaveURL(new RegExp(`docs/guide\\.html#${target}$`));
});

test('the version switch lists main, and the shared nav links back to the site', async ({ page }) => {
  await page.goto('/docs/api.html');
  await expect(page.locator('#app[data-ready="1"]')).toBeAttached();
  await expect(page.locator('#docs-version option').first()).toHaveText(/main/);
  const versions = await (await page.request.get('/docs/versions.json')).json();
  expect(versions[0].id).toBe('main');
  expect(versions[0].slugs).toContain('api');
  await page.locator('.site-header a.site-brand').click();
  await expect(page).toHaveURL(/\/index\.html$/);
});

test('the TypeScript API reference passes axe and links its source', async ({ page }) => {
  await page.goto('/docs/api-frontier-fly.html');
  await expect(page.locator('#app[data-ready="1"]')).toBeAttached();
  await expect(page.locator('.doc h3', { hasText: 'BenchPilot' }).first()).toBeVisible();
  await expect(page.locator('.doc a[href*="/blob/main/src/bench/pilot.ts#L"]').first()).toBeAttached();
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
});

test('on a phone the contents fold behind a button', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto('/docs/pilots.html');
  await expect(page.locator('#app[data-ready="1"]')).toBeAttached();
  const toggle = page.locator('[data-docs-contents]');
  await expect(toggle).toBeVisible();
  await expect(page.locator('#docs-sidebar')).toBeHidden();
  await toggle.click();
  await expect(page.locator('#docs-sidebar')).toBeVisible();
  await expect(page.locator('#docs-search')).toBeFocused();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
  await page.close();
});
