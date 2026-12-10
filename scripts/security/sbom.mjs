// SPDX 2.3 software bills of materials for what this repository ships. Every build writes one
// beside its output, so the SBOM travels inside the artifact:
//
//   npm run build      ->  dist/sbom.spdx.json                       (the site; vite.config.ts)
//   npm run build:cli  ->  dist-cli/sbom.spdx.json                   (the CLI bundle and the Docker image)
//   npm run build:py   ->  python/frontierfly/_server/sbom.spdx.json (the simulator inside the wheel)
//
// The bundlers say which npm packages went in (esbuild's metafile for the CLI and the wheel, the
// runtime dependency tree for the site); package-lock.json gives each one's exact version, source,
// sha512 and declared licence. The output is deterministic: the creation time is the commit's
// (SOURCE_DATE_EPOCH, else `git log`), so the same commit gives the same file.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = 'https://github.com/alexnieves-cs/frontier-fly';

/** npm package names from esbuild metafile input paths (the innermost node_modules/<name> or node_modules/@scope/<name>). */
export function bundledPackages(inputs) {
  const names = new Set();
  for (const input of inputs) {
    const m = input.match(/^(?:.*\/)?node_modules\/((?:@[^/]+\/)?[^/]+)\//);
    if (m) names.add(m[1]);
  }
  return [...names].sort();
}

/** The site's runtime dependencies and theirs, as installed under node_modules (type-only packages left out). */
export function runtimeClosure(root = process.cwd()) {
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name) || name.startsWith('@types/')) return;
    const file = join(root, 'node_modules', name, 'package.json');
    if (!existsSync(file)) return;
    seen.add(name);
    for (const dep of Object.keys(JSON.parse(readFileSync(file, 'utf8')).dependencies ?? {})) visit(dep);
  };
  for (const dep of Object.keys(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).dependencies ?? {})) visit(dep);
  return [...seen].sort();
}

function commitInfo(root) {
  let sha = process.env.GITHUB_SHA || null;
  let time = process.env.SOURCE_DATE_EPOCH ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000) : null;
  try {
    const [gitSha, iso] = execFileSync('git', ['log', '-1', '--format=%H %cI'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim()
      .split(' ');
    sha ??= gitSha;
    time ??= new Date(iso);
  } catch {
    // No git here (the Docker build context has no .git): keep what the environment gave.
  }
  return { sha, time: time ?? new Date() };
}

const spdxId = (s) => s.replace(/[^A-Za-z0-9.-]/g, '-');
const purl = (name, version) => `pkg:npm/${name.replace(/^@/, '%40')}@${version}`;

/**
 * An SPDX 2.3 JSON document for one artifact.
 * @param {{ root?: string, name: string, summary: string, packages: string[] }} opts
 */
export function spdxDocument({ root = process.cwd(), name, summary, packages }) {
  const own = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const { sha, time } = commitInfo(root);
  const rootId = `SPDXRef-${spdxId(name)}`;
  const deps = packages.map((pkg) => {
    // The hoisted copy, else a nested one (node_modules/x/node_modules/<pkg>).
    const entry = lock.packages[`node_modules/${pkg}`] ?? Object.entries(lock.packages).find(([k]) => k.endsWith(`/node_modules/${pkg}`))?.[1];
    if (!entry) throw new Error(`${pkg} is bundled but not in package-lock.json`);
    const out = {
      name: pkg,
      SPDXID: `SPDXRef-npm-${spdxId(pkg)}-${spdxId(entry.version)}`,
      versionInfo: entry.version,
      supplier: 'NOASSERTION',
      downloadLocation: entry.resolved ?? 'NOASSERTION',
      filesAnalyzed: false,
      licenseConcluded: 'NOASSERTION',
      licenseDeclared: entry.license ?? 'NOASSERTION',
      copyrightText: 'NOASSERTION',
      externalRefs: [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: purl(pkg, entry.version) }],
    };
    const integrity = entry.integrity?.match(/^sha512-(.+)$/);
    if (integrity) out.checksums = [{ algorithm: 'SHA512', checksumValue: Buffer.from(integrity[1], 'base64').toString('hex') }];
    return out;
  });
  const created = time.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const hash = createHash('sha256').update(JSON.stringify([name, own.version, sha, packages])).digest('hex').slice(0, 16);
  return {
    spdxVersion: 'SPDX-2.3',
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: `${name}-${own.version}`,
    documentNamespace: `${REPO}/sbom/${name}-${own.version}-${hash}`,
    creationInfo: { created, creators: ['Tool: frontier-fly scripts/security/sbom.mjs'] },
    packages: [
      {
        name,
        SPDXID: rootId,
        versionInfo: own.version,
        supplier: 'NOASSERTION',
        downloadLocation: sha ? `git+${REPO}.git@${sha}` : `git+${REPO}.git`,
        filesAnalyzed: false,
        licenseConcluded: own.license,
        licenseDeclared: own.license,
        copyrightText: 'NOASSERTION',
        summary,
        externalRefs: [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: `pkg:github/alexnieves-cs/frontier-fly@${sha ?? own.version}` }],
      },
      ...deps,
    ],
    relationships: [
      { spdxElementId: 'SPDXRef-DOCUMENT', relationshipType: 'DESCRIBES', relatedSpdxElement: rootId },
      ...deps.map((d) => ({ spdxElementId: rootId, relationshipType: 'CONTAINS', relatedSpdxElement: d.SPDXID })),
    ],
  };
}

/** The document as the file the builds write. */
export const spdxJson = (opts) => `${JSON.stringify(spdxDocument(opts), null, 2)}\n`;
