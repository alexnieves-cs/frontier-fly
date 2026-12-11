/**
 * ASCII DXF floor plans, as CAD tools export them (docs/BUILDINGS.md). Read from the ENTITIES section:
 * LINE, LWPOLYLINE, POLYLINE (with its VERTEX list), ARC, CIRCLE, TEXT and MTEXT. Each entity's layer says what
 * it is: a layer named like a wall (WALL, A-WALL, MUR, WAND, ...), door (DOOR, A-DOOR, ...), window (WINDOW,
 * A-GLAZ, ...) or room (ROOM, SPACE, AREA, A-AREA, ...). When no layer is named like a wall, every line on
 * a layer the importer does not recognise is read as a wall. Closed polylines are polygons; open ones and
 * lines are wall faces or centre lines, drawn 0.1 m thick. Text inside a room names it. Units come from the
 * header's $INSUNITS; without it, a drawing wider than 300 units is read as millimetres.
 * Block references (INSERT, such as door symbols) are skipped: a gap in the walls is already a way through.
 */
import * as fdlibm from '../../shared/fdlibm';
import { ringBox } from '../geometry';
import { LINE_WALL_THICKNESS, roomType } from './geojson';
import { ImportError, polylineWalls, segmentRectangle, type PlanLabel, type Sketch } from './sketch';

type Role = 'wall' | 'door' | 'window' | 'room' | 'other';

const LAYER_ROLES: Array<[Exclude<Role, 'other'>, RegExp]> = [
  ['window', /(window|glaz|fenster|fenetre|ventana|finestra)/i],
  ['door', /(door|tür|tuer|porte|puerta|porta|opening)/i],
  ['room', /(room|space|area|raum|zone|piece|pièce|espacio|spce)/i],
  ['wall', /(wall|wand|mur|muro|pared|parede|partition)/i],
];

export function layerRole(layer: string): Role {
  for (const [role, re] of LAYER_ROLES) if (re.test(layer)) return role;
  return 'other';
}

/** $INSUNITS codes to metres per drawing unit (AutoCAD DXF reference). */
const INSUNITS: Record<number, number> = { 1: 0.0254, 2: 0.3048, 4: 0.001, 5: 0.01, 6: 1, 8: 0.0000254, 9: 0.0000254, 10: 0.9144, 14: 0.1 };

interface Entity {
  type: string;
  layer: string;
  points: number[];
  closed: boolean;
  text?: string;
  /** ARC/CIRCLE: centre, radius and angles in degrees. */
  arc?: { cx: number; cy: number; r: number; a0: number; a1: number };
}

/** The file's group code / value pairs. */
function pairs(text: string): Array<[number, string]> {
  const lines = text.split(/\r?\n/);
  const out: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i]!.trim(), 10);
    if (!Number.isFinite(code)) throw new ImportError(`line ${i + 1} of the DXF is not a group code`);
    out.push([code, lines[i + 1]!.trim()]);
  }
  return out;
}

const num = (v: string) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

