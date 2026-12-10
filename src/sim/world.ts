import RAPIER from '@dimforge/rapier3d-compat';
import { CELL, DRONE_RADIUS } from '../shared/constants';
import { furnitureIndex, type FurnitureIndex } from '../gen/furniture';
import { buildingAabbs } from '../gen/parts';
import { isWalkable } from '../gen/validate';
import type { BuildingSpec } from '../shared/types';
import * as fdlibm from '../shared/fdlibm';

let ready: Promise<void> | null = null;

export function initPhysics(): Promise<void> {
  if (!ready) ready = RAPIER.init();
  return ready;
}

function sphereAabb(
  x: number,
  y: number,
  z: number,
  r: number,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): boolean {
  const cx = x < minX ? minX : x > maxX ? maxX : x;
  const cy = y < minY ? minY : y > maxY ? maxY : y;
  const cz = z < minZ ? minZ : z > maxZ ? maxZ : z;
  const dx = x - cx;
  const dy = y - cy;
  const dz = z - cz;
  return dx * dx + dy * dy + dz * dz < r * r;
}

export interface MoveResult {
  pos: [number, number, number];
  hit: boolean;
  blocked: [boolean, boolean, boolean];
}

export interface RayHit {
  dist: number;
  surface: number;
}

/**
 * Rapier owns the raycast colliders. Contact response uses the same grid
 * AABBs analytically so a step stays deterministic and cheap.
 *
 * Furniture (spec.furniture, planned in src/gen/furniture.ts) is solid: each
 * part is an oriented Rapier cuboid the lidar sees, and `penetrates` tests the
 * drone sphere against the same boxes through a per-cell bucket index, so only
 * boxes in the cells under the sphere are checked.
 */
export class PhysicsWorld {
  readonly spec: BuildingSpec;
  readonly furniture: FurnitureIndex;
  private readonly world: RAPIER.World;
  private readonly ray: RAPIER.Ray;
  /** Collider handle -> SURFACE class for furniture parts. */
  private readonly furnitureSurface = new Map<number, number>();
  /**
   * Look the surface up just past the hit point, in the cell the ray entered. The plain lookup at the
   * hit point lands in the free cell for a wall face the ray meets moving toward -x or -y, so those
   * faces read as floor (wood) and never as glass. Buildings with hazards (gen/hazards.ts) use the
   * exact lookup; the others keep the old one so every published number stays reproducible.
   */
  private readonly exactSurfaces: boolean;
  /**
   * Moving solids (bench/dynamic.ts: people walking, doors swinging shut), axis-aligned boxes the lidar,
   * the camera and the contact test all see while they are on. Empty on every other run, so nothing else moves.
   */
  private readonly dynamic: { collider: RAPIER.Collider; min: [number, number, number]; max: [number, number, number]; on: boolean }[] = [];

  constructor(spec: BuildingSpec) {
    this.spec = spec;
    this.exactSurfaces = spec.hazards != null;
    this.world = new RAPIER.World({ x: 0, y: 0, z: 0 });
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    for (const box of buildingAabbs(spec)) {
      const desc = RAPIER.ColliderDesc.cuboid(box.hx, box.hy, box.hz).setTranslation(box.cx, box.cy, box.cz);
      this.world.createCollider(desc, body);
    }
    this.furniture = furnitureIndex(spec);
    this.addFurniture(body);
    this.world.timestep = 1 / 60;
    this.world.step();
    this.ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
  }

  private addFurniture(body: RAPIER.RigidBody): void {
    for (const box of this.furniture.boxes) {
      const half = box.yaw / 2;
      const desc = RAPIER.ColliderDesc.cuboid(box.hx, box.hy, box.hz)
        .setTranslation(box.cx, box.cy, box.cz)
        .setRotation({ x: 0, y: 0, z: fdlibm.sin(half), w: fdlibm.cos(half) });
      const collider = this.world.createCollider(desc, body);
      this.furnitureSurface.set(collider.handle, box.surface);
    }
  }

  free(): void {
    this.world.free();
  }

