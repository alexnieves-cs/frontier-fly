// Bring your own building: every importer on the sample office (public/buildings), the room and door finder on
// plans that leave them out, a round trip of real plans through GeoJSON, and the refusals a person sees.
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { computeFlightMap, isFullyReachable } from '../../src/gen/validate';
import { parsePlanSet, PLAN_SET_PATH, planToBuilding } from '../../src/plans';
import { checkBuilding, detectFormat, idFromName, importBuilding, ImportError, planToGeoJson, type BuildingFile } from '../../src/plans/import';
import { buildingEpisodeSetup } from '../../src/plans/import/episode';
import { decodePgm, decodePng, parseMapYaml } from '../../src/plans/import/occupancy';
import { makeGrid, markOutside, paintPolygon, rotateGrid, segmentRooms, traceRegion, WALL, wallRectangles, wallRotation } from '../../src/plans/import/raster';
import { planRecordIssues } from '../../src/plans/validate';
import { CELL } from '../../src/shared/constants';
import { createEnv } from '../../src/sim/env';

const sample = (name: string): BuildingFile => ({ name, bytes: new Uint8Array(readFileSync(`public/buildings/${name}`)) });
const textFile = (name: string, text: string): BuildingFile => ({ name, bytes: new TextEncoder().encode(text) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [x0, y0, x1, y0, x1, y1, x0, y1];

async function refused(files: BuildingFile | BuildingFile[], pattern: RegExp): Promise<void> {
  const err = await importBuilding(files).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ImportError);
  expect((err as ImportError).issues.join(' ')).toMatch(pattern);
}

describe('sample buildings', () => {
  const cases: Array<[string, BuildingFile[]]> = [
    ['GeoJSON', [sample('office.geojson')]],
    ['DXF', [sample('office.dxf')]],
    ['ROS map (yaml + pgm)', [sample('office-map.yaml'), sample('office-map.pgm')]],
    ['ROS map (png alone)', [sample('office-map.png')]],
  ];
  for (const [label, files] of cases) {
    it(`${label}: imports as the 7-room office and passes the reachability check`, async () => {
      const { plan, warnings } = await importBuilding(files);
      expect(planRecordIssues(plan)).toEqual([]);
      const check = checkBuilding(plan);
      expect(check.problems).toEqual([]);
      expect(check.ok).toBe(true);
      const s = check.summary!;
      expect(s.rooms).toBe(7);
      expect(s.droppedRooms).toBe(0);
      expect(s.doors).toBeGreaterThanOrEqual(6);
      // 16 × 10 m, within a cell either way of the drawn size.
      expect(Math.abs(s.planSize[0] - 16)).toBeLessThan(0.5);
      expect(Math.abs(s.planSize[1] - 10)).toBeLessThan(0.5);
      const spec = check.converted!.spec;
      expect(isFullyReachable(spec, computeFlightMap(spec))).toBe(true);
      expect(spec.floors[0]!.cells.filter((c) => c === CELL.EMPTY || c === CELL.DOOR).length).toBeGreaterThan(120);
      expect(Array.isArray(warnings)).toBe(true);
    });
  }

  it('GeoJSON keeps its room names and its entrance', async () => {
    const { plan } = await importBuilding(sample('office.geojson'));
    expect(plan.areas.map((a) => a.type).sort()).toEqual(['BATHROOM', 'CORRIDOR', 'KITCHEN', 'MEETING_ROOM', 'OFFICE', 'OFFICE', 'STORAGE']);
    expect(checkBuilding(plan).summary!.entrance).toBe(true);
  });

  it('DXF: turned back to the axes, millimetres read, rooms and doors found from the wall faces, named by their text', async () => {
    const { plan, warnings } = await importBuilding(sample('office.dxf'));
    expect(plan.rotation).toBeCloseTo((-12 * Math.PI) / 180, 3);
    expect(plan.areas.map((a) => a.type).sort()).toEqual(['BATHROOM', 'CORRIDOR', 'KITCHEN', 'MEETING_ROOM', 'OFFICE', 'OFFICE', 'STORAGE']);
    expect(plan.doors.length).toBe(7);
    expect(warnings.join('\n')).toMatch(/block reference/);
    expect(checkBuilding(plan).summary!.entrance).toBe(true);
  });

  it('ROS map: the PNG and the PGM give the same plan; the scan specks are removed and the map is turned', async () => {
    const pgm = await importBuilding([sample('office-map.yaml'), sample('office-map.pgm')]);
    const png = await importBuilding([sample('office-map.png')], { id: pgm.plan.id, resolution: 0.05 });
    expect(png.plan.walls).toEqual(pgm.plan.walls);
    expect(png.plan.areas).toEqual(pgm.plan.areas);
    expect(pgm.warnings.join('\n')).toMatch(/scan speck/);
    expect(pgm.warnings.join('\n')).toMatch(/turned the map -20\.0°/);
  });

  it('flies: an imported building runs in the simulator', async () => {
    const { plan } = await importBuilding(sample('office.geojson'));
    const { spec, envSeed, cfg } = buildingEpisodeSetup(checkBuilding(plan).converted!.spec, 7);
    const env = await createEnv();
    try {
      env.reset(spec, envSeed, cfg);
      let r = env.step(new Float32Array([1, 0, 0, 0.2]));
      for (let i = 0; i < 60 && !r.done; i++) r = env.step(new Float32Array([1, 0, 0, 0.2]));
      expect(env.coverage).toBeGreaterThan(0);
    } finally {
      env.dispose();
    }
  });

  it('is deterministic', async () => {
    for (const f of ['office.geojson', 'office.dxf', 'office-map.png']) {
      const a = await importBuilding(sample(f));
      const b = await importBuilding(sample(f));
      expect(JSON.stringify(a.plan)).toBe(JSON.stringify(b.plan));
    }
  });
});

describe('plans that leave things out', () => {
  const office = JSON.parse(readFileSync('public/buildings/office.geojson', 'utf8')) as { features: Array<{ properties: { kind: string } }> };
  const only = (...kinds: string[]) => JSON.stringify({ ...office, features: office.features.filter((f) => kinds.includes(f.properties.kind)) });

  it('walls and doors only: the rooms are found', async () => {
    const { plan, warnings } = await importBuilding(textFile('walls.geojson', only('wall', 'door')));
    expect(plan.areas.length).toBe(7);
    expect(warnings.join('\n')).toMatch(/7 were found/);
    const check = checkBuilding(plan);
    expect(check.ok).toBe(true);
    expect(check.summary!.rooms).toBe(7);
  });

  it('walls drawn through a door with no door feature close it off', async () => {
    const { plan } = await importBuilding(textFile('walls.geojson', only('wall')));
    expect(checkBuilding(plan).summary!.rooms).toBe(1);
  });

  it('walls as lines with a thickness work like wall polygons; their gaps are doors', async () => {
    const lines = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { kind: 'wall', thickness: 0.2 }, geometry: { type: 'LineString', coordinates: [[0, 0], [8, 0], [8, 6], [0, 6], [0, 3.6]] } },
        { type: 'Feature', properties: { kind: 'wall', thickness: 0.2 }, geometry: { type: 'LineString', coordinates: [[0, 2.6], [0, 0]] } },
        { type: 'Feature', properties: { kind: 'wall' }, geometry: { type: 'MultiLineString', coordinates: [[[4, 0], [4, 2.5]], [[4, 3.5], [4, 6]]] } },
      ],
    };
    const { plan } = await importBuilding(textFile('lines.geojson', JSON.stringify(lines)));
    const check = checkBuilding(plan);
    expect(check.ok).toBe(true);
    expect(check.summary!.rooms).toBe(2);
    expect(check.summary!.entrance).toBe(true);
  });

  it('keeps a 2 m corridor and hall 2 m wide, and the shipped cut of a plan without `fit`', async () => {
    const { plan } = await importBuilding(textFile('clinic.geojson', readFileSync('tests/fixtures/crash-team/plans/clinic.geojson', 'utf8')));
    expect(plan.fit).toBe('widths');
    // Runs of open cells down one column: the rooms and the corridor between them.
    const runs = (p: typeof plan, col: number) => {
      const g = planToBuilding(p, { furniture: false })!.spec.floors[0]!;
      return Array.from({ length: g.d }, (_, z) => (g.cells[z * g.w + col] === 1 ? '#' : '.')).join('').split('#').filter(Boolean).map((s) => s.length);
    };
    expect(runs(plan, 2)).toEqual([5, 2, 5]);
    expect(runs({ ...plan, fit: undefined }, 2)).toEqual([5, 1, 5]);
    expect(checkBuilding(plan).summary!.rooms).toBe(6);
    // A plan file saved before `fit` existed is brought up to date; a shipped apartment is not.
    const old = await importBuilding(textFile('old.json', JSON.stringify({ ...plan, fit: undefined })));
    expect(old.plan.fit).toBe('widths');
    const shipped = parsePlanSet(JSON.parse(readFileSync(PLAN_SET_PATH, 'utf8'))).plans[0]!;
    expect((await importBuilding(textFile('home.json', JSON.stringify(shipped)))).plan.fit).toBeUndefined();
  });

  it('longitude and latitude are projected to metres', async () => {
    // The office, placed in Zurich: 1 m is about 1/78 600 degree of longitude there.
    const k = 1 / 111_195;
    const deg = JSON.parse(only('wall', 'door', 'room'), (_key, value) => (Array.isArray(value) && typeof value[0] === 'number' ? [8.54 + (value[0] * k) / Math.cos((47.37 * Math.PI) / 180), 47.37 + value[1] * k] : value));
    delete deg.units;
    const { plan, warnings } = await importBuilding(textFile('zurich.geojson', JSON.stringify(deg)));
    expect(warnings.join('\n')).toMatch(/longitude and latitude/);
    const s = checkBuilding(plan).summary!;
    expect(s.rooms).toBe(7);
    expect(Math.abs(s.planSize[0] - 16)).toBeLessThan(0.1);
  });

  it('a real plan exported to GeoJSON imports back to the same building', async () => {
    const set = parsePlanSet(JSON.parse(readFileSync(PLAN_SET_PATH, 'utf8')));
    let same = 0;
    const tried = set.plans.slice(0, 12);
    for (const original of tried) {
      const { plan } = await importBuilding(textFile(`${original.id}.geojson`, planToGeoJson(original)), { id: original.id });
      const a = planToBuilding(original, { furniture: false });
      const b = planToBuilding({ ...plan, fit: undefined }, { furniture: false });
      if (a && b && Buffer.from(a.spec.floors[0]!.cells).equals(Buffer.from(b.spec.floors[0]!.cells))) same += 1;
    }
    // Coordinates are rounded to millimetres on the way, which may move a cut by one 5 cm step on a rare plan.
    expect(same).toBeGreaterThanOrEqual(tried.length - 1);
  });
});

