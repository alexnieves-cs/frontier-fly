// Licence gate for every npm package in package-lock.json (`npm run check:licenses`; CI job
// supply-chain / licenses). The policy is .github/license-policy.json:
//
//   allow    licences any package may carry: permissive ones only
//   devOnly  licences allowed only for packages that never ship (build and test tools); the lockfile
//            marks those dev: true, so a weak-copyleft tool that moves into the runtime tree fails here
//
// A package passes when its declared SPDX expression is satisfied by the licences it may use: every
// term of an AND, at least one term of an OR (`X WITH exception` counts as X). A package with no
// licence, UNLICENSED, or "SEE LICENSE IN ..." fails. The Python side is scripts/security/py-licenses.py.
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Does the SPDX expression hold when only the licences in `allowed` are acceptable? Unparseable means no. */
export function licenseAllowed(expression, allowed) {
  if (typeof expression !== 'string' || !expression.trim()) return false;
  const tokens = expression.match(/\(|\)|[^\s()]+/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  // or := and ('OR' and)* ; and := atom ('AND' atom)* ; atom := '(' or ')' | id ['WITH' id]
  const atom = () => {
    const t = tokens[i++];
    if (t === '(') {
      const v = or();
      if (tokens[i++] !== ')') throw new Error('unbalanced');
      return v;
    }
    if (!t || t === ')' || /^(AND|OR|WITH)$/i.test(t)) throw new Error(`unexpected ${t}`);
    if (peek()?.toUpperCase() === 'WITH') i += 2;
    return allowed.has(t.replace(/\+$/, ''));
  };
  const and = () => {
    let v = atom();
    while (peek()?.toUpperCase() === 'AND') {
      i++;
      v = atom() && v;
    }
    return v;
  };
  const or = () => {
    let v = and();
    while (peek()?.toUpperCase() === 'OR') {
      i++;
      v = and() || v;
    }
    return v;
  };
  try {
    const v = or();
    return i === tokens.length && v;
  } catch {
    return false;
  }
}

/** The lockfile's packages that break the policy, and a count of licences seen. */
export function checkLockfile(lock, policy) {
  const allow = new Set(policy.allow);
  const allowDev = new Set([...policy.allow, ...Object.keys(policy.devOnly ?? {})]);
  const failures = [];
  const counts = new Map();
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!path || entry.link) continue; // the root project, and workspace links
    const name = path.replace(/^.*node_modules\//, '');
    const license = typeof entry.license === 'string' ? entry.license : null;
    counts.set(license ?? '(none)', (counts.get(license ?? '(none)') ?? 0) + 1);
    if (!licenseAllowed(license, entry.dev ? allowDev : allow)) {
      failures.push({ name, version: entry.version, license: license ?? '(none)', dev: Boolean(entry.dev) });
    }
  }
  return { failures, counts };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const policy = JSON.parse(readFileSync('.github/license-policy.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const { failures, counts } = checkLockfile(lock, policy);
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const rows = [...counts].sort((a, b) => b[1] - a[1]).map(([l, n]) => `| ${l} | ${n} |`);
  const report = [`### npm licences: ${total} packages, ${failures.length} outside the policy`, '', '| Licence | Packages |', '|---|---|', ...rows, ''];
  if (failures.length) {
    report.push('Outside .github/license-policy.json:', '', ...failures.map((f) => `- ${f.name}@${f.version}: ${f.license}${f.dev ? ' (dev)' : ' (runtime)'}`), '');
  }
  console.log(report.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report.join('\n')}\n`);
  if (failures.length) process.exit(1);
}
