/**
 * What a learned integrity monitor reads (FrontierBench Hard's integrity track, docs/INTEGRITY.md).
 *
 * The estimator's own 1σ is a poor protection level: on the 40 m building with the short-range ring
 * it sits over the alert limit whether the pose is good or bad, and when lidar and flow fail
 * mid-flight it stays near 0.18 m while the true error reaches tens of metres. Its internals say more:
 * how many returns the last sweep had and how many the matcher used, whether sweeps are still being
 * accepted and how far each acceptance moved the pose, how long the flow sensor has been silent and
 * how far the drone has flown on dead reckoning since the last accepted match.
 *
 * IntegrityFeatures turns those into a fixed vector, one per policy step, with a little memory
 * (exponential averages and "time since" counters). It reads only what the drone has: the
 * estimator and the sensor frame it was given. Nothing here reads the truth.
 */
import type { PoseEstimator } from './estimator';
import type { LocFrame } from './types';
import * as fdlibm from '../shared/fdlibm';

/** Feature names, in vector order (the model file stores them too, so a reorder is caught). */
export const INTEGRITY_FEATURES = [
  'logSigma',
  'logSigmaMap',
  'logSigmaYaw',
  'degraded',
  'lost',
  'logSinceMatchS',
  'logSinceFlowS',
  'flowQuality',
  'returnShare',
  'returnDrop',
  'usedShare',
  'inlierShare',
  'conflictShare',
  'rejectShare',
  'logVelVar',
  'inconsistent',
  'recoveryRate',
  'logDeadReckonM',
  'logJumpM',
  'logJumpNis',
  'speed',
  'flightTime',
] as const;

export const INTEGRITY_FEATURE_COUNT = INTEGRITY_FEATURES.length;

/** Weight of the newest sample in the exponential averages, per sweep (10 Hz) or per tick (20 Hz). */
const SWEEP_EMA = 0.2;
const TICK_EMA = 0.05;

export class IntegrityFeatures {
  private t = 0;
  private sinceMatch = 0;
  private sinceFlow = 0;
  private flowQ = 1;
  private returnShare = 1;
  private returnMax = 0;
  private usedShare = 1;
  private inlier = 1;
  private conflict = 0;
  private reject = 0;
  private recovery = 0;
  private deadReckon = 0;
  private jump = 0;
  private jumpNis = 0;
  private sweeps = 0;
  private matched = 0;
  private recoveries = 0;
  private lastX = NaN;
  private lastY = NaN;
  private readonly out = new Float32Array(INTEGRITY_FEATURE_COUNT);

  /** One tick, after `est.step(frame)`. `dt` in seconds. Returns a view that the next call overwrites. */
  update(est: PoseEstimator, frame: LocFrame, dt: number): Float32Array {
    const st = est.stats;
    const e = est.estimate();
    this.t += dt;
    if (frame.flow) {
      this.sinceFlow = 0;
      this.flowQ += TICK_EMA * (frame.flow.quality - this.flowQ);
    } else {
      this.sinceFlow += dt;
      this.flowQ += TICK_EMA * (0 - this.flowQ);
    }
    if (frame.scan) {
      const r = frame.scan.ranges;
      let hits = 0;
      for (let i = 0; i < r.length; i++) if (r[i]! < frame.scan.maxRange - 1e-3) hits += 1;
      const share = r.length ? hits / r.length : 0;
      this.returnShare += SWEEP_EMA * (share - this.returnShare);
      this.returnMax = Math.max(this.returnMax, this.returnShare);
    }
    let good = false;
    if (st.sweeps !== this.sweeps) {
      // The estimator processed this sweep (it skips them in odometry mode and near a slab).
      this.sweeps = st.sweeps;
      good = st.matched !== this.matched;
      this.matched = st.matched;
      this.inlier += SWEEP_EMA * (st.lastInlierShare - this.inlier);
      this.conflict += SWEEP_EMA * (st.lastConflictShare - this.conflict);
      this.usedShare += SWEEP_EMA * ((st.lastPoints ? st.lastUsed / st.lastPoints : 0) - this.usedShare);
      this.reject += SWEEP_EMA * ((good ? 0 : 1) - this.reject);
      if (good) {
        this.jump += SWEEP_EMA * (st.lastJumpM - this.jump);
        this.jumpNis += SWEEP_EMA * (Math.min(100, st.lastJumpNis) - this.jumpNis);
      }
    }
    const recovered = st.recoveries !== this.recoveries;
    this.recoveries = st.recoveries;
    this.recovery += TICK_EMA * ((recovered ? 1 : 0) - this.recovery);
    const moved = Number.isFinite(this.lastX) ? Math.hypot(e.pos[0] - this.lastX, e.pos[1] - this.lastY) : 0;
    this.lastX = e.pos[0];
    this.lastY = e.pos[1];
    if (good || recovered) {
      this.sinceMatch = 0;
      this.deadReckon = 0;
    } else {
      this.sinceMatch += dt;
      this.deadReckon += moved;
    }
    const h = e.health;
    const o = this.out;
    o[0] = fdlibm.log(Math.max(1e-3, h.sigmaM));
    o[1] = fdlibm.log(Math.max(1e-3, h.sigmaMapM));
    o[2] = fdlibm.log(Math.max(1e-4, h.sigmaYawRad));
    o[3] = h.state === 'degraded' ? 1 : 0;
    o[4] = h.state === 'lost' ? 1 : 0;
    o[5] = fdlibm.log1p(this.sinceMatch);
    o[6] = fdlibm.log1p(this.sinceFlow);
    o[7] = this.flowQ;
    o[8] = this.returnShare;
    o[9] = this.returnMax - this.returnShare;
    o[10] = this.usedShare;
    o[11] = this.inlier;
    o[12] = this.conflict;
    o[13] = this.reject;
    o[14] = fdlibm.log(Math.max(1e-6, est.velocityVariance));
    o[15] = Math.min(1, est.inconsistentSweeps / Math.max(1, est.opts.lostAfter));
    o[16] = this.recovery;
    o[17] = fdlibm.log1p(this.deadReckon);
    o[18] = fdlibm.log1p(this.jump * 10);
    o[19] = fdlibm.log1p(this.jumpNis);
    o[20] = Math.hypot(e.vel[0], e.vel[1]);
    o[21] = this.t / 120;
    return o;
  }
}
