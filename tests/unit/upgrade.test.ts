// Upgrade safety (docs/UPGRADING.md): files saved by frontier-fly 1.4.0 still load, through the stable API, and
// read exactly as 1.4.0 read them. The golden files and what 1.4.0 read back from each are in
// tests/fixtures/v1.4.0 (scripts/upgrade/capture.ts made them in a 1.4.0 checkout). The command-line outputs are
// re-made from scratch by `npm run upgrade:check` (CI job `upgrade`), which is too slow for this suite.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import { describe, expect, it } from 'vitest';
import {
  buildFlightPlan,
  canonicalMission,
  checkpointMismatch,
  decodeMissionHash,
  type ExportOptions,
  flightRecords,
  flightsToCsv,
  flightsToJsonl,
  type FlightSource,
  GEO_ORIGINS,
  importQgcPlan,
  mavlinkJson,
  type Mission,
  missionToHash,
  parseCheckpoint,
  parseFlightsCsv,
  parseFlightsJsonl,
  parseJunit,
  qgcPlanJson,
  resultToJunit,
  routeFromPreview,
  toWpl,
  validateMission,
} from 'frontier-fly';
import { woodsSampleMission } from 'frontier-fly/experimental';
import { MISSION_SCHEMA_VERSION } from '../../src/mission/types';
import { OBS_DIM, OBS_VERSION } from '../../src/shared/constants';
import { type SwarmFile, unpackSwarm } from '../../src/swarm/film';

const ROOT = join(import.meta.dirname, '..', '..');
const DIR = join(ROOT, 'tests', 'fixtures', 'v1.4.0');
const text = (rel: string) => readFileSync(join(DIR, rel), 'utf8');
const json = <T = unknown>(rel: string) => JSON.parse(text(rel)) as T;
/** Round-trips through JSON, as the expected files were written: drops undefined fields. */
const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;

describe('mission files saved by 1.4.0', () => {
  const expected = json<Record<string, { ok: boolean; issues: unknown; canonical: Mission | null }>>('expected/missions.json');
  const names = readdirSync(join(DIR, 'missions')).filter((f) => f !== 'links.json');

  it('covers every mission type, an edited mission, the CLI woods mission and an unfinished draft', () => {
    expect(names.length).toBe(8);
    expect(Object.keys(expected).sort()).toEqual(names.map((f) => f.replace(/\.json$/, '')).sort());
    expect(MISSION_SCHEMA_VERSION).toBe(1);
  });

  it.each(names)('%s validates and canonicalizes exactly as 1.4.0 did', (file) => {
    const v = validateMission(json(`missions/${file}`));
    const want = expected[file.replace(/\.json$/, '')]!;
    expect(v.ok).toBe(want.ok);
    expect(plain(v.issues)).toEqual(want.issues);
    expect(v.ok && v.mission ? plain(canonicalMission(v.mission)) : null).toEqual(want.canonical);
  });

  it('share links made by 1.4.0 open to the same mission, and today writes the same links', () => {
    const links = json<{ name: string; hash: string }[]>('missions/links.json');
    const reads = json<Record<string, unknown>>('expected/links.json');
    expect(links.length).toBe(7);
    for (const { name, hash } of links) {
      expect(plain(decodeMissionHash(hash))).toEqual(reads[name]);
      expect(missionToHash(json<Mission>(`missions/${name}.json`))).toBe(hash);
    }
  });
});

describe('flight plans exported by 1.4.0', () => {
  const imports = json<Record<string, unknown>>('expected/imports.json');
  const base: Record<string, Mission> = {
    'sample-px4.plan': json<Mission>('missions/sample-find_person.json'),
    'edited-ardupilot.plan': json<Mission>('missions/edited.json'),
    'woods-px4.plan': woodsSampleMission(4242),
    'woods-ardupilot.plan': woodsSampleMission(4242),
  };

  it.each(Object.keys(base))('%s imports into the mission planner as it did in 1.4.0', (name) => {
    const file = name.startsWith('woods') ? `results/${name}` : `exports/${name}`;
    const got = importQgcPlan(text(file), base[name]!);
    expect(got.ok).toBe(true);
    expect(plain(got)).toEqual(imports[name]);
  });

  it('the export panel still writes the same .plan, .waypoints and MAVLink files for the same mission', () => {
    const cases: [string, Mission, ExportOptions][] = [
      ['sample-px4', base['sample-px4.plan']!, { home: GEO_ORIGINS['px4-sitl'], firmware: 'px4', altitudeRef: 'relative', finish: 'rtl', video: false }],
      ['edited-ardupilot', base['edited-ardupilot.plan']!, { home: GEO_ORIGINS['ardupilot-sitl'], firmware: 'ardupilot', altitudeRef: 'terrain', finish: 'land', video: true, acceptanceRadiusM: 3 }],
    ];
    for (const [name, mission, options] of cases) {
      const plan = buildFlightPlan(mission, routeFromPreview(mission), options);
      expect(qgcPlanJson(plan)).toBe(text(`exports/${name}.plan`));
      expect(toWpl(plan)).toBe(text(`exports/${name}.waypoints`));
      expect(mavlinkJson(plan)).toBe(text(`exports/${name}.mavlink.json`));
    }
  });
});

