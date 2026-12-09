import { describe, expect, it } from 'vitest';
import { LIDAR_H, LIDAR_MAX } from '../../src/shared/constants';
import { HomeAnchor } from '../../src/sim/homeAnchor';

/** A 6 x 4 m room with a pillar, take-off at (2, 1.5): the ring the drone's lidar reads at a pose. */
function ring(x: number, y: number, yaw: number): Float64Array {
  const out = new Float64Array(LIDAR_H);
  const walls: [number, number, number, number][] = [
    [0, 0, 6, 0],
    [6, 0, 6, 4],
    [6, 4, 0, 4],
    [0, 4, 0, 0],
    [4, 1, 4.4, 1],
    [4.4, 1, 4.4, 1.4],
    [4.4, 1.4, 4, 1.4],
    [4, 1.4, 4, 1],
  ];
  for (let i = 0; i < LIDAR_H; i++) {
    const a = yaw + (i / LIDAR_H) * Math.PI * 2;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    let best = LIDAR_MAX;
    for (const [x0, y0, x1, y1] of walls) {
      const ex = x1 - x0;
      const ey = y1 - y0;
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((x0 - x) * ey - (y0 - y) * ex) / den;
      const u = ((x0 - x) * dy - (y0 - y) * dx) / den;
      if (t > 0 && u >= 0 && u <= 1) best = Math.min(best, t);
    }
    out[i] = best;
  }
  return out;
}

describe('take-off room re-anchoring', () => {
  it('finds take-off in a drifted estimate frame from the frozen first-seconds map', () => {
    const anchor = new HomeAnchor();
    // Take-off: the estimate is right. Hover and turn for 4 s, then fly away.
    for (let k = 0; k < 80; k++) anchor.observe(2, 1.5, k * 0.02, ring(2, 1.5, k * 0.02));
    anchor.observe(5, 3, 0, ring(5, 3, 0));
    // Back near take-off, the estimate has drifted 0.9 m and 0.05 rad: the drone is truly at (3, 2.5)
    // but believes it is at (3.6, 3.2) with heading 0.05 too much.
    const trueX = 3;
    const trueY = 2.5;
    const est: [number, number, number] = [3.6, 3.2, 0.3 + 0.05];
    const h = anchor.locate(est[0], est[1], est[2], ring(trueX, trueY, 0.3));
    expect(h).not.toBeNull();
    // Where take-off is in the estimate's frame: the estimate's pose plus the true offset to take-off,
    // rotated by the heading error.
    const dx = 2 - trueX;
    const dy = 1.5 - trueY;
    const c = Math.cos(0.05);
    const s = Math.sin(0.05);
    const want = [est[0] + c * dx - s * dy, est[1] + s * dx + c * dy];
    expect(Math.hypot(h![0] - want[0]!, h![1] - want[1]!)).toBeLessThan(0.2);
  });

  it('matches nothing while still building, or when the estimate puts take-off far away', () => {
    const anchor = new HomeAnchor();
    anchor.observe(2, 1.5, 0, ring(2, 1.5, 0));
    expect(anchor.locate(2, 1.5, 0, ring(2, 1.5, 0))).toBeNull();
    for (let k = 0; k < 80; k++) anchor.observe(2, 1.5, 0, ring(2, 1.5, 0));
    expect(anchor.locate(30, 30, 0, ring(2, 1.5, 0))).toBeNull();
    anchor.observe(2, 1.5, 0, ring(2, 1.5, 0));
    expect(anchor.locate(2.1, 1.5, 0, ring(2, 1.5, 0))).not.toBeNull();
  });
});
