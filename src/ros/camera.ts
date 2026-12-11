// The drone's forward camera for the ROS 2 bridge: a colour image and a depth image of the building it is
// flying, drawn with the same z-buffered rasterizer as the vision camera (src/vision/raster.ts). It draws
// the walls, doors, glass and furniture of any BuildingSpec (a generated building, a real plan, an
// imported one), plus floor and ceiling slabs, so it works wherever the drone can fly.
import { CELL } from '../shared/constants';
import type { BuildingSpec } from '../shared/types';
import * as fdlibm from '../shared/fdlibm';
import type { CameraView } from '../perception/camera';
import { Raster, type Paint } from '../vision/raster';
import { buildingBoxes } from '../formats/flightLogs';
import type { PinholeIntrinsics } from './messages';

export interface BridgeCameraOptions {
  width?: number;
  height?: number;
  /** Horizontal field of view, radians. */
  fovX?: number;
  /** Where the camera sits on the drone, in base_link (x forward, y left, z up), metres. */
  mount?: readonly [number, number, number];
  /** Nothing farther than this is drawn (and depth reads NaN), metres. */
  far?: number;
}

/** One rendered frame: 8-bit RGB, row-major from the top-left, and z-depth in metres (NaN for no hit). */
export interface BridgeCameraFrame {
  rgb: Uint8Array;
  depth: Float32Array;
}

interface DrawBox {
  cx: number;
  cy: number;
  cz: number;
  hx: number;
  hy: number;
  hz: number;
  yaw: number;
  paint: Paint;
}

const paint = (r: number, g: number, b: number): Paint => ({ r, g, b, grain: 0, heat: 0, gloss: 0 });
const SLAB_FLOOR = paint(0.32, 0.3, 0.27);
const SLAB_CEILING = paint(0.78, 0.78, 0.76);
const SKY = [0.05, 0.06, 0.08] as const;
// Light from above and a little behind the nose, plus some ambient, so faces of a box read apart.
const LIGHT = (() => {
  const v = [0.35, 0.25, 0.9];
  const n = Math.hypot(v[0]!, v[1]!, v[2]!);
  return v.map((x) => x / n) as [number, number, number];
})();

// Linear 0..1 to 8-bit sRGB, through a 4096-step table (the camera converts every pixel of every frame).
const SRGB = (() => {
  const t = new Uint8Array(4097);
  for (let i = 0; i <= 4096; i++) {
    const c = i / 4096;
    t[i] = Math.round((c <= 0.0031308 ? 12.92 * c : 1.055 * fdlibm.pow(c, 1 / 2.4) - 0.055) * 255);
  }
  return t;
})();
const toSrgb = (v: number): number => SRGB[v <= 0 ? 0 : v >= 1 ? 4096 : Math.round(v * 4096)]!;

/** Row runs of cells on one floor that pass `keep`, as slabs at height z with the given thickness. */
function slabs(spec: BuildingSpec, floor: number, z: number, thick: number, look: Paint, keep: (cell: number) => boolean, out: DrawBox[]): void {
  const f = spec.floors[floor]!;
  const cs = spec.cellSize;
  for (let gz = 0; gz < f.d; gz++) {
    let gx = 0;
    while (gx < f.w) {
      if (!keep(f.cells[gz * f.w + gx]!)) {
        gx++;
        continue;
      }
      let end = gx + 1;
      while (end < f.w && keep(f.cells[gz * f.w + end]!)) end++;
      out.push({ cx: ((gx + end) / 2) * cs, cy: (gz + 0.5) * cs, cz: z, hx: ((end - gx) / 2) * cs, hy: cs / 2, hz: thick / 2, yaw: 0, paint: look });
      gx = end;
    }
  }
}

/** A forward camera fixed to the drone, drawing one building. */
export class BridgeCamera {
  readonly width: number;
  readonly height: number;
  readonly intrinsics: PinholeIntrinsics;
  readonly mount: readonly [number, number, number];
  private readonly fovY: number;
  private readonly far: number;
  private readonly raster: Raster;
  private readonly boxes: DrawBox[] = [];
  private readonly rgb: Uint8Array;
  private readonly depth: Float32Array;