describe('refusals a person can act on', () => {
  it('not JSON, no kinds, no features', async () => {
    await refused(textFile('a.geojson', '{"type": "FeatureCollection", "features": [}'), /not valid JSON/);
    await refused(textFile('a.geojson', JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } }] })), /"kind" property/);
    await refused(textFile('a.geojson', '{"type": "FeatureCollection", "features": []}'), /no features/);
  });

  it('a plan in millimetres not marked as such is too wide, and the message says to check units', async () => {
    const office = readFileSync('public/buildings/office.geojson', 'utf8');
    const mm = JSON.parse(office, (_key, value) => (Array.isArray(value) && typeof value[0] === 'number' ? [value[0] * 1000, value[1] * 1000] : value));
    delete mm.units;
    await refused(textFile('mm.geojson', JSON.stringify(mm)), /check its units/);
    mm.units = 'mm';
    expect(checkBuilding((await importBuilding(textFile('mm.geojson', JSON.stringify(mm)))).plan).summary!.rooms).toBe(7);
  });

  it('an outer wall with a gap too wide to bridge, and no rooms', async () => {
    const walls = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { kind: 'wall' }, geometry: { type: 'LineString', coordinates: [[3, 0], [0, 0], [0, 5], [6, 5], [6, 0]] } }] };
    await refused(textFile('open.geojson', JSON.stringify(walls)), /no enclosed room/);
  });

  it('a binary DXF, a DXF without entities, an unknown file', async () => {
    await refused(textFile('a.dxf', 'AutoCAD Binary DXF\r\n\x1a\0'), /binary DXF/);
    await refused(textFile('a.dxf', '0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n'), /no entities/);
    await refused(textFile('notes.txt', 'hello'), /cannot tell what/);
  });

  it('a map.yaml without its image, or with a bad resolution', async () => {
    await refused(sample('office-map.yaml'), /which was not given/);
    expect(() => parseMapYaml('image: m.pgm\nresolution: 0\n')).toThrow(/resolution/);
    expect(() => parseMapYaml('resolution: 0.05\n')).toThrow(/image/);
  });

  it('damaged images', async () => {
    expect(() => decodePgm(new TextEncoder().encode('P5\n10 10\n255\n\0\0'))).toThrow(/cut short/);
    await expect(decodePng(readFileSync('public/buildings/office-map.png').subarray(0, 60))).rejects.toBeInstanceOf(ImportError);
  });
});

