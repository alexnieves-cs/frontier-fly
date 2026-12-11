import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateBuilding } from 'frontier-fly/experimental';
import * as stable from 'frontier-fly';
import {
  announcedNames,
  compareReports,
  entryName,
  parseReport,
  renderReport,
  REPORT_PATH,
  requiredAddition,
  schemaLines,
  unannounced,
  type ReportSection,
} from '../../scripts/api/lib';

// The public API contract (docs/API.md): the report format, the breaking-change check and the changelog rule.
// CI's api job runs the real thing (npm run api:check, npm run api:compat).

const STABLE_TS: ReportSection = {
  title: 'TypeScript `frontier-fly`',
  tier: 'stable',
  source: 'src/api/index.ts',
  lines: ['interface BenchPilot', '  act(obs: Float32Array): Float32Array', '  protectionLevel?(): number', 'function benchSeeds(split: BenchSplit, taskIndex: number): number[]', 'const OBS_VERSION: 2'],
};
const EXPERIMENTAL_TS: ReportSection = { title: 'TypeScript `frontier-fly/experimental`', tier: 'experimental', source: 'src/api/experimental.ts', lines: ['function createEnv(): Promise<ExplorerEnv>'] };
const base = renderReport([STABLE_TS, EXPERIMENTAL_TS]);
const edit = (stableLines: string[], experimentalLines = EXPERIMENTAL_TS.lines) =>
  renderReport([{ ...STABLE_TS, lines: stableLines }, { ...EXPERIMENTAL_TS, lines: experimentalLines }]);
const CHANGELOG = (unreleased: string) => `# Changelog\n\n## Unreleased\n\n${unreleased}\n## 1.5.0 (2026-12-10)\n\n### Breaking\n\n- \`OBS_VERSION\` in an old release does not count.\n`;

describe('api report: format', () => {
  it('round-trips: entries with their members, per section and tier', () => {
    const parsed = parseReport(base);
    expect([...parsed.keys()]).toEqual(['TypeScript `frontier-fly` (stable)', 'TypeScript `frontier-fly/experimental` (experimental)']);
    const s = parsed.get('TypeScript `frontier-fly` (stable)')!;
    expect([...s.entries.get('interface BenchPilot')!]).toEqual(['  act(obs: Float32Array): Float32Array', '  protectionLevel?(): number']);
    expect(s.entries.has('const OBS_VERSION: 2')).toBe(true);
  });
  it('names an entry by its second word, without its signature', () => {
    expect(entryName('function benchSeeds(split: BenchSplit): number[]')).toBe('benchSeeds');
    expect(entryName('interface GeoOrigin extends GeoPoint')).toBe('GeoOrigin');
    expect(entryName('type Finish = \'rtl\' | \'land\'')).toBe('Finish');
    expect(entryName('const OBS: {')).toBe('OBS');
    expect(entryName('def frontierfly.bench.evaluate(policy: Policy) -> dict')).toBe('frontierfly.bench.evaluate');
    expect(entryName('command mission')).toBe('mission');
    expect(entryName('format mission-file')).toBe('mission-file');
  });
  it('refuses a member line with no entry above it', () => {
    expect(() => parseReport('## X (stable)\n\n```text\n  orphan\n```\n')).toThrow(/no entry/);
  });
});

describe('api report: what is breaking', () => {
  it('finds nothing when nothing changed', () => {
    const c = compareReports(base, base);
    expect(c.breaking).toEqual([]);
    expect(c.additions).toEqual([]);
  });
  it('treats new entries and optional members as additions', () => {
    const lines = [...STABLE_TS.lines.slice(0, 3), '  reset?(): void', ...STABLE_TS.lines.slice(3), 'const NEW_THING: 1'];
    const c = compareReports(base, edit(lines));
    expect(c.breaking).toEqual([]);
    expect(c.additions.map((a) => [a.name, a.line])).toEqual([
      ['BenchPilot', '  reset?(): void'],
      ['NEW_THING', 'const NEW_THING: 1'],
    ]);
  });
  it('flags a removed entry, a changed signature and a removed member', () => {
    const c = compareReports(base, edit(['interface BenchPilot', '  act(obs: Float32Array): Float32Array', 'function benchSeeds(split: BenchSplit): number[]']));
    expect(c.breaking.map((b) => [b.name, b.kind])).toEqual(
      expect.arrayContaining([
        ['BenchPilot', 'removed'],
        ['benchSeeds', 'removed'],
        ['OBS_VERSION', 'removed'],
      ]),
    );
    expect(c.additions.map((a) => a.name)).toEqual(['benchSeeds']);
  });
  it('flags a new required member of an interface, which every implementer must now add', () => {
    const c = compareReports(base, edit(['interface BenchPilot', '  act(obs: Float32Array): Float32Array', '  protectionLevel?(): number', '  readonly name: string', ...STABLE_TS.lines.slice(3)]));
    expect(c.breaking).toEqual([expect.objectContaining({ name: 'BenchPilot', kind: 'required-addition', line: '  readonly name: string' })]);
  });
  it('treats a deprecation mark as a deprecation, not a change', () => {
    const lines = STABLE_TS.lines.map((l) => (l.startsWith('function') ? `${l} // @deprecated` : l));
    const c = compareReports(base, edit(lines));
    expect(c.breaking).toEqual([]);
    expect(c.deprecations.map((d) => d.name)).toEqual(['benchSeeds']);
  });
  it('lists experimental changes without failing, and fails when a stable name moves to experimental', () => {
    const c = compareReports(base, edit(STABLE_TS.lines.filter((l) => !l.startsWith('const')), ['function createEnv(seed: number): Promise<ExplorerEnv>', 'const OBS_VERSION: 2']));
    expect(c.experimental.length).toBeGreaterThan(0);
    expect(c.breaking.map((b) => b.name)).toEqual(['OBS_VERSION']);
  });
});

