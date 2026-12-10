/** The pilots the leaderboard starts with, written against the bench pilot API only. */
import { OBS } from '../shared/constants';
import { Climber, STAIR_CLIMB } from '../sim/climber';
import { heuristicAction } from '../sim/heuristic';
import { commandToAction, SensorPlanner, type SensorFrame, type SensorPlannerOptions } from '../sim/sensorPlanner';
import { ReturnSupervisor } from './homeReturn';
import { guardAction, QUAD_BRAKING } from '../sim/lidarSafety';
import { OccupancyMap } from '../sim/sensorMap';
import { waypointAction } from '../sim/waypointPilot';
import type { Explorer } from '../sim/explorers/common';
import { NearestFrontierExplorer } from '../sim/explorers/nearestFrontier';
import { NbvpExplorer } from '../sim/explorers/nbvp';
import { BoustrophedonExplorer } from '../sim/explorers/boustrophedon';
import { InformationGainExplorer } from '../sim/explorers/informationGain';
import { RandomWalkExplorer } from '../sim/explorers/randomWalk';
import { RapidFrontierExplorer } from '../sim/explorers/rapidFrontier';
import { WatchExplorer } from '../sim/explorers/watch';
import { MlpPicker, type GoalPicker, type MlpWeights } from '../sim/picker';
import LEARNED_EXPLORER from './learnedExplorer.json';
import { type IntegrityMonitor } from './integrity';
import { learnedMonitor, type IntegrityModelFile } from './integrityModel';
import INTEGRITY_MODEL from './integrity-monitor.json';
import type { BenchContext, BenchPilot } from './pilot';

export { HOME_RETURN } from './homeReturn';

/**
 * The watch layer every explorer pilot shares on overwatch tasks (BenchContext.person), as it shares
 * the return supervisor on return tasks, so the track compares finding and holding the lost person,
 * not who wrote watch code: once the camera sights the person it holds a standoff with the camera on
 * them, looks where they were heading when they leave the view, and explores again after 10 s
 * (sim/explorers/watch.ts, on the pilot's own airframe options). An explorer that already watches
 * (the view-first planner) is not wrapped twice.
 */
export function watchLayer(e: Explorer, c: BenchContext): Explorer {
  return c.person && !(e instanceof WatchExplorer) ? new WatchExplorer(e, airframe(c)) : e;
}

/** Planner options for a drone that is not the default airframe (BenchContext.drone): keep the lidar margins from its own surface. */
function fit(c: BenchContext): { radius?: number } {
  return c.drone ? { radius: c.drone.radiusM } : {};
}

/** What a full vertical and yaw action asks for on this flight's drone; the default airframe's when the context names none. */
function speeds(c: BenchContext): [number?, number?] {
  return c.drone ? [c.drone.speedV, c.drone.yawRate] : [];
}

/**
 * A pilot over any exploration strategy on the sensor frame, with its own
 * lidar occupancy map. On buildings with more than one floor it takes shafts
 * (sim/climber.ts) between floors.
 */
/**
 * Options: `monitor` reports a protection level (integrity track); `stairs` climbs with STAIR_CLIMB and
 * flies the shared shaft search between floors (multi-floor round 2, docs/MULTI_FLOOR.md). A task that sets
 * `stairs` (FrontierBench Hard's floors-quad) turns it on for every explorer pilot.
 */
