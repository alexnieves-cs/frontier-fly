/**
 * GeoJSON floor plans (docs/BUILDINGS.md has the format). A FeatureCollection whose features carry a `kind`
 * (or `type`, `category`, `layer`) property: `wall`, `door`, `window` or `room`. Walls may be polygons or lines
 * (lines get `thickness` metres, default 0.1); doors and windows may be polygons or a line across the opening;
 * rooms are polygons, named by `name`. Coordinates are metres unless the collection says otherwise
 * (`"units": "mm" | "cm" | "m" | "in" | "ft" | "degrees"`), or they are longitude and latitude (RFC 7946's
 * default) spanning less than 0.05°, which is read as degrees and projected to metres around the plan's centre.
 */
import type { PlanArea, PlanRecord } from '../types';
import { ImportError, polylineWalls, segmentRectangle, type Polygon, type Sketch } from './sketch';

type Position = number[];
interface Geometry {
  type: string;
  coordinates?: unknown;
  geometries?: Geometry[];
}

export type FeatureKind = 'wall' | 'door' | 'window' | 'room';

const KIND_WORDS: Array<[FeatureKind, RegExp]> = [
  ['wall', /^(wall|walls|a-wall|partition|mur|wand)$/i],
  ['door', /^(door|doors|a-door|opening|doorway|entrance|porte|tür|tuer)$/i],
  ['window', /^(window|windows|a-glaz|glazing|fenetre|fenster)$/i],
  ['room', /^(room|rooms|space|area|unit|corridor|hall|hallway|a-area|zone)$/i],
];

/** Metres per unit for the `units` member. */
export const UNIT_METRES: Record<string, number> = { m: 1, metre: 1, meter: 1, metres: 1, meters: 1, cm: 0.01, mm: 0.001, in: 0.0254, inch: 0.0254, inches: 0.0254, ft: 0.3048, foot: 0.3048, feet: 0.3048 };

/** Thickness (m) a wall drawn as a line gets, unless its feature says `thickness`. */
export const LINE_WALL_THICKNESS = 0.1;
/** Depth (m) of a door or window drawn as a line across its opening: enough to span a wall. */
const OPENING_DEPTH = 0.3;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function featureKind(props: Record<string, unknown>): FeatureKind | null {
  for (const key of ['kind', 'type', 'category', 'layer', 'class', 'feature_type']) {
    const v = props[key];
    if (typeof v !== 'string') continue;
    for (const [kind, re] of KIND_WORDS) if (re.test(v.trim())) return kind;
  }
  return null;
}

/** A position list as a flat ring (closing vertex dropped), or null when it is not one. */
function flat(points: unknown, closedRing: boolean): number[] | null {
  if (!Array.isArray(points) || points.length > 100_000) return null;
  const out: number[] = [];
  for (const p of points as unknown[]) {
    if (!Array.isArray(p) || p.length < 2) return null;
    const x = p[0];
    const y = p[1];
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    out.push(x, y);
  }
  const n = out.length;
  if (closedRing && n >= 4 && out[0] === out[n - 2] && out[1] === out[n - 1]) out.length = n - 2;
  return out;
}

interface Shapes {
  polygons: Polygon[];
  lines: number[][];
}

function collect(g: unknown, into: Shapes, depth = 0): void {
  if (!isObject(g) || depth > 4) return;
  const type = g.type;
  const c = g.coordinates;
  const polygon = (rings: unknown) => {
    if (!Array.isArray(rings) || rings.length === 0) return;
    const outer = flat(rings[0], true);
    if (!outer || outer.length < 6) return;
    const holes = (rings.slice(1) as unknown[]).map((r) => flat(r, true)).filter((r): r is number[] => !!r && r.length >= 6);
    into.polygons.push(holes.length ? { outer, holes } : { outer });
  };
  if (type === 'Polygon') polygon(c);
  else if (type === 'MultiPolygon' && Array.isArray(c)) c.forEach(polygon);
  else if (type === 'LineString') {
    const line = flat(c, false);
    if (line && line.length >= 4) into.lines.push(line);
  } else if (type === 'MultiLineString' && Array.isArray(c)) {
    for (const l of c) {
      const line = flat(l, false);
      if (line && line.length >= 4) into.lines.push(line);
    }
  } else if (type === 'GeometryCollection' && Array.isArray(g.geometries)) {
    for (const sub of g.geometries as Geometry[]) collect(sub, into, depth + 1);
  }
}

