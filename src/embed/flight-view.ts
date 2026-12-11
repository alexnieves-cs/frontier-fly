// The player's picture: the building top-down, the path flown so far and the drone with its lidar, drawn onto a
// 2D canvas at the current playback time. Only the floor the drone is on is drawn solid.
import type { FlightLogFrame } from '../formats/mcap';
import type { EmbedFlight } from './flight';

/** The part of a 2D canvas context the player draws with. */
export interface PlayerCanvas {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineJoin: unknown;
  lineCap: unknown;
  globalAlpha: number;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(a: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, start: number, end: number): void;
  stroke(): void;
  fill(): void;
}

export const PLAYER_COLORS = {
  background: '#05080b',
  grid: 'rgba(255,255,255,0.05)',
  ghost: 'rgba(201,214,222,0.10)',
  floor: '#0e1821',
  trail: '#56e0ff',
  trailOld: 'rgba(86,224,255,0.25)',
  drone: '#ffd166',
  lidar: 'rgba(61,255,154,0.22)',
};

/** The view: metres to pixels, fitted to the canvas with a margin. */
export interface View {
  scale: number;
  ox: number;
  oy: number;
}

/** The flight's horizontal extent, metres: every box and sample. */
export function bounds(flight: EmbedFlight): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of flight.boxes) {
    const r = Math.hypot(b.size[0], b.size[1]) / 2;
    const e = b.yaw ? r : 0;
    x0 = Math.min(x0, b.center[0] - (e || b.size[0] / 2));
    x1 = Math.max(x1, b.center[0] + (e || b.size[0] / 2));
    y0 = Math.min(y0, b.center[1] - (e || b.size[1] / 2));
    y1 = Math.max(y1, b.center[1] + (e || b.size[1] / 2));
  }
  for (const f of flight.frames) {
    x0 = Math.min(x0, f.pos[0]);
    x1 = Math.max(x1, f.pos[0]);
    y0 = Math.min(y0, f.pos[1]);
    y1 = Math.max(y1, f.pos[1]);
  }
  if (!Number.isFinite(x0)) return { x0: -5, y0: -5, x1: 5, y1: 5 };
  return { x0, y0, x1, y1 };
}

/** Fit the extent into width x height pixels. North (+y) is up. */
export function fitView(b: ReturnType<typeof bounds>, width: number, height: number, margin = 16): View {
  const w = Math.max(1, b.x1 - b.x0);
  const h = Math.max(1, b.y1 - b.y0);
  const scale = Math.max(0.01, Math.min((width - 2 * margin) / w, (height - 2 * margin) / h));
  return { scale, ox: (width - w * scale) / 2 - b.x0 * scale, oy: (height + h * scale) / 2 + b.y0 * scale };
}

/** The index of the last frame at or before t (binary search), or -1 before the first. */
export function frameAt(frames: readonly FlightLogFrame[], t: number): number {
  let lo = 0;
  let hi = frames.length - 1;
  if (hi < 0 || frames[0]!.t > t) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid]!.t <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The drone's pose at time t, interpolated between samples. */
export function poseAt(frames: readonly FlightLogFrame[], t: number): { pos: [number, number, number]; yaw: number; frame: number } | null {
  const i = frameAt(frames, t);
  if (i < 0) return frames.length ? { pos: [...frames[0]!.pos], yaw: frames[0]!.yaw ?? 0, frame: 0 } : null;
  const a = frames[i]!;
  const b = frames[i + 1];
  if (!b || b.t <= a.t) return { pos: [...a.pos], yaw: a.yaw ?? 0, frame: i };
  const k = Math.min(1, (t - a.t) / (b.t - a.t));
  const ya = a.yaw ?? 0;
  let dy = (b.yaw ?? ya) - ya;
  dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  return { pos: [a.pos[0] + (b.pos[0] - a.pos[0]) * k, a.pos[1] + (b.pos[1] - a.pos[1]) * k, a.pos[2] + (b.pos[2] - a.pos[2]) * k], yaw: ya + dy * k, frame: i };
}

const rgba = (c: readonly number[], alpha = 1): string => `rgba(${Math.round((c[0] ?? 0.6) * 255)},${Math.round((c[1] ?? 0.6) * 255)},${Math.round((c[2] ?? 0.6) * 255)},${((c[3] ?? 1) * alpha).toFixed(3)})`;

/**
 * Draw the flight at time t. `width` and `height` are CSS pixels; `dpr` is the canvas's device pixel ratio.
 * A box counts as on the drone's floor when its height span holds the drone's height.
 */
