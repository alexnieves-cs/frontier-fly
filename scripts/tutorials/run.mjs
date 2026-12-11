// Runs the tutorials in docs/tutorials/ the way a reader would, and fails when one of them no longer works.
//
//   npm run tutorials                          every tutorial
//   npm run tutorials -- evaluate-your-planner one (its file name without .md)
//   npm run tutorials -- --site dist           serve the built site for the steps that use it (embed)
//   npm run tutorials -- --list                the tutorials and what each needs
//   npm run tutorials -- --keep                keep each tutorial's folder to look at afterwards
//   npm run tutorials -- --verbose             print every step's output (to write an output block from)
//
// Each tutorial runs in a fresh folder, in page order, with its shell blocks in one shell session (lib.mjs
// says how a block is marked). What a reader would fetch from the project site (the pip index, embed.js,
// sample buildings) is served from this checkout instead: the wheel is built from python/, the rest comes
// from --site (a built site, `npm run build`) and public/. So the tutorials test this commit, not the site
// as it was last deployed. A tutorial that needs `checkout` gets a copy of this checkout, with its
// node_modules, as ./frontier-fly. CI runs this in the `tutorials` job.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE_URL, localSite, missingLines, parseTutorial } from './lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TUTORIALS = join(ROOT, 'docs/tutorials');
const GITHUB = process.env.GITHUB_ACTIONS === 'true';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.yaml': 'text/yaml',
  '.txt': 'text/plain',
  '.geojson': 'application/geo+json',
};

function usage(message) {
  if (message) console.error(`tutorials: ${message}`);
  console.error('usage: npm run tutorials -- [name ...] [--site <built site>] [--keep] [--verbose] [--list]');
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { names: [], site: null, keep: false, list: false, verbose: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--site') opts.site = resolve(argv[++i] ?? usage('--site needs a folder'));
    else if (a === '--keep') opts.keep = true;
    else if (a === '--list') opts.list = true;
    else if (a === '--verbose' || a === '-v') opts.verbose = true;
    else if (a === '--help' || a === '-h') usage();
    else if (a.startsWith('-')) usage(`unknown option ${a}`);
    else opts.names.push(a.replace(/\.md$/, ''));
  }
  return opts;
}

/** Every tutorial page, parsed, in file name order. */
export function loadTutorials() {
  return readdirSync(TUTORIALS)
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .sort()
    .map((f) => ({ file: `docs/tutorials/${f}`, ...parseTutorial(readFileSync(join(TUTORIALS, f), 'utf8'), f.replace(/\.md$/, '')) }));
}

/** A static server over several folders, first match wins: the stand-in for the project site. */
function serveSite(roots) {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    const file = findFile(roots, path);
    if (!file) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

function findFile(roots, urlPath) {
  for (const root of roots) {
    let file = normalize(join(root, urlPath));
    if (file !== root && !file.startsWith(root + sep)) return null;
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
}

/** The pip index the tutorials install from: the package built from python/ at this commit. */
function buildPipIndex(overlay) {
  const say = (s) => console.log(`  ${s}`);
  say('building the Python package from python/ (npm run build:py, pip wheel)');
  const py = process.platform === 'win32' ? 'python' : 'python3';
  for (const [cmd, args] of [
    ['npm', ['run', '-s', 'build:py']],
    [py, ['-m', 'pip', 'wheel', './python', '--no-deps', '--quiet', '-w', join(overlay, '.wheels')]],
    ['node', ['scripts/py/pip-index.mjs', join(overlay, '.wheels'), overlay]],
  ]) {
    const r = spawnSync(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', shell: process.platform === 'win32' });
    if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed:\n${r.stdout}${r.stderr}`);
  }
}

/** A copy of this checkout (what git tracks, plus new files it does not ignore), sharing node_modules. */
function copyCheckout(to) {
  const r = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.stderr}`);
  for (const f of r.stdout.split('\0').filter(Boolean)) {
    const from = join(ROOT, f);
    if (!existsSync(from)) continue; // deleted in the working tree
    mkdirSync(dirname(join(to, f)), { recursive: true });
    cpSync(from, join(to, f), { verbatimSymlinks: true });
  }
  symlinkSync(join(ROOT, 'node_modules'), join(to, 'node_modules'), 'dir');
}

/** The environment a tutorial's shell starts with: the caller's, minus npm's and a venv's leftovers. */
function baseEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^npm_/i.test(k) || k === 'INIT_CWD' || k === 'VIRTUAL_ENV' || k === 'PYTHONPATH' || k === 'NODE_OPTIONS') continue;
    env[k] = v;
  }
  if (process.env.VIRTUAL_ENV) env.PATH = env.PATH.split(':').filter((p) => !p.startsWith(process.env.VIRTUAL_ENV)).join(':');
  // A reader has a git identity; a CI runner may not.
  Object.assign(env, {
    GIT_AUTHOR_NAME: 'Tutorial Reader',
    GIT_AUTHOR_EMAIL: 'reader@example.com',
    GIT_COMMITTER_NAME: 'Tutorial Reader',
    GIT_COMMITTER_EMAIL: 'reader@example.com',
    PIP_DISABLE_PIP_VERSION_CHECK: '1',
    PIP_PROGRESS_BAR: 'off',
    PYTHONUNBUFFERED: '1',
    FORCE_COLOR: '0',
    NO_COLOR: '1',
  });
  return env;
}

