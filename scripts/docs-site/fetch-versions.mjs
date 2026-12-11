#!/usr/bin/env node
// Checks out the docs of recent releases into .docs-versions/<tag>/, so the docs site build
// (scripts/docs-site/build.ts) adds a version for each one. The Pages workflow runs it before `npm run build`;
// without it the site has only the main version.
//
//   node scripts/docs-site/fetch-versions.mjs              the newest release of each of the last 5 minor versions
//   node scripts/docs-site/fetch-versions.mjs --max 3
//   node scripts/docs-site/fetch-versions.mjs --remote https://github.com/alexnieves-cs/frontier-fly.git
//
// Each tag is a shallow, blob-less, sparse clone of the folders the docs read (docs, api, python, src,
// drones, plus the root files), so a release costs its docs and source text, not its media history.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const max = Number(arg('--max', '5'));
const DIR = '.docs-versions';
const FOLDERS = ['docs', 'api', 'python', 'src', 'drones'];

const git = (argv, opts = {}) => execFileSync('git', argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts });

function remoteUrl() {
  const given = arg('--remote');
  if (given) return given;
  if (process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY) return `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}.git`;
  return git(['remote', 'get-url', 'origin']).trim();
}

/** The newest patch of each minor version, newest minors first. Pre-releases are left out. */
export function pickTags(tags, limit) {
  const parsed = tags
    .map((t) => t.match(/^v(\d+)\.(\d+)\.(\d+)$/))
    .filter(Boolean)
    .map((m) => ({ tag: m[0], v: [Number(m[1]), Number(m[2]), Number(m[3])] }))
    .sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || b.v[2] - a.v[2]);
  const seen = new Set();
  const out = [];
  for (const p of parsed) {
    const minor = `${p.v[0]}.${p.v[1]}`;
    if (seen.has(minor)) continue;
    seen.add(minor);
    out.push(p.tag);
  }
  return out.slice(0, limit);
}

function main() {
  const url = remoteUrl();
  const tags = git(['ls-remote', '--tags', '--refs', url])
    .split('\n')
    .map((l) => l.split('refs/tags/')[1])
    .filter(Boolean);
  const wanted = pickTags(tags, max);
  mkdirSync(DIR, { recursive: true });
  // Drop copies of tags that are no longer wanted, so the version list follows the releases.
  for (const old of readdirSync(DIR)) if (!wanted.includes(old)) rmSync(join(DIR, old), { recursive: true, force: true });
  for (const tag of wanted) {
    const dest = join(DIR, tag);
    if (existsSync(join(dest, 'docs'))) {
      process.stdout.write(`${tag}: already checked out\n`);
      continue;
    }
    rmSync(dest, { recursive: true, force: true });
    git(['-c', 'advice.detachedHead=false', 'clone', '--quiet', '--depth', '1', '--branch', tag, '--filter=blob:none', '--sparse', url, dest]);
    git(['-C', dest, 'sparse-checkout', 'set', ...FOLDERS]);
    rmSync(join(dest, '.git'), { recursive: true, force: true });
    process.stdout.write(`${tag}: checked out into ${dest}\n`);
  }
  if (!wanted.length) process.stdout.write('no release tags: the docs site will have only the main version\n');
}

if (import.meta.url === `file://${process.argv[1]}`) main();
