// The map a drone draws as it flies: an occupancy grid filled in from the published scan, unknown (-1) where
// no beam has passed. `frontier-fly ros --map built` publishes it on /map, so a frontier explorer or a planner
// sees what it would see on a robot running SLAM (with a perfect pose: this is mapping, not localisation).
import type { BuildingSpec } from '../shared/types';

/** Metres per cell. */
export const BUILT_MAP_CELL = 0.1;

export class BuiltMap {
  readonly width: number;
  readonly height: number;
  readonly resolution = BUILT_MAP_CELL;
  private readonly floors: Int8Array[];

  constructor(spec: BuildingSpec) {
    const f = spec.floors[0]!;
    this.width = Math.ceil((f.w * spec.cellSize) / BUILT_MAP_CELL - 1e-6);
    this.height = Math.ceil((f.d * spec.cellSize) / BUILT_MAP_CELL - 1e-6);
    this.floors = spec.floors.map(() => new Int8Array(this.width * this.height).fill(-1));
  }

  clear(): void {
    for (const f of this.floors) f.fill(-1);
  }

  /** One floor's cells, row by row from the origin: -1 unknown, 0 free, 100 occupied. */
  floor(i: number): Int8Array {
    return this.floors[i]!;
  }

  /** Mark a scan taken at (x, y) on a floor: free along every beam, occupied where one ended on something. */
  integrate(floor: number, x: number, y: number, yaw: number, ranges: ArrayLike<number>, rangeMax: number): void {
    const g = this.floors[floor]!;
    const n = ranges.length;
    for (let i = 0; i < n; i++) {
      const a = yaw + (i / n) * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const r = Math.min(ranges[i]!, rangeMax);
      // Half-cell steps cross every cell the beam does, bar the odd corner.
      for (let d = 0; d < r; d += BUILT_MAP_CELL / 2) this.set(g, x + c * d, y + s * d, 0);
      // The hit is on the face of whatever stopped the beam: a hair further is inside it.
      if (ranges[i]! < rangeMax - 1e-4) this.set(g, x + c * (r + 0.01), y + s * (r + 0.01), 100);
    }
  }

  private set(g: Int8Array, x: number, y: number, value: number): void {
    const cx = Math.floor(x / BUILT_MAP_CELL);
    const cy = Math.floor(y / BUILT_MAP_CELL);
    if (cx < 0 || cy < 0 || cx >= this.width || cy >= this.height) return;
    const k = cy * this.width + cx;
    // A wall seen once stays: a beam that grazes its cell later does not rub it out.
    if (value === 0 && g[k] === 100) return;
    g[k] = value;
  }
}
