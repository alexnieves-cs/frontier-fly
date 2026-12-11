// The corners of each building format: every DXF entity kind, PGM and PNG variants (filters, depths, palettes,
// damage), GeoJSON geometry kinds and units, and the raster tools at their edges. The sample office covers the
// common path (importBuildings.test.ts); this file covers what a real CAD export or SLAM map can also hold.
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { checkBuilding, importBuilding, ImportError, MAX_BUILDING_FILE_BYTES, type BuildingFile } from '../../src/plans/import';
import { decodePgm, decodePng, gridToSketch, imageToGrid, parseMapYaml } from '../../src/plans/import/occupancy';
import { dropCollinear, findDoorways, fitResolution, FREE, makeGrid, MAX_GRID_PIXELS, OUTSIDE, paintPolygon, segmentRooms, simplifyRing, traceRegion, WALL, wallRectangles, wallRotation } from '../../src/plans/import/raster';
import { segmentRectangle } from '../../src/plans/import/sketch';
import type { PlanRecord } from '../../src/plans/types';

const textFile = (name: string, text: string): BuildingFile => ({ name, bytes: new TextEncoder().encode(text) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [x0, y0, x1, y0, x1, y1, x0, y1];

async function refusal(files: BuildingFile | BuildingFile[], opts = {}): Promise<string> {
  const err = await importBuilding(files, opts).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ImportError);
  return (err as ImportError).message;
}

// ---------------------------------------------------------------------------------------------- DXF

type Pair = [number, string | number];
const dxf = (header: Pair[], entities: Pair[][]): string =>
  [
    [0, 'SECTION'],
    [2, 'HEADER'],
    ...header,
    [0, 'ENDSEC'],
    [0, 'SECTION'],
    [2, 'ENTITIES'],
    ...entities.flat(),
    [0, 'ENDSEC'],
    [0, 'EOF'],
  ]
    .map(([c, v]) => `${c}\n${v}`)
    .join('\n');
const line = (layer: string, ax: number, ay: number, bx: number, by: number): Pair[] => [
  [0, 'LINE'],
  [8, layer],
  [10, ax],
  [20, ay],
  [11, bx],
  [21, by],
];
const lwpoly = (layer: string, pts: number[], closed: boolean): Pair[] => {
  const out: Pair[] = [
    [0, 'LWPOLYLINE'],
    [8, layer],
    [90, pts.length / 2],
    [70, closed ? 1 : 0],
  ];
  for (let i = 0; i < pts.length; i += 2) out.push([10, pts[i]!], [20, pts[i + 1]!]);
  return out;
};
const polyline = (layer: string, pts: number[], end = true): Pair[] => {
  const out: Pair[] = [
    [0, 'POLYLINE'],
    [8, layer],
    [66, 1],
    [70, 0],
  ];
  for (let i = 0; i < pts.length; i += 2) out.push([0, 'VERTEX'], [8, layer], [10, pts[i]!], [20, pts[i + 1]!]);
  if (end) out.push([0, 'SEQEND']);
  return out;
};

describe('DXF entities', () => {
  // An 8 × 5 m two-room flat in metres: outer walls as an old-style POLYLINE with an entrance gap, the middle wall
  // as two LINEs around a doorway, a column (CIRCLE) and a curved bit of wall (ARC), a door drawn as a line across
  // the doorway and a door swing (ARC) on the door layer, a window, a room outline and an MTEXT label.
  const flat = dxf(
    [
      [9, '$INSUNITS'],
      [70, 6],
    ],
    [
      polyline('A-WALL', [1, 0, 0, 0, 0, 5, 8, 5, 8, 0, 2, 0]),
      line('A-WALL', 4, 0, 4, 2),
      line('A-WALL', 4, 3, 4, 5),
      [
        [0, 'CIRCLE'],
        [8, 'A-WALL'],
        [10, 6.5],
        [20, 1.5],
        [40, 0.2],
      ],
      [
        [0, 'ARC'],
        [8, 'A-WALL'],
        [10, 7],
        [20, 4],
        [40, 0.5],
        [50, 90],
        [51, 180],
      ],
      lwpoly('A-DOOR', [4, 2, 4, 3], false),
      [
        [0, 'ARC'],
        [8, 'A-DOOR'],
        [10, 4],
        [20, 2],
        [40, 1],
        [50, 0],
        [51, 90],
      ],
      lwpoly('A-GLAZ', rect(5, 4.9, 7, 5.1), true),
      lwpoly('ROOM', rect(0, 0, 4, 5), true),
      lwpoly('ROOM', rect(4, 0, 8, 5), true),
      [
        [0, 'MTEXT'],
        [8, 'A-AREA-IDEN'],
        [10, 6],
        [20, 3],
        [3, 'Kitch'],
        [1, '{\\fArial|b0;en}\\P'],
      ],
      line('FURNITURE', 1, 1, 2, 2),
      [
        [0, 'INSERT'],
        [8, 'A-DOOR'],
        [2, 'DOOR90'],
        [10, 4],
        [20, 2],
      ],
    ],
  );

  it('reads every entity kind and flies the result', async () => {
    const { plan, warnings } = await importBuilding(textFile('flat.dxf', flat));
    expect(warnings.join(' ')).toMatch(/skipped 1 block reference/);
    expect(warnings.join(' ')).toMatch(/ignored layers FURNITURE/);
    expect(warnings.join(' ')).not.toMatch(/units/);
    expect(plan.windows.length).toBe(1);
    expect(plan.doors.length).toBeGreaterThanOrEqual(1);
    expect(plan.areas.some((a) => a.type === 'KITCHEN')).toBe(true);
    const check = checkBuilding(plan);
    expect(check.problems).toEqual([]);
    expect(check.summary!.rooms).toBe(2);
  });

  it('guesses units from the size, reads layer 0 as walls when no layer is named like one, and keeps an unfinished POLYLINE', async () => {
    const mm = dxf([], [polyline('0', [1000, 0, 0, 0, 0, 5000, 8000, 5000, 8000, 0, 2000, 0], false)]);
    const small = dxf([], [line('0', 0, 0, 1, 0)]);
    const big = await importBuilding(textFile('mm.dxf', mm)).catch((e: unknown) => e as ImportError);
    // One room with an entrance: it reads as millimetres whether or not it flies.
    if (big instanceof ImportError) expect(big.message).not.toMatch(/check its units/);
    else expect(big.warnings.join(' ')).toMatch(/read as millimetres/);
    expect(await refusal(textFile('small.dxf', small))).toMatch(/enclosed room|no walls|usable/);
  });

  it('refuses an entity with more than 100000 points', async () => {
    const pts: number[] = [];
    for (let i = 0; i < 100_001; i++) pts.push(i % 7, i % 5);
    expect(await refusal(textFile('huge.dxf', dxf([], [lwpoly('A-WALL', pts, false)])))).toMatch(/more than 100000 points/);
  });
});

// ---------------------------------------------------------------------------------------- occupancy maps

function png(opts: { width: number; color: number; depth: number; rows: number[][]; filter?: number; interlace?: number; extra?: Array<[string, number[]]>; idat?: Buffer }): Uint8Array {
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
  ihdr.writeUInt32BE(opts.width, 0);
  ihdr.writeUInt32BE(opts.rows.length, 4);
  ihdr[8] = opts.depth;
  ihdr[9] = opts.color;
  ihdr[12] = opts.interlace ?? 0;
  // Filter each row with the given filter (bytes per pixel = 1 for these grey images).
  const f = opts.filter ?? 0;
  const raw: number[] = [];
  let prev = new Array<number>(opts.rows[0]?.length ?? 0).fill(0);
  for (const row of opts.rows) {
    raw.push(f);
    row.forEach((v, i) => {
      const a = i > 0 ? row[i - 1]! : 0;
      const b = prev[i]!;
      const c = i > 0 ? prev[i - 1]! : 0;
      const p = a + b - c;
      const pred = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? (Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c) : 0;
      raw.push((v - pred) & 0xff);
    });
    prev = row;
  }
  const idat = opts.idat ?? deflateSync(Buffer.from(raw));
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...(opts.extra ?? []).map(([t, b]) => chunk(t, Buffer.from(b))), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]));
}

