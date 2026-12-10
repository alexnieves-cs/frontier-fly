/**
 * The return supervisor every explorer pilot shares on return tasks (BenchContext.home), so the
 * tasks compare exploration, not homing code. Every `every` steps it plans the known-free path back
 * to take-off; once that path at `speed` × the task speed, plus `reserve` seconds, no longer fits in
 * the time left, it stops the explorer and flies the sensor-only planner home.
 *
 * On its own pose estimate (drift tasks: the frame carries the estimator's health) the supervisor
 * adds three things, none of which reads the truth (version 2, the own-pose return):
 *
 * - Doubt: once the estimator reports itself degraded or lost, it budgets the trip home at
 *   `doubtSpeed` × the task speed instead of `speed`, so it turns back earlier. A drifted map makes
 *   the way home slower than it looks.
 * - Re-anchoring (sim/homeAnchor.ts): it keeps the first seconds of lidar as a frozen map of the
 *   take-off room and, near home, matches sweeps against it to move the home goal to where take-off
 *   really is relative to the drone.
 * - Getting unstuck: walls painted at a drifted pose can close the doorway the drone came through, or
 *   put the planned way home through a real wall. A home plan with no path is planned again over all
 *   seen-free space; a drone that has not moved 0.3 m in `stuckS` seconds on its way home flies for
 *   `escapeS` seconds along the open lidar beam that points most nearly home, then plans again; and an
 *   explorer that has not moved in `exploreStuckS` seconds is sent home.
 */
import { LIDAR_H } from '../shared/constants';
import { HomeAnchor } from '../sim/homeAnchor';
import type { SensorCommand, SensorFrame, SensorPlanner } from '../sim/sensorPlanner';
import * as fdlibm from '../shared/fdlibm';

export const HOME_RETURN = { speed: 0.9, reserve: 5, every: 10 } as const;

/**
 * The own-pose additions (version 2). Picked on hard drift dev 110001-110060; the doubt delay and the
 * re-anchor bound on the drift and degraded-sensor dev splits (98001+, 140001+). Confirmed on fresh 280001+.
 */
export const OWN_POSE_RETURN = { doubtSpeed: 0.6, doubtS: 5, stuckS: 2, escapeS: 1.5, escapeSpeed: 0.6, exploreStuckS: 10, anchorEvery: 5, anchorMinReach: 0.6, anchorSigmas: 3 };

export const HOME_RETURN_VERSION = 2;

const POLICY_HZ = 20;

export class ReturnSupervisor {
  private steps = 0;
  private doubted = false;
  private doubtSteps = 0;
  /** The take-off point the estimate started from, before any re-anchoring. */
  private home0: [number, number] | null = null;
  private anchor: HomeAnchor | null = null;
  private stillAt: [number, number] | null = null;
  private still = 0;
  private escape = 0;
  private escapeDir = 0;
  /** What the last step did (diagnostics). */
  mode: 'explore' | 'home' | 'escape' = 'explore';

  constructor(
    readonly homer: SensorPlanner,
    private readonly maxSteps: number,
    private readonly speedH: number,
    private readonly own = OWN_POSE_RETURN,
  ) {}

  get homing(): boolean {
    return this.homer.homing;
  }

  /** The explorer has finished: go home now. */
  goHome(): void {
    this.homer.homing = true;
  }

  /**
   * One step: decide whether to turn back, and if homing, the command home (null: keep exploring).
   * `frame` carries the pilot's occupancy.
   */
  step(f: SensorFrame & { occupied?: Uint8Array }): SensorCommand | null {
    const homer = this.homer;
    const ownPose = !!f.health;
    if (ownPose) {
      if (f.health!.state !== 'tracking' && ++this.doubtSteps > this.own.doubtS * POLICY_HZ) this.doubted = true;
      homer.relaxHome = true;
      this.anchor ??= new HomeAnchor();
      this.anchor?.observe(f.pos[0], f.pos[1], f.yaw, f.lidar);
      this.watchStill(f);
      if (!homer.homing && this.still > this.own.exploreStuckS * POLICY_HZ) homer.homing = true;
    }
    if (!homer.homing && this.steps % HOME_RETURN.every === 0) {
      const left = (this.maxSteps - this.steps) / POLICY_HZ;
      const d = homer.homeDistance(f);
      const speed = this.doubted ? this.own.doubtSpeed : HOME_RETURN.speed;
      // No known path home (a map glitch): keep exploring and ask again next time.
      if (d < Infinity && d / (speed * this.speedH) + HOME_RETURN.reserve >= left) homer.homing = true;
    }
    this.steps += 1;
    this.mode = homer.homing ? 'home' : 'explore';
    if (!homer.homing) return null;
    if (ownPose) {
      this.home0 ??= homer.homePoint(f);
      if (this.anchor && this.steps % this.own.anchorEvery === 0) {
        const h = this.anchor.locate(f.pos[0], f.pos[1], f.yaw, f.lidar);
        // Trust a move of the home goal only as far as the estimator says it may have drifted: a
        // confident estimate (in a corridor that looks alike for metres) keeps its home.
        const reach = Math.max(this.own.anchorMinReach, this.own.anchorSigmas * f.health!.sigmaM);
        if (h && this.home0 && Math.hypot(h[0] - this.home0[0], h[1] - this.home0[1]) <= reach) homer.setHome(f, h[0], h[1]);
      }
      if (this.escape > 0) {
        this.escape -= 1;
        const v = this.own.escapeSpeed;
        const hc = homer.act(f);
        const [vx, vy] = homer.safeVelocity(f, fdlibm.cos(this.escapeDir) * v, fdlibm.sin(this.escapeDir) * v);
        this.mode = 'escape';
        return { vx, vy, vz: hc.vz, yawRate: 0, exploring: false };
      }
      if (this.still > this.own.stuckS * POLICY_HZ && !this.atHome(f)) {
        this.escapeDir = this.openBeamHome(f);
        this.escape = Math.round(this.own.escapeS * POLICY_HZ);
        this.still = 0;
        this.stillAt = null;
      }
    }
    return homer.act(f);
  }

  private atHome(f: SensorFrame): boolean {
    const h = this.homer.homePoint(f);
    return !!h && Math.hypot(h[0] - f.pos[0], h[1] - f.pos[1]) < 0.6;
  }

  private watchStill(f: SensorFrame): void {
    if (!this.stillAt || Math.hypot(f.pos[0] - this.stillAt[0], f.pos[1] - this.stillAt[1]) > 0.3) {
      this.stillAt = [f.pos[0], f.pos[1]];
      this.still = 0;
    } else this.still += 1;
  }

  /** World heading of the open lidar beam (2 m or more) pointing most nearly home; the longest beam if none is open. */
  private openBeamHome(f: SensorFrame): number {
    const h = this.homer.homePoint(f);
    const bearing = h ? fdlibm.atan2(h[1] - f.pos[1], h[0] - f.pos[0]) : f.yaw;
    let best = -Infinity;
    let dir = f.yaw;
    let far = -1;
    let farDir = f.yaw;
    for (let i = 0; i < LIDAR_H; i++) {
      const r = f.lidar[i]!;
      const a = f.yaw + (i / LIDAR_H) * Math.PI * 2;
      if (r > far) {
        far = r;
        farDir = a;
      }
      if (r < 2) continue;
      const s = fdlibm.cos(a - bearing) + 0.3 * Math.min(r, 4) / 4;
      if (s > best) {
        best = s;
        dir = a;
      }
    }
    return best > -Infinity ? dir : farDir;
  }
}
