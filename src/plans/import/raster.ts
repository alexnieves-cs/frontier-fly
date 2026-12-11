/**
 * Raster tools for imported buildings: a fine grid of free, wall and outside pixels, and the steps that turn it
 * into the vector plan the converter reads (src/plans/convert.ts). An occupancy map arrives as a grid; a GeoJSON
 * or DXF plan without rooms is drawn into one so its rooms can be found.
 *
 * Rooms are found by morphological segmentation (as in Bormann et al., "Room segmentation: survey,
 * implementation, and analysis", ICRA 2016): free space shrunk by a doorway's half width falls apart into one
 * piece per room, each piece grows back over the free space it came from, and each grown room is traced into
 * an outline polygon.
 */
import * as fdlibm from '../../shared/fdlibm';
import { inRing, ringBox } from '../geometry';

export const FREE = 0;
export const WALL = 1;
export const OUTSIDE = 2;

/** A grid of pixels `res` metres wide. Pixel (ix, iy) covers [x0 + ix res, x0 + (ix + 1) res] × [y0 + iy res, ...]; iy grows with y. */
export interface Grid {
  w: number;
  h: number;
  res: number;
  x0: number;
  y0: number;
  data: Uint8Array;
}

/** The most pixels a working grid may hold (2000 × 2000). Larger inputs are worked on coarser. */
export const MAX_GRID_PIXELS = 4_000_000;

export function makeGrid(x0: number, y0: number, x1: number, y1: number, res: number, fill = FREE): Grid {
  const w = Math.max(1, Math.ceil((x1 - x0) / res));
  const h = Math.max(1, Math.ceil((y1 - y0) / res));
  if (w * h > MAX_GRID_PIXELS) throw new Error(`a ${w} × ${h} pixel grid is too large`);
  return { w, h, res, x0, y0, data: new Uint8Array(w * h).fill(fill) };
}

/** Finest resolution, no finer than `want`, at which a box of this size fits the pixel cap. */
export function fitResolution(width: number, height: number, want: number): number {
  let res = want;
  while (Math.ceil(width / res) * Math.ceil(height / res) > MAX_GRID_PIXELS) res *= 1.25;
  return res;
}

/**
 * Paint a polygon (and its holes, which stay unpainted) into the grid. Every pixel whose centre is inside is
 * painted, and so is every pixel an edge passes through, so a wall thinner than a pixel still closes.
 */
export function paintPolygon(grid: Grid, outer: number[], holes: number[][], value: number): void {
  const { w, h, res, x0, y0, data } = grid;
  const b = ringBox(outer);
  const ix0 = Math.max(0, Math.floor((b.x0 - x0) / res));
  const ix1 = Math.min(w - 1, Math.floor((b.x1 - x0) / res));
  const iy0 = Math.max(0, Math.floor((b.y0 - y0) / res));
  const iy1 = Math.min(h - 1, Math.floor((b.y1 - y0) / res));
  for (let iy = iy0; iy <= iy1; iy++) {
    const y = y0 + (iy + 0.5) * res;
    for (let ix = ix0; ix <= ix1; ix++) {
      const x = x0 + (ix + 0.5) * res;
      if (!inRing(outer, x, y)) continue;
      if (holes.some((hole) => inRing(hole, x, y))) continue;
      data[iy * w + ix] = value;
    }
  }
  paintEdges(grid, outer, value);
}

/** Paint every pixel the ring's edges pass through. */
export function paintEdges(grid: Grid, ring: number[], value: number): void {
  const { w, h, res, x0, y0, data } = grid;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = ring[j * 2]!;
    const ay = ring[j * 2 + 1]!;
    const bx = ring[i * 2]!;
    const by = ring[i * 2 + 1]!;
    const steps = Math.max(1, Math.ceil((Math.hypot(bx - ax, by - ay) / res) * 2));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const ix = Math.floor((ax + (bx - ax) * t - x0) / res);
      const iy = Math.floor((ay + (by - ay) * t - y0) / res);
      if (ix >= 0 && iy >= 0 && ix < w && iy < h) data[iy * w + ix] = value;
    }
  }
}

/**
 * Free pixels joined (4-way, through free pixels) to the grid's border become OUTSIDE. With `closeGap` (m),
 * openings in the walls up to that wide (an entrance drawn as a gap) are bridged first: the flood keeps
 * `closeGap / 2` away from every wall, then grows back that far, so it stops in the doorway instead of filling
 * the building.
 */
