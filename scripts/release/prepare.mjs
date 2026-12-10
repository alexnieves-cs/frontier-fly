#!/usr/bin/env node
// Stages a release in the working tree: bumps the one version number everywhere it is written
// (package.json, package-lock.json, the Python package, CITATION.cff) and cuts the changelog's
// Unreleased section into a dated section for the new version. Commits nothing.
//
//   npm run release:prepare -- minor                    1.4.0 -> 1.5.0
//   npm run release:prepare -- 2.0.0 --summary "..."    an explicit version and summary paragraph
//   npm run release:prepare -- patch --date 2026-12-11  a fixed date (default: today, UTC)
//
// Prints the new version on stdout. .github/workflows/release-pr.yml runs it and opens the pull request.
import { readFileSync, writeFileSync } from 'node:fs';
import { breakingGuard, cutChangelog, nextVersion, VERSION_FILES } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const date = opt('date') ?? new Date().toISOString().slice(0, 10);
const summary = opt('summary');
const bump = args[0];
if (!bump || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
  console.error('usage: prepare.mjs <major|minor|patch|X.Y.Z> [--date YYYY-MM-DD] [--summary "text"]');
  process.exit(2);
}

try {
  const current = JSON.parse(readFileSync('package.json', 'utf8')).version;
  const version = nextVersion(current, bump);
  const refused = breakingGuard(readFileSync('CHANGELOG.md', 'utf8'), current, version);
  if (refused) throw new Error(refused);
  // Everything is computed before anything is written, so a failure leaves the tree untouched.
  const writes = VERSION_FILES.map((f) => [f.path, f.set(readFileSync(f.path, 'utf8'), version, date)]);
  writes.push(['CHANGELOG.md', cutChangelog(readFileSync('CHANGELOG.md', 'utf8'), version, date, current, summary)]);
  for (const [path, text] of writes) writeFileSync(path, text);
  console.log(version);
} catch (e) {
  console.error(`release:prepare: ${e.message}`);
  process.exit(1);
}
