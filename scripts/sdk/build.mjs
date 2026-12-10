// Build the TypeScript SDK: the public entry points (src/api/*.ts) as an npm package that imports cleanly in
// Node and in a browser bundle, with its type declarations, packed into a tarball that installs with no
// registry account (docs/SDK.md).
//
//   npm run build:sdk   ->  dist-sdk/package/          the package: ESM modules, types/, package.json, README, licences
//                           dist-sdk/frontier-fly-sdk-<version>.tgz          npm install ./frontier-fly-sdk-<version>.tgz
//                           dist-sdk/frontier-fly-sdk-<version>.spdx.json    SPDX bill of materials (also inside the package)
//
// The modules are plain ES2022 with no Node built-ins, no DOM-only globals at import time and no bundler-only
// syntax (import.meta.env, import.meta.glob): the build fails if one slips in. npm dependencies stay external
// and are listed in the package's dependencies at the versions this repository locks.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { bundledPackages, spdxJson } from '../security/sbom.mjs';
import { noticesText } from '../security/notices.mjs';
import { SDK_ENTRIES } from './entries.mjs';


const root = process.cwd();
const rootPkg = JSON.parse(readFileSync('package.json', 'utf8'));
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const version = rootPkg.version;
const out = 'dist-sdk';
const pkgDir = join(out, 'package');
rmSync(out, { recursive: true, force: true });
mkdirSync(pkgDir, { recursive: true });

// 1. The modules. One shared chunk per module group, so the three entry points share code and state.
const result = await build({
  entryPoints: Object.fromEntries(SDK_ENTRIES.map((e) => [e.name, e.source])),
  outdir: pkgDir,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  target: 'es2022',
  packages: 'external',
  chunkNames: 'chunks/[name]-[hash]',
  legalComments: 'eof',
  metafile: true,
  logLevel: 'warning',
});

