// Dependency freshness (weekly health check `dependencies`, after `npm audit`).
//
//   node scripts/health/freshness.mjs
//
// Fails when a direct dependency is a whole major version behind its latest release, unless
// .github/dependabot.yml holds it back on purpose (an `ignore` entry for major updates; for a 0.x
// package, a minor bump is the major one). Dependabot opens the patch and minor bumps every week, so
// a major version left behind is the one kind of staleness nothing else reports.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The breaking part of a version: the major, or for 0.x the minor (0.170.0 -> "0.170"). */
export function breakingPart(version) {
  const [major, minor] = String(version).replace(/^[^\d]*/, '').split('.');
  return major === '0' ? `0.${minor}` : major;
}

/** Packages .github/dependabot.yml keeps from major updates on purpose, with the update kinds held back. */
export function heldBack(dependabotYaml) {
  const held = new Map();
  let name = null;
  for (const line of dependabotYaml.split('\n')) {
    const dep = line.match(/^\s*-\s*dependency-name:\s*['"]?([^'"\s]+)['"]?/);
    if (dep) {
      name = dep[1];
      continue;
    }
    const types = line.match(/^\s*update-types:\s*\[(.*)\]/);
    if (types && name) held.set(name, types[1].split(',').map((t) => t.trim().replace(/['"]/g, '')));
    else if (/^\s*-\s/.test(line) || /^\S/.test(line)) name = null;
  }
  return held;
}

/** Direct dependencies a breaking version behind and not held back. `outdated` is `npm outdated --json`. */
export function staleMajors(outdated, held) {
  const stale = [];
  for (const [name, info] of Object.entries(outdated)) {
    if (!info.current || !info.latest) continue;
    if (breakingPart(info.current) === breakingPart(info.latest)) continue;
    const kinds = held.get(name) ?? [];
    // A 0.x package's minor bump is breaking, so holding back minors (or majors) covers it.
    const onPurpose = kinds.includes('version-update:semver-major') || (info.current.startsWith('0.') && kinds.includes('version-update:semver-minor'));
    if (!onPurpose) stale.push({ name, current: info.current, latest: info.latest });
  }
  return stale;
}

function main() {
  let raw;
  try {
    raw = execFileSync('npm', ['outdated', '--json'], { encoding: 'utf8' });
  } catch (error) {
    // npm outdated exits 1 whenever anything is outdated; the JSON is still on stdout.
    raw = error.stdout;
  }
  const outdated = JSON.parse(raw || '{}');
  const held = heldBack(readFileSync('.github/dependabot.yml', 'utf8'));
  const stale = staleMajors(outdated, held);
  const rows = Object.entries(outdated).map(([n, i]) => `| ${n} | ${i.current} | ${i.latest} | ${stale.some((s) => s.name === n) ? 'major behind' : held.has(n) ? 'held back on purpose' : 'Dependabot will bump it'} |`);
  const summary = ['### Dependency freshness', '', '| Package | Installed | Latest | |', '|---|---|---|---|', ...rows];
  console.log(summary.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
  if (stale.length) {
    console.log(`\n${stale.length} dependencies are a major version behind: ${stale.map((s) => `${s.name} ${s.current} -> ${s.latest}`).join(', ')}.`);
    console.log('Upgrade them, or hold them back in .github/dependabot.yml with a comment saying why.');
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
