// The TypeScript SDK (scripts/sdk/build.mjs, docs/SDK.md) packs the same entry points the repository exports and
// the API report covers. The full install-and-fly check is scripts/sdk/smoke.mjs (CI job `sdk`).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SDK_ENTRIES } from '../../scripts/sdk/entries.mjs';
import { expectedAssets } from '../../scripts/release/lib.mjs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { exports: Record<string, string> };

describe('SDK entry points', () => {
  it('match package.json exports', () => {
    const fromPkg = Object.entries(pkg.exports).filter(([k]) => k !== './package.json');
    expect(fromPkg).toEqual(SDK_ENTRIES.map((e) => [e.subpath, `./${e.source}`]));
  });
  it('are the TypeScript sections of the API report', () => {
    const report = readFileSync('api/frontier-fly.api.md', 'utf8');
    const sections = [...report.matchAll(/^## TypeScript `([^`]+)` \([a-z]+\)\n\nDefined in `([^`]+)`/gm)].map((m) => [m[1], m[2]]);
    expect(sections).toEqual(SDK_ENTRIES.map((e) => [e.subpath === '.' ? 'frontier-fly' : `frontier-fly${e.subpath.slice(1)}`, e.source]));
  });
  it('ship with every release', () => {
    expect(expectedAssets('9.9.9')).toEqual(expect.arrayContaining(['frontier-fly-sdk-9.9.9.tgz', 'frontier-fly-sdk-9.9.9.spdx.json']));
  });
});
