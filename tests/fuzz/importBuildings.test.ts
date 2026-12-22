// Bring your own building: every sample file with bytes flipped, cut short or extended, and the GeoJSON with a
// field broken. Each is refused with an ImportError (a reason a person can read) or imports to a plan that
// passes the plan checks and converts (or does not convert) without throwing.
import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkBuilding, importBuilding, ImportError, type BuildingFile } from '../../src/plans/import';
import { planRecordIssues } from '../../src/plans/validate';
import { budget, mutatedBytes, mutatedJson } from './budget';

const bytes = (name: string) => new Uint8Array(readFileSync(`public/buildings/${name}`));

async function attempt(files: BuildingFile[]): Promise<void> {
  try {
    const { plan } = await importBuilding(files);
    expect(planRecordIssues(plan)).toEqual([]);
    const check = checkBuilding(plan, { furniture: false });
    expect(typeof check.ok).toBe('boolean');
  } catch (e) {
    if (!(e instanceof ImportError)) throw e;
    expect(e.issues.length).toBeGreaterThan(0);
  }
}

describe('building files', () => {
  it('a damaged GeoJSON is refused or imports', async () => {
    const seed = bytes('office.geojson');
    await fc.assert(
      fc.asyncProperty(mutatedBytes(seed), (b) => attempt([{ name: 'office.geojson', bytes: b }])),
      budget(0.25),
    );
  });

  it('a GeoJSON with a field broken is refused or imports', async () => {
    const seed = JSON.parse(new TextDecoder().decode(bytes('office.geojson'))) as unknown;
    await fc.assert(
      fc.asyncProperty(mutatedJson(seed), (doc) => attempt([{ name: 'office.geojson', bytes: new TextEncoder().encode(JSON.stringify(doc) ?? 'null') }])),
      budget(0.25),
    );
  });

  it('a damaged DXF is refused or imports', async () => {
    const seed = bytes('office.dxf');
    await fc.assert(
      fc.asyncProperty(mutatedBytes(seed), (b) => attempt([{ name: 'office.dxf', bytes: b }])),
      budget(0.15),
    );
  });

  it('a damaged occupancy map (PNG, PGM or map.yaml) is refused or imports', async () => {
    const yaml = bytes('office-map.yaml');
    const pgm = bytes('office-map.pgm');
    const png = bytes('office-map.png');
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          mutatedBytes(png).map((b) => [{ name: 'office-map.png', bytes: b }]),
          mutatedBytes(pgm).map((b) => [{ name: 'office-map.yaml', bytes: yaml }, { name: 'office-map.pgm', bytes: b }]),
          mutatedBytes(yaml).map((b) => [{ name: 'office-map.yaml', bytes: b }, { name: 'office-map.pgm', bytes: pgm }]),
        ),
        (files) => attempt(files),
      ),
      budget(0.05),
    );
  });
});