describe('checkpoints saved by 1.4.0', () => {
  const expected = json<Record<string, unknown>>('expected/checkpoints.json');
  const files = readdirSync(join(DIR, 'checkpoints'));

  it.each(files)('%s parses to the same numbers 1.4.0 read', (file) => {
    const c = parseCheckpoint(readFileSync(join(DIR, 'checkpoints', file)));
    expect(plain(c)).toEqual(expected[file]);
  });

  it('a checkpoint without obsVersion is still read as the old observation layout, and refused for flight', () => {
    const c = parseCheckpoint(text('checkpoints/tiny-obs-v1.json'));
    expect(c.obsVersion).toBe(1);
    expect(checkpointMismatch({ obsDim: OBS_DIM, obsVersion: c.obsVersion })).toMatch(/observation/i);
  });

  it('the checkpoints 1.4.0 shipped are still the ones shipped, and still fit the observation', () => {
    const shipped = json<{ shipped: Record<string, string> }>('manifest.json').shipped;
    expect(OBS_VERSION).toBe(2);
    for (const [path, sha] of Object.entries(shipped)) {
      const bytes = readFileSync(join(ROOT, path));
      // A retrained checkpoint moves scores, which only a major release may do (docs/API.md). When that
      // happens, copy 1.4.0's file into tests/fixtures/v1.4.0/checkpoints/ and check it still parses instead.
      expect(createHash('sha256').update(bytes).digest('hex'), path).toBe(sha);
      const c = parseCheckpoint(bytes);
      // The quad student reads its own, wider observation (src/rl/quadStudent.ts); the others read the shared one.
      if (!path.endsWith('quad-student.bin')) expect(checkpointMismatch(c)).toBeNull();
      else expect(c.obsDim).toBe(1104);
    }
  });

  it('browser-saved checkpoints and mission drafts stay where 1.4.0 put them', () => {
    // IndexedDB database "frontier-fly", store "checkpoints", version 1; sessionStorage key for the planner's draft.
    // A new name or version would orphan what people saved on the site.
    const ckpt = readFileSync(join(ROOT, 'src/rl/checkpoint.ts'), 'utf8');
    expect(ckpt).toContain("const DB_NAME = 'frontier-fly';");
    expect(ckpt).toContain("const STORE = 'checkpoints';");
    expect(ckpt).toContain('const DB_VERSION = 1;');
    expect(readFileSync(join(ROOT, 'src/ui/mission/page.ts'), 'utf8')).toContain("const STORAGE_KEY = 'frontier-fly.mission.draft';");
  });
});

describe('replays saved by 1.4.0', () => {
  it('a schema 1 swarm replay loads, and matches the same film as shipped today', () => {
    const old = unpackSwarm(json<SwarmFile>('replays/swarm-hard-83101-4.json'));
    const now = unpackSwarm(JSON.parse(readFileSync(join(ROOT, 'public/swarm/hard-83101-4.json'), 'utf8')) as SwarmFile);
    expect(old.schema).toBe(1);
    expect(old.frames.length).toBe(120);
    expect(old.frames).toEqual(now.frames.slice(0, 120));
    const rest = (b: Record<string, unknown>) => Object.fromEntries(Object.entries(b).filter(([k]) => !['frames', 'flown', 'schema'].includes(k)));
    expect(rest({ ...old })).toEqual(rest({ ...now }));
    const flownBefore = (f: number[]) => f.filter((_, i) => i % 3 === 0).filter((frame) => frame < 120).length;
    expect(old.flown.length / 3).toBe(flownBefore(now.flown));
  });
});

describe('results saved by 1.4.0', () => {
  const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
  ajv.addSchema(JSON.parse(readFileSync(join(ROOT, 'src/formats/bench-result.schema.json'), 'utf8')));
  const validate = ajv.getSchema('https://frontier-fly.dev/schemas/bench-result/v1.json')!;
  const files = readdirSync(join(DIR, 'results')).filter((f) => /^(bench|python)-.*\.json$/.test(f));

  it('cover every scoreboard track, the legacy v3 board and the Python scorer', () => {
    expect(files.length).toBe(8);
  });

  it.each(files)('%s validates against bench-result.schema.json and converts to flight tables and JUnit', (file) => {
    const result = json<FlightSource & Record<string, unknown>>(`results/${file}`);
    expect(validate(result), JSON.stringify(validate.errors)).toBe(true);
    const records = flightRecords(result);
    expect(records.length).toBe(result.episodes.length);
    expect(parseFlightsJsonl(flightsToJsonl(records))).toEqual(records);
    expect(parseFlightsCsv(flightsToCsv(records))).toEqual(records);
    expect(parseJunit(resultToJunit(result)).tests).toBe(records.length);
  });
});