export function markOutside(grid: Grid, closeGap = 0): void {
  const { w, h, res, data } = grid;
  const n = w * h;
  const reach = Math.round(closeGap / 2 / res);
  let blocked: Uint8Array | null = null;
  if (reach > 0) {
    // Chamfer distance (×3) from the nearest wall pixel.
    const BIG = 1 << 29;
    const dist = new Int32Array(n);
    for (let i = 0; i < n; i++) dist[i] = data[i] === WALL ? 0 : BIG;
    const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? BIG : dist[y * w + x]!);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (dist[i] !== 0) dist[i] = Math.min(dist[i]!, at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
      }
    }
    for (let y = h - 1; y >= 0; y--) {
      for (let x = w - 1; x >= 0; x--) {
        const i = y * w + x;
        if (dist[i] !== 0) dist[i] = Math.min(dist[i]!, at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
      }
    }
    blocked = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (dist[i]! <= reach * 3) blocked[i] = 1;
  }
  const queue: number[] = [];
  const push = (i: number) => {
    if (data[i] !== FREE || (blocked && blocked[i])) return;
    data[i] = OUTSIDE;
    queue.push(i);
  };
  const neighbours = (i: number, visit: (m: number) => void) => {
    const x = i % w;
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < w * (h - 1)) visit(i + w);
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  for (let q = 0; q < queue.length; q++) neighbours(queue[q]!, push);
  if (!blocked) return;
  // Grow back over the band kept clear of the walls, `reach` steps deep.
  let front = queue.slice();
  for (let step = 0; step < reach + 1 && front.length; step++) {
    const next: number[] = [];
    for (const i of front) {
      neighbours(i, (m) => {
        if (data[m] !== FREE) return;
        data[m] = OUTSIDE;
        next.push(m);
      });
    }
    front = next;
  }
}

/** Wall pieces whose box is under `minSize` metres both ways (scan noise, chair legs) become free. */
export function removeSpeckles(grid: Grid, minSize: number): number {
  const { w, h, res, data } = grid;
  const seen = new Uint8Array(w * h);
  const piece: number[] = [];
  let removed = 0;
  for (let start = 0; start < w * h; start++) {
    if (data[start] !== WALL || seen[start]) continue;
    piece.length = 0;
    piece.push(start);
    seen[start] = 1;
    let bx0 = w;
    let bx1 = 0;
    let by0 = h;
    let by1 = 0;
    for (let q = 0; q < piece.length; q++) {
      const i = piece[q]!;
      const x = i % w;
      const y = (i - x) / w;
      bx0 = Math.min(bx0, x);
      bx1 = Math.max(bx1, x);
      by0 = Math.min(by0, y);
      by1 = Math.max(by1, y);
      // 8-way, so a diagonal wall stays one piece.
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const n = ny * w + nx;
          if (data[n] === WALL && !seen[n]) {
            seen[n] = 1;
            piece.push(n);
          }
        }
      }
    }
    if ((bx1 - bx0 + 1) * res < minSize && (by1 - by0 + 1) * res < minSize) {
      for (const i of piece) data[i] = FREE;
      removed += 1;
    }
  }
  return removed;
}

/**
 * Rotation (radians, counter-clockwise) that lines the wall pixels up with the axes: the angle in [0°, 90°),
 * in 0.5° steps, whose projections of the wall pixels onto x and y pile up most sharply (sum of squared
 * histogram counts in pixel-wide bins). 0 when the grid has too few wall pixels to tell.
 */