export function explorerPilot(
  name: string,
  make: (ctx: BenchContext) => Explorer,
  opts: { monitor?: IntegrityMonitor; stairs?: boolean } = {},
): BenchPilot & { climberRef(): Climber | null; homeMode(): ReturnSupervisor['mode'] | null } {
  const out = new Float32Array(4);
  let level = 0;
  let ctx: BenchContext = { speedH: 2, maxSteps: 2400, dynamics: 'kinematic' };
  let explorer: Explorer = make(ctx);
  let climber: Climber | null = null;
  let occ: OccupancyMap | null = null;
  let homer: ReturnSupervisor | null = null;
  return {
    name,
    /** The floor switcher of the current flight, once the building has more than one floor (diagnostics). */
    climberRef: () => climber,
    /** What the return supervisor did on the last step, on return tasks (diagnostics). */
    homeMode: () => homer?.mode ?? null,
    reset(c) {
      ctx = c;
      explorer = watchLayer(make(c), c);
      climber = null;
      occ = null;
      homer = c.home ? new ReturnSupervisor(new SensorPlanner({ speed: c.speedH, ...(c.dynamics === 'quad' ? { braking: QUAD_BRAKING, tracker: {}, brakingMargin: VIEW_QUAD_MARGIN } : {}), ...fit(c) }), c.maxSteps, c.speedH) : null;
    },
    ...(opts.monitor ? { protectionLevel: () => level } : {}),
    act(obs: Float32Array, f: SensorFrame) {
      if (opts.monitor) level = opts.monitor(f.health);
      if (!occ || occ.occupied.length !== f.seen.length) occ = new OccupancyMap(f.vw, f.vd, f.floors);
      const floor = Math.max(0, Math.min(f.floors - 1, Math.floor(f.pos[2] / f.floorHeight)));
      occ.mark(floor, f.pos[0], f.pos[1], f.yaw, f.lidar);
      const frame = { ...f, occupied: occ.occupied };
      if (homer) {
        const hc = homer.step(frame);
        if (hc) return commandToAction(hc, f.yaw, out, ctx.speedH, ...speeds(ctx)).slice();
      }
      if (f.floors > 1) {
        climber ??= new Climber(explorer, { floorSteps: (0.8 * ctx.maxSteps) / f.floors, ...(opts.stairs || ctx.stairs ? { ...STAIR_CLIMB, searcher: () => shaftSearcher(ctx) } : {}) });
        return commandToAction(climber.act(frame, obs[OBS.ceil]! * f.floorHeight), f.yaw, out, ctx.speedH, ...speeds(ctx)).slice();
      }
      const cmd = explorer.act(frame);
      // An explorer that has finished goes home at once.
      if (homer && !cmd.exploring) homer.goHome();
      return commandToAction(cmd, f.yaw, out, ctx.speedH, ...speeds(ctx)).slice();
    },
  };
}

/**
 * The shaft search every explorer pilot shares under `stairs` on multi-floor buildings (sim/climber.ts `searcher`):
 * the plain sensor-only planner sweeping 1 m lanes of unflown voxels, with the quad tracker and braking on the
 * quadrotor, so the tasks compare exploration, not stair finding.
 */
function shaftSearcher(ctx: BenchContext): Explorer {
  return new SensorPlanner({ speed: ctx.speedH, lanes: true, ...(ctx.dynamics === 'quad' ? { braking: QUAD_BRAKING, tracker: {} } : {}), ...fit(ctx) });
}

/**
 * The sensor-only planner. On the quadrotor it brakes with the fitted braking
 * model, and on buildings with more than one floor it takes shafts.
 */
export function plannerPilot(name: string, opts: SensorPlannerOptions = {}, stairs = false): BenchPilot {
  return explorerPilot(name, (c) => new SensorPlanner({ speed: c.speedH, ...(c.dynamics === 'quad' ? { braking: QUAD_BRAKING } : {}), ...fit(c), ...opts }), { stairs });
}

/** Airframe options a published baseline flies with: cruise at the cap, and the braking filter on the quadrotor. */
const airframe = (c: BenchContext) => ({ speed: c.speedH, ...(c.dynamics === 'quad' ? { braking: QUAD_BRAKING } : {}), ...fit(c) });

/** A pilot that maps each observation to an action and keeps no state. */
export function statelessPilot(name: string, act: (obs: Float32Array) => Float32Array): BenchPilot {
  return { name, reset() {}, act: (obs) => act(obs) };
}

/**
 * A learned policy, optionally under the lidar guard (the planner's velocity
 * filter plus a hold at 1.15 m; the braking filter on the quadrotor).
 */