  constructor(spec: BuildingSpec, options: BridgeCameraOptions = {}) {
    this.width = options.width ?? 160;
    this.height = options.height ?? 120;
    const fovX = options.fovX ?? Math.PI / 2;
    const tanX = fdlibm.tan(fovX / 2);
    const tanY = (tanX * this.height) / this.width;
    this.fovY = 2 * fdlibm.atan(tanY);
    this.far = options.far ?? 30;
    this.mount = options.mount ?? [0.1, 0, 0.02];
    const fx = this.width / (2 * tanX);
    const fy = this.height / (2 * tanY);
    this.intrinsics = { width: this.width, height: this.height, fx, fy, cx: this.width / 2, cy: this.height / 2 };
    this.raster = new Raster(this.width, this.height);
    this.rgb = new Uint8Array(this.width * this.height * 3);
    this.depth = new Float32Array(this.width * this.height);
    for (const b of buildingBoxes(spec)) {
      this.boxes.push({ cx: b.center[0], cy: b.center[1], cz: b.center[2], hx: b.size[0] / 2, hy: b.size[1] / 2, hz: b.size[2] / 2, yaw: b.yaw ?? 0, paint: paint(b.color[0], b.color[1], b.color[2]) });
    }
    const h = spec.floorHeight;
    const open = (cell: number) => cell !== CELL.SHAFT;
    // The ground and the roof are whole slabs; the floors between keep their stair shafts open.
    const whole = (z: number, look: Paint): DrawBox => {
      const f = spec.floors[0]!;
      const cs = spec.cellSize;
      return { cx: (f.w * cs) / 2, cy: (f.d * cs) / 2, cz: z, hx: (f.w * cs) / 2, hy: (f.d * cs) / 2, hz: 0.02, yaw: 0, paint: look };
    };
    this.boxes.push(whole(-0.02, SLAB_FLOOR), whole(spec.floors.length * h + 0.02, SLAB_CEILING));
    for (let f = 1; f < spec.floors.length; f++) slabs(spec, f, f * h, 0.04, SLAB_CEILING, open, this.boxes);
  }

  /** The camera's view from a drone pose (yaw, pitch, roll as in the simulator: z-y-x, radians). */
  private view(pos: readonly [number, number, number], yaw: number, pitch = 0, roll = 0): CameraView {
    const cy = fdlibm.cos(yaw);
    const sy = fdlibm.sin(yaw);
    const cp = fdlibm.cos(pitch);
    const sp = fdlibm.sin(pitch);
    const cr = fdlibm.cos(roll);
    const sr = fdlibm.sin(roll);
    // Columns of R = Rz(yaw) Ry(pitch) Rx(roll): the body's x (forward), y (left) and z (up) in the world.
    const fwd: [number, number, number] = [cy * cp, sy * cp, -sp];
    const left: [number, number, number] = [cy * sp * sr - sy * cr, sy * sp * sr + cy * cr, cp * sr];
    const up: [number, number, number] = [cy * sp * cr + sy * sr, sy * sp * cr - cy * sr, cp * cr];
    const m = this.mount;
    const position: [number, number, number] = [
      pos[0] + fwd[0] * m[0] + left[0] * m[1] + up[0] * m[2],
      pos[1] + fwd[1] * m[0] + left[1] * m[1] + up[1] * m[2],
      pos[2] + fwd[2] * m[0] + left[2] * m[1] + up[2] * m[2],
    ];
    return { position, forward: fwd, up, right: [-left[0], -left[1], -left[2]], fovY: this.fovY, aspect: this.width / this.height, near: 0.05, far: this.far };
  }

  /** Draw the building from a drone pose. The returned arrays are reused by the next call. */
  render(pos: readonly [number, number, number], yaw: number, pitch = 0, roll = 0): BridgeCameraFrame {
    const view = this.view(pos, yaw, pitch, roll);
    const r = this.raster;
    r.begin(view);
    for (const b of this.boxes) {
      if (b.yaw === 0) r.box(b.cx - b.hx, b.cy - b.hy, b.cz - b.hz, b.cx + b.hx, b.cy + b.hy, b.cz + b.hz, b.paint, 0);
      else r.orientedBox(b.cx, b.cy, b.cz, b.hx, b.hy, b.hz, b.yaw, b.paint, 0);
    }
    const fx = view.forward;
    for (let i = 0; i < this.width * this.height; i++) {
      const t = r.tri[i]!;
      const o = i * 3;
      if (t < 0) {
        this.rgb[o] = toSrgb(SKY[0]);
        this.rgb[o + 1] = toSrgb(SKY[1]);
        this.rgb[o + 2] = toSrgb(SKY[2]);
        this.depth[i] = NaN;
        continue;
      }
      const z = 1 / r.invZ[i]!;
      this.depth[i] = z;
      const nx = r.normal[t * 3]!;
      const ny = r.normal[t * 3 + 1]!;
      const nz = r.normal[t * 3 + 2]!;
      // Lambert on the face (both sides lit: normals of a box face may point either way) plus a headlight
      // term and a gentle fall-off with distance, so near walls read brighter than far ones.
      const lambert = Math.abs(nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
      const head = Math.abs(nx * fx[0] + ny * fx[1] + nz * fx[2]);
      const shade = (0.3 + 0.45 * lambert + 0.35 * head) / (1 + 0.02 * z);
      this.rgb[o] = toSrgb(r.paint[t * 6]! * shade);
      this.rgb[o + 1] = toSrgb(r.paint[t * 6 + 1]! * shade);
      this.rgb[o + 2] = toSrgb(r.paint[t * 6 + 2]! * shade);
    }
    return { rgb: this.rgb, depth: this.depth };
  }
}