const problems = [];
const externals = new Set();
for (const [file, meta] of Object.entries(result.metafile.outputs)) {
  for (const imp of meta.imports) {
    if (!imp.external) continue;
    if (imp.path.startsWith('node:') || !/^(@[^/]+\/)?[a-z0-9][\w.-]*/.test(imp.path)) problems.push(`${file} imports ${imp.path}`);
    else externals.add(imp.path.match(/^((?:@[^/]+\/)?[^/]+)/)[1]);
  }
  const code = readFileSync(file, 'utf8');
  for (const [pattern, what] of [
    [/import\.meta\.(env|glob)/, 'import.meta.env/glob (Vite-only)'],
    [/\brequire\(/, 'require() (CommonJS)'],
    [/\bprocess\.(env|argv|cwd|exit)\b/, 'process (Node-only)'],
    [/\b__dirname\b/, '__dirname (Node-only)'],
  ]) {
    if (pattern.test(code)) problems.push(`${file} uses ${what}`);
  }
}
if (problems.length) {
  console.error(`build:sdk: the SDK must import cleanly in Node and in a browser:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(1);
}

// 2. The declarations, compiled with no ambient type packages (a small shim covers the two guarded Node code
// paths), so they hold in a project that has neither @types/node nor Vite's types.
const tsconfig = join(out, 'tsconfig.types.json');
// Two internal code paths use Node when it is there and are never reached in a browser; this gives them just
// enough type to compile. It is written here, not kept as a .d.ts in scripts/, so the repository's own type
// check never sees it.
writeFileSync(
  join(out, 'shims.d.ts'),
  [
    'declare const Buffer: { from(data: unknown, ...rest: unknown[]): { toString(encoding?: string): string } };',
    "declare module 'node:fs' {",
    '  export function readFileSync(path: string): Uint8Array;',
    '}',
    '',
  ].join('\n'),
);
writeFileSync(
  tsconfig,
  JSON.stringify({
    extends: '../tsconfig.json',
    compilerOptions: { noEmit: false, declaration: true, emitDeclarationOnly: true, outDir: 'package/types', rootDir: '../src', types: [], noUnusedLocals: false, noUnusedParameters: false },
    include: [],
    files: [...SDK_ENTRIES.map((e) => `../${e.source}`), 'shims.d.ts'],
  }),
);
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', tsconfig], { stdio: 'inherit' });
rmSync(tsconfig);
rmSync(join(out, 'shims.d.ts'));
// tsc keeps the source's extensionless relative imports. Projects on "moduleResolution": "node16"/"nodenext"
// need explicit ones, so spell each out as the file it names ('../mission' -> '../mission/index.js').
const typesDir = join(pkgDir, 'types');
const dtsFiles = readdirSync(typesDir, { recursive: true }).filter((f) => f.endsWith('.d.ts'));
for (const rel of dtsFiles) {
  const file = join(typesDir, rel);
  const dir = dirname(file);
  const text = readFileSync(file, 'utf8').replace(/((?:from|import)\s*\(?\s*)(['"])(\.\.?\/[^'"]*)\2/g, (whole, lead, q, spec) => {
    if (/\.(js|json)$/.test(spec)) return whole;
    const target = existsSync(join(dir, `${spec}.d.ts`)) ? `${spec}.js` : existsSync(join(dir, spec, 'index.d.ts')) ? `${spec}/index.js` : null;
    if (!target) {
      problems.push(`${relative(root, file)} imports ${spec}, which has no declaration file`);
      return whole;
    }
    return `${lead}${q}${target}${q}`;
  });
  writeFileSync(file, text);
}
if (problems.length) {
  console.error(`build:sdk: broken declaration imports:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(1);
}

// 3. package.json: the same name and version as the repository, exports with types, and the npm packages the
// modules import, pinned to what package-lock.json resolves.
const dependencies = {};
for (const name of [...externals].sort()) {
  const locked = lock.packages[`node_modules/${name}`];
  if (!locked || !rootPkg.dependencies?.[name]) {
    console.error(`build:sdk: the SDK imports ${name}, which is not a runtime dependency in package.json`);
    process.exit(1);
  }
  dependencies[name] = locked.version;
}
const exportsMap = {};
for (const e of SDK_ENTRIES) exportsMap[e.subpath] = { types: `./types/api/${e.name}.d.ts`, default: `./${e.name}.js` };
exportsMap['./package.json'] = './package.json';
const pkg = {
  name: rootPkg.name,
  version,
  description: `${rootPkg.description} TypeScript SDK: the simulator, FrontierBench, the mission format and a flight viewer.`,
  license: rootPkg.license,
  homepage: 'https://alexnieves-cs.github.io/frontier-fly/',
  repository: { type: 'git', url: 'git+https://github.com/alexnieves-cs/frontier-fly.git' },
  bugs: 'https://github.com/alexnieves-cs/frontier-fly/issues',
  type: 'module',
  sideEffects: false,
  engines: rootPkg.engines,
  exports: exportsMap,
  types: './types/api/index.d.ts',
  dependencies,
};
writeFileSync(join(pkgDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);

// 4. README, licences, notices and the bill of materials. The SBOM lists the dependencies the package installs.
writeFileSync(join(pkgDir, 'README.md'), readFileSync('scripts/sdk/README.package.md', 'utf8').replaceAll('{{version}}', version));
copyFileSync('LICENSE', join(pkgDir, 'LICENSE'));
const deps = Object.keys(dependencies);
writeFileSync(join(pkgDir, 'THIRD_PARTY_NOTICES.txt'), noticesText(root, { only: deps, heading: 'Third-party software the frontier-fly SDK installs, and data that needs attribution. frontier-fly itself is MIT (LICENSE).' }));
const sbom = spdxJson({ name: 'frontier-fly-sdk', summary: 'The frontier-fly TypeScript SDK package and the npm packages it installs.', packages: bundledPackages(deps.map((d) => `node_modules/${d}/`)) });
writeFileSync(join(pkgDir, 'sbom.spdx.json'), sbom);

// 5. The tarball. npm pack fixes file times and order, so the same commit packs to the same bytes.
const packed = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', '..'], { cwd: pkgDir, encoding: 'utf8' }))[0];
const tgz = `frontier-fly-sdk-${version}.tgz`;
renameSync(join(out, packed.filename), join(out, tgz));
writeFileSync(join(out, `frontier-fly-sdk-${version}.spdx.json`), sbom);
const kb = (n) => `${(n / 1024).toFixed(0)} kB`;
const files = readdirSync(pkgDir).filter((f) => f.endsWith('.js'));
console.log(`dist-sdk: ${tgz} (${kb(packed.size)} packed, ${kb(packed.unpackedSize)} unpacked; ${packed.entryCount} files; entry points ${files.join(', ')}; depends on ${deps.join(', ') || 'nothing'})`);
