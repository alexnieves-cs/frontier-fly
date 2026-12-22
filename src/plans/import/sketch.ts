/**
 * The step every importer ends with: a "sketch" (walls, doors, windows and, if the file had them, rooms, in
 * metres, in any orientation) becomes a plan record the converter reads (src/plans/types.ts): turned so the
 * walls run along the axes, rooms found where the file gave none, moved to the origin, and checked.
 */
import { axisAlignedShare, dominantRotation, ringArea, ringBox, rotateRing } from '../geometry';
import type { PlanArea, PlanRecord } from '../types';
import { MAX_PLAN_EXTENT_M, planRecordIssues } from '../validate';
import { findDoorways, fitResolution, makeGrid, markOutside, paintPolygon, segmentRooms, simplifyRing, traceRegion, wallRectangles, WALL } from './raster';

/** A polygon with optional holes (a wall drawn as one outline around several rooms has holes). */
export interface Polygon {
  outer: number[];
  holes?: number[][];
}

/** A text label in the plan (a room name in a DXF), used to name the room it sits in. */
export interface PlanLabel {
  x: number;
  y: number;
  text: string;
}

export interface Sketch {
  walls: Polygon[];
  doors: number[][];
  windows: number[][];
  rooms: PlanArea[];
  labels?: PlanLabel[];
}

export interface SketchOptions {
  /** The plan's id (also its building seed). */
  id: string;
  /** Where it came from, kept in the record's source. */
  format: string;
  file: string;
  /** Narrowest gap (m) read as a corridor rather than a doorway when rooms are found. Default 0.9. */
  doorWidth?: number;
}

/** A file that cannot become a plan: `issues` says why, in words a person can act on. */
export class ImportError extends Error {
  override name = 'ImportError';
  constructor(
    message: string,
    readonly issues: string[] = [message],
  ) {
    super(message);
  }
}

/** Below this share of wall length on an axis, the plan is turned to line its walls up. */
const ALIGNED_SHARE = 0.95;
/** A wall at most this thick is used as drawn; a thicker one with holes or a sparse outline is cut into rectangles. */
const THIN_WALL = 0.6;
/** Rooms found in a plan: no seed smaller than this (m²). */
const MIN_SEED_AREA = 1;
/** Openings in the outer walls up to this wide (m) are bridged when the outside is told from the inside. */
const ENTRANCE_GAP = 1.6;
/** Most corners kept on a found room's outline. */
const MAX_ROOM_POINTS = 400;
/** Resolution (m) at which outlines are cut into rectangles and rooms are found. */
const WORK_RES = 0.05;
/** The most walls a plan may hold (src/plans/validate.ts allows 2000). */
const MAX_WALLS = 2000;

const round = (v: number) => Math.round(v * 1000) / 1000;

/** Axis-aligned rectangles covering a polygon (and leaving out its holes), on a `res` grid. */
export function polygonRectangles(poly: Polygon, res = WORK_RES): number[][] {
  const b = ringBox(poly.outer);
  const r = fitResolution(b.x1 - b.x0 + 2 * res, b.y1 - b.y0 + 2 * res, res);
  const grid = makeGrid(b.x0 - r, b.y0 - r, b.x1 + r, b.y1 + r, r);
  paintInterior(grid, poly);
  return wallRectangles(grid);
}

/** Paint a polygon's inside only (no edge stamping): rectangles from it keep the drawn size. */
function paintInterior(grid: ReturnType<typeof makeGrid>, poly: Polygon): void {
  const { w, h, res, x0, y0, data } = grid;
  const holes = poly.holes ?? [];
  for (let iy = 0; iy < h; iy++) {
    const y = y0 + (iy + 0.5) * res;
    for (let ix = 0; ix < w; ix++) {
      const x = x0 + (ix + 0.5) * res;
      if (inside(poly.outer, x, y) && !holes.some((hole) => inside(hole, x, y))) data[iy * w + ix] = WALL;
    }
  }
}

function inside(ring: number[], x: number, y: number): boolean {
  let c = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2]!;
    const yi = ring[i * 2 + 1]!;
    const xj = ring[j * 2]!;
    const yj = ring[j * 2 + 1]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** A wall polygon the converter can read as drawn: no holes, and thin, or nearly filling its box. */
function usableAsDrawn(poly: Polygon): boolean {
  if (poly.holes && poly.holes.length) return false;
  const b = ringBox(poly.outer);
  const bw = b.x1 - b.x0;
  const bh = b.y1 - b.y0;
  if (Math.min(bw, bh) <= THIN_WALL) return true;
  return ringArea(poly.outer) >= 0.5 * bw * bh;
}

