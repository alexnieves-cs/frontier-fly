// Third-party notices for what this repository ships, generated from package-lock.json.
//
//   npm run notices          write THIRD_PARTY_NOTICES.md (every runtime npm package in the lockfile)
//   npm run notices:check    exit 1 if THIRD_PARTY_NOTICES.md is out of date (CI job lint)
//
// The lockfile says which packages are runtime (not `dev`), their exact versions and their declared
// licences. The installed copy under node_modules (npm ci installs exactly the lockfile) gives each
// one's licence text and any NOTICE file, which Apache-2.0 section 4(d) asks to pass on. The same
// functions write the notices that travel inside each build: dist/THIRD_PARTY_LICENSES.txt (the site,
// vite.config.ts), dist-cli/THIRD_PARTY_NOTICES.txt (the CLI and the Docker image) and
// python/frontierfly/_server/THIRD_PARTY_NOTICES.txt (the wheel). Data that needs attribution is
// listed from the data cards (docs/cards/manifest.json), so the notices and the cards cannot disagree.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LICENSE_FILE = /^(licen[sc]e|copying)([-.](mit|apache|bsd))?(\.(md|txt|markdown))?$/i;
const NOTICE_FILE = /^notice(\.(md|txt))?$/i;

/** Runtime packages in the lockfile: name, version, declared licence, and where they come from. */
export function lockfileRuntime(lock) {
  const out = new Map();
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!path || entry.link || entry.dev) continue;
    const name = path.replace(/^.*node_modules\//, '');
    // Type-only packages are installed for the TypeScript build and never reach a bundle.
    if (name.startsWith('@types/') || name === '@webgpu/types' || name === 'undici-types') continue;
    const key = `${name}@${entry.version}`;
    if (!out.has(key)) out.set(key, { name, version: entry.version, license: entry.license ?? '(none)', path, resolved: entry.resolved ?? null });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/** Each package with its licence text and NOTICE text from the installed copy. `only` limits it to the names a bundle holds. */
export function collectNotices(root = process.cwd(), only = null) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const want = only ? new Set(only) : null;
  return lockfileRuntime(lock)
    .filter((p) => !want || want.has(p.name))
    .map((p) => {
      const dir = join(root, p.path);
      const files = existsSync(dir) ? readdirSync(dir).sort() : [];
      const pick = (re) => {
        const f = files.find((x) => re.test(x));
        return f ? readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n').trim() : null;
      };
      let author = '';
      if (existsSync(join(dir, 'package.json'))) {
        const a = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).author;
        author = typeof a === 'string' ? a : (a?.name ?? '');
      }
      return { ...p, author, text: pick(LICENSE_FILE), notice: pick(NOTICE_FILE), installed: files.length > 0 };
    });
}

/** Data and assets whose licence asks for attribution, from the data cards. */
export { licenseIds };

export function dataAttributions(root = process.cwd()) {
  const file = join(root, 'docs/cards/manifest.json');
  if (!existsSync(file)) return [];
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  return manifest.data.filter((d) => d.attribution).map((d) => ({ title: d.title, files: d.files, license: d.license, attribution: d.attribution, changes: d.changes ?? null }));
}

/** The SPDX licence ids in an expression ("Apache-2.0 AND MIT" -> both). */
const licenseIds = (expr) => (expr.match(/[A-Za-z0-9.+-]+/g) ?? []).filter((t) => !/^(AND|OR|WITH)$/i.test(t));

/** For each SPDX id, the first package whose licence is exactly that id and whose full text is present. */
function fullTextRefs(entries) {
  const ref = new Map();
  for (const e of entries) if (e.text && !ref.has(e.license) && licenseIds(e.license).length === 1) ref.set(e.license, `${e.name} ${e.version}`);
  return ref;
}

/** Where to read the full text of each licence a package without a licence file declares. */
function pointers(e, ref) {
  return licenseIds(e.license).map((id) => ({ id, at: ref.get(id) ?? null }));
}

