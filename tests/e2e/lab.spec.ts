import { expect, test } from '@playwright/test';
import { pathToFileURL } from 'node:url';

type Lab = { ready: boolean; running: boolean; report: { flights: { crashed: boolean }[]; verdict: { verdict: string; crashed: number }; subject: { name: string } } | null };
const lab = <T>(page: import('@playwright/test').Page, read: (l: Lab) => T): Promise<T> => page.evaluate(`(${read.toString()})(window.__lab)`) as Promise<T>;

test('a crash test of a pilot and a building someone brings, from the choice to a report that opens elsewhere', async ({ page, context }, testInfo) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/lab.html');
  await expect.poll(() => lab(page, (l) => l?.ready ?? false)).toBe(true);
  // It opens on a real report, so there is something to read before the first test.
  await expect(page.locator('#lab-source')).toContainText('An example', { timeout: 30_000 });

  await page.locator('#lab-pilot').selectOption('file');
  await page.locator('#lab-pilot-file').setInputFiles({ name: 'ram.ts', mimeType: 'text/plain', buffer: Buffer.from(`export default () => ({ name: 'Ram', reset() {}, act: (): Float32Array => Float32Array.of(1, 0, 0, 0) });`) });
  await page.locator('#lab-building').selectOption('file');
  await page.locator('#lab-building-file').setInputFiles('public/buildings/office.geojson');
  await expect(page.locator('#lab-building-about')).not.toBeEmpty();
  await page.locator('label', { has: page.locator('input[name="depth"][value="quick"]') }).click();
  await page.locator('#lab-run').click();
  await expect.poll(() => lab(page, (l) => (!l.running && l.report?.subject.name) || ''), { timeout: 180_000 }).toBe('Ram');
  expect(await lab(page, (l) => [l.report!.flights.length, l.report!.verdict.verdict, l.report!.verdict.crashed])).toEqual([30, 'not-ready', 30]);
  await expect(page.locator('#lab-report')).toContainText('not a safety certificate');
  await expect(page.locator('#lab-report canvas').first()).toBeVisible();

  // The downloaded report is one file that works on its own.
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#lab-html').click()]);
  const path = testInfo.outputPath('report.html');
  await download.saveAs(path);
  const alone = await context.newPage();
  alone.on('pageerror', (error) => errors.push(error.message));
  alone.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await alone.goto(pathToFileURL(path).href);
  await expect(alone.locator('canvas').first()).toBeVisible();
  await alone.locator('[data-play]').click();

  // The address is the report's link, and the file opens in the page again.
  const link = page.url();
  expect(link).toContain('#t=');
  const other = await context.newPage();
  await other.goto(link);
  await expect(other.locator('#lab-source')).toContainText('from a link', { timeout: 30_000 });
  expect(await lab(other, (l) => l.report!.verdict.crashed)).toBe(30);
  await other.locator('#lab-open').setInputFiles(path);
  await expect(other.locator('#lab-source')).not.toContainText('from a link');
  expect(errors).toEqual([]);
});

test('the crash test explains a pilot it cannot load, and fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/lab.html?pilot=file');
  await expect.poll(() => lab(page, (l) => l?.ready ?? false)).toBe(true);
  await page.locator('#lab-pilot').selectOption('file');
  await page.locator('#lab-pilot-file').setInputFiles({ name: 'bad.ts', mimeType: 'text/plain', buffer: Buffer.from('export const a = 1;') });
  await page.locator('#lab-run').click();
  await expect(page.locator('#lab-form-error')).toContainText('bad.ts has no pilot', { timeout: 60_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});
