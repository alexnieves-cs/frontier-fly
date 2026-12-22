import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * The browser and device matrix. Every page must start in Chromium, Firefox and WebKit (Safari's engine),
 * at desktop size and on a phone, and a browser that lacks what a page needs must say so in words instead
 * of leaving a blank canvas. playwright.config.ts runs this file once per engine and device; CI runs each
 * in its own job (the e2e-browsers matrix in .github/workflows/ci.yml).
 */

const PAGES = ['index', 'how', 'atlas', 'race', 'team', 'duo', 'demo', 'mission', 'sim', 'film', 'outdoor', 'px4', 'swarm', 'docs', 'build', 'lab', 'results'] as const;

/** Errors the page itself cannot help: a browser without audio output, say. Anything else fails the test. */
const IGNORED_ERRORS = [/AudioContext/i, /ResizeObserver loop/i];

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    if (!IGNORED_ERRORS.some((re) => re.test(error.message))) errors.push(error.message);
  });
  return errors;
}

test.describe('every page starts', () => {
  for (const name of PAGES) {
    test(`${name}.html`, async ({ page }) => {
      // Software WebGL on a shared CI runner is slow, and the indoor sim builds a whole building first.
      test.setTimeout(240_000);
      const errors = watchErrors(page);
      await page.goto(`/${name}.html`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('.site-header, .site-nav, header, h1').first()).toBeAttached();
      const ready = page.locator('#app[data-ready="1"]');
      // Wait for the page to start, or to say it cannot, so a failure reports which one it was.
      await expect(ready.or(page.locator('[data-unsupported]')).first()).toBeAttached({ timeout: 200_000 }).catch(() => undefined);
      if (!(await ready.count())) {
        const state = await page.evaluate(() => ({
          webgl2: !!document.createElement('canvas').getContext('webgl2'),
          webgl: !!document.createElement('canvas').getContext('webgl'),
          wasm: typeof WebAssembly !== 'undefined',
          text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 400),
        }));
        throw new Error(`${name}.html did not start in ${test.info().project.name}: ${JSON.stringify(state)} errors: ${JSON.stringify(errors)}`);
      }
      // A page that started must not be showing the "this browser cannot run it" note.
      await expect(page.locator('[data-unsupported]')).toHaveCount(0);
      const { scroll, client } = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(scroll, `${name}.html scrolls sideways`).toBeLessThanOrEqual(client + 1);
      expect(errors).toEqual([]);
    });
  }
});

// The embed player (embed.html) has no site header: it lives in other people's pages. It must still start in
// every engine, fly its live flight in a worker and draw it.
test('embed.html plays a live flight', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = watchErrors(page);
  await page.goto('/embed.html?speed=16', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#app[data-ready="1"]')).toBeAttached({ timeout: 150_000 });
  await expect(page.locator('.ffe-bar button')).toHaveText('Replay', { timeout: 150_000 });
  await expect(page.locator('.ffe-time')).toHaveText('0:46 / 0:46');
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, 'embed.html scrolls sideways').toBeLessThanOrEqual(client + 1);
  expect(errors).toEqual([]);
});

/** Make every canvas refuse WebGL, as a browser with graphics acceleration off (or blocklisted) does. */
async function withoutWebgl(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const refuse = <T extends { getContext: (...args: never[]) => unknown }>(proto: T) => {
      const original = proto.getContext;
      proto.getContext = function (this: unknown, type: string, ...rest: unknown[]) {
        return /webgl/i.test(type) ? null : (original as (...a: unknown[]) => unknown).call(this, type, ...rest);
      } as T['getContext'];
    };
    refuse(HTMLCanvasElement.prototype as never);
    if (typeof OffscreenCanvas !== 'undefined') refuse(OffscreenCanvas.prototype as never);
  });
}

/** Remove WebAssembly, as some locked-down browsers (strict security modes, old engines) do. */
async function withoutWasm(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    delete (window as { WebAssembly?: unknown }).WebAssembly;
  });
}

test.describe('a browser that cannot run a page says so', () => {
  // One engine is enough to prove the pages handle it; the code paths do not depend on the engine.
  test.skip(({ browserName, isMobile }) => browserName !== 'chromium' || isMobile, 'runs once, in desktop Chromium');

  test('without WebGL, each 3D page explains why and links the recorded flights', async ({ context, page }) => {
    test.setTimeout(240_000);
    await withoutWebgl(context);
    for (const name of ['sim', 'film', 'outdoor', 'px4', 'swarm', 'duo']) {
      await page.goto(`/${name}.html`, { waitUntil: 'domcontentloaded' });
      const note = page.locator('[data-unsupported="webgl"]');
      await expect(note, `${name}.html shows the no-WebGL note`).toBeVisible({ timeout: 60_000 });
      await expect(note).toContainText('turned off or does not support');
      await expect(note.locator('a')).toHaveAttribute('href', /#readme$/);
    }
  });

  test('without WebGL, the 2D pages still run and the homepage keeps its recorded flight', async ({ context, page }) => {
    test.setTimeout(240_000);
    await withoutWebgl(context);
    for (const name of ['how', 'atlas', 'race', 'team', 'demo', 'mission']) {
      const errors = watchErrors(page);
      await page.goto(`/${name}.html`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('#app[data-ready="1"]'), `${name}.html starts without WebGL`).toBeAttached({ timeout: 60_000 });
      expect(errors).toEqual([]);
      page.removeAllListeners('pageerror');
    }
    await page.goto('/index.html');
    await page.evaluate(() => document.querySelector('.hero')!.scrollIntoView({ block: 'center' }));
    await expect(page.locator('#poster-status')).toContainText('needs WebGL', { timeout: 30_000 });
  });

  test('without WebAssembly, each page that flies physics explains why', async ({ context, page }) => {
    test.setTimeout(240_000);
    await withoutWasm(context);
    for (const name of ['sim', 'film', 'outdoor', 'team', 'demo', 'duo']) {
      await page.goto(`/${name}.html`, { waitUntil: 'domcontentloaded' });
      const note = page.locator('[data-unsupported="wasm"]');
      await expect(note, `${name}.html shows the no-WebAssembly note`).toBeVisible({ timeout: 60_000 });
      await expect(note).toContainText('WebAssembly');
    }
  });
});
