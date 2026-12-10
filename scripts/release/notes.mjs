#!/usr/bin/env node
// Prints the release notes for a version from its CHANGELOG.md section (default: package.json's).
//
//   npm run release:notes                   the current version
//   npm run release:notes -- 1.5.0 --dry-run
import { readFileSync } from 'node:fs';
import { releaseNotes } from './lib.mjs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const version = args.find((a) => !a.startsWith('--')) ?? JSON.parse(readFileSync('package.json', 'utf8')).version;
try {
  process.stdout.write(releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), version, { dryRun }));
} catch (e) {
  console.error(`release:notes: ${e.message}`);
  process.exit(1);
}
