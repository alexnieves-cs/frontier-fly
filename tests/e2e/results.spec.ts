import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { BlindRow } from '../../src/blind/round';
import type { LabReport } from '../../src/lab/report';

const KEY = '5e'.repeat(32);

/** The blind test results (results.html): a round shows on a phone and a desk, and its report opens and is judged again. */
test('a round of the blind test reads on any screen, and its report opens', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const example = JSON.parse(readFileSync('public/lab/example.json', 'utf8')) as LabReport;
  const report = { ...example, seeds: { ...example.seeds, key: KEY } };
  const v = report.verdict;
  const row: BlindRow = {
    id: 'one', name: report.subject.name, team: 'frontier-fly', about: 'A pilot.', pilot: 'builtin:yamauchi', sha256: '0'.repeat(64),
    verdict: v.verdict, flights: v.flights, crashed: v.crashed, lost: v.lost, shutIn: v.shutIn, crashInterval: v.crashInterval, seen: v.seen, conditions: v.conditions, failures: [],
  };
  const files: Record<string, unknown> = {
    'rounds.json': { format: 'frontier-fly/blind-rounds', rounds: [{ round: 1, drawn: '2026-12-22T00:00:00Z', entries: 1 }] },
    'round-1/round.json': { format: 'frontier-fly/blind-round', schemaVersion: 1, round: 1, test: 'crash-test@1', frontierFly: '1.5.0', drawn: '2026-12-22T00:00:00Z', commit: '0'.repeat(40), key: KEY, drone: report.drone.id, seconds: report.seconds, seeds: { base: 1, count: 10 }, entries: [row] },
    'round-1/one.json': report,
  };
  await page.route('**/blind/**', (route) => {
    const f = files[new URL(route.request().url()).pathname.split('/blind/')[1]!];
    return f ? route.fulfill({ json: f }) : route.fulfill({ status: 404 });
  });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/results.html');
    await expect(page.locator('#app[data-ready="1"]')).toBeAttached();
    await expect(page.locator('.res-verdict')).toBeVisible();
    await expect(page.locator('#res-who')).toContainText('Nobody outside this project has entered yet');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
  await page.locator('.res-open').click();
  await expect(page.locator('#lab-source')).toContainText('A published blind test report', { timeout: 60_000 });
  await expect(page.locator('#lab-report')).toContainText(KEY);
  expect(errors).toEqual([]);
});
