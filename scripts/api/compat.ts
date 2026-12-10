// Fails when the stable API changed in a breaking way that CHANGELOG.md does not announce (docs/API.md).
// Compares the working tree's api/frontier-fly.api.md with the one on a base git ref.
//
//   npm run api:compat                      base origin/main
//   npm run api:compat -- --base <ref>      any ref git can read (CI passes the pull request's base)
//
// Exit 0: no breaking change, or every one is announced. Exit 1: an unannounced breaking change.
// The summary also goes to $GITHUB_STEP_SUMMARY when CI sets it.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareReports, REPORT_PATH, unannounced, type Change } from './lib';

const ROOT = join(import.meta.dirname, '..', '..');

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

function list(title: string, changes: readonly Change[]): string {
  if (!changes.length) return '';
  const rows = changes.map((c) => `- \`${c.name}\` (${c.section}): ${c.kind === 'required-addition' ? 'new required member ' : c.kind === 'removed' ? 'removed or changed ' : `${c.kind} `}\`${c.line.trim()}\``);
  return `\n### ${title}\n\n${rows.join('\n')}\n`;
}

function main(): number {
  const ref = arg('base', 'origin/main');
  let base: string;
  try {
    base = execFileSync('git', ['show', `${ref}:${REPORT_PATH}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    process.stdout.write(`api:compat: ${ref} has no ${REPORT_PATH}, so there is nothing to compare with yet.\n`);
    return 0;
  }
  const next = readFileSync(join(ROOT, REPORT_PATH), 'utf8');
  const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
  const cmp = compareReports(base, next);
  const missing = unannounced(cmp, changelog);
  const announced = cmp.breaking.filter((c) => !missing.includes(c));
  const summary =
    `## Public API compared with ${ref}\n` +
    (cmp.breaking.length || cmp.additions.length || cmp.deprecations.length || cmp.experimental.length ? '' : '\nNo change to the public API.\n') +
    list('Breaking, not announced in CHANGELOG.md', missing) +
    list('Breaking, announced', announced) +
    list('Deprecated', cmp.deprecations) +
    list('Added', cmp.additions) +
    list('Experimental (no promise; listed for the record)', cmp.experimental);
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  if (missing.length) {
    const names = [...new Set(missing.map((c) => c.name))];
    process.stderr.write(
      `\napi:compat: ${names.length} stable name${names.length === 1 ? '' : 's'} changed in a breaking way without an announcement: ${names.join(', ')}.\n` +
        `  next: keep the old form working (add instead of change, deprecate instead of remove), or name each one in backticks in CHANGELOG.md under "## Unreleased", in a "### Breaking" subsection (it then ships only in a major release) or, if the change is compatible after all (an added optional parameter, a widened type), in "### API changes". See docs/API.md.\n`,
    );
    return 1;
  }
  return 0;
}

process.exitCode = main();