describe('formats and names', () => {
  it('tells formats apart by name and content', () => {
    expect(detectFormat(sample('office.geojson'))).toBe('geojson');
    expect(detectFormat(sample('office.dxf'))).toBe('dxf');
    expect(detectFormat(sample('office-map.png'))).toBe('occupancy');
    expect(detectFormat(sample('office-map.pgm'))).toBe('occupancy');
    expect(detectFormat(textFile('x.json', '{"type":"FeatureCollection","features":[]}'))).toBe('geojson');
    expect(detectFormat(textFile('x.json', '{"id":"a","areas":[],"walls":[]}'))).toBe('plan');
    expect(detectFormat(textFile('drawing', '0\nSECTION\n2\nENTITIES\n'))).toBe('dxf');
    expect(detectFormat(textFile('drawing', ' 0\r\nSECTION\r\n'))).toBe('dxf');
    expect(detectFormat(textFile('map', '# saved\nimage: map.pgm\nresolution: 0.05\n'))).toBe('occupancy');
    expect(detectFormat(textFile('notes', 'hello'))).toBeNull();
    expect(idFromName('C:\\plans\\My Flat (v2).dxf')).toBe('mine-my-flat-v2');
    expect(idFromName('--a--b--.json')).toBe('mine-a-b');
    expect(idFromName('---.dxf')).toBe('mine-building');
  });

  it('reads hostile names and headers in linear time', () => {
    const t0 = performance.now();
    expect(idFromName(`${'-'.repeat(200_000)}x`)).toBe('mine-x');
    expect(detectFormat(textFile('drawing', `0${'\n'.repeat(4000)}`))).toBeNull();
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('a plan record imports as it is', async () => {
    const { plan } = await importBuilding(sample('office.geojson'));
    const again = await importBuilding(textFile('office.json', JSON.stringify(plan)));
    expect(again.format).toBe('plan');
    expect(again.plan).toEqual(plan);
  });

  it('decodes palette, grey + alpha and RGBA PNGs', async () => {
    const png = (color: number, depth: number, rows: number[][], extra: Array<[string, number[]]> = []) => {
      const crc = (b: Buffer) => {
        let c = ~0;
        for (const v of b) {
          c ^= v;
          for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
        }
        return ~c >>> 0;
      };
      const chunk = (type: string, body: Buffer) => {
        const out = Buffer.alloc(12 + body.length);
        out.writeUInt32BE(body.length, 0);
        out.write(type, 4, 'ascii');
        body.copy(out, 8);
        out.writeUInt32BE(crc(out.subarray(4, 8 + body.length)), 8 + body.length);
        return out;
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(2, 0);
      ihdr.writeUInt32BE(rows.length, 4);
      ihdr[8] = depth;
      ihdr[9] = color;
      const raw = Buffer.from(rows.flatMap((r) => [0, ...r]));
      return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...extra.map(([t, b]) => chunk(t, Buffer.from(b))), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
    };
    // 2 × 1 palette image, 1 bit: black, white.
    const pal = await decodePng(png(3, 1, [[0b01000000]], [['PLTE', [0, 0, 0, 255, 255, 255]]]));
    expect([...pal.grey]).toEqual([0, 255]);
    const ga = await decodePng(png(4, 8, [[10, 255, 200, 0]]));
    expect([...ga.grey]).toEqual([10, 200]);
    expect([...ga.alpha!]).toEqual([255, 0]);
    const rgba = await decodePng(png(6, 8, [[30, 60, 90, 255, 255, 255, 255, 255]]));
    expect([...rgba.grey]).toEqual([60, 255]);
  });
});

describe('raster tools', () => {
  it('traces an L-shaped room to its six corners', () => {
    const grid = makeGrid(0, 0, 4, 4, 0.5);
    const labels = new Int32Array(grid.w * grid.h).fill(-1);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (x < 3 || y < 3) labels[y * 8 + x] = 0;
    expect(traceRegion(grid, labels, 0)).toEqual([0, 0, 4, 0, 4, 1.5, 1.5, 1.5, 1.5, 4, 0, 4]);
  });

  it('finds how far a map is turned, and turning it back lines the walls up as rectangles', () => {
    const grid = makeGrid(-6, -6, 6, 6, 0.05);
    for (const r of [rect(-4, -3, 4, -2.85), rect(-4, 2.85, 4, 3), rect(-4, -3, -3.85, 3), rect(3.85, -3, 4, 3)]) paintPolygon(grid, r, [], WALL);
    const turned = rotateGrid(grid, (17 * Math.PI) / 180);
    const angle = wallRotation(turned);
    expect(Math.abs((angle * 180) / Math.PI + 17)).toBeLessThan(0.6);
    const back = rotateGrid(turned, angle);
    const long = wallRectangles(back).filter((r) => Math.max(r[2]! - r[0]!, r[5]! - r[1]!) > 5);
    expect(long.length).toBe(4);
  });

  it('splits two rooms joined by a doorway and leaves the outside out', () => {
    const grid = makeGrid(0, 0, 10, 6, 0.05);
    for (const r of [rect(1, 1, 9, 1.1), rect(1, 4.9, 9, 5), rect(1, 1, 1.1, 5), rect(8.9, 1, 9, 5), rect(5, 1, 5.1, 2.5), rect(5, 3.4, 5.1, 5)]) paintPolygon(grid, r, [], WALL);
    markOutside(grid);
    expect(segmentRooms(grid, 0.45, 1).rooms).toBe(2);
  });
});
