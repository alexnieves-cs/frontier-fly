#!/usr/bin/env node
// Renders docs/media/social-preview.png (1280x640), the image GitHub shows when the repo link is shared.
// Uses the homepage's report picture (public/hero/report.webp). Run after scripts/media/report-card.mjs.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const OUT = 'docs/media/social-preview.png';
const tmp = mkdtempSync(join(tmpdir(), 'social-'));
let n = 0;
/** Crops a fraction of the image with ffmpeg and returns it as a data URL. */
function img(path, crop) {
  const out = join(tmp, `${n++}.png`);
  const f = `crop=iw*${crop.w}:ih*${crop.h}:iw*${crop.x}:ih*${crop.y}`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path, '-vf', f, out]);
  return `data:image/png;base64,${readFileSync(out).toString('base64')}`;
}
const report = img('public/hero/report.webp', { x: 0, y: 0, w: 1, h: 1 });

const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; }
  body { width: 1280px; height: 640px; overflow: hidden; background: #0b1117; color: #e8eef3;
         font-family: Inter, "Segoe UI", system-ui, -apple-system, sans-serif; }
  .wrap { display: grid; grid-template-columns: 560px 1fr; height: 100%; }
  .text { padding: 64px 40px 56px 64px; display: flex; flex-direction: column; }
  .kicker { font-size: 18px; letter-spacing: .14em; text-transform: uppercase; color: #5fd3b0; font-weight: 600; }
  h1 { font-size: 76px; line-height: 1; margin-top: 18px; font-weight: 800; letter-spacing: -.02em; }
  p { font-size: 27px; line-height: 1.32; color: #b9c6d0; margin-top: 26px; }
  .chips { margin-top: auto; display: flex; flex-wrap: wrap; gap: 10px; }
  .chip { font-size: 17px; padding: 8px 14px; border-radius: 999px; background: #15212b; border: 1px solid #24343f; color: #cfdbe3; }
  .shot { padding: 34px 44px 34px 0; display: flex; align-items: center; }
  .shot img { width: 100%; border-radius: 14px; border: 1px solid #24343f; }
</style></head><body><div class="wrap">
  <div class="text">
    <div class="kicker">By Alex Nieves</div>
    <h1>frontier-fly</h1>
    <p>A crash test for indoor drone autopilots: bring your pilot, drone and building, and see where and why it fails, in simulation.</p>
    <div class="chips">
      <span class="chip">Ten conditions</span><span class="chip">Crash replays</span>
      <span class="chip">TypeScript or Python</span><span class="chip">Open source</span>
    </div>
  </div>
  <div class="shot"><img src="${report}"></div>
</div></body></html>`;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
await page.setContent(html);
await page.screenshot({ path: OUT });
await browser.close();
console.log(`wrote ${OUT}`);