export function policyPilot(name: string, policy: (obs: Float32Array) => Float32Array, guarded: boolean): BenchPilot {
  let ctx: BenchContext = { speedH: 2, maxSteps: 2400, dynamics: 'kinematic' };
  return {
    name,
    reset(c) {
      ctx = c;
    },
    act(obs, f) {
      const a = policy(obs);
      if (!guarded) return a;
      const floor = Math.max(0, Math.min(f.floors - 1, Math.floor(f.pos[2] / f.floorHeight)));
      const brake = ctx.dynamics === 'quad' ? { model: QUAD_BRAKING, vel: f.vel ?? null } : undefined;
      return guardAction(a, f.pos[2] - floor * f.floorHeight, f.yaw, f.lidar, undefined, undefined, brake, ctx.speedH);
    },
  };
}

/** Braking margin of the view-first planner on the quadrotor, meters. */
export const VIEW_QUAD_MARGIN = 0.3;

/** View-first options on the quadrotor: aim a 90° forward camera, yawing at up to 0.8 rad/s. */
export const VIEW_LOOK = { look: Math.PI / 2, lookYawRate: 0.8 } as const;

/** The view-first planner's options for a flight (planner-view below says why each is there). */
export function viewPlannerOptions(c: BenchContext): SensorPlannerOptions {
  return { speed: c.speedH, ...(c.dynamics === 'quad' ? { view: VIEW_LOOK, braking: QUAD_BRAKING, tracker: {}, brakingMargin: VIEW_QUAD_MARGIN, mapFill: true } : { view: { frontiers: true } }), ...fit(c) };
}

/**
 * The view-first planner as a bench pilot. With `picker`, a goal picker (sim/picker.ts) makes its goal choice
 * instead of the hand-written rule, and the planner is told the flight's time left and whether it has to come
 * home (picker features); everything else (paths, camera aim, braking, tracker, watch layer, return supervisor,
 * monitor) is planner-view's. `picker` is called once per flight.
 */
export function viewPilot(name: string, picker: (() => GoalPicker) | null, stairs = false): BenchPilot {
  const inner = explorerPilot(
    name,
    (c) => new WatchExplorer(new SensorPlanner({ ...viewPlannerOptions(c), ...(picker ? { picker: picker(), returnTask: !!c.home } : {}) }), airframe(c)),
    { monitor: learnedMonitor(INTEGRITY_MODEL as IntegrityModelFile), stairs },
  );
  if (!picker) return inner;
  let steps = 0;
  let max = 2400;
  return {
    name,
    reset(c) {
      steps = 0;
      max = c.maxSteps;
      inner.reset(c);
    },
    protectionLevel: inner.protectionLevel,
    act(obs, f) {
      const a = inner.act(obs, { ...f, timeLeft: Math.max(0, 1 - steps / max) });
      steps += 1;
      return a;
    },
  };
}

/**
 * The baselines. With `stairs`, explorer pilots climb with STAIR_CLIMB and fly the shaft search between floors
 * (multi-floor round 2, docs/MULTI_FLOOR.md); without it they fly as scored on the leaderboard.
 */
