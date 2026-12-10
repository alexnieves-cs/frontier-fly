#!/usr/bin/env node
// Page weight and load-time budgets: fails when a built page gets heavier or slower to load.
//
//   npm run build && npm run perf:budgets              check every page in dist/ against tests/perf/budgets/<page>.json
//   npm run perf:budgets -- --update                   measure and rewrite the byte budgets (review the diff)
//   npm run perf:budgets -- --update --times           also rewrite readyMs with this machine's times
//   npm run perf:budgets -- --pages swarm.html,sim.html
//
// Two kinds of number per page:
//   1. Initial code: the JavaScript and CSS the HTML asks for before anything runs (entry script,
//      modulepreload and stylesheet links), gzipped as GitHub Pages serves it. Deterministic, so the
//      budget is tight: BYTES_TOLERANCE over the recorded size.
//   2. A real load in headless Chromium over a throttled link (NETWORK below): bytes on the wire and
//      requests until the page marks itself ready (#app[data-ready="1"]), and the time that took.
//      Bytes barely move between runs, so they get BYTES_TOLERANCE too. Time depends on the machine
//      (3D pages compile shaders on software WebGL), so it gets TIME_TOLERANCE plus TIME_SLACK_MS.
//
// The server here sends COOP/COEP headers and gzips text, so the page loads once (no service-worker
// reload) and the bytes match what a returning visitor's first uncached visit to Pages costs.
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { createGzip, gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';

const DIST = 'dist';
const SUBPATH = '/frontier-fly/';
const BUDGET_DIR = 'tests/perf/budgets';
/** Bytes may grow this much over the recorded budget before the check fails. */
const BYTES_TOLERANCE = 0.05;
/** Time to ready may grow this much, plus TIME_SLACK_MS, over the recorded time. */
const TIME_TOLERANCE = 0.5;
const TIME_SLACK_MS = 3_000;
/** Roughly a good 4G link: 10 Mbit/s down, 5 Mbit/s up, 40 ms round trip. */
const NETWORK = { offline: false, latency: 40, downloadThroughput: (10e6 / 8) | 0, uploadThroughput: (5e6 / 8) | 0 };
const READY_TIMEOUT = Number(process.env.READY_TIMEOUT ?? 120_000);
/** Each page loads this many times; the fastest run counts (the slow ones are the machine, not the page). */
const RUNS = Number(process.env.BUDGET_RUNS ?? 2);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.glb': 'model/gltf-binary',
  '.hdr': 'application/octet-stream',
  '.bin': 'application/octet-stream',
};
/** What GitHub Pages compresses: text types. Binary assets go as they are. */
const GZIP = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg']);

const args = process.argv.slice(2);
const update = args.includes('--update');
const updateTimes = args.includes('--times');
const pagesArg = args.includes('--pages') ? args[args.indexOf('--pages') + 1].split(',') : null;