/**
 * One shell block, in the tutorial's shell state: the folder and exported variables the last block left.
 * Resolves to { code, output }.
 */
function runBlock(script, state, { timeoutMs, background = false }) {
  const dir = state.dir;
  const body = [
    'set -eo pipefail',
    `cd ${JSON.stringify(state.cwd)}`,
    existsSync(join(dir, 'env.sh')) ? `. ${JSON.stringify(join(dir, 'env.sh'))}` : '',
    background ? '' : `trap 'pwd > ${JSON.stringify(join(dir, 'cwd'))}; export -p | grep -v -E "^declare -x (PWD|OLDPWD|SHLVL|_)=" > ${JSON.stringify(join(dir, 'env.sh'))}' EXIT`,
    script,
  ].join('\n');
  const file = join(dir, `block-${state.n++}.sh`);
  writeFileSync(file, body);
  const child = spawn('bash', [file], { env: baseEnv(), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let output = '';
  const take = (chunk) => {
    output += chunk;
    if (output.length > 4_000_000) output = output.slice(-2_000_000);
  };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  if (background) {
    state.background.push(child);
    return Promise.resolve({ code: 0, output: '' });
  }
  return new Promise((ok) => {
    const timer = setTimeout(() => {
      take(`\n[tutorials] timed out after ${Math.round(timeoutMs / 1000)} s\n`);
      killGroup(child);
    }, timeoutMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (existsSync(join(dir, 'cwd'))) state.cwd = readFileSync(join(dir, 'cwd'), 'utf8').trim();
      ok({ code: code ?? (signal ? 128 : 1), output });
    });
  });
}

function killGroup(child) {
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    // already gone
  }
}

async function waitForUrl(url, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((ok) => setTimeout(ok, 250));
  }
  throw new Error(`${url} did not answer within ${Math.round(ms / 1000)} s`);
}

/** Opens a page in Chromium with the project site served from `roots`; resolves when `expect` is all seen. */
async function openPage(url, expect, roots, timeoutMs) {
  const { chromium } = await import('@playwright/test');
  await waitForUrl(url, 30_000);
  // CHROMIUM_PATH: a Chromium other than Playwright's own, as in playwright.config.ts.
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const lines = [];
  try {
    // Service workers would fetch around the routes below, from the deployed site.
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route(`${SITE_URL}**`, (route) => {
      const path = route.request().url().slice(SITE_URL.length - 1).split(/[?#]/)[0];
      const file = findFile(roots, decodeURIComponent(path));
      if (!file) return route.fulfill({ status: 404, body: 'not found' });
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] ?? 'application/octet-stream', body: readFileSync(file) });
    });
    const page = await context.newPage();
    page.on('console', (m) => lines.push(m.text()));
    page.on('pageerror', (e) => lines.push(`[page error] ${e.message}`));
    await page.goto(url);
    const until = Date.now() + timeoutMs;
    while (missingLines(expect, lines.join('\n')).length && Date.now() < until) {
      if (lines.some((l) => l.startsWith('[page error]'))) break;
      await new Promise((ok) => setTimeout(ok, 250));
    }
  } finally {
    await browser.close();
  }
  return lines.join('\n');
}

/** A block's commands on one line: the first, and how many more. */
function commandLabel(script) {
  const lines = script.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  return `$ ${lines[0] ?? ''}${lines.length > 1 ? ` (+${lines.length - 1} more)` : ''}`;
}

function tail(text, n = 60) {
  return text.trimEnd().split('\n').slice(-n).join('\n');
}