function baselines(stairs: boolean): Record<string, () => BenchPilot> {
  return {
    planner: () => plannerPilot('Sensor-only planner', {}, stairs),
    'planner-momentum': () => plannerPilot('Sensor-only planner + momentum', { momentum: 1 }, stairs),
    // The quad-aware planner the report flies on the quadrotor: the trajectory tracker (sim/tracker.ts)
    // shapes its command there; on the kinematic airframe it is the plain planner.
    'planner-tracker': () => explorerPilot('Sensor-only planner + quad tracker', (c) => new SensorPlanner({ speed: c.speedH, ...(c.dynamics === 'quad' ? { braking: QUAD_BRAKING, tracker: {} } : {}), ...fit(c) }), { stairs }),
    // View-first planner: goals are voxels the drone has not yet had in lidar line of sight within 3 m
    // (the footprint metric's radius), then the edge of unmapped space (from v4, on the kinematic
    // airframe, both on the same path-cost footing), then it sweeps unflown voxels with the time left. On the
    // quadrotor it flies the tracker and keeps 0.30 m of braking margin (0.25 default), picked on the
    // practice block 90501-90600 (docs/VIEW_FIRST.md): view goals mean longer legs at cruise.
    // On the quadrotor it also aims a forward camera (VIEW_LOOK) at what it has not had in view, turning
    // at up to 0.8 rad/s (the tracker's own yaw cap is 0.3), picked on FrontierBench Hard dev 92001+.
    // Its quadrotor safety filter is map-backed (mapFill): a lidar ray with no return brakes for the walls and
    // unknown space its own map has along it, and a lidar the map keeps contradicting slows it to 0.6x
    // (degraded-sensor track, round 4, chosen on dev 140001+; no change on the healthy tracks' dev splits).
    // On the overwatch track (round 5) it also watches (sim/explorers/watch.ts): once the camera sights the
    // lost person it holds 3.5 m from them with the camera on them, looks where they were heading when they
    // leave the view, and explores again after 10 s without a sighting. With no sighting in the frame (every
    // other track) the watch layer passes the planner's command through untouched, so those results stand.
    // On the integrity track (round 6) it reports a protection level from the learned monitor
    // (bench/integrityModel.ts: a network over the estimator's internals, trained on 190001+, offset by
    // conformal risk control on 191001+; docs/INTEGRITY.md section 4). Until 2026-12-08 it reported the
    // estimator's own 1σ. The level is only reported, so no flight changes.
    'planner-view': () => viewPilot('Sensor-only planner, view first', null, stairs),
    // The learned explorer (docs/LEARNED_EXPLORER.md): planner-view with its goal choice made by a small network
    // trained with PPO on the camera and overwatch scores of the Hard, return and overwatch training tasks.
    'learned-view': () => viewPilot('Learned explorer (view-first planner + learned goal picker)', () => new MlpPicker(LEARNED_EXPLORER.weights as MlpWeights, 0), stairs),
    waypoint: () => statelessPilot('Frontier waypoint follower', waypointAction),
    heuristic: () => statelessPilot('Lidar wall-follower', heuristicAction),
    // Published exploration methods (src/sim/explorers), on the same maps, flight layer and safety filter.
    yamauchi: () => explorerPilot('Nearest frontier (Yamauchi 1997)', (c) => new NearestFrontierExplorer(airframe(c)), { stairs }),
    nbvp: () => explorerPilot('Next-best-view RRT (NBVP, Bircher et al. 2016)', (c) => new NbvpExplorer(airframe(c)), { stairs }),
    boustrophedon: () => explorerPilot('Boustrophedon coverage (BA*, Viet et al. 2013)', (c) => new BoustrophedonExplorer(airframe(c)), { stairs }),
    // λ = 0.1 per meter, picked on FrontierBench Hard dev 92001+ from 0.05, 0.1, 0.2, 0.5 and 1 (mean camera 68.5, 70.1, 67.7, 68.1, 67.6%).
    'info-gain': () => explorerPilot('Greedy information gain (Gonzalez-Banos & Latombe 2002)', (c) => new InformationGainExplorer(airframe(c)), { stairs }),
    'rapid-frontier': () => explorerPilot('Rapid frontier (Cieslewski et al. 2017)', (c) => new RapidFrontierExplorer(airframe(c)), { stairs }),
    // The floor: a random walk through the same safety filter (no map, no plan).
    'random-walk': () => explorerPilot('Random walk', (c) => new RandomWalkExplorer(airframe(c)), { stairs }),
  };
}

export const BASELINES = baselines(false);

/** The baselines with the round-2 stair search and faster climb (docs/MULTI_FLOOR.md). */
export const STAIR_BASELINES = baselines(true);
