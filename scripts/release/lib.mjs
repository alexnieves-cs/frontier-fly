// The pieces of a release that are text edits, kept pure so they can be unit-tested
// (tests/unit/release.test.ts). scripts/release/prepare.mjs and scripts/release/notes.mjs apply them
// to the repository; .github/workflows/release-pr.yml runs those. See docs/RELEASING.md.

const REPO = 'https://github.com/alexnieves-cs/frontier-fly';

/** Every file that carries the repository's one version number, with how to rewrite it. */
export const VERSION_FILES = [
  {
    path: 'package.json',
    // The first "version" is the package's own; dependencies come later in the file.
    set: (text, v) => replaceOnce(text, /^( {2}"version": ")[^"]+(",)$/m, `$1${v}$2`, 'package.json'),
  },
  {
    path: 'package-lock.json',
    // The lock file names the root package twice: at the top and under packages[""].
    set: (text, v) => {
      const lock = JSON.parse(text);
      lock.version = v;
      lock.packages[''].version = v;
      return JSON.stringify(lock, null, 2) + '\n';
    },
  },
  {
    path: 'python/pyproject.toml',
    set: (text, v) => replaceOnce(text, /^(version = ")[^"]+(")$/m, `$1${v}$2`, 'python/pyproject.toml'),
  },
  {
    path: 'python/frontierfly/__init__.py',
    set: (text, v) => replaceOnce(text, /^(__version__ = ")[^"]+(")$/m, `$1${v}$2`, 'python/frontierfly/__init__.py'),
  },
  {
    path: 'CITATION.cff',
    set: (text, v, date) =>
      replaceOnce(
        replaceOnce(text, /^(version: )"?[^"\n]+"?$/m, `$1${v}`, 'CITATION.cff version'),
        /^(date-released: )"?[^"\n]+"?$/m,
        `$1"${date}"`,
        'CITATION.cff date-released',
      ),
  },
];

function replaceOnce(text, re, to, what) {
  if (!re.test(text)) throw new Error(`no version line found in ${what}`);
  return text.replace(re, to);
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** The next version: `major`, `minor` or `patch` from `current`, or an explicit X.Y.Z that must be higher. */
export function nextVersion(current, bump) {
  const m = SEMVER.exec(current);
  if (!m) throw new Error(`current version ${current} is not X.Y.Z`);
  const [maj, min, pat] = m.slice(1).map(Number);
  let next;
  if (bump === 'major') next = `${maj + 1}.0.0`;
  else if (bump === 'minor') next = `${maj}.${min + 1}.0`;
  else if (bump === 'patch') next = `${maj}.${min}.${pat + 1}`;
  else if (SEMVER.test(bump)) next = bump;
  else throw new Error(`version must be major, minor, patch or X.Y.Z, not "${bump}"`);
  if (compareVersions(next, current) <= 0) throw new Error(`${next} is not higher than the current ${current}`);
  return next;
}

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/** The text of one `## ` section of the changelog, without its heading, or null if absent. */
function section(changelog, heading) {
  const lines = changelog.split('\n');
  const start = lines.findIndex((l) => l === `## ${heading}` || l.startsWith(`## ${heading} (`));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end < 0) end = lines.length;
  return { start, end, heading: lines[start], body: lines.slice(start + 1, end).join('\n').trim() };
}

/** The `### ` headings of a section body, with a trailing "(date)" taken off. */
export function topics(body) {
  return body
    .split('\n')
    .filter((l) => l.startsWith('### '))
    .map((l) => l.slice(4).replace(/\s*\(\d{4}-\d{2}-\d{2}\)\s*$/, '').trim());
}

/**
 * A one-paragraph summary for a release whose Unreleased section has none: the topics it covers,
 * newest first, as the changelog lists them. The release pull request is where a person rewrites it.
 */
export function autoSummary(body, previous) {
  const t = topics(body);
  if (t.length === 0) return `Changes since ${previous}.`;
  const lower = t.map((s) => s.charAt(0).toLowerCase() + s.slice(1));
  const list = lower.length <= 2 ? lower.join(' and ') : `${lower.slice(0, -1).join('; ')}; and ${lower.at(-1)}`;
  return `What changed since ${previous}, newest first: ${list}.`;
}

/**
 * Turns the changelog's `## Unreleased` section into `## <version> (<date>)` and opens an empty
 * Unreleased section above it. The release gets a summary paragraph under its heading: `summary` if
 * given, else the one the Unreleased section already opens with, else one made from its topics.
 */
export function cutChangelog(changelog, version, date, previous, summary) {
  const sec = section(changelog, 'Unreleased');
  if (!sec) throw new Error('CHANGELOG.md has no "## Unreleased" section');
  if (!/^(### |- )/m.test(sec.body)) throw new Error('the Unreleased section of CHANGELOG.md is empty: nothing to release');
  if (section(changelog, version)) throw new Error(`CHANGELOG.md already has a ${version} section`);
  const firstTopic = sec.body.search(/^### /m);
  const intro = firstTopic > 0 ? sec.body.slice(0, firstTopic).trim() : '';
  const rest = firstTopic >= 0 ? sec.body.slice(firstTopic).trim() : sec.body;
  const lead = (summary && summary.trim()) || intro || autoSummary(rest, previous);
  const lines = changelog.split('\n');
  const cut = ['## Unreleased', '', `## ${version} (${date})`, '', wrap(lead), '', rest, ''];
  return [...lines.slice(0, sec.start), ...cut, ...lines.slice(sec.end)].join('\n');
}

/**
 * While the Unreleased section lists breaking changes (a `### Breaking` subsection, docs/API.md), only a
 * major release may ship them. Returns why `next` is refused, or null when it may go ahead.
 */
export function breakingGuard(changelog, current, next) {
  const sec = section(changelog, 'Unreleased');
  if (!sec || !/^### Breaking\b/m.test(sec.body)) return null;
  const major = (v) => Number(v.split('.')[0]);
  if (major(next) > major(current)) return null;
  return `the Unreleased section of CHANGELOG.md has a "### Breaking" subsection, so ${next} must be a major release (major, or ${major(current) + 1}.0.0); see docs/API.md`;
}

/** Wraps a paragraph at about 112 columns, as the changelog's hand-written paragraphs are. */
export function wrap(text, width = 112) {
  if (text.includes('\n')) return text;
  const out = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      out.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out.join('\n');
}

/** GitHub's anchor for a changelog heading such as "1.5.0 (2026-12-11)". */
export function anchor(heading) {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, '')
    .replace(/ /g, '-');
}

/** Joins the lines of each paragraph or list item: GitHub release pages keep hard line breaks. */
export function unwrap(md) {
  const out = [];
  for (const line of md.split('\n')) {
    const prev = out.length ? out[out.length - 1] : '';
    const continues = line.trim() !== '' && !/^(#|- |\* |\d+\. |\||```|>)/.test(line.trim()) && prev.trim() !== '' && !/^(#|\||```)/.test(prev.trim());
    if (continues) out[out.length - 1] = `${prev} ${line.trim()}`;
    else out.push(line);
  }
  return out.join('\n');
}

/** Points the changelog's repository-relative links at the tag, since release notes are read on GitHub's release page. */
export function absoluteLinks(md, tag) {
  return md.replace(/\]\((?!https?:|#|mailto:)([^)\s]+)\)/g, (_, path) => `](${REPO}/blob/${tag}/${path.replace(/^\.\//, '')})`);
}

/**
 * Release notes for `version`, built from its changelog section: the summary, each topic's bullets,
 * what is attached and how to check it, and a link to the full changelog at the tag.
 */
export function releaseNotes(changelog, version, { dryRun = false } = {}) {
  const sec = section(changelog, version);
  if (!sec) throw new Error(`CHANGELOG.md has no ${version} section`);
  const heading = sec.heading.slice(3);
  const tag = `v${version}`;
  const parts = [];
  if (dryRun) {
    parts.push(
      `> **Dry run.** This draft was staged from an unmerged changelog cut to rehearse the release; it is not a release. Delete it, or let the workflow that made it delete it.`,
      '',
    );
  }
  parts.push(absoluteLinks(unwrap(sec.body), tag).replace(/^### /gm, '## '), '');
  parts.push(
    '## Get it',
    '',
    '- **Site:** https://alexnieves-cs.github.io/frontier-fly/ (updates on every merge to main).',
    `- **Headless CLI:** \`frontier-fly-cli-${version}.tar.gz\` below, or \`docker run --rm ghcr.io/alexnieves-cs/frontier-fly:${version} list\` (the image is tagged when this release is published).`,
    `- **TypeScript SDK:** \`npm install ${REPO}/releases/download/${tag}/frontier-fly-sdk-${version}.tgz\` (the simulator, FrontierBench, the mission format and a flight viewer, for Node and browser bundlers; [docs/SDK.md](${REPO}/blob/${tag}/docs/SDK.md)).`,
    `- **Python package:** \`frontierfly-${version}-py3-none-any.whl\` below (\`pip install <file>\`; needs Node 22+).`,
    '- **Tech report:** `frontier-fly-report.pdf` below.',
    '',
    'Each file comes with a bill of materials (`*.spdx.json`, `*.cdx.json`) and a signed build provenance attestation. Check one with `gh attestation verify <file> -R alexnieves-cs/frontier-fly`; `SHA256SUMS` lists every file.',
    '',
    `Full notes: [CHANGELOG.md](${REPO}/blob/${tag}/CHANGELOG.md#${anchor(heading)}).`,
    '',
  );
  return parts.join('\n');
}

/**
 * Whether a push to main should stage (or restage) the draft release for the version it carries.
 * A staged draft stays at the commit it was cut from: later pushes leave it alone unless they change
 * the release itself, which is its version or its section of the changelog. Without this rule every
 * merge that touched package.json would rebuild the draft on top of unreleased work.
 *
 * `notes` are the release notes of `version` at the pushed commit (null when the changelog has no
 * such section); `before` is the same pair at the commit main pointed to before the push, or null
 * when that commit cannot be read.
 */
export function stagePlan({ version, published, notes, before }) {
  if (published) return { stage: false, reason: `v${version} is already published: nothing to stage.` };
  if (notes == null) {
    return {
      stage: false,
      warn: true,
      reason: `package.json says ${version}, but CHANGELOG.md has no ${version} section, so there are no notes to stage. Cut releases with the release-pr workflow.`,
    };
  }
  if (!before) return { stage: true, reason: `Staging v${version}: the commit before this push cannot be read, so the draft is built from this one.` };
  if (before.version !== version) return { stage: true, reason: `Staging v${version}: this push moves the version from ${before.version}.` };
  if (before.notes !== notes) return { stage: true, reason: `Restaging v${version}: this push changes its section of the changelog.` };
  return {
    stage: false,
    reason: `v${version} is not published yet, and this push changes neither the version nor its section of the changelog, so the staged draft stays at the commit it was cut from. To put a later commit in the release, say so in that section.`,
  };
}

/** Every file a staged release must carry, by name. */
export function expectedAssets(version) {
  return [
    'SHA256SUMS',
    'frontier-fly-report.pdf',
    `frontier-fly-cli-${version}.tar.gz`,
    `frontier-fly-cli-${version}.spdx.json`,
    `frontier-fly-sdk-${version}.tgz`,
    `frontier-fly-sdk-${version}.spdx.json`,
    `frontierfly-${version}-py3-none-any.whl`,
    `frontierfly-${version}.tar.gz`,
    `frontierfly-${version}-python.cdx.json`,
    `frontierfly-${version}-simulator.spdx.json`,
  ];
}
