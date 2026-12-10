#!/usr/bin/env node
// Decides whether a push to main stages the draft release for the version in package.json
// (stagePlan in lib.mjs has the rule). Prints "true" or "false" on stdout and the reason on stderr.
//
//   node scripts/release/plan.mjs --before <dir> [--published] [--notes <file>]
//
// <dir> holds package.json and CHANGELOG.md as they were before the push; a missing file means that
// commit could not be read. --published says the version already has a published release. With
// --notes, the release notes are written to that file when the answer is "true".
// .github/workflows/release-pr.yml runs it.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { releaseNotes, stagePlan } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? undefined : args[i + 1];
};

/** The version and release notes a checkout carries, or null when either file is missing or unreadable. */
function stateOf(dir) {
  const pkg = join(dir, 'package.json');
  const log = join(dir, 'CHANGELOG.md');
  if (!existsSync(pkg) || !existsSync(log)) return null;
  try {
    const version = JSON.parse(readFileSync(pkg, 'utf8')).version;
    let notes = null;
    try {
      notes = releaseNotes(readFileSync(log, 'utf8'), version);
    } catch {
      // No section for that version: the notes stay null.
    }
    return { version, notes };
  } catch {
    return null;
  }
}

const now = stateOf('.');
if (!now) {
  console.error('release:plan: package.json or CHANGELOG.md is missing or unreadable');
  process.exit(1);
}
const beforeDir = opt('before');
const plan = stagePlan({ ...now, published: args.includes('--published'), before: beforeDir ? stateOf(beforeDir) : null });
console.error(plan.warn ? `::warning::${plan.reason}` : plan.reason);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${plan.reason}\n`);
const notesOut = opt('notes');
if (plan.stage && notesOut) writeFileSync(notesOut, now.notes);
console.log(String(plan.stage));