function serveDist() {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith(SUBPATH)) {
      res.writeHead(404).end();
      return;
    }
    let rel = normalize(decodeURIComponent(url.pathname.slice(SUBPATH.length)));
    if (rel === '.' || rel === '') rel = 'index.html';
    const file = join(DIST, rel);
    if (!file.startsWith(DIST) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    const ext = extname(file);
    const headers = {
      'Content-Type': TYPES[ext] ?? 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    };
    const gzip = GZIP.has(ext) && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
    if (gzip) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    const stream = createReadStream(file);
    if (gzip) stream.pipe(createGzip()).pipe(res);
    else stream.pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}${SUBPATH}` }));
  });
}

function pageNames() {
  if (!existsSync(DIST)) throw new Error('dist/ is missing. Run npm run build first.');
  const all = readdirSync(DIST)
    .filter((name) => name.endsWith('.html') && name !== '404.html')
    .sort();
  if (!pagesArg) return all;
  const missing = pagesArg.filter((p) => !all.includes(p));
  if (missing.length) throw new Error(`No such page in dist/: ${missing.join(', ')}`);
  return pagesArg;
}

/** The JS and CSS a page's HTML loads up front, raw and gzipped (level 9, like Pages). */
function initialCode(html, readAsset) {
  const urls = new Set();
  for (const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) urls.add(m[1]);
  for (const m of html.matchAll(/<link\b[^>]*\brel="(?:modulepreload|stylesheet)"[^>]*\bhref="([^"]+)"/g)) urls.add(m[1]);
  for (const m of html.matchAll(/<link\b[^>]*\bhref="([^"]+)"[^>]*\brel="(?:modulepreload|stylesheet)"/g)) urls.add(m[1]);
  let raw = 0;
  let gzip = 0;
  const files = [];
  for (const url of [...urls].sort()) {
    if (/^(https?:)?\/\//.test(url)) continue;
    const body = readAsset(url.replace(/^\.?\//, '').replace(/^frontier-fly\//, ''));
    if (!body) continue;
    raw += body.length;
    gzip += gzipSync(body, { level: 9 }).length;
    files.push(url);
  }
  return { files: files.length, raw, gzip };
}

async function loadOnce(browser, url) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-US', serviceWorkers: 'block' });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', NETWORK);
  let bytes = 0;
  let requests = 0;
  let counting = true;
  const errors = [];
  const t0 = Date.now();
  const urls = new Map();
  cdp.on('Network.requestWillBeSent', (e) => urls.set(e.requestId, e.request.url));
  cdp.on('Network.loadingFinished', (e) => {
    if (!counting) return;
    bytes += e.encodedDataLength;
    requests++;
    // BUDGET_DEBUG=1 lists every response: when it finished, its size on the wire, and its address.
    if (process.env.BUDGET_DEBUG) console.log(`  ${String(Date.now() - t0).padStart(6)} ms ${String(e.encodedDataLength).padStart(9)} B  ${urls.get(e.requestId)}`);
  });
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(url, { waitUntil: 'commit' });
  let ready = true;
  try {
    await page.waitForSelector('#app[data-ready="1"]', { timeout: READY_TIMEOUT });
  } catch {
    ready = false;
  }
  const readyMs = Date.now() - t0;
  counting = false;
  await context.close();
  return { ready, readyMs, bytes, requests, errors };
}

const kb = (n) => `${(n / 1024).toFixed(1)} kB`;

async function main() {
  const names = pageNames();
  const { server, base } = await serveDist();
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--use-gl=angle'],
  });
  const readAsset = (rel) => {
    const file = join(DIST, rel);
    return existsSync(file) ? readFileSync(file) : null;
  };
  mkdirSync(BUDGET_DIR, { recursive: true });
  let failed = false;
  const summary = ['| page | initial code (gz) | bytes to ready | requests | time to ready |', '|---|---|---|---|---|'];
  for (const name of names) {
    const code = initialCode(readFileSync(join(DIST, name), 'utf8'), readAsset);
    const url = name === 'index.html' ? base : `${base}${name}`;
    let best = null;
    for (let i = 0; i < RUNS; i++) {
      const run = await loadOnce(browser, url);
      if (!run.ready || run.errors.length) {
        best = run;
        break;
      }
      if (!best || run.readyMs < best.readyMs) best = { ...run, bytes: Math.max(run.bytes, best?.bytes ?? 0) };
    }
    const measured = { initialGzipBytes: code.gzip, initialFiles: code.files, readyBytes: best.bytes, readyRequests: best.requests, readyMs: best.readyMs };
    const file = join(BUDGET_DIR, `${name.replace(/\.html$/, '')}.json`);
    const problems = [];
    if (!best.ready) problems.push(`never became ready within ${READY_TIMEOUT} ms`);
    for (const e of best.errors) problems.push(`page error: ${e}`);
    if (update) {
      if (problems.length === 0) {
        // Times come from the CI runner, which is the machine the gate runs on and is slower on 3D pages than
        // most desktops: --update keeps a file's readyMs unless --times is given too.
        const kept = existsSync(file) && !updateTimes ? JSON.parse(readFileSync(file, 'utf8')) : null;
        const budget = {
          page: name,
          note: kept?.note ?? 'Written by npm run perf:budgets -- --update --times. Raise a number only with a reason in the pull request.',
          initialGzipBytes: Math.ceil(code.gzip / 1024) * 1024,
          readyBytes: Math.ceil(best.bytes / 1024) * 1024,
          readyMs: kept?.readyMs ?? Math.ceil(best.readyMs / 100) * 100,
        };
        writeFileSync(file, `${JSON.stringify(budget, null, 2)}\n`);
      }
    } else if (!existsSync(file)) {
      problems.push(`no budget file ${file}: run npm run perf:budgets -- --update`);
    } else {
      const budget = JSON.parse(readFileSync(file, 'utf8'));
      const maxCode = budget.initialGzipBytes * (1 + BYTES_TOLERANCE);
      const maxBytes = budget.readyBytes * (1 + BYTES_TOLERANCE);
      const maxMs = budget.readyMs * (1 + TIME_TOLERANCE) + TIME_SLACK_MS;
      if (code.gzip > maxCode) problems.push(`initial code ${kb(code.gzip)} gz > budget ${kb(budget.initialGzipBytes)} + ${BYTES_TOLERANCE * 100}%`);
      if (best.bytes > maxBytes) problems.push(`bytes to ready ${kb(best.bytes)} > budget ${kb(budget.readyBytes)} + ${BYTES_TOLERANCE * 100}%`);
      if (best.readyMs > maxMs) problems.push(`time to ready ${best.readyMs} ms > budget ${budget.readyMs} ms + ${TIME_TOLERANCE * 100}% + ${TIME_SLACK_MS} ms`);
    }
    failed ||= problems.length > 0;
    console.log(
      `${problems.length ? 'FAIL' : 'ok  '} ${name.padEnd(13)} code ${kb(measured.initialGzipBytes).padStart(9)}  to ready ${kb(measured.readyBytes).padStart(10)} in ${String(measured.readyRequests).padStart(3)} requests, ${measured.readyMs} ms`,
    );
    for (const p of problems) console.log(`       ${p}`);
    summary.push(`| ${name} | ${kb(code.gzip)} | ${kb(best.bytes)} | ${best.requests} | ${best.readyMs} ms |`);
  }
  await browser.close();
  server.close();
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import('node:fs');
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Page budgets (10 Mbit/s, 40 ms)\n\n${summary.join('\n')}\n`);
  }
  if (update) console.log(`Budgets written to ${BUDGET_DIR}/.`);
  if (failed) process.exit(1);
}

await main();
