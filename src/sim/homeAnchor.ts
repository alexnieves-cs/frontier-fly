/**
 * Take-off room re-anchoring for the return home on a drifting pose (FrontierBench Hard drift tracks).
 *
 * In its first seconds the drone's pose estimate is as good as it will ever be: the estimator starts
 * from the measured take-off pose and has not flown anywhere yet. The anchor keeps the lidar sweeps of
 * those seconds as a small frozen map of the take-off room, painted at those early poses and never
 * touched again. On the way home, once the estimate says take-off is near, each sweep is matched
 * against that frozen map with a correlative search (loc/match.ts searchScan, then a refinement). A
 * clear match says where the drone is relative to where it took off, whatever the estimate drifted to
 * since, so the supervisor moves its home goal to that spot in the estimate's frame. It reads only the
 * pilot's own lidar and pose estimate; nothing here sees the truth.
 */
import { LIDAR_MAX } from '../shared/constants';
import { between, compose } from '../loc/graph';
import { LikelihoodGrid } from '../loc/grid';
import { DEFAULT_MATCH, endpoints, matchScan, searchScan } from '../loc/match';

export interface HomeAnchorOptions {
  /** Sweeps folded into the frozen map: those taken while within this far of take-off, m, ... */
  buildRadius: number;
  /** ... and before this many steps. */
  buildSteps: number;
  /** Match only when the estimate puts take-off within this range, m. */
  matchRange: number;
  /** Correlative search window, m and rad. */
  halfXY: number;
  halfYaw: number;
  /** Accept a match whose search score (share of returns near the frozen walls) reaches this. */
  minScore: number;
  /** ... and beats the estimate's own pose by this much. */
  minGain: number;
  /** A refinement is kept when this share of its returns are inliers. */
  minInliers: number;
  /** Returns a sweep needs near the frozen map to be matched at all. */
  minUsed: number;
}

export const HOME_ANCHOR: HomeAnchorOptions = { buildRadius: 1.5, buildSteps: 80, matchRange: 6, halfXY: 2, halfYaw: 0.2, minScore: 0.55, minGain: 0.1, minInliers: 0.7, minUsed: 10 };

/** Half-width of the frozen map around take-off, m: the 8 m ring seen from up to buildRadius away. */
const SPAN = 10;

export class HomeAnchor {
  readonly opts: HomeAnchorOptions;
  private grid: LikelihoodGrid | null = null;
  private home: [number, number] | null = null;
  private steps = 0;
  private frozen = false;
  private added = 0;
  /** Matches accepted and tried (diagnostics). */
  accepted = 0;
  tried = 0;

  constructor(opts: Partial<HomeAnchorOptions> = {}) {
    this.opts = { ...HOME_ANCHOR, ...opts };
  }

  /** Feed one step of the pilot's pose estimate and lidar (meters, ray i at yaw + i * 2π / n). */
  observe(x: number, y: number, yaw: number, lidar: ArrayLike<number>): void {
    this.steps += 1;
    if (this.frozen) return;
    if (!this.home) {
      this.home = [x, y];
      this.grid = new LikelihoodGrid(x - SPAN, y - SPAN, 2 * SPAN, 2 * SPAN, 0.1, 1);
    }
    if (this.steps > this.opts.buildSteps || Math.hypot(x - this.home[0], y - this.home[1]) > this.opts.buildRadius) {
      this.frozen = true;
      this.grid!.refresh();
      return;
    }
    this.grid!.integrate(x, y, yaw, lidar, LIDAR_MAX);
    this.added += 1;
  }

  /**
   * Where take-off is in the estimate's current frame, matched from this sweep, or null when the
   * estimate puts take-off out of range or the sweep does not clearly match the frozen map.
   */
  locate(x: number, y: number, yaw: number, lidar: ArrayLike<number>): [number, number] | null {
    const o = this.opts;
    if (!this.frozen || !this.home || !this.grid || this.added === 0) return null;
    if (Math.hypot(x - this.home[0], y - this.home[1]) > o.matchRange) return null;
    const pts = endpoints(lidar, LIDAR_MAX);
    if (pts.n < o.minUsed) return null;
    this.tried += 1;
    const best = searchScan(this.grid, pts, x, y, yaw, o.halfXY, o.halfYaw, DEFAULT_MATCH);
    if (best.score < o.minScore) return null;
    // Move home only for a match clearly better than the estimate's own pose: in a room that looks
    // alike from several spots (or with a blind lidar sector), a near-tie elsewhere is not evidence.
    const here = searchScan(this.grid, pts, x, y, yaw, 0, 0, DEFAULT_MATCH);
    if (best.score - here.score < o.minGain) return null;
    // A refinement where the frozen map has wall directions; a 32-ray ring often leaves them unknown,
    // and then the search's 0.1 m pose stands.
    const m = matchScan(this.grid, pts, best.x, best.y, best.yaw, null, DEFAULT_MATCH);
    const refined = m.used >= o.minUsed && m.inliers / m.used >= o.minInliers && Math.hypot(m.x - best.x, m.y - best.y) < 0.3;
    if (refined) {
      best.x = m.x;
      best.y = m.y;
      best.yaw = m.yaw;
    }
    this.accepted += 1;
    // m is the drone's pose in the take-off frame; carry take-off into the estimate's frame.
    const h = compose([x, y, yaw], between([best.x, best.y, best.yaw], [this.home[0], this.home[1], 0]));
    return [h[0], h[1]];
  }
}
