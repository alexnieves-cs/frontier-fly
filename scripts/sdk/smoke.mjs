// The SDK's done-when test (plan item B2): install the packed tarball into clean copies of examples/sdk/node and
// examples/sdk/web, type-check both against the installed types only, run the Node example, build the web example
// with Vite and fly it in Chromium. Both flights must equal the committed scoreboard flight
// (bench/results/planner.json), so the SDK flies exactly what the repository scores.
//
//   npm run build:sdk && node scripts/sdk/smoke.mjs      (npm run test:sdk does both)
//
// Needs network access to the npm registry (the examples install typescript and vite) and Playwright's Chromium.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = process.cwd();
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const tgz = resolve('dist-sdk', `frontier-fly-sdk-${version}.tgz`);
if (!existsSync(tgz)) {
  console.error(`smoke: ${tgz} is missing; run npm run build:sdk first`);
  process.exit(2);
}
const committed = JSON.parse(readFileSync('bench/results/planner.json', 'utf8'));
const expected = committed.episodes.find((e) => e.task === 'room');
const work = mkdtempSync(join(tmpdir(), 'frontier-fly-sdk-'));
const keep = process.argv.includes('--keep');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], shell: process.platform === 'win32' });

/** The same flight, field for field: the SDK must not change a single number. */
function sameFlight(where, got) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${where}: the flight differs from bench/results/planner.json\n  got      ${a}\n  expected ${b}`);
  console.log(`  ${where}: seed ${got.seed} coverage ${(got.coverage * 100).toFixed(1)}%, identical to the committed result`);
}

function install(name) {
  const dir = join(work, name);
  cpSync(join(root, 'examples', 'sdk', name), dir, { recursive: true, filter: (src) => !/node_modules|[\\/]dist$/.test(src) });
  run(npm, ['install', '--no-audit', '--no-fund', '--loglevel=error', tgz], dir);
  const installed = JSON.parse(readFileSync(join(dir, 'node_modules', 'frontier-fly', 'package.json'), 'utf8'));
  if (installed.version !== version) throw new Error(`${name}: installed frontier-fly ${installed.version}, expected ${version}`);
  if (existsSync(join(dir, 'node_modules', 'frontier-fly', 'src'))) throw new Error(`${name}: the package ships src/`);
  return dir;
}

async function web(dir) {
  run(npm, ['run', 'build', '--silent'], dir);
  const port = 4317 + Math.floor(Math.random() * 1000);
  const server = spawn(process.execPath, [join(dir, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(port), '--strictPort'], { cwd: dir, stdio: 'ignore' });
  try {
    const { chromium } = await import(join(root, 'node_modules', 'playwright', 'index.mjs'));
    // SDK_CHROMIUM points at a browser binary when Playwright's own download is not installed.
    const browser = await chromium.launch(process.env.SDK_CHROMIUM ? { executablePath: process.env.SDK_CHROMIUM } : {});
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      for (let i = 0; ; i++) {
        try {
          await page.goto(`http://localhost:${port}/`);
          break;
        } catch (e) {
          if (i > 50) throw e;
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      await page.waitForFunction(() => !document.querySelector('#fly')?.hasAttribute('disabled') && /Ready/.test(document.querySelector('#result')?.textContent ?? ''), null, { timeout: 60_000 }).catch(() => {});
      const ready = await page.textContent('#result');
      if (!/Ready/.test(ready ?? '')) throw new Error(`web: the page did not get ready: "${ready}"; errors: ${errors.join(' | ') || 'none'}`);
      console.log(`  web: ${ready}`);
      await page.selectOption('#pilot', 'planner');
      await page.click('#fly');
      await page.waitForFunction(() => !!document.querySelector('#result')?.getAttribute('data-episode'), null, { timeout: 120_000 });
      const episode = JSON.parse((await page.getAttribute('#result', 'data-episode')) ?? 'null');
      const drawn = await page.evaluate(() => {
        const c = document.querySelector('canvas');
        if (!c || !c.width) return 0;
        const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let trail = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i] === 0x56 && px[i + 1] === 0xe0 && px[i + 2] === 0xff) trail++;
        return trail;
      });
      if (drawn < 50) throw new Error(`web: the canvas shows no flight path (${drawn} trail pixels)`);
      if (errors.length) throw new Error(`web: errors in the page: ${errors.join(' | ')}`);
      console.log(`  web: ${await page.textContent('#result')}; ${drawn} trail pixels drawn`);
      sameFlight('web (Vite bundle in Chromium)', episode);
    } finally {
      await browser.close();
    }
  } finally {
    server.kill();
  }
}

try {
  console.log(`smoke: frontier-fly SDK ${version} from ${tgz}, in ${work}`);
  const node = install('node');
  const out = run(npm, ['start', '--silent'], node);
  process.stdout.write(`${out.replace(/^EPISODE .*$/m, '').trim().replace(/^/gm, '  node: ')}\n`);
  if (!/mission ".*": valid; a schemaVersion 99 copy is rejected/.test(out)) throw new Error('node: the mission check did not print as expected');
  if (!readFileSync(join(node, 'flight.svg'), 'utf8').startsWith('<svg')) throw new Error('node: flight.svg is not an SVG');
  sameFlight('node', JSON.parse(out.match(/^EPISODE (.*)$/m)[1]));
  await web(install('web'));
  console.log('smoke: the SDK installs from its tarball and flies the same flight in Node and in a bundled web app');
} finally {
  if (!keep) rmSync(work, { recursive: true, force: true });
}
