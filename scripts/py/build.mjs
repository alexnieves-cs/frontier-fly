// Build the Node half of the Python package: bundle scripts/py/server.ts (and the whole
// headless sim it imports) into one ES module, and copy the two data files it reads.
//
//   npm run build:py   ->  python/frontierfly/_server/server.mjs
//                          python/frontierfly/_server/assets/{checkpoints/policy.bin, plans/swiss-dwellings.json, reference-flight.json}
//                          python/frontierfly/_server/LICENSE.* (Rapier's Apache-2.0 and this repo's MIT)
//                          python/frontierfly/_server/sbom.spdx.json (SPDX bill of materials: every npm package in the bundle)
//                           THIRD_PARTY_NOTICES.txt (licence and NOTICE text of every npm package in the bundle, and data attributions)
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { bundledPackages, spdxJson } from '../security/sbom.mjs';
import { noticesText } from '../security/notices.mjs';
import { writeReferenceFlight } from '../cli/referenceFlight.mjs';

const out = 'python/frontierfly/_server';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const result = await build({
  entryPoints: ['scripts/py/server.ts'],
  outfile: join(out, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Some dependencies are CommonJS and call require(); give the ESM bundle one.
  banner: { js: "import { createRequire as __ffCreateRequire } from 'node:module'; const require = __ffCreateRequire(import.meta.url);" },
  legalComments: 'eof',
  metafile: true,
  logLevel: 'warning',
});
for (const file of ['checkpoints/policy.bin', 'plans/swiss-dwellings.json']) {
  const dest = join(out, 'assets', file);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(join('public', file), dest);
}
// The published flight doctor flies again and compares.
writeReferenceFlight(join(out, 'assets'));
// The bundle carries Rapier (Apache-2.0, the only npm package in it) and the frontier-fly code (MIT).
copyFileSync('node_modules/@dimforge/rapier3d-compat/LICENSE', join(out, 'LICENSE.rapier3d'));
copyFileSync('LICENSE', join(out, 'LICENSE.frontier-fly'));
writeFileSync(join(out, 'THIRD_PARTY_NOTICES.txt'), noticesText('.', { only: bundledPackages(Object.keys(result.metafile.inputs)), heading: 'Third-party software in the simulator inside the frontierfly Python wheel, and data that needs attribution. frontier-fly itself is MIT (LICENSE.frontier-fly).' }));
writeFileSync(join(out, 'sbom.spdx.json'), spdxJson({ name: 'frontierfly-simulator', summary: 'The simulator bundled inside the frontierfly Python wheel.', packages: bundledPackages(Object.keys(result.metafile.inputs)) }));
const mb = (p) => (statSync(p).size / 1e6).toFixed(1);
console.log(`python/frontierfly/_server: server.mjs ${mb(join(out, 'server.mjs'))} MB, policy.bin ${mb(join(out, 'assets/checkpoints/policy.bin'))} MB`);