/** A thin rectangle `thickness` wide along the segment a-b, lengthened by half the thickness at both ends. */
export function segmentRectangle(ax: number, ay: number, bx: number, by: number, thickness: number, extend = true): number[] {
  const len = Math.hypot(bx - ax, by - ay);
  if (len < 1e-9) {
    const t = thickness / 2;
    return [ax - t, ay - t, ax + t, ay - t, ax + t, ay + t, ax - t, ay + t];
  }
  const ux = (bx - ax) / len;
  const uy = (by - ay) / len;
  const t = thickness / 2;
  const e = extend ? t : 0;
  const sx = ax - ux * e;
  const sy = ay - uy * e;
  const ex = bx + ux * e;
  const ey = by + uy * e;
  // Normal to the left of a-b.
  const nx = -uy * t;
  const ny = ux * t;
  return [sx - nx, sy - ny, ex - nx, ey - ny, ex + nx, ey + ny, sx + nx, sy + ny];
}

/** A polyline's segments as thin wall rectangles. */
export function polylineWalls(points: number[], closed: boolean, thickness: number): Polygon[] {
  const out: Polygon[] = [];
  const n = points.length / 2;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    out.push({ outer: segmentRectangle(points[i * 2]!, points[i * 2 + 1]!, points[j * 2]!, points[j * 2 + 1]!, thickness) });
  }
  return out;
}

/** Room names from labels: a label inside a room names it (upper case, spaces to underscores, as the shipped plans). */
function nameRooms(rooms: PlanArea[], labels: PlanLabel[]): void {
  for (const label of labels) {
    const room = rooms.find((r) => r.type === 'ROOM' && inside(r.poly, label.x, label.y));
    const name = label.text
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64);
    if (room && name) room.type = name;
  }
}

/**
 * Rooms and doorways of a plan that gave none: walls (and any doors) drawn into a 5 cm grid, the outside
 * flooded in from the edges (bridging an entrance drawn as a gap), the space left split into rooms
 * (raster.ts segmentRooms) and traced into outlines, and the openings where rooms meet read as doors.
 */
function findRooms(walls: Polygon[], doors: number[][], doorWidth: number): { rooms: PlanArea[]; doorways: number[][] } {
  const boxes = walls.map((p) => ringBox(p.outer));
  const x0 = Math.min(...boxes.map((b) => b.x0)) - 1;
  const y0 = Math.min(...boxes.map((b) => b.y0)) - 1;
  const x1 = Math.max(...boxes.map((b) => b.x1)) + 1;
  const y1 = Math.max(...boxes.map((b) => b.y1)) + 1;
  const res = fitResolution(x1 - x0, y1 - y0, WORK_RES);
  const grid = makeGrid(x0, y0, x1, y1, res);
  for (const p of walls) paintPolygon(grid, p.outer, p.holes ?? [], WALL);
  // Doors close their gap while rooms are found, so rooms split at doors.
  for (const d of doors) paintPolygon(grid, d, [], WALL);
  markOutside(grid, ENTRANCE_GAP);
  const { labels, rooms } = segmentRooms(grid, doorWidth / 2, MIN_SEED_AREA);
  const out: PlanArea[] = [];
  for (let k = 0; k < rooms; k++) {
    const ring = simplifyRing(traceRegion(grid, labels, k), MAX_ROOM_POINTS, res);
    if (ring.length >= 6) out.push({ type: 'ROOM', poly: ring });
  }
  return { rooms: out, doorways: doors.length ? [] : findDoorways(grid, labels, true) };
}

/** Turn every ring of the sketch by `angle` about the origin. */
function rotateSketch(s: Sketch, angle: number): Sketch {
  const rot = (r: number[]) => rotateRing(r, angle);
  return {
    walls: s.walls.map((p) => ({ outer: rot(p.outer), ...(p.holes ? { holes: p.holes.map(rot) } : {}) })),
    doors: s.doors.map(rot),
    windows: s.windows.map(rot),
    rooms: s.rooms.map((a) => ({ type: a.type, poly: rot(a.poly) })),
    ...(s.labels
      ? {
          labels: s.labels.map((l) => {
            const [x, y] = rot([l.x, l.y]);
            return { text: l.text, x: x!, y: y! };
          }),
        }
      : {}),
  };
}

function finite(ring: number[]): boolean {
  return ring.length >= 6 && ring.length % 2 === 0 && ring.every(Number.isFinite);
}

/**
 * A sketch as a plan record: turned to the axes, rooms found if none were given, moved so its lower-left
 * corner is the origin, rounded to millimetres and checked (src/plans/validate.ts). Throws an ImportError
 * naming what is missing or wrong. `warnings` collects what was guessed.
 */
