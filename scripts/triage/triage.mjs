// Issue and pull request triage (workflow triage.yml), driven by .github/triage.json:
//
//   - a new issue from a person gets `needs-triage`; it comes off once a maintainer labels, assigns or closes it;
//   - every half hour, each open pull request updated in the last few hours gets an area label for each part of
//     the repository it touches, and a first-time contributor's pull request gets `first contribution` and a
//     welcome comment (once: the label marks it as welcomed);
//   - a push that changes .github/triage.json (or Run workflow) creates and updates the labels it lists.
//
// Pull requests are swept on a schedule, not on a pull request event: GitHub blocks `pull_request_target` in
// public repositories by default (since 2026-12-02), and a `pull_request` run from a fork gets a read-only
// token. The scheduled run is main's code with main's token, and it only reads a pull request's file list
// through the API; it never checks out or runs a pull request's code.
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

export function loadConfig() {
  return JSON.parse(readFileSync(join(ROOT, '.github/triage.json'), 'utf8'));
}

/** A path pattern as a RegExp: `dir/` is a folder prefix, `*` stays within a folder, `**\/` crosses folders. */
export function patternRegex(pattern) {
  const folder = pattern.endsWith('/');
  const body = pattern
    .split('**/')
    .map((part) => part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'))
    .join('(?:.*/)?');
  return new RegExp(`^${body}${folder ? '' : '$'}`);
}

/** The area labels for a set of changed files, in the order the config lists them. */
export function areasFor(files, config) {
  const labels = [];
  for (const area of config.areas) {
    const res = area.paths.map(patternRegex);
    if (files.some((f) => res.some((re) => re.test(f)))) labels.push(area.label);
  }
  return labels;
}

/** Labels an issue opener's template sets on its own: these do not count as a maintainer's triage. */
const TEMPLATE_LABELS = new Set(['bug', 'enhancement', 'benchmark']);
/** author_association values of people who can label and assign. */
const MAINTAINERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
/** author_association values GitHub gives to someone whose first contribution this is. */
const FIRST_TIMERS = new Set(['FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR']);

const isBot = (user) => user?.type === 'Bot' || /\[bot\]$/.test(user?.login ?? '');

/**
 * What to do for an `issues` event. Returns `{ add, remove }` label lists (either may be empty).
 * A label event's sender must be a maintainer; GitHub sends the sender's association only for the
 * issue's author, so the workflow passes the sender's permission in as `senderCanTriage`.
 */
export function issueActions(event, config, senderCanTriage = false) {
  const { action, issue } = event;
  const triage = config.triageLabel;
  const has = (name) => (issue.labels ?? []).some((l) => (l.name ?? l) === name);
  if (action === 'opened' || action === 'reopened') {
    if (isBot(issue.user) || has(triage)) return { add: [], remove: [] };
    // An issue a maintainer opens is triaged already.
    if (MAINTAINERS.has(issue.author_association)) return { add: [], remove: [] };
    return { add: [triage], remove: [] };
  }
  if (!has(triage)) return { add: [], remove: [] };
  if (action === 'closed') return { add: [], remove: [triage] };
  if (!senderCanTriage || isBot(event.sender)) return { add: [], remove: [] };
  if (action === 'assigned') return { add: [], remove: [triage] };
  if (action === 'labeled') {
    const name = event.label?.name;
    if (name && name !== triage && !TEMPLATE_LABELS.has(name)) return { add: [], remove: [triage] };
  }
  return { add: [], remove: [] };
}

/** Hours back the scheduled sweep looks for updated pull requests (runs are every 30 minutes; the margin covers delays). */
export const SWEEP_HOURS = 6;

/** What to do for one open pull request, given its changed files. `action` 'opened' allows the first-timer welcome. */
export function pullActions(event, files, config) {
  const { action, pull_request: pr } = event;
  const current = new Set((pr.labels ?? []).map((l) => l.name ?? l));
  const add = areasFor(files, config).filter((l) => !current.has(l));
  let comment = null;
  // The label marks a pull request as welcomed, so a sweep that sees it again does not comment twice.
  if (action === 'opened' && !isBot(pr.user) && FIRST_TIMERS.has(pr.author_association) && !current.has(config.firstContributionLabel)) {
    add.push(config.firstContributionLabel);
    comment = welcome(pr.user.login);
  }
  return { add, comment };
}

export function welcome(login) {
  return [
    `Thanks for your first pull request here, @${login}.`,
    '',
    'A few things that help it land:',
    '',
    '- The checks in [your first contribution](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/FIRST_CONTRIBUTION.md#4-run-the-checks) are the ones CI runs. GitHub can hold CI on a first pull request until a maintainer approves the run, so running them locally is the quickest route.',
    '- A change to what the drone does comes with a scored number ([the benchmark rule](https://github.com/alexnieves-cs/frontier-fly/blob/main/CONTRIBUTING.md#the-benchmark-rule)).',
    '- Say what a user would see before and after.',
    '',
    'This project has one maintainer, who aims to reply within two weeks ([support](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/SUPPORT.md#getting-help)).',
  ].join('\n');
}

/** The label calls that make the repository's labels match the config. Names compare case-insensitively. */
export function labelSync(existing, wanted) {
  const byName = new Map(existing.map((l) => [l.name.toLowerCase(), l]));
  const create = [];
  const update = [];
  for (const w of wanted) {
    const have = byName.get(w.name.toLowerCase());
    if (!have) create.push(w);
    else if (have.name !== w.name || have.color.toLowerCase() !== w.color.toLowerCase() || (have.description ?? '') !== w.description) {
      update.push({ ...w, current: have.name });
    }
  }
  return { create, update };
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'frontier-fly-triage',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

/** Every page of a list endpoint (100 per page; stops at an empty or short page). */
async function all(path) {
  const out = [];
  for (let page = 1; page <= 50; page++) {
    const items = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

async function addLabels(repo, number, labels) {
  if (labels.length) await api(`/repos/${repo}/issues/${number}/labels`, { method: 'POST', body: { labels } });
}

async function removeLabel(repo, number, label) {
  await api(`/repos/${repo}/issues/${number}/labels/${encodeURIComponent(label)}`, { method: 'DELETE' }).catch((e) => {
    if (!String(e.message).includes(' 404 ')) throw e;
  });
}

async function syncLabels(repo, config) {
  const { create, update } = labelSync(await all(`/repos/${repo}/labels`), config.labels);
  for (const l of create) await api(`/repos/${repo}/labels`, { method: 'POST', body: { name: l.name, color: l.color, description: l.description } });
  for (const l of update) {
    await api(`/repos/${repo}/labels/${encodeURIComponent(l.current)}`, {
      method: 'PATCH',
      body: { new_name: l.name, color: l.color, description: l.description },
    });
  }
  return [...create.map((l) => `created ${l.name}`), ...update.map((l) => `updated ${l.name}`)];
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const name = process.env.GITHUB_EVENT_NAME;
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const config = loadConfig();
  const log = [];
  if (name === 'issues') {
    let canTriage = false;
    if (['labeled', 'assigned'].includes(event.action) && !isBot(event.sender)) {
      const perm = await api(`/repos/${repo}/collaborators/${encodeURIComponent(event.sender.login)}/permission`).catch(() => null);
      canTriage = ['admin', 'maintain', 'write', 'triage'].includes(perm?.role_name ?? perm?.permission);
    }
    const { add, remove } = issueActions(event, config, canTriage);
    await addLabels(repo, event.issue.number, add);
    for (const l of remove) await removeLabel(repo, event.issue.number, l);
    log.push(`issue #${event.issue.number} ${event.action}: +[${add.join(', ')}] -[${remove.join(', ')}]`);
  } else if (name === 'schedule' || name === 'workflow_dispatch') {
    if (name === 'workflow_dispatch') {
      const changes = await syncLabels(repo, config);
      log.push(changes.length ? changes.join('\n') : 'labels already match .github/triage.json');
    }
    const since = Date.now() - SWEEP_HOURS * 3600_000;
    const pulls = (await all(`/repos/${repo}/pulls?state=open&sort=updated&direction=desc`)).filter((p) => Date.parse(p.updated_at) >= since);
    for (const pr of pulls) {
      const files = (await all(`/repos/${repo}/pulls/${pr.number}/files`)).map((f) => f.filename);
      const { add, comment } = pullActions({ action: 'opened', pull_request: pr }, files, config);
      await addLabels(repo, pr.number, add);
      if (comment) await api(`/repos/${repo}/issues/${pr.number}/comments`, { method: 'POST', body: { body: comment } });
      log.push(`pull request #${pr.number}: ${files.length} files, +[${add.join(', ')}]${comment ? ', welcomed' : ''}`);
    }
    if (!pulls.length) log.push(`no open pull request updated in the last ${SWEEP_HOURS} hours`);
  } else {
    const changes = await syncLabels(repo, config);
    log.push(changes.length ? changes.join('\n') : 'labels already match .github/triage.json');
  }
  console.log(log.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Triage\n\n${log.join('\n\n')}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
