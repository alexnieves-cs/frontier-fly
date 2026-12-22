/**
 * The map a ROS 2 node can ask the crash test for (`--map built`): an occupancy grid drawn from the same
 * /scan and /odom the node gets, and from nothing else. It is what a mapping package would draw on the
 * drone, so on a drifting position it smears, and on a dead lidar sector it stays blank there.
 *
 * It must not give the building away either: it starts small and grows as beams reach further, so neither
 * its size nor its origin says how large the building is. People and doors move, so a cell is judged by the
 * beams that ended in it against those that crossed it since, not by the first one.
 */
import { LIDAR_MAX } from '../../shared/constants';
import * as fdlibm from '../../shared/fdlibm';
import { RANGE_MARGIN } from '../../ros/messages';

/** Metres per cell. */
export const SENSED_CELL = 0.1;
/** The map grows by whole blocks of this many cells. */
const BLOCK = 50;
/** Evidence for a wall per beam that ends in a cell, against one that crosses it, and where it stops counting. */
const HIT = 3;
const LIMIT = 12;
/** Between two neighbouring beams the space counts as seen while they are at most this far apart, m. */
const FILL_GAP = 0.3;

export interface SensedGrid {
  width: number;
  height: number;
  resolution: number;
  origin: readonly [number, number, number];
  /** Row by row from the origin: -1 unknown, 0 free, 100 occupied. */
  data: Int8Array;
}

/** One storey's evidence: 0 never sensed, above 0 something is there, below 0 free. */
interface Layer {
  /** First cell's index along x and y, in cells from the world's origin. */
  x0: number;
  y0: number;
  w: number;
  h: number;
  score: Int8Array;
}

export class SensedMap {
  private layers = new Map<number, Layer>();
  private readonly hits = new Set<number>();

  /** `storeyHeight`: metres from one floor to the next; each storey has a map of its own. */
  constructor(private readonly storeyHeight: number) {}

  storey(z: number): number {
    return Math.max(0, Math.floor(z / this.storeyHeight));
  }

  /**
   * Add a scan taken at the drone's own idea of where it is. A beam with no return says nothing: a dead or
   * dazzled ray reads the same as open space. The same goes for one that reads the full range but for noise.
   */
  integrate(pos: readonly [number, number, number], yaw: number, ranges: ArrayLike<number>, rangeMax = LIDAR_MAX): void {
    const n = ranges.length;
    const step = (2 * Math.PI) / n;
    const back = (i: number) => (ranges[i % n]! < rangeMax - RANGE_MARGIN ? ranges[i % n]! : 0);
    let reach = 0;
    for (let i = 0; i < n; i++) reach = Math.max(reach, back(i));
    const g = this.layer(pos, reach + 2 * SENSED_CELL);
    const at = (a: number, r: number) => (Math.floor((pos[1] + fdlibm.sin(a) * r) / SENSED_CELL) - g.y0) * g.w + Math.floor((pos[0] + fdlibm.cos(a) * r) / SENSED_CELL) - g.x0;
    const free = new Set<number>([at(0, 0)]);
    this.hits.clear();
    for (let i = 0; i < n; i++) {
      const r = back(i);
      if (!r) continue;
      const a = yaw + i * step;
      // A hair past the face of what stopped the beam is inside it.
      this.hits.add(at(a, r + 0.01));
      for (let d = 0; d < r; d += SENSED_CELL / 2) free.add(at(a, d));
      // Close to the drone neighbouring beams pass a hand's width apart: what lies between them is seen too.
      const near = Math.min(r, back(i + 1), FILL_GAP / step) - SENSED_CELL;
      const between = Math.ceil((near * step) / (SENSED_CELL / 2));
      for (let k = 1; k < between; k++) for (let d = 0; d < near; d += SENSED_CELL / 2) free.add(at(a + (k / between) * step, d));
    }
    for (const k of this.hits) g.score[k] = Math.min(LIMIT, g.score[k]! + HIT) || 1;
    for (const k of free) if (!this.hits.has(k)) g.score[k] = Math.max(-LIMIT, g.score[k]! - 1) || -1;
  }

  /** The storey's map so far. */
  grid(z: number): SensedGrid {
    const s = this.storey(z);
    const g = this.layers.get(s) ?? { x0: 0, y0: 0, w: 1, h: 1, score: new Int8Array(1) };
    return {
      width: g.w, height: g.h, resolution: SENSED_CELL, origin: [g.x0 * SENSED_CELL, g.y0 * SENSED_CELL, s * this.storeyHeight],
      data: g.score.map((v) => (v === 0 ? -1 : v > 0 ? 100 : 0)),
    };
  }

  /** The storey's layer, grown to hold everything within `reach` of the drone. */
  private layer(pos: readonly [number, number, number], reach: number): Layer {
    const s = this.storey(pos[2]);
    const old = this.layers.get(s);
    const lo = (v: number) => Math.floor((v - reach) / SENSED_CELL / BLOCK) * BLOCK;
    const hi = (v: number) => Math.ceil((v + reach) / SENSED_CELL / BLOCK) * BLOCK;
    const x0 = Math.min(old?.x0 ?? Infinity, lo(pos[0]));
    const y0 = Math.min(old?.y0 ?? Infinity, lo(pos[1]));
    const w = Math.max(old ? old.x0 + old.w : -Infinity, hi(pos[0])) - x0;
    const h = Math.max(old ? old.y0 + old.h : -Infinity, hi(pos[1])) - y0;
    if (old && w === old.w && h === old.h) return old;
    const g: Layer = { x0, y0, w, h, score: new Int8Array(w * h) };
    if (old) for (let r = 0; r < old.h; r++) g.score.set(old.score.subarray(r * old.w, (r + 1) * old.w), (r + old.y0 - y0) * w + old.x0 - x0);
    this.layers.set(s, g);
    return g;
  }
}
