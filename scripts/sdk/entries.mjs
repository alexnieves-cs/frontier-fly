// The SDK's entry points: package subpath -> source file. package.json "exports" and TS_ENTRY_POINTS in
// scripts/api/typescript.ts list the same four; tests/unit/sdk.test.ts keeps them in step.
export const SDK_ENTRIES = [
  { subpath: '.', name: 'index', source: 'src/api/index.ts' },
  { subpath: './experimental', name: 'experimental', source: 'src/api/experimental.ts' },
  { subpath: './viewer', name: 'viewer', source: 'src/api/viewer.ts' },
  { subpath: './embed', name: 'embed', source: 'src/api/embed.ts' },
];
