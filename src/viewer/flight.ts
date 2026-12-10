// A small, dependency-free flight viewer for the SDK (`frontier-fly/viewer`): record a FrontierBench flight's
// path, then draw it top-down over the floor plan, as an SVG string (works anywhere, Node included) or onto any
// 2D canvas context. The site's own 3D scenes are internal; this is the piece other people can embed.
import { runBenchEpisode, type BenchEpisode } from '../bench/run';
import type { BenchPilot } from '../bench/pilot';
import type { BenchRun, BenchTask } from '../bench/tasks';
import { CELL } from '../shared/constants';
import type { BuildingSpec } from '../shared/types';
import type { ExplorerEnv } from '../sim/env';

/** A recorded flight: the scored episode, the building it flew and where the drone was. */
export interface FlightRecording {
  episode: BenchEpisode;
  building: BuildingSpec;
  /** Drone positions in metres, flattened `[x, y, z, x, y, z, ...]`: x and y horizontal, z up. */
  trail: number[];
  /** Simulation steps between two trail samples (20 steps per second). */
  every: number;
}

export interface RecordOptions {
  /** Keep one position every this many steps. Default 5 (four a second). */
  every?: number;
}

/**
 * Fly one scored FrontierBench episode, exactly as `runBenchEpisode` does, and keep the drone's path for drawing.
 * Recording only reads the drone's position, so the episode is the same flight `runBenchEpisode` would fly.
 */
export function recordFlight(env: ExplorerEnv, task: BenchTask, run: BenchRun, pilot: BenchPilot, options: RecordOptions = {}): FlightRecording {
  const every = Math.max(1, Math.floor(options.every ?? 5));
  const trail: number[] = [];
  const episode = runBenchEpisode(env, task, run, pilot, (step) => {
    if (step % every === 0) trail.push(...env.position);
  });
  trail.push(...env.position);
  const building = env.building;
  if (!building) throw new Error('recordFlight: the env has no building after the episode');
  return { episode, building, trail, every };
}

/** Colours of a drawing; every field is a CSS colour. */
export interface ViewerColors {
  background: string;
  floor: string;
  wall: string;
  door: string;
  shaft: string;
  trail: string;
  drone: string;
}

export const DEFAULT_COLORS: ViewerColors = {
  background: '#0b1220',
  floor: '#16213a',
  wall: '#c8d3e6',
  door: '#6b7a99',
  shaft: '#3a2f55',
  trail: '#56e0ff',
  drone: '#ffd166',
};

export interface DrawOptions {
  /** Which floor to draw, from 0. Default: the floor the flight ends on. */
  floor?: number;
  /** Pixels per metre. Default 12. */
  scale?: number;
  /** Margin around the plan, pixels. Default 8. */
  margin?: number;
  colors?: Partial<ViewerColors>;
}

/** The part of a 2D canvas context the viewer uses: a browser canvas, an OffscreenCanvas or node-canvas all fit. */
export interface Canvas2D {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineJoin: unknown;
  lineCap: unknown;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, start: number, end: number): void;
  stroke(): void;
  fill(): void;
}

interface Layout {
  floor: number;
  scale: number;
  margin: number;
  width: number;
  height: number;
  colors: ViewerColors;
  cells: { x: number; y: number; size: number; color: string }[];
  path: [number, number][];
}

function layout(building: BuildingSpec, trail: readonly number[], options: DrawOptions): Layout {
  const n = Math.floor(trail.length / 3);
  const lastZ = n > 0 ? trail[n * 3 - 1]! : 0;
  const floor = Math.min(building.floors.length - 1, Math.max(0, options.floor ?? Math.floor(lastZ / building.floorHeight)));
  const grid = building.floors[floor]!;
  const scale = options.scale ?? 12;
  const margin = options.margin ?? 8;
  const colors = { ...DEFAULT_COLORS, ...options.colors };
  const size = building.cellSize * scale;
  const cells: Layout['cells'] = [];
  for (let z = 0; z < grid.d; z++) {
    for (let x = 0; x < grid.w; x++) {
      const c = grid.cells[z * grid.w + x];
      const color = c === CELL.WALL ? colors.wall : c === CELL.DOOR ? colors.door : c === CELL.SHAFT ? colors.shaft : colors.floor;
      cells.push({ x: margin + x * size, y: margin + z * size, size, color });
    }
  }
  const path: [number, number][] = [];
  const lo = floor * building.floorHeight;
  const hi = lo + building.floorHeight;
  for (let i = 0; i < n; i++) {
    const z = trail[i * 3 + 2]!;
    if (z < lo - 0.5 || z > hi + 0.5) continue;
    path.push([margin + trail[i * 3]! * scale, margin + trail[i * 3 + 1]! * scale]);
  }
  return { floor, scale, margin, width: Math.ceil(grid.w * size + margin * 2), height: Math.ceil(grid.d * size + margin * 2), colors, cells, path };
}

/** The size in pixels a drawing of this building takes with these options. */
export function drawingSize(building: BuildingSpec, options: DrawOptions = {}): { width: number; height: number } {
  const { width, height } = layout(building, [], { floor: 0, ...options });
  return { width, height };
}

const r2 = (v: number): string => (Math.round(v * 100) / 100).toString();
const attr = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** A top-down SVG of one floor of the building with the flight's path on it. */
export function flightSvg(building: BuildingSpec, trail: readonly number[], options: DrawOptions = {}): string {
  const l = layout(building, trail, options);
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${l.width}" height="${l.height}" viewBox="0 0 ${l.width} ${l.height}">`];
  parts.push(`<rect width="${l.width}" height="${l.height}" fill="${attr(l.colors.background)}"/>`);
  for (const c of l.cells) parts.push(`<rect x="${r2(c.x)}" y="${r2(c.y)}" width="${r2(c.size)}" height="${r2(c.size)}" fill="${attr(c.color)}"/>`);
  if (l.path.length > 1) {
    const d = l.path.map(([x, y], i) => `${i ? 'L' : 'M'}${r2(x)} ${r2(y)}`).join('');
    parts.push(`<path d="${d}" fill="none" stroke="${attr(l.colors.trail)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
  }
  const end = l.path[l.path.length - 1];
  if (end) parts.push(`<circle cx="${r2(end[0])}" cy="${r2(end[1])}" r="4" fill="${attr(l.colors.drone)}"/>`);
  parts.push('</svg>');
  return parts.join('');
}

/** Draw one floor of the building and the flight's path onto a 2D context. Size the canvas with `drawingSize`. */
export function drawFlight(ctx: Canvas2D, building: BuildingSpec, trail: readonly number[], options: DrawOptions = {}): void {
  const l = layout(building, trail, options);
  ctx.fillStyle = l.colors.background;
  ctx.fillRect(0, 0, l.width, l.height);
  for (const c of l.cells) {
    ctx.fillStyle = c.color;
    ctx.fillRect(c.x, c.y, c.size, c.size);
  }
  if (l.path.length > 1) {
    ctx.strokeStyle = l.colors.trail;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    l.path.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
  }
  const end = l.path[l.path.length - 1];
  if (end) {
    ctx.fillStyle = l.colors.drone;
    ctx.beginPath();
    ctx.arc(end[0], end[1], 4, 0, Math.PI * 2);
    ctx.fill();
  }
}