  /** Add a moving solid of half extents hx, hy, hz (off until placed). Returns its id for moveDynamic. */
  addDynamic(hx: number, hy: number, hz: number, surface: number): number {
    const collider = this.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(-100, -100, -100).setEnabled(false));
    this.furnitureSurface.set(collider.handle, surface);
    this.dynamic.push({ collider, min: [0, 0, 0], max: [0, 0, 0], on: false });
    return this.dynamic.length - 1;
  }

  /** Place moving solid `id` centred at (x, y, z), or switch it off. Call syncDynamic() once all are placed. */
  moveDynamic(id: number, x: number, y: number, z: number, on: boolean): void {
    const d = this.dynamic[id]!;
    const half = d.collider.halfExtents();
    d.min = [x - half.x, y - half.y, z - half.z];
    d.max = [x + half.x, y + half.y, z + half.z];
    d.on = on;
    d.collider.setTranslation({ x, y, z });
    d.collider.setEnabled(on);
  }

  /** Bring ray casts up to date with the moving solids. */
  syncDynamic(): void {
    this.world.updateSceneQueries();
  }

  /** Remove every moving solid, so a pooled world is left as it was built. */
  clearDynamic(): void {
    if (!this.dynamic.length) return;
    for (const d of this.dynamic) {
      this.furnitureSurface.delete(d.collider.handle);
      this.world.removeCollider(d.collider, false);
    }
    this.dynamic.length = 0;
    this.world.updateSceneQueries();
  }

  /** The drone sphere at (x, y, z) touches a moving solid that is on. */
  hitsDynamic(x: number, y: number, z: number, radius = DRONE_RADIUS): boolean {
    for (const d of this.dynamic) {
      if (d.on && sphereAabb(x, y, z, radius, d.min[0], d.min[1], d.min[2], d.max[0], d.max[1], d.max[2])) return true;
    }
    return false;
  }

  surfaceAt(x: number, y: number, z: number): number {
    const floors = this.spec.floors;
    const f = Math.max(0, Math.min(floors.length - 1, Math.floor(z / this.spec.floorHeight)));
    const floor = floors[f]!;
    const gx = Math.max(0, Math.min(floor.w - 1, Math.floor(x / this.spec.cellSize)));
    const gz = Math.max(0, Math.min(floor.d - 1, Math.floor(y / this.spec.cellSize)));
    return floor.surfaces?.[gz * floor.w + gx] ?? 0;
  }

  cast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number): RayHit | null {
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-8 || maxDist <= 0) return null;
    const inv = 1 / len;
    this.ray.origin.x = ox;
    this.ray.origin.y = oy;
    this.ray.origin.z = oz;
    this.ray.dir.x = dx * inv;
    this.ray.dir.y = dy * inv;
    this.ray.dir.z = dz * inv;
    const hit = this.world.castRay(this.ray, maxDist, true);
    if (!hit) return null;
    const dist = hit.timeOfImpact;
    if (this.furnitureSurface.size > 0) {
      const surface = this.furnitureSurface.get(hit.collider.handle);
      if (surface != null) return { dist, surface };
    }
    const at = this.exactSurfaces ? dist + 1e-4 : dist;
    return {
      dist,
      surface: this.surfaceAt(ox + this.ray.dir.x * at, oy + this.ray.dir.y * at, oz + this.ray.dir.z * at),
    };
  }

  penetrates(p: [number, number, number], radius = DRONE_RADIUS): boolean {
    const [x, y, z] = p;
    const { floors, cellSize: cs, floorHeight: H } = this.spec;
    const floor0 = floors[0]!;
    if (x - radius < 0 || y - radius < 0 || x + radius > floor0.w * cs || y + radius > floor0.d * cs) return true;
    if (z - radius < -1e-4) return true;
    if (z + radius > floors.length * H + 1e-4) return true;
    for (let f = 0; f < floors.length; f++) {
      const z0 = f * H;
      const z1 = z0 + H;
      if (z + radius < z0 || z - radius > z1) continue;
      const floor = floors[f]!;
      const x0 = Math.max(0, Math.floor((x - radius) / cs));
      const x1 = Math.min(floor.w - 1, Math.floor((x + radius) / cs));
      const y0 = Math.max(0, Math.floor((y - radius) / cs));
      const y1 = Math.min(floor.d - 1, Math.floor((y + radius) / cs));
      for (let gz = y0; gz <= y1; gz++) {
        for (let gx = x0; gx <= x1; gx++) {
          if (floor.cells[gz * floor.w + gx] !== CELL.WALL) continue;
          if (sphereAabb(x, y, z, radius, gx * cs, gz * cs, z0, (gx + 1) * cs, (gz + 1) * cs, z1)) return true;
        }
      }
    }
    for (let k = 1; k < floors.length; k++) {
      const slab = k * H;
      if (Math.abs(z - slab) > radius) continue;
      const gx = Math.floor(x / cs);
      const gz = Math.floor(y / cs);
      const lower = floors[k - 1]!;
      if (gx < 0 || gz < 0 || gx >= lower.w || gz >= lower.d) return true;
      // Open only where a shaft joins floors k - 1 and k (the same rule as the slabs in gen/parts.ts).
      if (lower.cells[gz * lower.w + gx] !== CELL.SHAFT || floors[k]!.cells[gz * lower.w + gx] !== CELL.SHAFT) return true;
    }
    if (this.dynamic.length && this.hitsDynamic(x, y, z, radius)) return true;
    return this.furniture.hits(x, y, z, radius);
  }

  resolve(pos: [number, number, number], delta: [number, number, number], radius = DRONE_RADIUS): MoveResult {
    const next: [number, number, number] = [pos[0], pos[1], pos[2]];
    const blocked: [boolean, boolean, boolean] = [false, false, false];
    for (let axis = 0; axis < 3; axis++) {
      next[axis] += delta[axis];
      if (this.penetrates(next, radius)) {
        next[axis] -= delta[axis];
        blocked[axis] = true;
      }
    }
    return { pos: next, hit: blocked[0] || blocked[1] || blocked[2], blocked };
  }

  cellAt(x: number, y: number, z: number): { f: number; gx: number; gz: number; cell: number } | null {
    const f = Math.floor(z / this.spec.floorHeight);
    if (f < 0 || f >= this.spec.floors.length) return null;
    const floor = this.spec.floors[f]!;
    const gx = Math.floor(x / this.spec.cellSize);
    const gz = Math.floor(y / this.spec.cellSize);
    if (gx < 0 || gz < 0 || gx >= floor.w || gz >= floor.d) return null;
    return { f, gx, gz, cell: floor.cells[gz * floor.w + gx]! };
  }

  walkable(x: number, y: number, z: number): boolean {
    const hit = this.cellAt(x, y, z);
    return hit != null && isWalkable(hit.cell);
  }
}