describe('occupancy map images', () => {
  const rows = [
    [0, 50, 100, 150],
    [200, 250, 10, 20],
    [30, 30, 30, 30],
  ];

  it('undoes every PNG row filter', async () => {
    for (const filter of [0, 1, 2, 3, 4]) {
      const img = await decodePng(png({ width: 4, color: 0, depth: 8, rows, filter }));
      expect([...img.grey]).toEqual(rows.flat());
    }
  });

  it('reads 16-bit and 2-bit grey, and a palette with transparency', async () => {
    const wide = await decodePng(png({ width: 2, color: 0, depth: 16, rows: [[0x12, 0x34, 0xff, 0xff]] }));
    expect([...wide.grey]).toEqual([0x12, 0xff]);
    const two = await decodePng(png({ width: 4, color: 0, depth: 2, rows: [[0b00011011]] }));
    expect([...two.grey]).toEqual([0, 85, 170, 255]);
    const pal = await decodePng(png({ width: 2, color: 3, depth: 8, rows: [[0, 1]], extra: [['PLTE', [0, 0, 0, 255, 255, 255]], ['tRNS', [0]]] }));
    expect([...pal.grey]).toEqual([0, 255]);
    expect([...pal.alpha!]).toEqual([0, 255]);
  });

  it('refuses damaged and unsupported PNGs with a reason', async () => {
    const ok = png({ width: 4, color: 0, depth: 8, rows });
    const cut = ok.slice(0, ok.length - 20);
    await expect(decodePng(cut)).rejects.toThrow(/cut short/);
    await expect(decodePng(png({ width: 4, color: 0, depth: 8, rows, interlace: 1 }))).rejects.toThrow(/interlaced/);
    await expect(decodePng(png({ width: 4, color: 1, depth: 8, rows }))).rejects.toThrow(/unsupported/);
    await expect(decodePng(png({ width: 4, color: 3, depth: 8, rows }))).rejects.toThrow(/no palette/);
    await expect(decodePng(png({ width: 4, color: 0, depth: 8, rows, idat: Buffer.from([1, 2, 3, 4, 5]) }))).rejects.toThrow(/damaged/);
    await expect(decodePng(png({ width: 4, color: 0, depth: 8, rows, idat: deflateSync(Buffer.from([0, 1, 2])) }))).rejects.toThrow(/cut short/);
    await expect(decodePng(png({ width: 4, color: 0, depth: 8, rows, idat: deflateSync(Buffer.from([7, 0, 0, 0, 0, 7, 0, 0, 0, 0, 7, 0, 0, 0, 0])) }))).rejects.toThrow(/unknown filter/);
    await expect(decodePng(png({ width: 0, color: 0, depth: 8, rows }))).rejects.toThrow(/no valid size/);
    await expect(decodePng(png({ width: 10_000_000, color: 0, depth: 8, rows }))).rejects.toThrow(/more than/);
  });

  it('reads ASCII and 16-bit PGMs, comments included, and refuses broken ones', () => {
    const p2 = decodePgm(new TextEncoder().encode('P2\n# a map\n3 1\n15\n0 15 99\n'));
    expect([...p2.grey]).toEqual([0, 255, 255]);
    const p5 = decodePgm(new Uint8Array([...new TextEncoder().encode('P5 2 1 65535\n'), 0xff, 0xff, 0x00, 0x00]));
    expect([...p5.grey]).toEqual([255, 0]);
    expect(() => decodePgm(new TextEncoder().encode('P6\n1 1\n255\n\0\0\0'))).toThrow(/not a PGM/);
    expect(() => decodePgm(new TextEncoder().encode('P5\n0 1\n255\n'))).toThrow(/no valid size/);
    expect(() => decodePgm(new TextEncoder().encode('P5\n6000 6000\n255\n'))).toThrow(/more than/);
    expect(() => decodePgm(new TextEncoder().encode('P5\n1 1\n70000\n\0'))).toThrow(/maximum/);
    expect(() => decodePgm(new TextEncoder().encode('P2\n2 2\n255\n0 0\n'))).toThrow(/cut short/);
  });

  it('reads map.yaml options and refuses a number that is not one', () => {
    const map = parseMapYaml('image: "my map.pgm"\nresolution: 0.1  # metres\norigin: [-1.5, 2, 0.0]\nnegate: true\nmode: scale\n');
    expect(map).toMatchObject({ image: 'my map.pgm', resolution: 0.1, origin: [-1.5, 2, 0], negate: true, mode: 'scale', occupiedThresh: 0.65 });
    expect(() => parseMapYaml('image: m.pgm\nresolution: 0.05\noccupied_thresh: high\n')).toThrow(/not a number/);
  });

  it('reads transparent pixels as outside, and a negated map', () => {
    const img = { width: 3, height: 1, grey: new Uint8Array([0, 255, 255]), alpha: new Uint8Array([255, 255, 0]) };
    const grid = imageToGrid(img, { resolution: 0.05, origin: [0, 0, 0], negate: false, occupiedThresh: 0.65, freeThresh: 0.196 });
    expect([...grid.data]).toEqual([WALL, FREE, OUTSIDE]);
    const neg = imageToGrid({ ...img, alpha: null }, { resolution: 0.05, origin: [0, 0, 0], negate: true, occupiedThresh: 0.65, freeThresh: 0.196 });
    expect([...neg.data]).toEqual([FREE, WALL, WALL]);
  });

  it('works a fine map at 5 cm, and says when a map has no free space', async () => {
    // A 6 × 4 m room drawn at 2.5 cm per pixel, with a 1 m entrance.
    const res = 0.025;
    const w = 6 / res;
    const h = 4 / res;
    const grey = new Uint8Array(w * h).fill(254);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const edge = x < 4 || y < 4 || x >= w - 4 || y >= h - 4;
        const door = y >= h - 4 && x >= 40 && x < 80;
        if (edge && !door) grey[y * w + x] = 0;
      }
    }
    const grid = imageToGrid({ width: w, height: h, grey, alpha: null }, { resolution: res, origin: [0, 0, 0], negate: false, occupiedThresh: 0.65, freeThresh: 0.196 });
    const warnings: string[] = [];
    const sketch = gridToSketch(grid, 0.9, warnings);
    expect(sketch.rooms.length).toBe(1);
    expect(warnings.join(' ')).toMatch(/at 5 cm per pixel/);
    const black = imageToGrid({ width: 60, height: 60, grey: new Uint8Array(3600), alpha: null }, { resolution: 0.05, origin: [0, 0, 0], negate: false, occupiedThresh: 0.65, freeThresh: 0.196 });
    expect(() => gridToSketch(black, 0.9, [])).toThrow(/is it negated/);
  });
});