/** Every x and y in the collection, for the unit guess. */
function extent(features: Array<{ shapes: Shapes }>): { x0: number; y0: number; x1: number; y1: number } {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const add = (r: number[]) => {
    for (let i = 0; i < r.length; i += 2) {
      b.x0 = Math.min(b.x0, r[i]!);
      b.x1 = Math.max(b.x1, r[i]!);
      b.y0 = Math.min(b.y0, r[i + 1]!);
      b.y1 = Math.max(b.y1, r[i + 1]!);
    }
  };
  for (const f of features) {
    for (const p of f.shapes.polygons) add(p.outer);
    for (const l of f.shapes.lines) add(l);
  }
  return b;
}

/** Read a GeoJSON floor plan into a sketch. Throws an ImportError when the text is not one. */
export function geojsonToSketch(text: string, warnings: string[]): Sketch {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ImportError(`the file is not valid JSON: ${(e as Error).message}`);
  }
  if (!isObject(raw)) throw new ImportError('the file is not a GeoJSON object');
  const list: unknown[] = raw.type === 'FeatureCollection' && Array.isArray(raw.features) ? raw.features : raw.type === 'Feature' ? [raw] : [];
  if (list.length === 0) throw new ImportError('the file is not a GeoJSON FeatureCollection, or it has no features');
  if (list.length > 20_000) throw new ImportError(`the file has ${list.length} features, more than 20000`);

  const features: Array<{ kind: FeatureKind; props: Record<string, unknown>; shapes: Shapes }> = [];
  let unknown = 0;
  for (const f of list) {
    if (!isObject(f)) continue;
    const props = isObject(f.properties) ? f.properties : {};
    const kind = featureKind(props);
    if (!kind) {
      unknown += 1;
      continue;
    }
    const shapes: Shapes = { polygons: [], lines: [] };
    collect(f.geometry, shapes);
    if (shapes.polygons.length || shapes.lines.length) features.push({ kind, props, shapes });
  }
  if (unknown) warnings.push(`skipped ${unknown} feature${unknown === 1 ? '' : 's'} without a wall, door, window or room kind`);
  if (features.length === 0) throw new ImportError('no feature says what it is: give each one a "kind" property of wall, door, window or room');

  // Units: said, or longitude/latitude spanning a building, or metres.
  const b = extent(features);
  const props = isObject(raw.properties) ? raw.properties : {};
  const said = typeof raw.units === 'string' ? raw.units : typeof props.units === 'string' ? props.units : null;
  let toMetres: (x: number, y: number) => [number, number] = (x, y) => [x, y];
  const span = Math.max(b.x1 - b.x0, b.y1 - b.y0);
  const lonLat = Math.abs(b.x0) <= 180 && Math.abs(b.x1) <= 180 && Math.abs(b.y0) <= 90 && Math.abs(b.y1) <= 90;
  if (said && /^deg/i.test(said)) toMetres = degreesToMetres(b);
  else if (said) {
    const k = UNIT_METRES[said.toLowerCase()];
    if (k === undefined) throw new ImportError(`unknown units "${said.slice(0, 20)}": use m, cm, mm, in, ft or degrees`);
    toMetres = (x, y) => [x * k, y * k];
  } else if (lonLat && span < 0.05) {
    toMetres = degreesToMetres(b);
    warnings.push('read the coordinates as longitude and latitude (they span less than 0.05°); set "units" to say otherwise');
  }
  const scale = (r: number[]) => {
    const out = new Array<number>(r.length);
    for (let i = 0; i < r.length; i += 2) {
      const [x, y] = toMetres(r[i]!, r[i + 1]!);
      out[i] = x;
      out[i + 1] = y;
    }
    return out;
  };

  const sketch: Sketch = { walls: [], doors: [], windows: [], rooms: [] };
  for (const f of features) {
    const polygons = f.shapes.polygons.map((p) => ({ outer: scale(p.outer), ...(p.holes ? { holes: p.holes.map(scale) } : {}) }));
    const lines = f.shapes.lines.map(scale);
    if (f.kind === 'wall') {
      const t = typeof f.props.thickness === 'number' && f.props.thickness > 0.01 && f.props.thickness < 2 ? f.props.thickness : LINE_WALL_THICKNESS;
      sketch.walls.push(...polygons);
      for (const l of lines) sketch.walls.push(...polylineWalls(l, false, t));
    } else if (f.kind === 'door' || f.kind === 'window') {
      const into = f.kind === 'door' ? sketch.doors : sketch.windows;
      into.push(...polygons.map((p) => p.outer));
      // A line across the opening: its length is the opening's width.
      for (const l of lines) for (let i = 0; i + 3 < l.length; i += 2) into.push(segmentRectangle(l[i]!, l[i + 1]!, l[i + 2]!, l[i + 3]!, OPENING_DEPTH, false));
    } else {
      const name = typeof f.props.name === 'string' ? f.props.name : typeof f.props.room_type === 'string' ? f.props.room_type : '';
      const type = roomType(name);
      for (const p of polygons) sketch.rooms.push({ type, poly: p.outer });
      if (lines.length) warnings.push('skipped a room drawn as a line: rooms must be polygons');
    }
  }
  return sketch;
}

