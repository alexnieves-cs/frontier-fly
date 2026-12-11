/**
 * A small floor-plan editor for build.html: walls drawn by dragging (snapped to a 0.5 m grid and to the axes),
 * doors placed by clicking a wall, anything erased by clicking it. The drawing is GeoJSON in the format
 * src/plans/import/geojson.ts reads, so it goes through the same importer as a file.
 */

export interface Segment {
  a: [number, number];
  b: [number, number];
}

export type Tool = 'wall' | 'door' | 'erase';

/** The drawing area (m) and the snap. */
export const AREA = { w: 20, h: 14 } as const;
export const SNAP = 0.5;
/** Drawn walls are this thick (m); doors this wide. */
export const WALL_THICKNESS = 0.15;
export const DOOR_WIDTH = 1;

/** A two-room cottage, so there is something to fly before anything is drawn. */
export function starterDrawing(): { walls: Segment[]; doors: Segment[] } {
  const w = (ax: number, ay: number, bx: number, by: number): Segment => ({ a: [ax, ay], b: [bx, by] });
  return {
    walls: [w(3, 3, 15, 3), w(15, 3, 15, 11), w(15, 11, 3, 11), w(3, 11, 3, 3), w(9, 3, 9, 11)],
    doors: [w(3, 6.5, 3, 7.5), w(9, 4.5, 9, 5.5)],
  };
}

const snap = (v: number) => Math.round(v / SNAP) * SNAP;

/** Distance from point p to segment s. */
export function distanceTo(s: Segment, x: number, y: number): number {
  const [ax, ay] = s.a;
  const [bx, by] = s.b;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

/** The drawing as GeoJSON: walls as lines with a thickness, doors as lines along the wall spanning the opening. */
export function drawingToGeoJson(walls: Segment[], doors: Segment[]): string {
  const line = (kind: string, s: Segment, extra: Record<string, unknown> = {}) => ({
    type: 'Feature',
    properties: { kind, ...extra },
    geometry: { type: 'LineString', coordinates: [s.a, s.b] },
  });
  return JSON.stringify({
    type: 'FeatureCollection',
    name: 'my-drawing',
    units: 'm',
    features: [...walls.map((s) => line('wall', s, { thickness: WALL_THICKNESS })), ...doors.map((s) => line('door', s))],
  });
}

export class PlanEditor {
  walls: Segment[];
  doors: Segment[];
  tool: Tool = 'wall';
  private drag: Segment | null = null;
  private readonly history: string[] = [];
  onChange: () => void = () => {};

  constructor(private readonly canvas: HTMLCanvasElement) {
    const start = starterDrawing();
    this.walls = start.walls;
    this.doors = start.doors;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', () => {
      this.drag = null;
      this.draw();
    });
    this.draw();
  }

  /** Plan metres under a pointer event (y up). */
  private at(e: PointerEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * AREA.w;
    const y = AREA.h - ((e.clientY - r.top) / r.height) * AREA.h;
    return [Math.max(0, Math.min(AREA.w, x)), Math.max(0, Math.min(AREA.h, y))];
  }

  private remember(): void {
    this.history.push(JSON.stringify({ walls: this.walls, doors: this.doors }));
    if (this.history.length > 100) this.history.shift();
  }

  undo(): void {
    const last = this.history.pop();
    if (!last) return;
    const s = JSON.parse(last) as { walls: Segment[]; doors: Segment[] };
    this.walls = s.walls;
    this.doors = s.doors;
    this.changed();
  }

  clear(): void {
    this.remember();
    this.walls = [];
    this.doors = [];
    this.changed();
  }

  private changed(): void {
    this.draw();
    this.onChange();
  }

  private down(e: PointerEvent): void {
    const [x, y] = this.at(e);
    if (this.tool === 'wall') {
      this.canvas.setPointerCapture(e.pointerId);
      this.drag = { a: [snap(x), snap(y)], b: [snap(x), snap(y)] };
      this.draw();
      return;
    }
    if (this.tool === 'erase') {
      const near = (list: Segment[]) => list.findIndex((s) => distanceTo(s, x, y) < 0.4);
      const d = near(this.doors);
      const w = d < 0 ? near(this.walls) : -1;
      if (d < 0 && w < 0) return;
      this.remember();
      if (d >= 0) this.doors.splice(d, 1);
      else this.walls.splice(w, 1);
      this.changed();
      return;
    }
    // Door: on the nearest wall, centred on the click (snapped), along the wall.
    const wall = this.walls.find((s) => distanceTo(s, x, y) < 0.5);
    if (!wall) return;
    const horizontal = wall.a[1] === wall.b[1];
    const c = horizontal ? snap(x) : snap(y);
    const half = DOOR_WIDTH / 2;
    this.remember();
    this.doors.push(horizontal ? { a: [c - half, wall.a[1]], b: [c + half, wall.a[1]] } : { a: [wall.a[0], c - half], b: [wall.a[0], c + half] });
    this.changed();
  }

  private move(e: PointerEvent): void {
    if (!this.drag) return;
    const [x, y] = this.at(e);
    const [ax, ay] = this.drag.a;
    // Snap to the axis the drag mostly follows.
    this.drag.b = Math.abs(x - ax) >= Math.abs(y - ay) ? [snap(x), ay] : [ax, snap(y)];
    this.draw();
  }

  private up(e: PointerEvent): void {
    if (!this.drag) return;
    this.move(e);
    const s = this.drag;
    this.drag = null;
    if (Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) >= SNAP) {
      this.remember();
      this.walls.push(s);
      this.changed();
    } else this.draw();
  }

  geojson(): string {
    return drawingToGeoJson(this.walls, this.doors);
  }

  draw(): void {
    const c = this.canvas;
    const g = c.getContext('2d');
    if (!g) return;
    const k = c.width / AREA.w;
    const px = (x: number) => x * k;
    const py = (y: number) => (AREA.h - y) * k;
    const css = getComputedStyle(c);
    g.fillStyle = css.getPropertyValue('--ff-bg').trim() || '#05080b';
    g.fillRect(0, 0, c.width, c.height);
    // Grid: a faint line every metre, a stronger one every 5.
    for (let x = 0; x <= AREA.w; x++) {
      g.strokeStyle = x % 5 === 0 ? 'rgba(157,176,188,0.35)' : 'rgba(157,176,188,0.14)';
      g.beginPath();
      g.moveTo(px(x), 0);
      g.lineTo(px(x), c.height);
      g.stroke();
    }
    for (let y = 0; y <= AREA.h; y++) {
      g.strokeStyle = y % 5 === 0 ? 'rgba(157,176,188,0.35)' : 'rgba(157,176,188,0.14)';
      g.beginPath();
      g.moveTo(0, py(y));
      g.lineTo(c.width, py(y));
      g.stroke();
    }
    const stroke = (s: Segment, colour: string, width: number) => {
      g.strokeStyle = colour;
      g.lineWidth = width;
      g.lineCap = 'square';
      g.beginPath();
      g.moveTo(px(s.a[0]), py(s.a[1]));
      g.lineTo(px(s.b[0]), py(s.b[1]));
      g.stroke();
    };
    for (const w of this.walls) stroke(w, '#eef4f7', Math.max(3, WALL_THICKNESS * k));
    for (const d of this.doors) stroke(d, '#56e0ff', Math.max(5, 0.3 * k));
    if (this.drag) stroke(this.drag, '#ffd166', Math.max(3, WALL_THICKNESS * k));
    g.lineWidth = 1;
  }
}
