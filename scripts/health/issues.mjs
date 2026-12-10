// Turn the weekly health checks' results into GitHub issues (.github/workflows/health.yml, last job).
//
//   RESULTS='{"live-site":"success","links":"failure"}' GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo \
//     RUN_URL=https://github.com/.../actions/runs/1 node scripts/health/issues.mjs
//
// One issue per check, labelled `health-check`, titled "Health check failing: <check>":
//   failure   open the issue, or comment on it when it is already open (one comment per failing run)
//   success   close the open issue with a comment that the check recovered
//   skipped / cancelled / anything else   leave it alone: the check said nothing about health
// So an issue stays open exactly as long as its check keeps failing, and the issue's comments are
// the list of failing runs. docs/HEALTH.md says what each check covers.
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const LABEL = 'health-check';

/** What each check covers, for the issue body. Keep in step with health.yml and docs/HEALTH.md. */
export const CHECKS = {
  'live-site': 'Every page of the live site (GitHub Pages) loads, becomes ready, is cross-origin isolated and throws no page error.',
  'newest-browsers': 'The browser smoke file (tests/e2e/browsers.spec.ts) passes on the newest Playwright release and its newest Chromium, Firefox and WebKit.',
  links: 'Every link in the repository\'s Markdown files resolves: files and folders exist, web links answer.',
  scoreboard: 'Every FrontierBench entry re-scores to its committed result, and a sample of scoreboard flights re-flies bit for bit (npm run determinism).',
  dependencies: 'No npm package has a known vulnerability of high severity or worse, and no dependency has fallen a major version behind (except the ones pinned on purpose in .github/dependabot.yml).',
  'published-image': 'The published container image (ghcr.io, tag latest) pulls and its doctor command flies the reference flight bit for bit.',
  px4: 'PX4 SITL flies every exported mission plan on its own simulator and on frontier-fly\'s physics, and flies the browser page (px4.yml).',
};

export function issueTitle(check) {
  return `Health check failing: ${check}`;
}

/**
 * Decide what to do for each check. `results` maps a check to its job result; `open` maps an issue
 * title to the open issue's number. Returns a list of actions, in check order.
 */
export function plan(results, open) {
  const actions = [];
  for (const [check, result] of Object.entries(results)) {
    const title = issueTitle(check);
    const number = open[title];
    if (result === 'failure') {
      actions.push(number ? { kind: 'comment', check, number } : { kind: 'open', check, title });
    } else if (result === 'success' && number) {
      actions.push({ kind: 'close', check, number });
    }
  }
  return actions;
}

export function openBody(check, runUrl) {
  return [
    `The scheduled health check **${check}** failed.`,
    '',
    CHECKS[check] ? `What it checks: ${CHECKS[check]}` : '',
    '',
    `Failing run: ${runUrl}`,
    '',
    'This issue closes itself when the check passes again. Each further failing run adds a comment here.',
    'Run it by hand from Actions, health, Run workflow. What each check covers: docs/HEALTH.md.',
  ]
    .filter((line, i, all) => line !== '' || all[i - 1] !== '')
    .join('\n');
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'frontier-fly-health',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const runUrl = process.env.RUN_URL ?? '(run link unavailable)';
  const results = JSON.parse(process.env.RESULTS ?? '{}');
  // Make sure the label exists (422 means it already does).
  await api(`/repos/${repo}/labels`, {
    method: 'POST',
    body: { name: LABEL, color: 'd93f0b', description: 'Opened and closed by the scheduled health checks' },
  }).catch((e) => {
    if (!String(e.message).includes(' 422 ')) throw e;
  });
  const issues = await api(`/repos/${repo}/issues?state=open&labels=${LABEL}&per_page=100`);
  const open = Object.fromEntries(issues.filter((i) => !i.pull_request).map((i) => [i.title, i.number]));
  const lines = ['### Health checks', '', '| Check | Result | Issue |', '|---|---|---|'];
  const byCheck = {};
  for (const action of plan(results, open)) {
    if (action.kind === 'open') {
      const issue = await api(`/repos/${repo}/issues`, {
        method: 'POST',
        body: { title: action.title, body: openBody(action.check, runUrl), labels: [LABEL] },
      });
      byCheck[action.check] = `opened #${issue.number}`;
    } else if (action.kind === 'comment') {
      await api(`/repos/${repo}/issues/${action.number}/comments`, { method: 'POST', body: { body: `Still failing: ${runUrl}` } });
      byCheck[action.check] = `still open, #${action.number}`;
    } else {
      await api(`/repos/${repo}/issues/${action.number}/comments`, { method: 'POST', body: { body: `Passing again: ${runUrl}` } });
      await api(`/repos/${repo}/issues/${action.number}`, { method: 'PATCH', body: { state: 'closed', state_reason: 'completed' } });
      byCheck[action.check] = `closed #${action.number}`;
    }
  }
  for (const [check, result] of Object.entries(results)) {
    const line = `| ${check} | ${result} | ${byCheck[check] ?? ''} |`;
    lines.push(line);
    console.log(`${check}: ${result}${byCheck[check] ? `, ${byCheck[check]}` : ''}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