/** A room name as a plan room type: upper case, words joined by underscores, ROOM when blank. */
export function roomType(name: string): string {
  const t = name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return t || 'ROOM';
}

/** Equirectangular projection about the box centre: good to millimetres over a building. */
function degreesToMetres(b: { x0: number; y0: number; x1: number; y1: number }): (x: number, y: number) => [number, number] {
  const R = 6_371_008.8;
  const lat0 = ((b.y0 + b.y1) / 2) * (Math.PI / 180);
  const lon0 = (b.x0 + b.x1) / 2;
  const k = Math.cos(lat0);
  return (x, y) => [((x - lon0) * Math.PI * R * k) / 180, ((y - (b.y0 + b.y1) / 2) * Math.PI * R) / 180];
}

/**
 * A plan record as GeoJSON in this format: the file a person can open, edit and import again. Walls, doors
 * and windows as polygons, rooms as polygons named by their type, in metres.
 */
export function planToGeoJson(plan: Pick<PlanRecord, 'id' | 'areas' | 'walls' | 'doors' | 'windows'>): string {
  const ring = (r: number[]) => {
    const out: Position[] = [];
    for (let i = 0; i < r.length; i += 2) out.push([r[i]!, r[i + 1]!]);
    out.push([r[0]!, r[1]!]);
    return out;
  };
  const feature = (kind: FeatureKind, r: number[], extra: Record<string, unknown> = {}) => ({ type: 'Feature', properties: { kind, ...extra }, geometry: { type: 'Polygon', coordinates: [ring(r)] } });
  const name = (a: PlanArea) => a.type.toLowerCase().replace(/_/g, ' ');
  const features = [
    ...plan.walls.map((r) => feature('wall', r)),
    ...plan.doors.map((r) => feature('door', r)),
    ...plan.windows.map((r) => feature('window', r)),
    ...plan.areas.map((a) => feature('room', a.poly, { name: name(a) })),
  ];
  return `${JSON.stringify({ type: 'FeatureCollection', name: plan.id, units: 'm', features })}\n`;
}
