// Mission files: share-link payloads (#m=...) and QGroundControl .plan imports, fed what a crafted link or a
// broken file can hold. Each either refuses with a message or yields a mission that validates again.
import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalMissionJson, decodeMissionHash, missionToHash, toBase64Url } from '../../src/mission/serialize';
import { importQgcPlan } from '../../src/mission/export/importPlan';
import { sampleMission } from '../../src/mission/sample';
import { validateMission } from '../../src/mission/validate';
import { budget, edgyText, mutatedJson } from './budget';

const base = sampleMission(7);
const baseJson = JSON.parse(canonicalMissionJson(base)) as unknown;

function expectAccepted(mission: unknown): void {
  const again = validateMission(mission);
  expect(again.ok).toBe(true);
}

describe('mission share links', () => {
  it('any fragment decodes to a valid mission or to issues, never a throw', () => {
    const fragment = fc.oneof(
      edgyText,
      edgyText.map((t) => `#m=${t}`),
      fc.jsonValue({ maxDepth: 3 }).map((v) => `#m=${toBase64Url(JSON.stringify(v))}`),
      mutatedJson(baseJson).map((v) => `#m=${toBase64Url(JSON.stringify(v) ?? '')}`),
      fc.string({ minLength: 19_990, maxLength: 20_050 }).map((t) => `#m=${t}`),
    );
    fc.assert(
      fc.property(fragment, (hash) => {
        const out = decodeMissionHash(hash);
        if (out.ok) expectAccepted(out.mission);
        else expect(out.issues.length).toBeGreaterThan(0);
      }),
      budget(),
    );
  });

  it('a mission the editor shares opens unchanged', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1e6 }), (seed) => {
        const m = sampleMission(seed);
        const out = decodeMissionHash(`#${missionToHash(m)}`);
        expect(out.ok).toBe(true);
        expect(canonicalMissionJson(out.mission!)).toBe(canonicalMissionJson(m));
      }),
      budget(0.25),
    );
  });
});

describe('QGroundControl .plan import', () => {
  const fixtures = ['ArduPilotSITL-ArduCopter.plan', 'PX4SITL-PX4-MultiRotor.plan', 'SectionTest.plan', 'TerrainTest-ArduPlane.plan'].map(
    (f) => JSON.parse(readFileSync(`tests/fixtures/qgc/${f}`, 'utf8')) as unknown,
  );

  it('any file is refused with a reason or imported as a valid mission', () => {
    const file = fc.oneof(
      edgyText,
      fc.jsonValue({ maxDepth: 4 }).map((v) => JSON.stringify(v) ?? ''),
      ...fixtures.map((f) => mutatedJson(f).map((v) => JSON.stringify(v) ?? '')),
    );
    fc.assert(
      fc.property(file, (text) => {
        const out = importQgcPlan(text, base);
        if (out.ok) expectAccepted(out.mission);
        else expect(out.issues.length).toBeGreaterThan(0);
      }),
      budget(),
    );
  });
});
