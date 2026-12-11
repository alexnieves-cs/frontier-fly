// Writes the sample buildings in public/buildings/: one small office drawn three ways, as a person would bring
// it. The site offers them as examples, the tests import every one, and docs/BUILDINGS.md walks through them.
// They are made here from one geometry, so they are this project's own work (MIT), free to copy.
//
//   npm run plans:samples
//
//   office.geojson        walls, doors, windows and named rooms in metres
//   office.dxf            wall faces as LINEs (gaps at the doors) in millimetres, turned 12°, rooms named by TEXT
//   office-map.yaml/.pgm  a ROS occupancy map at 5 cm, turned 20°, with scan specks, as SLAM would save it
//   office-map.png        the same map as a PNG
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { planToGeoJson } from '../../src/plans/import';
import { RNG } from '../../src/shared/rng';

const OUT = 'public/buildings';
const rect = (x0: number, y0: number, x1: number, y1: number) => [x0, y0, x1, y0, x1, y1, x0, y1];

// A 16 × 10 m office: a 1.5 m corridor east-west, three rooms each side, the entrance at the west end.
const T = 0.25; // exterior wall
const walls = [
  rect(0, 0, 16, T),
  rect(0, 10 - T, 16, 10),
  rect(0, 0, T, 10),
  rect(16 - T, 0, 16, 10),
  rect(T, 4.1, 16 - T, 4.25),
  rect(T, 5.75, 16 - T, 5.9),
  rect(4.925, T, 5.075, 4.1),
  rect(9.925, T, 10.075, 4.1),
  rect(5.925, 5.9, 6.075, 10 - T),
  rect(10.925, 5.9, 11.075, 10 - T),
];
const door = (cx: number, y0: number, y1: number) => rect(cx - 0.45, y0, cx + 0.45, y1);
const doors = [door(2.5, 4.1, 4.25), door(7.5, 4.1, 4.25), door(13, 4.1, 4.25), door(3, 5.75, 5.9), door(8.5, 5.75, 5.9), door(13.5, 5.75, 5.9), rect(0, 4.5, T, 5.5)];
const windows = [rect(1.5, 0, 3.5, T), rect(6.5, 0, 8.5, T), rect(12, 0, 14, T), rect(2, 10 - T, 4, 10), rect(7.5, 10 - T, 9.5, 10), rect(12.5, 10 - T, 14.5, 10)];
const rooms = [
  { type: 'OFFICE', poly: rect(T, T, 4.925, 4.1) },
  { type: 'MEETING_ROOM', poly: rect(5.075, T, 9.925, 4.1) },
  { type: 'STORAGE', poly: rect(10.075, T, 16 - T, 4.1) },
  { type: 'KITCHEN', poly: rect(T, 5.9, 5.925, 10 - T) },
  { type: 'OFFICE', poly: rect(6.075, 5.9, 10.925, 10 - T) },
  { type: 'BATHROOM', poly: rect(11.075, 5.9, 16 - T, 10 - T) },
  { type: 'CORRIDOR', poly: rect(T, 4.25, 16 - T, 5.75) },
];
const labels: Array<[string, number, number]> = rooms.map((r) => [r.type.replace(/_/g, ' ').toLowerCase(), (r.poly[0]! + r.poly[2]!) / 2, (r.poly[1]! + r.poly[5]!) / 2]);

mkdirSync(OUT, { recursive: true });

// GeoJSON: the plan record's own export.
writeFileSync(`${OUT}/office.geojson`, planToGeoJson({ id: 'office', walls, doors, windows, areas: rooms }));

