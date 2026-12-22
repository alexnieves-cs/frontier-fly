import { expect, test } from '@playwright/test';

test('the homepage scrolls to its results and footer once the hero film has loaded its styles', async ({ page }) => {
  await page.goto('/index.html');
  await expect(page.locator('#app[data-ready="1"]')).toBeVisible();
  // The crash test comes first; the live film waits until the hero is on screen.
  await page.evaluate(() => document.querySelector('.hero')!.scrollIntoView({ block: 'center' }));
  // The hero imports the film page's stylesheet, which used to lock html and body to the window.
  await expect(page.locator('#hero-film canvas')).toBeAttached({ timeout: 120_000 });
  const overflow = await page.evaluate(() => [getComputedStyle(document.documentElement).overflowY, getComputedStyle(document.body).overflowY]);
  expect(overflow).not.toContain('hidden');
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(900);
  // Scroll with the page's own API: on software GL the hero film keeps the frame clock too busy for
  // Playwright's "element is stable" check, which is about animation frames, not the layout.
  await page.evaluate(() => document.getElementById('board-title')!.scrollIntoView({ block: 'center' }));
  await expect(page.locator('#board-title')).toBeInViewport();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(page.locator('.site-footer')).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

test('the scoreboard is folded until someone asks, and the link on the results page opens it', async ({ page }) => {
  await page.goto('/index.html');
  await expect(page.locator('#app[data-ready="1"]')).toBeVisible();
  await expect(page.locator('#board-fold')).not.toHaveAttribute('open');
  await expect(page.locator('#bench-replay canvas')).toHaveCount(0);
  await page.goto('/results.html');
  await page.locator('.res-more a[href="./index.html#scoreboard"]').click();
  await expect(page.locator('#board-fold')).toHaveAttribute('open');
  await expect(page.locator('#board-title')).toBeInViewport();
  // The recorded flights load when they come near the screen.
  await page.evaluate(() => document.querySelector('#bench-replay')!.scrollIntoView({ block: 'center' }));
  await expect(page.locator('#bench-replay canvas').first()).toBeAttached();
});

test('the homepage hero shows the recorded flight at once, then hands over to the live replay', async ({ page }) => {
  await page.goto('/index.html');
  // The poster frame and the recorded loop come first: no 3D, no physics engine, no policy yet.
  await expect.poll(() => page.evaluate(() => (document.querySelector('.hero-still') as HTMLImageElement | null)?.naturalWidth ?? 0), { timeout: 5_000 }).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => document.querySelector<HTMLVideoElement>('.hero-loop')?.currentTime ?? 0), { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(page.locator('#poster-status')).toContainText('Recorded flight');
  // The live replay starts once the hero, under the crash test, is on screen; it builds behind the loop and fades in over it.
  await page.evaluate(() => document.querySelector('.hero')!.scrollIntoView({ block: 'center' }));
  await expect(page.locator('#hero-poster')).toHaveClass(/hidden/, { timeout: 150_000 });
  await expect(page.locator('#poster-status')).toContainText('Live');
});

test('with data saver on, the homepage keeps the poster and loads the live replay only on request', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'connection', { get: () => ({ saveData: true, effectiveType: '4g' }) });
  });
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.goto('/index.html');
  const live = page.locator('#hero-live');
  await expect(live).toBeVisible();
  await page.waitForTimeout(2_000);
  expect(requests.filter((u) => /policy\.bin|\/hero\/loop\.|\/textures\//.test(u))).toEqual([]);
  await live.click();
  await expect(live).toBeHidden();
  await expect(page.locator('#hero-film canvas')).toBeAttached({ timeout: 120_000 });
});

test('on a phone the page links fold into a menu that opens, closes, and marks the current page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/race.html');
  const toggle = page.locator('.site-menu-toggle');
  await expect(toggle).toBeVisible();
  await expect(page.locator('.site-nav a[href="./team.html"]')).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.site-nav a[href="./team.html"]')).toBeVisible();
  await expect(page.locator('.site-nav a[aria-current="page"]')).toHaveText('Race');
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  // No page scrolls sideways at phone width.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('no page scrolls sideways on a phone', async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const wide: string[] = [];
  for (const name of ['index', 'how', 'atlas', 'race', 'team', 'duo', 'demo', 'mission']) {
    await page.goto(`/${name}.html`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#app[data-ready="1"]')).toBeAttached({ timeout: 60_000 });
    await page.waitForTimeout(1500);
    const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
    if (scroll > client + 1) wide.push(`${name}: ${scroll} px wide in a ${client} px screen`);
  }
  await context.close();
  expect(wide).toEqual([]);
});