export function wallRotation(grid: Grid): number {
  const { w, h, res, data } = grid;
  const xs: number[] = [];
  const ys: number[] = [];
  // At most ~20k pixels: a sample is as sharp as all of them, and keeps the search quick.
  let count = 0;
  for (let i = 0; i < w * h; i++) if (data[i] === WALL) count += 1;
  if (count < 20) return 0;
  const stride = Math.max(1, Math.floor(count / 20000));
  let k = 0;
  for (let i = 0; i < w * h; i++) {
    if (data[i] !== WALL) continue;
    if (k++ % stride !== 0) continue;
    xs.push(((i % w) + 0.5) * res);
    ys.push((Math.floor(i / w) + 0.5) * res);
  }
  const reach = Math.hypot(w, h) * res;
  const bins = Math.ceil((2 * reach) / res) + 2;
  const hx = new Float64Array(bins);
  const hy = new Float64Array(bins);
  const sharpness = (angle: number): number => {
    const c = fdlibm.cos(angle);
    const s = fdlibm.sin(angle);
    hx.fill(0);
    hy.fill(0);
    for (let p = 0; p < xs.length; p++) {
      const x = xs[p]!;
      const y = ys[p]!;
      hx[Math.floor((x * c - y * s + reach) / res)]! += 1;
      hy[Math.floor((x * s + y * c + reach) / res)]! += 1;
    }
    let sum = 0;
    for (let b = 0; b < bins; b++) sum += hx[b]! * hx[b]! + hy[b]! * hy[b]!;
    return sum;
  };
  let best = 0;
  let bestScore = sharpness(0);
  for (let step = 1; step < 180; step++) {
    const angle = (step * Math.PI) / 360;
    const score = sharpness(angle);
    if (score > bestScore * 1.0001) {
      best = angle;
      bestScore = score;
    }
  }
  // Fold to (-45°, 45°]: the smallest turn that lines the walls up.
  return best > Math.PI / 4 ? best - Math.PI / 2 : best;
}

/** The grid turned by `angle` (counter-clockwise, about the plan origin), sampled at the same resolution. */
export function rotateGrid(grid: Grid, angle: number): Grid {
  const { w, h, res, x0, y0, data } = grid;
  const c = fdlibm.cos(angle);
  const s = fdlibm.sin(angle);
  const corners = [
    [x0, y0],
    [x0 + w * res, y0],
    [x0, y0 + h * res],
    [x0 + w * res, y0 + h * res],
  ].map(([x, y]) => [x! * c - y! * s, x! * s + y! * c]);
  const nx0 = Math.min(...corners.map((p) => p[0]!));
  const ny0 = Math.min(...corners.map((p) => p[1]!));
  const nx1 = Math.max(...corners.map((p) => p[0]!));
  const ny1 = Math.max(...corners.map((p) => p[1]!));
  const out = makeGrid(nx0, ny0, nx1, ny1, res, OUTSIDE);
  for (let iy = 0; iy < out.h; iy++) {
    const y = ny0 + (iy + 0.5) * res;
    for (let ix = 0; ix < out.w; ix++) {
      const x = nx0 + (ix + 0.5) * res;
      // Back into the source frame.
      const sx = Math.floor((x * c + y * s - x0) / res);
      const sy = Math.floor((-x * s + y * c - y0) / res);
      if (sx >= 0 && sy >= 0 && sx < w && sy < h) out.data[iy * out.w + ix] = data[sy * w + sx]!;
    }
  }
  return out;
}

/** The grid at a coarser resolution: a pixel is wall if any pixel under it is, else free if most are, else outside. */
export function downsample(grid: Grid, factor: number): Grid {
  if (factor <= 1) return grid;
  const { w, h, res, x0, y0, data } = grid;
  const out = makeGrid(x0, y0, x0 + w * res, y0 + h * res, res * factor, OUTSIDE);
  for (let oy = 0; oy < out.h; oy++) {
    for (let ox = 0; ox < out.w; ox++) {
      let wall = false;
      let free = 0;
      let all = 0;
      for (let y = oy * factor; y < Math.min(h, (oy + 1) * factor); y++) {
        for (let x = ox * factor; x < Math.min(w, (ox + 1) * factor); x++) {
          const v = data[y * w + x];
          all += 1;
          if (v === WALL) wall = true;
          else if (v === FREE) free += 1;
        }
      }
      out.data[oy * out.w + ox] = wall ? WALL : free * 2 > all ? FREE : OUTSIDE;
    }
  }
  return out;
}

/**
 * Split the free pixels into rooms. Free space shrunk by `doorRadius` metres (a chamfer distance to the
 * nearest pixel that is not free) falls apart at doorways; each piece of at least `minSeedArea` m² is a room,
 * and grows back (4-way, breadth first, all rooms at once) over the free pixels. Free pixels no room reaches
 * stay -1. Returns the room index per pixel and the number of rooms.
 */