export function sketchToPlan(input: Sketch, opts: SketchOptions, warnings: string[]): PlanRecord {
  let s: Sketch = {
    walls: input.walls.filter((p) => finite(p.outer)).map((p) => ({ outer: p.outer, ...(p.holes?.length ? { holes: p.holes.filter(finite) } : {}) })),
    doors: input.doors.filter(finite),
    windows: input.windows.filter(finite),
    rooms: input.rooms.filter((a) => finite(a.poly)),
    ...(input.labels ? { labels: input.labels } : {}),
  };
  if (s.walls.length === 0 && s.rooms.length === 0) throw new ImportError('found no walls and no rooms in the file');
  const all = [...s.walls.map((p) => p.outer), ...s.rooms.map((a) => a.poly), ...s.doors, ...s.windows];
  const box = all.map(ringBox).reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }));
  if (!(box.x1 - box.x0 <= MAX_PLAN_EXTENT_M && box.y1 - box.y0 <= MAX_PLAN_EXTENT_M)) {
    throw new ImportError(`the plan is ${(box.x1 - box.x0).toFixed(0)} × ${(box.y1 - box.y0).toFixed(0)} m, wider than ${MAX_PLAN_EXTENT_M} m: check its units`);
  }
  // Move near the origin first, so turning and rounding work on small numbers.
  const shift = (r: number[]) => r.map((v, i) => v - (i % 2 === 0 ? box.x0 : box.y0));
  s = {
    walls: s.walls.map((p) => ({ outer: shift(p.outer), ...(p.holes ? { holes: p.holes.map(shift) } : {}) })),
    doors: s.doors.map(shift),
    windows: s.windows.map(shift),
    rooms: s.rooms.map((a) => ({ type: a.type, poly: shift(a.poly) })),
    ...(s.labels ? { labels: s.labels.map((l) => ({ text: l.text, x: l.x - box.x0, y: l.y - box.y0 })) } : {}),
  };

  const guide = s.walls.length ? s.walls.map((p) => p.outer) : s.rooms.map((a) => a.poly);
  let rotation = 0;
  if (axisAlignedShare(guide) < ALIGNED_SHARE) {
    rotation = dominantRotation(guide);
    s = rotateSketch(s, rotation);
    warnings.push(`turned the plan ${((rotation * 180) / Math.PI).toFixed(1)}° so its walls run along the axes`);
  }

  const walls: number[][] = [];
  for (const p of s.walls) {
    if (usableAsDrawn(p)) walls.push(p.outer);
    else walls.push(...polygonRectangles(p));
  }
  if (walls.length > MAX_WALLS) throw new ImportError(`the plan has ${walls.length} wall pieces, more than ${MAX_WALLS}: simplify the drawing or split it into smaller plans`);

  let rooms = s.rooms;
  let doors = s.doors;
  // Without rooms, or without doors (the converter needs a door to keep a gap in a wall open), read them off a raster.
  if (s.walls.length && (rooms.length === 0 || doors.length === 0)) {
    const found = findRooms(s.walls, s.doors, opts.doorWidth ?? 0.9);
    if (rooms.length === 0) {
      rooms = found.rooms;
      if (rooms.length) warnings.push(`the file names no rooms, so ${rooms.length} were found from the walls`);
    }
    if (doors.length === 0 && found.doorways.length) {
      doors = found.doorways;
      warnings.push(`the file has no doors, so ${doors.length} gaps in the walls were read as doors`);
    }
  }
  if (rooms.length === 0) {
    throw new ImportError('found no enclosed room', [
      'found no enclosed room: the walls leave a gap to the outside, or no space between them is at least 1 m²',
      'close the outer walls (draw the entrance as a door), or add room polygons',
    ]);
  }
  if (s.labels?.length) nameRooms(rooms, s.labels);

  const b2 = [...walls, ...rooms.map((a) => a.poly)].map(ringBox).reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: 0, y1: 0 }));
  const place = (r: number[]) => r.map((v, i) => round(v - (i % 2 === 0 ? b2.x0 : b2.y0)));
  const plan: PlanRecord = {
    id: opts.id,
    split: 'eval',
    source: { dataset: `imported ${opts.format}`, site: 0, building: 0, floor: 0, apartment: opts.file.slice(0, 120) },
    rotation: Math.round(rotation * 1e6) / 1e6,
    areas: rooms.map((a) => ({ type: a.type.slice(0, 64) || 'ROOM', poly: place(a.poly) })),
    walls: walls.map(place),
    doors: doors.map(place),
    windows: s.windows.map(place),
    fit: 'widths',
  };
  const issues = planRecordIssues(plan);
  if (issues.length) throw new ImportError(`the plan is not usable: ${issues[0]}`, issues);
  return plan;
}