// DXF: each wall as its face lines, with gaps where the doors are, in millimetres, turned 12° about the origin.
const turn = (12 * Math.PI) / 180;
const mm = (x: number, y: number) => [Math.round((x * Math.cos(turn) - y * Math.sin(turn)) * 1000), Math.round((x * Math.sin(turn) + y * Math.cos(turn)) * 1000)];
const lines: string[] = [];
const line = (layer: string, ax: number, ay: number, bx: number, by: number) => {
  const [x1, y1] = mm(ax, ay);
  const [x2, y2] = mm(bx, by);
  lines.push('0', 'LINE', '8', layer, '10', String(x1), '20', String(y1), '30', '0', '11', String(x2), '21', String(y2), '31', '0');
};
/** The two long faces of an axis-aligned wall rectangle, cut where openings cross it, plus its end caps. */
function faces(r: number[], openings: number[][]): void {
  const [x0, y0, x1, , , y1] = r as [number, number, number, number, number, number];
  const horizontal = x1 - x0 >= y1 - y0;
  const along = horizontal ? [x0, x1] : [y0, y1];
  const cuts = openings
    .filter((o) => (horizontal ? o[1]! >= y0 - 1e-6 && o[5]! <= y1 + 1e-6 : o[0]! >= x0 - 1e-6 && o[2]! <= x1 + 1e-6))
    .map((o) => (horizontal ? [o[0]!, o[2]!] : [o[1]!, o[5]!]))
    .filter(([a, b]) => b! > along[0]! && a! < along[1]!)
    .sort((p, q) => p[0]! - q[0]!);
  let at = along[0]!;
  const pieces: Array<[number, number]> = [];
  for (const [a, b] of cuts) {
    if (a! > at) pieces.push([at, a!]);
    at = Math.max(at, b!);
  }
  if (at < along[1]!) pieces.push([at, along[1]!]);
  for (const [a, b] of pieces) {
    if (horizontal) {
      line('A-WALL', a, y0, b, y0);
      line('A-WALL', a, y1, b, y1);
      line('A-WALL', a, y0, a, y1);
      line('A-WALL', b, y0, b, y1);
    } else {
      line('A-WALL', x0, a, x0, b);
      line('A-WALL', x1, a, x1, b);
      line('A-WALL', x0, a, x1, a);
      line('A-WALL', x0, b, x1, b);
    }
  }
}
for (const w of walls) faces(w, doors);
for (const [text, x, y] of labels) {
  const [tx, ty] = mm(x, y);
  lines.push('0', 'TEXT', '8', 'A-AREA-IDEN', '10', String(tx), '20', String(ty), '30', '0', '40', '200', '1', text);
}
// A door block reference, as CAD drawings have: the importer skips it (the gap is the way through).
lines.push('0', 'INSERT', '8', 'A-DOOR', '2', 'DOOR90', '10', '0', '20', '0', '30', '0');
const dxf = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...lines, '0', 'ENDSEC', '0', 'EOF'];
writeFileSync(`${OUT}/office.dxf`, `${dxf.join('\n')}\n`);

// Occupancy map: 5 cm pixels, the office turned 20°, 1 m of unknown around it, doors open, a few specks.
const RES = 0.05;
const spin = (20 * Math.PI) / 180;
const corners = [
  [0, 0],
  [16, 0],
  [0, 10],
  [16, 10],
].map(([x, y]) => [x! * Math.cos(spin) - y! * Math.sin(spin), x! * Math.sin(spin) + y! * Math.cos(spin)]);
const mx0 = Math.min(...corners.map((c) => c[0]!)) - 1;
const my0 = Math.min(...corners.map((c) => c[1]!)) - 1;
const mx1 = Math.max(...corners.map((c) => c[0]!)) + 1;
const my1 = Math.max(...corners.map((c) => c[1]!)) + 1;
const W = Math.ceil((mx1 - mx0) / RES);
const H = Math.ceil((my1 - my0) / RES);
const within = (r: number[], x: number, y: number) => x >= r[0]! && x <= r[2]! && y >= r[1]! && y <= r[5]!;
const grey = new Uint8Array(W * H);
const rng = new RNG(20261211, 'office-map');
for (let row = 0; row < H; row++) {
  for (let col = 0; col < W; col++) {
    const wx = mx0 + (col + 0.5) * RES;
    const wy = my1 - (row + 0.5) * RES;
    // Back into the office's own frame.
    const x = wx * Math.cos(spin) + wy * Math.sin(spin);
    const y = -wx * Math.sin(spin) + wy * Math.cos(spin);
    let v = 205; // unknown
    const indoor = x > 0 && x < 16 && y > 0 && y < 10;
    if (indoor) {
      const wall = walls.some((r) => within(r, x, y)) && !doors.some((d) => within(d, x, y));
      v = wall ? 0 : 254;
      if (!wall && rng.next() < 0.0015) v = 0; // a scan speck
    }
    grey[row * W + col] = v;
  }
}
const header = `P5\n# frontier-fly sample office map, 5 cm per pixel\n${W} ${H}\n255\n`;
writeFileSync(`${OUT}/office-map.pgm`, Buffer.concat([Buffer.from(header, 'ascii'), Buffer.from(grey)]));
writeFileSync(
  `${OUT}/office-map.yaml`,
  `# A ROS map_server map of the sample office (5 cm per pixel), turned 20 degrees as a robot's SLAM map would be.\nimage: office-map.pgm\nmode: trinary\nresolution: 0.05\norigin: [${mx0.toFixed(3)}, ${my0.toFixed(3)}, 0.0]\nnegate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.196\n`,
);

// The same map as an 8-bit grey PNG.
function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}
function chunk(type: string, body: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'ascii');
  Buffer.from(body).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 0; // grey
const raw = Buffer.alloc(H * (W + 1));
for (let row = 0; row < H; row++) {
  raw[row * (W + 1)] = row % 2 === 0 ? 0 : 2; // filters none and up, so the decoder's paths are exercised
  for (let col = 0; col < W; col++) {
    const v = grey[row * W + col]!;
    raw[row * (W + 1) + 1 + col] = row % 2 === 0 ? v : (v - grey[(row - 1) * W + col]!) & 0xff;
  }
}
writeFileSync(`${OUT}/office-map.png`, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())]));
console.log(`wrote ${OUT}: office.geojson, office.dxf, office-map.yaml/.pgm/.png (${W} × ${H} px)`);
