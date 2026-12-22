#!/usr/bin/env node
// Renders public/hero/report.webp, the homepage's first image: the verdict and one replay of the example
// crash-test report (public/lab/example.json). Run it again after that file changes:
//   npm run build && npx vite preview --port 4173   (in another terminal)
//   node scripts/media/report-card.mjs [http://127.0.0.1:4173/]
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const OUT = 'public/hero/report.webp';
const base = process.argv[2] ?? 'http://127.0.0.1:4173/';
const tmp = mkdtempSync(join(tmpdir(), 'report-'));
const head = join(tmp, 'head.png');
const views = join(tmp, 'views.png');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 860, height: 1000 }, deviceScaleFactor: 2 });
await page.goto(`${base}lab.html`);
await page.waitForSelector('.lab-causes');
await page.locator('.lab-views').screenshot({ path: views });
await page.locator('.lab-head').screenshot({ path: head });
await browser.close();
// The verdict and the four numbers, then the two flights on a little margin of the page's own background.
const filter =
  '[0]crop=iw:616:0:0[a];[1]crop=iw:790:0:0,pad=iw+56:ih+56:28:28:0x05080b,scale=1640:-2[b];[a][b]vstack,scale=1120:-2';
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', head, '-i', views, '-filter_complex', filter, '-quality', '84', OUT]);
console.log(`wrote ${OUT}`);
