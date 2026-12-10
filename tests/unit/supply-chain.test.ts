import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLockfile, licenseAllowed } from '../../scripts/security/licenses.mjs';
import { bundledPackages, runtimeClosure, spdxDocument } from '../../scripts/security/sbom.mjs';

const allow = new Set(['MIT', 'Apache-2.0', 'BSD-3-Clause']);

describe('licence policy', () => {
  it('reads SPDX expressions: AND needs every term, OR needs one', () => {
    expect(licenseAllowed('MIT', allow)).toBe(true);
    expect(licenseAllowed('Apache-2.0 AND MIT', allow)).toBe(true);
    expect(licenseAllowed('MIT AND GPL-3.0-only', allow)).toBe(false);
    expect(licenseAllowed('GPL-3.0-only OR MIT', allow)).toBe(true);
    expect(licenseAllowed('(MIT OR GPL-2.0) AND (BSD-3-Clause OR LGPL-2.1)', allow)).toBe(true);
    expect(licenseAllowed('(MIT OR GPL-2.0) AND LGPL-2.1', allow)).toBe(false);
    expect(licenseAllowed('Apache-2.0 WITH LLVM-exception', allow)).toBe(true);
  });

  it('fails closed on missing, proprietary or malformed licences', () => {
    for (const bad of [undefined, '', 'UNLICENSED', 'SEE LICENSE IN LICENSE.md', 'MIT AND', '(MIT', 'OR MIT']) {
      expect(licenseAllowed(bad, allow)).toBe(false);
    }
  });

  it('allows dev-only licences only for packages that never ship', () => {
    const policy = { allow: ['MIT'], devOnly: { 'MPL-2.0': 'build tool' } };
    const lock = {
      packages: {
        '': { name: 'root' },
        'node_modules/tool': { version: '1.0.0', license: 'MPL-2.0', dev: true },
        'node_modules/lib': { version: '2.0.0', license: 'MPL-2.0' },
        'node_modules/ok': { version: '3.0.0', license: 'MIT' },
        'node_modules/none': { version: '4.0.0' },
      },
    };
    const { failures } = checkLockfile(lock, policy);
    expect(failures.map((f: { name: string }) => f.name).sort()).toEqual(['lib', 'none']);
  });

  it('passes on the committed lockfile', () => {
    const policy = JSON.parse(readFileSync('.github/license-policy.json', 'utf8'));
    const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
    expect(checkLockfile(lock, policy).failures).toEqual([]);
  });
});

describe('SBOM', () => {
  it('names the npm packages an esbuild bundle took in', () => {
    const inputs = [
      'scripts/cli/bin.ts',
      'node_modules/@dimforge/rapier3d-compat/rapier.mjs',
      'node_modules/three/build/three.module.js',
      'node_modules/a/node_modules/@scope/b/index.js',
      'node_modules/three/src/math/Vector3.js',
    ];
    expect(bundledPackages(inputs)).toEqual(['@dimforge/rapier3d-compat', '@scope/b', 'three']);
  });

  it('writes a valid SPDX 2.3 document with versions, hashes and purls from the lockfile', () => {
    const doc = spdxDocument({ name: 'frontier-fly-test', summary: 'test', packages: ['@dimforge/rapier3d-compat'] }) as {
      spdxVersion: string;
      creationInfo: { created: string };
      packages: { SPDXID: string; name: string; versionInfo: string; checksums?: { checksumValue: string }[]; externalRefs: { referenceLocator: string }[] }[];
      relationships: { relationshipType: string }[];
    };
    expect(doc.spdxVersion).toBe('SPDX-2.3');
    expect(doc.creationInfo.created).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const rapier = doc.packages.find((p) => p.name === '@dimforge/rapier3d-compat')!;
    expect(rapier.versionInfo).toBe('0.14.0');
    expect(rapier.checksums?.[0].checksumValue).toMatch(/^[0-9a-f]{128}$/);
    expect(rapier.externalRefs[0].referenceLocator).toBe('pkg:npm/%40dimforge/rapier3d-compat@0.14.0');
    expect(new Set(doc.packages.map((p) => p.SPDXID)).size).toBe(doc.packages.length);
    expect(doc.relationships.filter((r) => r.relationshipType === 'CONTAINS')).toHaveLength(1);
    // Same commit, same document.
    expect(JSON.stringify(spdxDocument({ name: 'frontier-fly-test', summary: 'test', packages: ['@dimforge/rapier3d-compat'] }))).toBe(JSON.stringify(doc));
  });

  it('lists the site runtime tree without type-only packages', () => {
    const site = runtimeClosure();
    expect(site).toEqual(expect.arrayContaining(['three', '@dimforge/rapier3d-compat', '@tensorflow/tfjs', 'uplot']));
    expect(site.some((p) => p.startsWith('@types/'))).toBe(false);
  });
});