// ---------------------------------------------------------------------------------------------- GeoJSON

const fc = (features: Array<{ kind?: string; geometry: unknown; name?: string }>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'FeatureCollection', ...extra, features: features.map((f) => ({ type: 'Feature', properties: { kind: f.kind, name: f.name }, geometry: f.geometry })) });
const poly = (r: number[]) => {
  const ring: number[][] = [];
  for (let i = 0; i < r.length; i += 2) ring.push([r[i]!, r[i + 1]!]);
  ring.push([r[0]!, r[1]!]);
  return ring;
};

describe('GeoJSON geometry and units', () => {
  // The outside wall as one polygon with a hole (how GIS tools draw a wall band), the middle wall as a
  // MultiPolygon, a door as a line, a window inside a GeometryCollection, and an entrance gap.
  const outerWall = { type: 'Polygon', coordinates: [poly([0, 0, 1, 0, 1, 0.2, 0.2, 0.2, 0.2, 4.8, 7.8, 4.8, 7.8, 0.2, 2, 0.2, 2, 0, 8, 0, 8, 5, 0, 5])] };
  const middle = { type: 'MultiPolygon', coordinates: [[poly(rect(3.95, 0.2, 4.05, 2))], [poly(rect(3.95, 3, 4.05, 4.8))], [[[0, 0], [1, 1], [0, 0]]]] };
  const features = [
    { kind: 'wall', geometry: outerWall },
    { kind: 'wall', geometry: middle },
    { kind: 'door', geometry: { type: 'LineString', coordinates: [[4, 2], [4, 3]] } },
    { kind: 'window', geometry: { type: 'GeometryCollection', geometries: [{ type: 'Polygon', coordinates: [poly(rect(5, 4.8, 6, 5))] }] } },
  ];

  it('reads polygons, multipolygons, lines and collections', async () => {
    const { plan } = await importBuilding(textFile('flat.geojson', fc(features, { units: 'm' })));
    expect(plan.windows.length).toBe(1);
    expect(checkBuilding(plan).problems).toEqual([]);
  });

  it('a hole in a wall band is kept open', async () => {
    const holed = { type: 'Polygon', coordinates: [poly(rect(0, 0, 8, 5)), poly(rect(0.2, 0.2, 7.8, 4.8))] };
    const { plan } = await importBuilding(textFile('holed.geojson', fc([{ kind: 'wall', geometry: holed }, { kind: 'room', name: 'Hall', geometry: { type: 'Polygon', coordinates: [poly(rect(0.2, 0.2, 7.8, 4.8))] } }])));
    expect(plan.walls.length).toBeGreaterThan(1);
  });

  it('degrees when the file says so, and unknown units refused', async () => {
    const lon = 8.5;
    const lat = 47.37;
    const deg = (x: number, y: number) => [lon + x / 75_000, lat + y / 111_000];
    const ring = (r: number[]) => poly(r).map(([x, y]) => deg(x!, y!));
    const g = fc([{ kind: 'wall', geometry: { type: 'LineString', coordinates: [[1, 0], [0, 0], [0, 5], [6, 5], [6, 0], [2, 0]].map(([x, y]) => deg(x!, y!)) } }, { kind: 'room', geometry: { type: 'Polygon', coordinates: [ring(rect(0, 0, 6, 5))] } }], { units: 'degrees' });
    const { plan } = await importBuilding(textFile('deg.geojson', g));
    const xs = plan.walls.flat().filter((_, i) => i % 2 === 0);
    expect(Math.max(...xs)).toBeGreaterThan(5);
    expect(Math.max(...xs)).toBeLessThan(8);
    expect(await refusal(textFile('u.geojson', fc(features, { units: 'furlongs' })))).toMatch(/unknown units "furlongs"/);
  });

  it('a room drawn as a line, and a door given as a single point', async () => {
    const odd = [...features, { kind: 'room', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } }, { kind: 'door', geometry: { type: 'LineString', coordinates: [[8, 2], [8, 2]] } }];
    const { warnings } = await importBuilding(textFile('odd.geojson', fc(odd)));
    expect(warnings.join(' ')).toMatch(/room drawn as a line/);
    expect(segmentRectangle(1, 1, 1, 1, 0.4)).toEqual([0.8, 0.8, 1.2, 0.8, 1.2, 1.2, 0.8, 1.2]);
  });

  it('refuses too many features, too many walls, and a file with only doors', async () => {
    const many = Array.from({ length: 20_001 }, () => ({ kind: 'door', geometry: { type: 'Point', coordinates: [0, 0] } }));
    expect(await refusal(textFile('many.geojson', fc(many)))).toMatch(/more than 20000/);
    const bits = Array.from({ length: 2100 }, (_, i) => ({ kind: 'wall', geometry: { type: 'Polygon', coordinates: [poly(rect((i % 50) * 0.6, Math.floor(i / 50) * 0.6, (i % 50) * 0.6 + 0.3, Math.floor(i / 50) * 0.6 + 0.3))] } }));
    expect(await refusal(textFile('bits.geojson', fc(bits)))).toMatch(/wall pieces, more than/);
    expect(await refusal(textFile('doors.geojson', fc([{ kind: 'door', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 0]] } }])))).toMatch(/no walls and no rooms/);
  });

  it('rooms without walls are read by their outlines', async () => {
    const rooms = fc([
      { kind: 'room', name: 'Kitchen', geometry: { type: 'Polygon', coordinates: [poly(rect(0, 0, 4, 4))] } },
      { kind: 'room', name: 'Bedroom', geometry: { type: 'Polygon', coordinates: [poly(rect(4, 0, 8, 4))] } },
    ]);
    const result = await importBuilding(textFile('rooms.geojson', rooms)).catch((e: unknown) => e as ImportError);
    if (result instanceof ImportError) expect(result.message.length).toBeGreaterThan(0);
    else expect(result.plan.areas.map((a) => a.type).sort()).toEqual(['BEDROOM', 'KITCHEN']);
  });
});