export function drawPlayer(ctx: PlayerCanvas, flight: EmbedFlight, t: number, view: View, width: number, height: number, dpr = 1): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = PLAYER_COLORS.background;
  ctx.fillRect(0, 0, width, height);
  const X = (x: number) => view.ox + x * view.scale;
  const Y = (y: number) => view.oy - y * view.scale;

  // A 1 m grid where it is at least 8 px apart, else a 5 m one.
  const step = view.scale >= 8 ? 1 : 5;
  if (view.scale * step >= 6) {
    ctx.strokeStyle = PLAYER_COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const x0 = Math.floor(-view.ox / view.scale / step) * step;
    for (let x = x0; X(x) <= width; x += step) {
      ctx.moveTo(X(x), 0);
      ctx.lineTo(X(x), height);
    }
    const y0 = Math.floor((view.oy - height) / view.scale / step) * step;
    for (let y = y0; Y(y) >= 0; y += step) {
      ctx.moveTo(0, Y(y));
      ctx.lineTo(width, Y(y));
    }
    ctx.stroke();
  }

  const pose = poseAt(flight.frames, t);
  const z = pose?.pos[2] ?? 1;
  // The floor the drone is on: the extent of its walls, a shade lighter than outside.
  let fx0 = Infinity;
  let fy0 = Infinity;
  let fx1 = -Infinity;
  let fy1 = -Infinity;
  for (const b of flight.boxes) {
    if (z < b.center[2] - b.size[2] / 2 - 0.05 || z > b.center[2] + b.size[2] / 2 + 0.05) continue;
    fx0 = Math.min(fx0, b.center[0] - b.size[0] / 2);
    fx1 = Math.max(fx1, b.center[0] + b.size[0] / 2);
    fy0 = Math.min(fy0, b.center[1] - b.size[1] / 2);
    fy1 = Math.max(fy1, b.center[1] + b.size[1] / 2);
  }
  // A mission's woods-and-buildings world has no one floor: only fill a single building's extent.
  if (Number.isFinite(fx0) && flight.metadata.kind !== 'mission') {
    ctx.fillStyle = PLAYER_COLORS.floor;
    ctx.fillRect(X(fx0), Y(fy1), (fx1 - fx0) * view.scale, (fy1 - fy0) * view.scale);
  }
  // Boxes: other floors as faint ghosts first, then the drone's floor solid.
  for (const pass of [0, 1]) {
    for (const b of flight.boxes) {
      const onFloor = z >= b.center[2] - b.size[2] / 2 - 0.05 && z <= b.center[2] + b.size[2] / 2 + 0.05;
      if (onFloor !== (pass === 1)) continue;
      ctx.fillStyle = onFloor ? rgba(b.color) : PLAYER_COLORS.ghost;
      const w = b.size[0] * view.scale;
      const h = b.size[1] * view.scale;
      if (b.yaw) {
        ctx.save();
        ctx.translate(X(b.center[0]), Y(b.center[1]));
        ctx.rotate(-b.yaw);
        ctx.fillRect(-w / 2, -h / 2, Math.max(1, w), Math.max(1, h));
        ctx.restore();
      } else {
        ctx.fillRect(X(b.center[0]) - w / 2, Y(b.center[1]) - h / 2, Math.max(1, w), Math.max(1, h));
      }
    }
  }
  if (!pose) return;

  // The path flown so far: on this floor bright, elsewhere faint.
  const last = pose.frame;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1.5, Math.min(3, view.scale * 0.12));
  for (const pass of [0, 1]) {
    ctx.strokeStyle = pass ? PLAYER_COLORS.trail : PLAYER_COLORS.trailOld;
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i <= last; i++) {
      const f = flight.frames[i]!;
      const same = Math.abs(f.pos[2] - z) < 1.2;
      if (same !== (pass === 1)) {
        pen = false;
        continue;
      }
      if (pen) ctx.lineTo(X(f.pos[0]), Y(f.pos[1]));
      else ctx.moveTo(X(f.pos[0]), Y(f.pos[1]));
      pen = true;
    }
    if (pass === 1 && pen) ctx.lineTo(X(pose.pos[0]), Y(pose.pos[1]));
    ctx.stroke();
  }

  // The lidar of the latest sample, body-relative angles.
  const scanFrame = flight.frames[last];
  if (scanFrame?.scan && flight.scan) {
    ctx.strokeStyle = PLAYER_COLORS.lidar;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const { startAngle, angleStep } = flight.scan;
    scanFrame.scan.forEach((r, k) => {
      const a = pose.yaw + startAngle + k * angleStep;
      ctx.moveTo(X(pose.pos[0]), Y(pose.pos[1]));
      ctx.lineTo(X(pose.pos[0] + Math.cos(a) * r), Y(pose.pos[1] + Math.sin(a) * r));
    });
    ctx.stroke();
  }

  // The drone: an arrowhead pointing where it heads.
  const size = Math.max(6, Math.min(12, view.scale * 0.6));
  ctx.save();
  ctx.translate(X(pose.pos[0]), Y(pose.pos[1]));
  ctx.rotate(-pose.yaw);
  ctx.fillStyle = PLAYER_COLORS.drone;
  ctx.beginPath();
  ctx.moveTo(size, 0);
  ctx.lineTo(-size * 0.7, size * 0.6);
  ctx.lineTo(-size * 0.35, 0);
  ctx.lineTo(-size * 0.7, -size * 0.6);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