describe('api report: announcing a breaking change', () => {
  const broken = compareReports(base, edit(STABLE_TS.lines.filter((l) => !l.startsWith('const'))));
  it('reads backticked names under Breaking and API changes in Unreleased only', () => {
    const names = announcedNames(CHANGELOG('### Breaking\n\n- `BenchPilot`: x.\n\n### Added\n\n- `notAnnounced`\n\n### API changes (2026-12-11)\n\n- `frontierfly.bench.evaluate()` gained a keyword.\n'));
    expect(names.has('BenchPilot')).toBe(true);
    expect(names.has('frontierfly.bench.evaluate')).toBe(true);
    expect(names.has('evaluate')).toBe(true);
    expect(names.has('notAnnounced')).toBe(false);
    expect(names.has('OBS_VERSION')).toBe(false);
  });
  it('passes an announced break and fails an unannounced one', () => {
    expect(unannounced(broken, CHANGELOG('### Breaking\n\n- `OBS_VERSION`: observation v3.\n')).length).toBe(0);
    expect(unannounced(broken, CHANGELOG('### Added\n\n- `OBS_VERSION`\n')).map((c) => c.name)).toEqual(['OBS_VERSION']);
    expect(unannounced(broken, CHANGELOG('')).map((c) => c.name)).toEqual(['OBS_VERSION']);
  });
});

describe('api report: JSON schemas', () => {
  const schema = {
    $id: 'x',
    type: 'object',
    additionalProperties: false,
    required: ['a'],
    properties: { a: { type: 'integer', minimum: 0 }, b: { type: 'string', enum: ['p', 'q'] }, c: { $ref: '#/$defs/pt' } },
    $defs: { pt: { type: 'array', items: { type: 'number' } } },
  };
  it('writes one line per path, with required, constraints and enum values', () => {
    expect(schemaLines(schema)).toEqual(['$id x', '$: object closed', '$.a: integer minimum 0 (required)', '$.b: string', '$.b enum "p"', '$.b enum "q"', '$.c: $ref #/$defs/pt', '#/$defs/pt: array', '#/$defs/pt[]: number']);
  });
  it('makes a new optional property an addition and a new required one breaking', () => {
    const wrap = (lines: string[]) => renderReport([{ title: 'File formats', tier: 'stable', source: 's', lines: ['format f', ...lines.map((l) => `  ${l}`)] }]);
    const optional = schemaLines({ ...schema, properties: { ...schema.properties, d: { type: 'number' } } });
    const required = schemaLines({ ...schema, required: ['a', 'd'], properties: { ...schema.properties, d: { type: 'number' } } });
    expect(compareReports(wrap(schemaLines(schema)), wrap(optional)).breaking).toEqual([]);
    expect(compareReports(wrap(schemaLines(schema)), wrap(required)).breaking.map((b) => b.kind)).toEqual(['required-addition']);
    expect(requiredAddition('format f', '  $.d: number (required)')).toBe(true);
  });
});

describe('api report: the real one', () => {
  const report = readFileSync(REPORT_PATH, 'utf8');
  const sections = parseReport(report);
  it('has every surface, stable and experimental', () => {
    expect([...sections.keys()]).toEqual([
      'TypeScript `frontier-fly` (stable)',
      'TypeScript `frontier-fly/experimental` (experimental)',
      'TypeScript `frontier-fly/viewer` (experimental)',
      'TypeScript `frontier-fly/embed` (experimental)',
      'Command line `frontier-fly` (stable)',
      'Python `frontierfly` (stable)',
      'Python `frontierfly` (experimental)',
      'File formats (stable)',
      'File formats (experimental)',
      'GitHub Action (experimental)',
    ]);
  });
  it('lists every input and output of the GitHub Action', () => {
    const text = [...sections.get('GitHub Action (experimental)')!.entries].flatMap(([k, members]) => [k, ...members]).join('\n');
    for (const name of ['experiment', 'against', 'base-ref', 'max-drop', 'fail']) expect(text).toContain(`input ${name}`);
    expect(text).toContain('input experiment (required)');
    for (const name of ['verdict', 'score', 'baseline-score', 'diff', 'report', 'out']) expect(text).toContain(`output ${name}`);
  });
  it('lists every runtime export of the stable entry point', () => {
    const names = new Set([...sections.get('TypeScript `frontier-fly` (stable)')!.entries.keys()].map(entryName));
    for (const name of Object.keys(stable)) expect(names.has(name), name).toBe(true);
  });
  it('resolves the package specifiers to the entry points, as package.json exports them', () => {
    expect(stable.validateMission(stable.sampleMission(1)).ok).toBe(true);
    expect(stable.OBS_DIM).toBe(1088);
    expect(typeof generateBuilding).toBe('function');
  });
});