async function runTutorial(t, { site, keep, verbose }) {
  const work = mkdtempSync(join(tmpdir(), `frontier-fly-${t.name}-`));
  const home = join(work, 'tutorial');
  const stateDir = join(work, '.shell');
  mkdirSync(home);
  mkdirSync(stateDir);
  const state = { dir: stateDir, cwd: home, n: 0, background: [] };
  const deadline = Date.now() + t.timeout * 1000;
  const started = Date.now();
  console.log(`\n${t.title} (${t.file})`);
  if (t.needs.includes('checkout')) {
    copyCheckout(join(home, 'frontier-fly'));
    console.log('  ./frontier-fly is a copy of this checkout');
  }
  const fail = (step, message, output = '') => {
    console.log(`  FAIL at ${t.file}:${step.line}: ${message}`);
    if (output) console.log(tail(output).replace(/^/gm, '    | '));
    if (GITHUB) console.log(`::error file=${t.file},line=${step.line}::${message.replace(/\n/g, ' ')}`);
    return false;
  };
  try {
    for (const step of t.steps) {
      const left = deadline - Date.now();
      if (left <= 0) return fail(step, `the tutorial took longer than its ${t.timeout} s`);
      const label = step.kind === 'file' ? `write ${step.path}` : step.kind === 'open' ? `open ${step.url}` : commandLabel(step.script);
      if (step.kind === 'run' && step.skip) {
        console.log(`  skip  ${label}`);
        continue;
      }
      const t0 = Date.now();
      if (step.kind === 'file') {
        const path = resolve(state.cwd, step.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, step.text);
      } else if (step.kind === 'run') {
        const script = localSite(step.script, site.base);
        const { code, output } = await runBlock(script, state, { timeoutMs: left, background: step.background });
        if (verbose && output.trim()) console.log(output.trimEnd().replace(/^/gm, '    | '));
        if (code !== step.exit) return fail(step, `exited ${code}, expected ${step.exit}`, output);
        if (step.expect) {
          const missing = missingLines(step.expect, output);
          if (missing.length) return fail(step, `output lacks:\n${missing.join('\n')}`, output);
        }
      } else if (step.kind === 'open') {
        let output;
        try {
          output = await openPage(step.url, step.expect ?? [], site.roots, Math.min(left, 300_000));
        } catch (err) {
          return fail(step, `could not open the page: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
        }
        if (verbose && output.trim()) console.log(output.trimEnd().replace(/^/gm, '    | '));
        const missing = missingLines(step.expect ?? [], output);
        if (missing.length) return fail(step, `the page's console lacks:\n${missing.join('\n')}`, output);
      }
      console.log(`  ok    ${label} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    }
    console.log(`  passed in ${Math.round((Date.now() - started) / 1000)} s`);
    return true;
  } finally {
    for (const child of state.background) killGroup(child);
    if (keep) console.log(`  kept ${home}`);
    else rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let tutorials = loadTutorials();
  if (opts.list) {
    for (const t of tutorials) console.log(`${t.name.padEnd(28)} needs ${t.needs.join(', ') || 'nothing'}; ${t.steps.length} steps`);
    return 0;
  }
  if (opts.names.length) {
    const unknown = opts.names.filter((n) => !tutorials.some((t) => t.name === n));
    if (unknown.length) usage(`no tutorial named ${unknown.join(', ')} (--list names them)`);
    tutorials = tutorials.filter((t) => opts.names.includes(t.name));
  }
  if (tutorials.some((t) => t.needs.includes('browser')) && !(opts.site && existsSync(join(opts.site, 'embed.js')))) {
    usage('a tutorial opens a page of the site: build it (npm run build) and pass --site dist');
  }
  const overlay = mkdtempSync(join(tmpdir(), 'frontier-fly-site-'));
  const roots = [overlay, ...(opts.site ? [opts.site] : []), join(ROOT, 'public')];
  try {
    if (tutorials.some((t) => t.needs.includes('python'))) buildPipIndex(overlay);
    const server = await serveSite(roots);
    const base = `http://127.0.0.1:${server.address().port}/`;
    console.log(`the project site (${SITE_URL}) is served from this checkout at ${base}`);
    const failed = [];
    for (const t of tutorials) {
      if (!(await runTutorial(t, { site: { base, roots }, keep: opts.keep, verbose: opts.verbose }))) failed.push(t.name);
    }
    server.close();
    console.log(failed.length ? `\n${failed.length} of ${tutorials.length} tutorials failed: ${failed.join(', ')}` : `\nall ${tutorials.length} tutorials passed`);
    return failed.length ? 1 : 0;
  } finally {
    rmSync(overlay, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
