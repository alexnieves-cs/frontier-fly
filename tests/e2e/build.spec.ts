import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('build page reads every sample format and flies the drawing in the sim', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/build.html');
  await expect(page.locator('#app[data-ready="1"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#build-status')).toContainText('7 rooms');

  for (const sample of [1, 2]) {
    await page.locator(`#build-samples [data-sample="${sample}"]`).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __build: { busy: boolean } }).__build.busy)).toBe(false);
    await expect(page.locator('#build-status')).toContainText('7 rooms');
  }

  // A file the visitor picks goes through the same import.
  await page.locator('#build-file').setInputFiles({
    name: 'office.geojson',
    mimeType: 'application/geo+json',
    buffer: readFileSync('public/buildings/office.geojson'),
  });
  await expect(page.locator('#build-status')).toContainText('7 rooms');

  // The starter drawing is a two-room cottage.
  await page.locator('#build-use').click();
  await expect(page.locator('#build-status')).toContainText('2 rooms');
  await expect(page.locator('#build-fly')).toHaveAttribute('aria-disabled', 'false');
  await page.locator('#build-fly').click();
  await expect(page).toHaveURL(/sim\.html\?plan=mine/);
  await expect(page.locator('#app[data-ready="1"]')).toBeVisible({ timeout: 40_000 });
  await expect(page.locator('#app')).toHaveAttribute('data-plan', /^mine-/);
  expect(errors).toEqual([]);
});

test('build page explains a file it cannot read', async ({ page }) => {
  await page.goto('/build.html');
  await expect(page.locator('#app[data-ready="1"]')).toBeVisible({ timeout: 30_000 });
  await page.locator('#build-file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(page.locator('#build-status')).not.toContainText('7 rooms');
  await expect(page.locator('#build-fly')).toHaveAttribute('aria-disabled', 'true');
});