/** Plain-text notices for a bundle (one package per block, licence text in full). */
export function noticesText(root, { only = null, heading } = {}) {
  const entries = collectNotices(root, only);
  const ref = fullTextRefs(entries);
  const sep = `\n\n${'-'.repeat(72)}\n\n`;
  const body = entries.map((e) => {
    const ptr = pointers(e, ref).filter((x) => x.at).map((x) => `the ${x.id} text under ${x.at}`);
    const text = e.text ?? `${e.license} licence${e.author ? `, copyright ${e.author}` : ''}.${ptr.length ? ` The package ships no licence file; see ${ptr.join(' and ')} in this file.` : ''}`;
    return `${e.name} ${e.version} (${e.license})\n\n${text}${e.notice ? `\n\nNOTICE:\n\n${e.notice}` : ''}`;
  });
  const data = dataAttributions(root);
  const dataBlock = data.length
    ? `${sep}Data that needs attribution (see docs/cards/ and CREDITS.md):\n\n${data.map((d) => `${d.title} (${d.license}): ${d.attribution}${d.changes ? ` Changes: ${d.changes}` : ''}`).join('\n\n')}`
    : '';
  const head = heading ?? 'Third-party software in frontier-fly. Assets and data are credited in CREDITS.md.';
  return `${head}\n\n${'='.repeat(72)}\n\n${body.join(sep)}${dataBlock}\n`;
}

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens. */
const anchor = (s) => s.toLowerCase().replace(/[^a-z0-9 _-]/g, '').replace(/ /g, '-');

/** THIRD_PARTY_NOTICES.md at the repository root: a summary table, then every licence and NOTICE in full. */
export function noticesMarkdown(root = process.cwd()) {
  const entries = collectNotices(root);
  const missing = entries.filter((e) => !e.installed).map((e) => `${e.name}@${e.version}`);
  if (missing.length) throw new Error(`not installed (run npm ci): ${missing.join(', ')}`);
  const ref = fullTextRefs(entries);
  const counts = new Map();
  for (const e of entries) counts.set(e.license, (counts.get(e.license) ?? 0) + 1);
  const data = dataAttributions(root);
  const lines = [
    '<!-- Generated by scripts/security/notices.mjs from package-lock.json and docs/cards/manifest.json. Do not edit; run `npm run notices`. -->',
    '',
    '# Third-party notices',
    '',
    `frontier-fly is MIT licensed ([LICENSE](LICENSE)). The site, the CLI, the Docker image and the Python wheel also ship the open-source packages below. This file lists every runtime package in \`package-lock.json\` (${entries.length} packages: ${[...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([l, n]) => `${n} ${l}`).join(', ')}), with its licence text and any NOTICE file in full. Each build also carries the notices for exactly what it bundles: \`THIRD_PARTY_LICENSES.txt\` at the site root, and \`THIRD_PARTY_NOTICES.txt\` in the CLI folder, the Docker image and the wheel. Build and test tools that never ship are not listed; the licence policy for those is in [.github/license-policy.json](.github/license-policy.json).`,
    '',
    'Images, textures, meshes and the other assets are credited in [CREDITS.md](CREDITS.md). The shipped models and datasets each have a card in [docs/cards](docs/cards/README.md).',
    '',
    '## Data that needs attribution',
    '',
    ...(data.length
      ? data.flatMap((d) => [`- **${d.title}** (${d.license}; ${d.files.map((f) => `\`${f}\``).join(', ')}). ${d.attribution}${d.changes ? ` Changes: ${d.changes}` : ''}`])
      : ['None.']),
    '',
    '## Packages',
    '',
    '| Package | Version | Licence | NOTICE file |',
    '| --- | --- | --- | --- |',
    ...entries.map((e) => `| [${e.name}](#${anchor(`${e.name}-${e.version}`)}) | ${e.version} | ${e.license} | ${e.notice ? 'yes, below' : 'none'} |`),
    '',
    '## Licence texts',
    '',
  ];
  for (const e of entries) {
    lines.push(`### ${e.name} ${e.version}`, '');
    lines.push(`${e.license}${e.author ? `, ${e.author}` : ''}.${e.resolved ? ` From ${e.resolved}.` : ''}`, '');
    if (e.text) lines.push('```text', e.text, '```', '');
    else {
      const ptr = pointers(e, ref);
      const missing = ptr.filter((x) => !x.at).map((x) => x.id);
      if (missing.length) throw new Error(`${e.name} ships no licence file and no other package carries the ${missing.join(', ')} text`);
      lines.push(`The package ships no licence file. The full text${ptr.length > 1 ? 's' : ''}: ${ptr.map((x) => `${x.id} under [${x.at}](#${anchor(x.at)})`).join(', ')}.`, '');
    }
    if (e.notice) lines.push('NOTICE:', '', '```text', e.notice, '```', '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const text = noticesMarkdown(root);
  const path = join(root, 'THIRD_PARTY_NOTICES.md');
  const before = existsSync(path) ? readFileSync(path, 'utf8') : '';
  if (process.argv.includes('--check')) {
    if (before !== text) {
      console.log('out of date: THIRD_PARTY_NOTICES.md. Run `npm run notices` (after `npm ci`) and commit the result.');
      process.exit(1);
    }
    console.log('THIRD_PARTY_NOTICES.md matches package-lock.json');
  } else if (before !== text) {
    writeFileSync(path, text);
    console.log('wrote THIRD_PARTY_NOTICES.md');
  }
}