export function segmentRooms(grid: Grid, doorRadius: number, minSeedArea: number): { labels: Int32Array; rooms: number } {
  const { w, h, res, data } = grid;
  const n = w * h;
  // Two-pass 3-4 chamfer distance to the nearest non-free pixel (or the grid edge), in pixel units × 3.
  const BIG = 1 << 29;
  const dist = new Int32Array(n);
  for (let i = 0; i < n; i++) dist[i] = data[i] === FREE ? BIG : 0;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : dist[y * w + x]!);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (dist[i] === 0) continue;
      dist[i] = Math.min(dist[i]!, at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (dist[i] === 0) continue;
      dist[i] = Math.min(dist[i]!, at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
    }
  }
  const core = Math.round((doorRadius / res) * 3);
  const labels = new Int32Array(n).fill(-1);
  const seedPixels = Math.max(1, Math.round(minSeedArea / (res * res)));
  let rooms = 0;
  const piece: number[] = [];
  const queue: number[] = [];
  for (let start = 0; start < n; start++) {
    if (dist[start]! <= core || labels[start] !== -1) continue;
    piece.length = 0;
    piece.push(start);
    labels[start] = -2;
    for (let q = 0; q < piece.length; q++) {
      const i = piece[q]!;
      const x = i % w;
      for (const m of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (m < 0 || m >= n || labels[m] !== -1 || dist[m]! <= core) continue;
        labels[m] = -2;
        piece.push(m);
      }
    }
    if (piece.length < seedPixels) {
      // Too small to be a room: let the rooms around it grow over it instead.
      for (const i of piece) labels[i] = -3;
      continue;
    }
    for (const i of piece) {
      labels[i] = rooms;
      queue.push(i);
    }
    rooms += 1;
  }
  for (let i = 0; i < n; i++) if (labels[i] === -3) labels[i] = -1;
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]!;
    const x = i % w;
    for (const m of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (m < 0 || m >= n || labels[m] !== -1 || data[m] !== FREE) continue;
      labels[m] = labels[i]!;
      queue.push(m);
    }
  }
  return { labels, rooms };
}

/**
 * Outline of one 4-connected region, traced along pixel edges with the region on the left, as a flat ring in
 * plan metres with only its corners kept. Holes inside the region are left out (walls inside a room are walls
 * in the plan, and the converter tests walls before rooms).
 */
export function traceRegion(grid: Grid, labels: Int32Array, label: number): number[] {
  const { w, h, res, x0, y0 } = grid;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && labels[y * w + x] === label;
  let start = -1;
  for (let i = 0; i < w * h && start < 0; i++) if (labels[i] === label) start = i;
  if (start < 0) return [];
  // The first pixel in scan order has nothing below it: start at its lower-left corner heading east.
  const sx = start % w;
  const sy = (start - sx) / w;
  const DX = [1, 0, -1, 0];
  const DY = [0, 1, 0, -1];
  let vx = sx;
  let vy = sy;
  let dir = 0;
  const ring: number[] = [];
  const limit = 4 * w * h + 8;
  for (let step = 0; step < limit; step++) {
    // The two pixels ahead of the vertex, to the left and to the right of the heading.
    const lx = dir === 0 ? vx : dir === 1 ? vx - 1 : dir === 2 ? vx - 1 : vx;
    const ly = dir === 0 ? vy : dir === 1 ? vy : dir === 2 ? vy - 1 : vy - 1;
    const rx = dir === 0 ? vx : dir === 1 ? vx : dir === 2 ? vx - 1 : vx - 1;
    const ry = dir === 0 ? vy - 1 : dir === 1 ? vy : dir === 2 ? vy : vy - 1;
    let next: number;
    if (!inside(lx, ly)) next = (dir + 1) % 4;
    else if (inside(rx, ry)) next = (dir + 3) % 4;
    else next = dir;
    if (next !== dir || step === 0) ring.push(x0 + vx * res, y0 + vy * res);
    dir = next;
    vx += DX[dir]!;
    vy += DY[dir]!;
    // Only one boundary passes the start corner (three of its four pixels are outside the region).
    if (vx === sx && vy === sy) break;
  }
  return dropCollinear(ring);
}

/** A ring without the vertices that sit on a straight line between their neighbours. */
export function dropCollinear(ring: number[]): number[] {
  const n = ring.length / 2;
  if (n < 4) return ring;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = (i + n - 1) % n;
    const q = (i + 1) % n;
    const ax = ring[p * 2]!;
    const ay = ring[p * 2 + 1]!;
    const bx = ring[i * 2]!;
    const by = ring[i * 2 + 1]!;
    const cx = ring[q * 2]!;
    const cy = ring[q * 2 + 1]!;
    const cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (Math.abs(cross) > 1e-12) out.push(bx, by);
  }
  return out;
}