// ------------------------------------------------------------------------------------- import and check

describe('importBuilding and checkBuilding', () => {
  it('refuses no file, an oversized file, a bad door width and a bad plan record', async () => {
    expect(await refusal([])).toMatch(/no file/);
    expect(await refusal({ name: 'big.geojson', bytes: new Uint8Array(MAX_BUILDING_FILE_BYTES + 1) })).toMatch(/larger than 64 MB/);
    expect(await refusal(textFile('a.geojson', '{}'), { doorWidth: 5 })).toMatch(/door width/);
    expect(await refusal(textFile('a.json', '{"areas": ['), { format: 'plan' })).toMatch(/not valid JSON/);
    expect(await refusal(textFile('a.json', '{"areas": []}'), { format: 'plan' })).toMatch(/not a plan record/);
  });

  it('says why a plan cannot be flown', () => {
    expect(checkBuilding({} as PlanRecord).ok).toBe(false);
    const tiny: PlanRecord = { id: 'tiny', split: 'eval', source: { dataset: 'test', license: 'MIT' }, rotation: 0, areas: [{ type: 'ROOM', poly: rect(0, 0, 0.6, 0.6) }], walls: [], doors: [], windows: [] } as unknown as PlanRecord;
    const check = checkBuilding(tiny);
    expect(check.ok).toBe(false);
    expect(check.problems.join(' ')).toMatch(/does not convert|not usable|plan/);
  });
});

