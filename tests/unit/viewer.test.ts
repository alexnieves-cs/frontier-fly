// The SDK's flight viewer (src/viewer/flight.ts, `frontier-fly/viewer`): recording leaves the flight untouched,
// and the SVG and canvas drawings put the plan and the path where the building says.
import { describe, expect, it } from 'vitest';
import { BASELINES, BENCH_TASKS, benchRuns, createEnv, runBenchEpisode } from 'frontier-fly/experimental';
import { DEFAULT_COLORS, drawFlight, drawingSize, flightSvg, recordFlight, type Canvas2D } from 'frontier-fly/viewer';
import { CELL } from '../../src/shared/constants';
import type { BuildingSpec } from '../../src/shared/types';

/** A 4 x 3 one-floor building: walls round the edge, one door, one shaft cell, 1 m cells. */
function tinyBuilding(floors = 1): BuildingSpec {
  const w = 4;
  const d = 3;
  const cells = new Uint8Array(w * d).fill(CELL.EMPTY);
  for (let x = 0; x < w; x++) cells[x] = cells[(d - 1) * w + x] = CELL.WALL;
  cells[1 * w + 0] = CELL.WALL;
  cells[1 * w + 3] = CELL.DOOR;
  cells[1 * w + 2] = CELL.SHAFT;
  return { seed: 1, cellSize: 1, floorHeight: 3, floors: Array.from({ length: floors }, () => ({ w, d, cells, rooms: [] })), spawn: [1.5, 1.5, 1], reachableVoxels: 4 };
}

class RecordingContext implements Canvas2D {
  fillStyle: unknown = '';
  strokeStyle: unknown = '';
  lineWidth = 1;
  lineJoin: unknown = '';
  lineCap: unknown = '';
  calls: string[] = [];
  fills: string[] = [];
  fillRect(x: number, y: number, w: number, h: number) {
    this.fills.push(`${String(this.fillStyle)} ${x},${y},${w},${h}`);
  }
  beginPath() {
    this.calls.push('begin');
  }
  moveTo(x: number, y: number) {
    this.calls.push(`M${x},${y}`);
  }
  lineTo(x: number, y: number) {
    this.calls.push(`L${x},${y}`);
  }
  arc(x: number, y: number, r: number) {
    this.calls.push(`arc${x},${y},${r}`);
  }
  stroke() {
    this.calls.push(`stroke ${String(this.strokeStyle)}`);
  }
  fill() {
    this.calls.push(`fill ${String(this.fillStyle)}`);
  }
}

describe('flight viewer', () => {
  it('sizes a drawing from the plan, the scale and the margin', () => {
    expect(drawingSize(tinyBuilding())).toEqual({ width: 4 * 12 + 16, height: 3 * 12 + 16 });
    expect(drawingSize(tinyBuilding(), { scale: 10, margin: 0 })).toEqual({ width: 40, height: 30 });
  });

  it('draws every cell in its colour and the path in metres, as SVG', () => {
    const trail = [1.5, 1.5, 1, 2, 1.5, 1, 2.5, 1.5, 1];
    const svg = flightSvg(tinyBuilding(), trail, { scale: 10, margin: 0 });
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"')).toBe(true);
    expect(svg.match(/<rect x=/g)).toHaveLength(12);
    expect(svg).toContain(`<rect x="30" y="10" width="10" height="10" fill="${DEFAULT_COLORS.door}"/>`);
    expect(svg).toContain(`<rect x="20" y="10" width="10" height="10" fill="${DEFAULT_COLORS.shaft}"/>`);
    expect(svg).toContain('<path d="M15 15L20 15L25 15"');
    expect(svg).toContain(`<circle cx="25" cy="15" r="4" fill="${DEFAULT_COLORS.drone}"/>`);
  });

  it('draws only the floor asked for, defaulting to where the flight ends', () => {
    const trail = [1.5, 1.5, 1, 1.5, 1.5, 4, 2.5, 1.5, 4];
    expect(flightSvg(tinyBuilding(2), trail, { margin: 0, scale: 10 })).toContain('<path d="M15 15L25 15"');
    const ground = flightSvg(tinyBuilding(2), trail, { floor: 0, margin: 0, scale: 10 });
    expect(ground).not.toContain('<path');
    expect(ground).toContain('<circle cx="15" cy="15"');
    expect(flightSvg(tinyBuilding(2), [], { floor: 7 })).not.toContain('<circle');
  });

  it('escapes colours it writes into SVG attributes', () => {
    expect(flightSvg(tinyBuilding(), [], { colors: { background: '"><script>' } })).toContain('fill="&quot;&gt;&lt;script&gt;"');
  });

  it('draws the same picture onto a 2D context', () => {
    const ctx = new RecordingContext();
    drawFlight(ctx, tinyBuilding(), [1.5, 1.5, 1, 2.5, 1.5, 1], { scale: 10, margin: 0, colors: { trail: 'cyan' } });
    expect(ctx.fills[0]).toBe(`${DEFAULT_COLORS.background} 0,0,40,30`);
    expect(ctx.fills).toHaveLength(13);
    expect(ctx.fills).toContain(`${DEFAULT_COLORS.wall} 0,0,10,10`);
    expect(ctx.calls).toEqual(['begin', 'M15,15', 'L25,15', 'stroke cyan', 'begin', 'arc25,15,4', `fill ${DEFAULT_COLORS.drone}`]);
  });

  it('records a flight without changing it', async () => {
    const env = await createEnv();
    try {
      const ti = BENCH_TASKS.findIndex((t) => t.id === 'room');
      const run = benchRuns('test', ti)[0]!;
      const plain = runBenchEpisode(env, BENCH_TASKS[ti]!, run, BASELINES.planner!());
      const rec = recordFlight(env, BENCH_TASKS[ti]!, run, BASELINES.planner!(), { every: 10 });
      expect(rec.episode).toEqual(plain);
      expect(rec.every).toBe(10);
      expect(rec.trail.length).toBe((Math.ceil(plain.steps / 10) + 1) * 3);
      expect(rec.building.floors.length).toBeGreaterThan(0);
      expect(flightSvg(rec.building, rec.trail)).toContain('<path d="M');
    } finally {
      env.dispose();
    }
  });
});