/**
 * A ring with at most `maxPoints` corners: Douglas-Peucker with a tolerance that doubles from `tol` until the
 * ring fits. A traced room outline from a noisy scan can have thousands of steps.
 */
export function simplifyRing(ring: number[], maxPoints: number, tol: number): number[] {
  let out = ring;
  let t = tol;
  while (out.length / 2 > maxPoints && t < 100) {
    out = douglasPeucker(ring, t);
    t *= 2;
  }
  return out;
}

function douglasPeucker(ring: number[], tol: number): number[] {
  const n = ring.length / 2;
  if (n < 4) return ring;
  const keep = new Uint8Array(n);
  // Split at the vertex farthest from vertex 0 and simplify both halves as open chains.
  let far = 0;
  let farD = -1;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(ring[i * 2]! - ring[0]!, ring[i * 2 + 1]! - ring[1]!);
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  keep[0] = 1;
  keep[far] = 1;
  const stack: Array<[number, number]> = [
    [0, far],
    [far, n],
  ];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = ring[(a % n) * 2]!;
    const ay = ring[(a % n) * 2 + 1]!;
    const bx = ring[(b % n) * 2]!;
    const by = ring[(b % n) * 2 + 1]!;
    const len = Math.hypot(bx - ax, by - ay) || 1e-12;
    let worst = -1;
    let worstD = tol;
    for (let i = a + 1; i < b; i++) {
      const px = ring[i * 2]!;
      const py = ring[i * 2 + 1]!;
      const d = Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(ring[i * 2]!, ring[i * 2 + 1]!);
  return out;
}

/** Wall runs at least this long (m) along a row or column are a straight wall. */
const STRAIGHT_RUN = 0.8;
/** Wall pieces this small (pixels) beside a straight wall are its wobble, not walls of their own. */
const FRINGE = 6;

/**
 * Wall pixels as axis-aligned rectangles the converter's axis cut can use. Pixels in a vertical run at least
 * 0.8 m long form vertical walls: each 4-connected group of them becomes its bounding box, so a wall that
 * wobbles a pixel either way (a turned scan) is still one long, thin rectangle. Horizontal walls likewise.
 * Wall pixels in neither (corners of diagonal walls, blobs) become small row-run rectangles.
 */
export function wallRectangles(grid: Grid): number[][] {
  const { w, h, res, x0, y0, data } = grid;
  const minRun = Math.max(2, Math.round(STRAIGHT_RUN / res));
  const vert = new Uint8Array(w * h);
  const horiz = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (data[y * w + x] !== WALL) {
        y += 1;
        continue;
      }
      const a = y;
      while (y < h && data[y * w + x] === WALL) y += 1;
      if (y - a >= minRun) for (let k = a; k < y; k++) vert[k * w + x] = 1;
    }
  }
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      if (data[y * w + x] !== WALL) {
        x += 1;
        continue;
      }
      const a = x;
      while (x < w && data[y * w + x] === WALL) x += 1;
      if (x - a >= minRun) for (let k = a; k < x; k++) horiz[y * w + k] = 1;
    }
  }
  const out: number[][] = [];
  const box = (bx0: number, by0: number, bx1: number, by1: number) => {
    const ax = x0 + bx0 * res;
    const bx = x0 + bx1 * res;
    const ay = y0 + by0 * res;
    const by = y0 + by1 * res;
    out.push([ax, ay, bx, ay, bx, by, ax, by]);
  };
  const seen = new Uint8Array(w * h);
  const queue: number[] = [];
  for (const mask of [vert, horiz]) {
    seen.fill(0);
    for (let start = 0; start < w * h; start++) {
      if (!mask[start] || seen[start]) continue;
      queue.length = 0;
      queue.push(start);
      seen[start] = 1;
      let bx0 = w;
      let by0 = h;
      let bx1 = 0;
      let by1 = 0;
      for (let q = 0; q < queue.length; q++) {
        const i = queue[q]!;
        const x = i % w;
        const y = (i - x) / w;
        bx0 = Math.min(bx0, x);
        bx1 = Math.max(bx1, x);
        by0 = Math.min(by0, y);
        by1 = Math.max(by1, y);
        for (const n of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
          if (n < 0 || n >= w * h || !mask[n] || seen[n]) continue;
          seen[n] = 1;
          queue.push(n);
        }
      }
      box(bx0, by0, bx1 + 1, by1 + 1);
    }
  }
  // What is left, less the fringe a wobbling wall leaves beside its rectangle (pieces of at most FRINGE pixels
  // touching a straight wall): row runs, stacked with identical runs in the rows above.
  const left = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (data[i] === WALL && !vert[i] && !horiz[i]) left[i] = 1;
  seen.fill(0);
  for (let start = 0; start < w * h; start++) {
    if (!left[start] || seen[start]) continue;
    queue.length = 0;
    queue.push(start);
    seen[start] = 1;
    let touches = false;
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q]!;
      const x = i % w;
      for (const n of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (n < 0 || n >= w * h) continue;
        if (vert[n] || horiz[n]) touches = true;
        if (!left[n] || seen[n]) continue;
        seen[n] = 1;
        queue.push(n);
      }
    }
    if (touches && queue.length <= FRINGE) for (const i of queue) left[i] = 0;
  }
  const rest = (i: number) => left[i] === 1;
  let open = new Map<string, { a: number; b: number; y: number }>();
  for (let y = 0; y <= h; y++) {
    const next = new Map<string, { a: number; b: number; y: number }>();
    if (y < h) {
      let x = 0;
      while (x < w) {
        if (!rest(y * w + x)) {
          x += 1;
          continue;
        }
        const a = x;
        while (x < w && rest(y * w + x)) x += 1;
        const key = `${a},${x}`;
        next.set(key, open.get(key) ?? { a, b: x, y });
      }
    }
    for (const [key, r] of open) if (next.get(key) !== r) box(r.a, r.y, r.b, y);
    open = next;
  }
  return out;
}