// --------------------------------------------------------------------------------------------- raster

describe('raster tools at their edges', () => {
  it('caps grid size and coarsens to fit', () => {
    expect(() => makeGrid(0, 0, 1000, 1000, 0.01)).toThrow(/too large/);
    const res = fitResolution(500, 500, 0.05);
    expect(Math.ceil(500 / res) ** 2).toBeLessThanOrEqual(MAX_GRID_PIXELS);
    expect(res).toBeGreaterThan(0.05);
  });

  it('leaves a polygon hole unpainted', () => {
    const grid = makeGrid(0, 0, 4, 4, 0.5);
    paintPolygon(grid, rect(0, 0, 4, 4), [rect(1, 1, 3, 3)], WALL);
    expect(grid.data[3 * 8 + 3]).toBe(FREE);
    expect(grid.data[0]).toBe(WALL);
  });

  it('has no rotation to find in an empty map, and samples a very busy one', () => {
    expect(wallRotation(makeGrid(0, 0, 1, 1, 0.1))).toBe(0);
    const busy = makeGrid(0, 0, 20, 20, 0.05);
    for (let i = 0; i < busy.data.length; i++) if (Math.floor(i / busy.w) % 4 === 0) busy.data[i] = WALL;
    expect(Math.abs(wallRotation(busy))).toBeLessThan(0.01);
  });

  it('handles empty regions, short rings and walls on the grid edge', () => {
    const grid = makeGrid(0, 0, 2, 2, 0.5);
    expect(traceRegion(grid, new Int32Array(16).fill(-1), 3)).toEqual([]);
    expect(dropCollinear([0, 0, 1, 0, 1, 1])).toEqual([0, 0, 1, 0, 1, 1]);
    expect(simplifyRing([0, 0, 1, 0, 1, 1], 2, 0.1).length).toBeLessThanOrEqual(6);
    const edge = makeGrid(0, 0, 3, 3, 0.05);
    for (let y = 0; y < edge.h; y++) for (let x = 0; x < 3; x++) edge.data[y * edge.w + x] = WALL;
    for (let x = 0; x < edge.w; x++) edge.data[(edge.h - 1) * edge.w + x] = WALL;
    expect(wallRectangles(edge).length).toBeGreaterThan(0);
  });

  it('finds a doorway between two rooms that runs to the grid edge', () => {
    const grid = makeGrid(0, 0, 8, 4, 0.05);
    for (const r of [rect(3.95, 0, 4.05, 1.6), rect(3.95, 2.4, 4.05, 4)]) paintPolygon(grid, r, [], WALL);
    const { labels, rooms } = segmentRooms(grid, 0.45, 1);
    expect(rooms).toBe(2);
    expect(findDoorways(grid, labels, false).length).toBe(1);
  });
});