/** Read an ASCII DXF into a sketch. Throws an ImportError for a binary DXF or a file with nothing usable. */
export function dxfToSketch(text: string, warnings: string[]): Sketch {
  if (text.startsWith('AutoCAD Binary DXF')) throw new ImportError('this is a binary DXF: save it as ASCII DXF (any CAD tool can) and import that');
  if (text.length > 64 * 1024 * 1024) throw new ImportError('the DXF is larger than 64 MB');
  const p = pairs(text);
  let unit: number | null = null;
  const entities: Entity[] = [];
  let section = '';
  let current: Entity | null = null;
  let inPolyline: Entity | null = null;
  let skippedInserts = 0;
  // Pending vertex coordinates (a coordinate pair is 10 then 20).
  let px = NaN;
  const finish = () => {
    if (current && current.type !== 'VERTEX' && current.type !== 'SEQEND' && current.type !== 'POLYLINE') entities.push(current);
    current = null;
  };
  for (let i = 0; i < p.length; i++) {
    const [code, value] = p[i]!;
    if (code === 0) {
      finish();
      if (value === 'SECTION') {
        const name = p[i + 1];
        section = name && name[0] === 2 ? name[1] : '';
        i += 1;
        continue;
      }
      if (value === 'ENDSEC' || value === 'EOF') {
        section = '';
        continue;
      }
      if (section !== 'ENTITIES') continue;
      if (value === 'SEQEND') {
        if (inPolyline) entities.push(inPolyline);
        inPolyline = null;
        continue;
      }
      if (value === 'VERTEX' && inPolyline) {
        current = { type: 'VERTEX', layer: inPolyline.layer, points: inPolyline.points, closed: false };
        px = NaN;
        continue;
      }
      if (value === 'INSERT') skippedInserts += 1;
      current = { type: value, layer: '0', points: [], closed: false };
      if (value === 'POLYLINE') inPolyline = current;
      px = NaN;
      continue;
    }
    if (section === 'HEADER') {
      if (code === 9 && value === '$INSUNITS') {
        const next = p[i + 1];
        if (next && next[0] === 70) unit = INSUNITS[Number.parseInt(next[1], 10)] ?? null;
      }
      continue;
    }
    const e = current as Entity | null;
    if (!e) continue;
    if (code === 8 && e.type !== 'VERTEX') e.layer = value;
    else if (code === 70 && (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE')) e.closed = (Number.parseInt(value, 10) & 1) === 1;
    else if (code === 1 && (e.type === 'TEXT' || e.type === 'MTEXT')) e.text = (e.text ?? '') + value.replace(/\\P/g, ' ').replace(/\\[A-Za-z][^;]*;/g, '').replace(/[{}]/g, '');
    else if (code === 3 && e.type === 'MTEXT') e.text = (e.text ?? '') + value;
    else if (e.type === 'ARC' || e.type === 'CIRCLE') {
      e.arc ??= { cx: 0, cy: 0, r: 0, a0: 0, a1: 360 };
      if (code === 10) e.arc.cx = num(value);
      else if (code === 20) e.arc.cy = num(value);
      else if (code === 40) e.arc.r = num(value);
      else if (code === 50) e.arc.a0 = num(value);
      else if (code === 51) e.arc.a1 = num(value);
    } else if (code === 10 || code === 11) {
      px = num(value);
    } else if ((code === 20 || code === 21) && Number.isFinite(px)) {
      e.points.push(px, num(value));
      px = NaN;
      if (e.points.length > 200_000) throw new ImportError('a DXF entity has more than 100000 points');
    }
  }
  finish();
  if (inPolyline) entities.push(inPolyline);
  if (entities.length === 0) throw new ImportError('found no entities in the DXF (no ENTITIES section, or it is empty)');
  if (skippedInserts) warnings.push(`skipped ${skippedInserts} block reference${skippedInserts === 1 ? '' : 's'} (INSERT); draw walls as lines or polylines`);

  // Units: the header, or a guess from the drawing's size.
  const pts = entities.flatMap((e) => (e.arc ? [e.arc.cx, e.arc.cy] : e.points)).filter(Number.isFinite);
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of pts) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  if (unit === null) {
    unit = hi - lo > 300 ? 0.001 : 1;
    warnings.push(`the DXF does not say its units ($INSUNITS), so they were read as ${unit === 1 ? 'metres' : 'millimetres'}`);
  }
  const k = unit;

  const anyWallLayer = entities.some((e) => layerRole(e.layer) === 'wall');
  const sketch: Sketch = { walls: [], doors: [], windows: [], rooms: [] };
  const labels: PlanLabel[] = [];
  const ignored = new Set<string>();
  for (const e of entities) {
    let role = layerRole(e.layer);
    if (role === 'other' && !anyWallLayer && e.type !== 'TEXT' && e.type !== 'MTEXT') role = 'wall';
    if (role === 'other') {
      ignored.add(e.layer);
      continue;
    }
    if (e.type === 'TEXT' || e.type === 'MTEXT') {
      if (e.text && e.points.length >= 2) labels.push({ x: e.points[0]! * k, y: e.points[1]! * k, text: e.text });
      continue;
    }
    let ring = e.points.filter(Number.isFinite).map((v) => v * k);
    let closed = e.closed;
    if (e.arc) {
      if (role !== 'wall') continue; // a door swing is not an obstacle
      ring = arcPoints(e.arc, e.type === 'CIRCLE').map((v) => v * k);
      closed = e.type === 'CIRCLE';
    }
    if (ring.length < 4) continue;
    if (role === 'wall') {
      // A closed outline wider than a column is wall faces drawn around a room, not a solid block.
      if (closed && ring.length >= 6 && minSide(ring) <= SOLID_MAX) sketch.walls.push({ outer: ring });
      else sketch.walls.push(...polylineWalls(ring, closed, LINE_WALL_THICKNESS));
    } else if (role === 'room') {
      if (closed && ring.length >= 6) sketch.rooms.push({ type: 'ROOM', poly: ring });
    } else {
      const into = role === 'door' ? sketch.doors : sketch.windows;
      if (closed && ring.length >= 6) into.push(ring);
      else for (let i = 0; i + 3 < ring.length; i += 2) into.push(segmentRectangle(ring[i]!, ring[i + 1]!, ring[i + 2]!, ring[i + 3]!, 0.3, false));
    }
  }
  if (ignored.size) warnings.push(`ignored layers ${[...ignored].slice(0, 8).join(', ')}${ignored.size > 8 ? ', ...' : ''} (not named like walls, doors, windows or rooms)`);
  if (labels.length) sketch.labels = labels.map((l) => ({ ...l, text: roomType(l.text) }));
  return sketch;
}

/** A closed polyline on a wall layer is a solid wall only if it is at most this wide (m) one way. */
const SOLID_MAX = 1;

function minSide(ring: number[]): number {
  const b = ringBox(ring);
  return Math.min(b.x1 - b.x0, b.y1 - b.y0);
}

/** An arc (or a whole circle) as a polyline, one point per 10°. */
function arcPoints(a: { cx: number; cy: number; r: number; a0: number; a1: number }, full: boolean): number[] {
  if (!(a.r > 0) || !Number.isFinite(a.cx) || !Number.isFinite(a.cy)) return [];
  let sweep = full ? 360 : (((a.a1 - a.a0) % 360) + 360) % 360;
  if (sweep === 0) sweep = 360;
  const n = Math.max(2, Math.ceil(sweep / 10));
  const out: number[] = [];
  for (let i = 0; i <= (full ? n - 1 : n); i++) {
    const t = ((a.a0 + (sweep * i) / n) * Math.PI) / 180;
    out.push(a.cx + a.r * fdlibm.cos(t), a.cy + a.r * fdlibm.sin(t));
  }
  return out;
}