/** Doorways wider than this (m) are open plan, not doors. */
const MAX_DOORWAY = 2.2;
const MIN_DOORWAY = 0.5;
/** A found doorway reaches this far (m) either side of where two rooms meet, so it spans the wall. */
const DOORWAY_DEPTH = 0.3;

/**
 * Doorways between found rooms (and, with `outside`, to the outside): where two rooms grown by segmentRooms
 * meet in free space there is no wall, so each stretch of that meeting line between 0.5 and 2.2 m long is a
 * door. Returned as rectangles across the wall, long side along the opening, as plan doors are drawn.
 */
export function findDoorways(grid: Grid, labels: Int32Array, outside: boolean): number[][] {
  const { w, h, res, x0, y0, data } = grid;
  const n = w * h;
  const meet = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = labels[i]!;
    if (a < 0) continue;
    const x = i % w;
    for (const m of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (m < 0 || m >= n) continue;
      const b = labels[m]!;
      if ((b >= 0 && b !== a) || (outside && data[m] === OUTSIDE)) meet[i] = 1;
    }
  }
  const out: number[][] = [];
  const seen = new Uint8Array(n);
  const queue: number[] = [];
  for (let start = 0; start < n; start++) {
    if (!meet[start] || seen[start]) continue;
    queue.length = 0;
    queue.push(start);
    seen[start] = 1;
    let bx0 = w;
    let by0 = h;
    let bx1 = 0;
    let by1 = 0;
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q]!;
      const x = i % w;
      const y = (i - x) / w;
      bx0 = Math.min(bx0, x);
      bx1 = Math.max(bx1, x);
      by0 = Math.min(by0, y);
      by1 = Math.max(by1, y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const m = ny * w + nx;
          if (meet[m] && !seen[m]) {
            seen[m] = 1;
            queue.push(m);
          }
        }
      }
    }
    const ax = x0 + bx0 * res;
    const bx = x0 + (bx1 + 1) * res;
    const ay = y0 + by0 * res;
    const by = y0 + (by1 + 1) * res;
    const along = Math.max(bx - ax, by - ay);
    const across = Math.min(bx - ax, by - ay);
    // A meeting line, not an open-plan seam or a blob: long enough for a door, short enough not to be open plan, thin.
    if (along < MIN_DOORWAY || along > MAX_DOORWAY || across > 0.5) continue;
    if (bx - ax >= by - ay) {
      const cy = (ay + by) / 2;
      out.push([ax, cy - DOORWAY_DEPTH, bx, cy - DOORWAY_DEPTH, bx, cy + DOORWAY_DEPTH, ax, cy + DOORWAY_DEPTH]);
    } else {
      const cx = (ax + bx) / 2;
      out.push([cx - DOORWAY_DEPTH, ay, cx + DOORWAY_DEPTH, ay, cx + DOORWAY_DEPTH, by, cx - DOORWAY_DEPTH, by]);
    }
  }
  return out;
}
