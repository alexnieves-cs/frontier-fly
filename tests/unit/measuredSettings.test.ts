import { describe, expect, it } from 'vitest';
import { BASELINES } from '../../src/bench/baselines';
import { trackTasks } from '../../src/bench/hard';
import { benchEpisodeSetup } from '../../src/bench/run';
import { DEFAULT_DRONE, DRONES, validateDrone } from '../../src/drone';
import { CONDITIONS, flyLabFlight } from '../../src/lab';
import { LocSensors, locNoise, type LocNoise } from '../../src/loc/sensors';
import { RNG } from '../../src/shared/rng';
import type { DroneState } from '../../src/shared/types';
import { defaultDynParams, dynParamsFor, zeroNoise } from '../../src/sim/dynamics/dr';
import { SensorNoise } from '../../src/sim/dynamics/noise';
import { QuadrotorDynamics } from '../../src/sim/dynamics/quad';
import { createEnv } from '../../src/sim/env';
import { SegmentWorld, truthOf } from '../helpers/segmentWorld';

const state = (vx: number): DroneState => ({ pos: [0, 0, 1], vel: [vx, 0, 0], yaw: 0, t: 0, quat: [0, 0, 0, 1], motors: new Float32Array(4), roll: 0, pitch: 0 });

describe('range loss and delay', () => {
  it('loses more readings with distance and none up close', () => {
    const n = new SensorNoise({ ...zeroNoise(), lidarFalloff: { fromM: 2, perM: 0.5 } }, new RNG(3));
    const lost = (m: number): number => Array.from({ length: 2000 }, () => n.lidarMeters(m, 8, false, 0)).filter((r) => r === 8).length / 2000;
    expect(lost(1.9)).toBe(0);
    expect(lost(3)).toBeGreaterThan(0.45);
    expect(lost(3)).toBeLessThan(0.55);
    expect(lost(5)).toBe(1);
  });

  it('delivers each ray late, on its own, and starts over on reset', () => {
    const p = { ...zeroNoise(), lidarLagTicks: 2 };
    const n = new SensorNoise(p, new RNG(1));
    expect([1, 2, 3, 4].map((v) => n.lagRay(0, v))).toEqual([1, 1, 1, 2]);
    expect(n.lagRay(1, 9)).toBe(9);
    n.reset(p, new RNG(1));
    expect(n.lagRay(0, 7)).toBe(7);
    expect(new SensorNoise(zeroNoise(), new RNG(1)).lagRay(0, 5)).toBe(5);
  });
});

describe('drag and battery', () => {
  it('uses the drone file\'s rotor drag, and the old constant without one', () => {
    const slow = (drag?: number): number => {
      const d = new QuadrotorDynamics();
      const s = state(1);
      const p = { ...defaultDynParams(), dragLin: [0, 0, 0] as [number, number, number], dragQuad: [0, 0, 0] as [number, number, number], ...(drag === undefined ? {} : { inducedDrag: drag }) };
      d.reset(s, p);
      s.vel[0] = 1;
      s.motors.fill(700);
      d.stepPlant([700, 700, 700, 700], 1 / 400);
      return 1 - s.vel[0];
    };
    expect(slow()).toBe(slow(0.02));
    expect(slow(0.04)).toBeGreaterThan(1.8 * slow());
    expect(slow(0)).toBeCloseTo(0, 6);
  });
});

describe('a controller tuned to its drone', () => {
  /** Largest lean in the last quarter of a 5 s hover after a 3 s dash, rad. */
  const wobble = (id: string, tuned: boolean): number => {
    const { airframe } = DRONES[id]!;
    const d = new QuadrotorDynamics();
    const s = state(0);
    d.reset(s, dynParamsFor({ ...airframe, inertia: airframe.inertiaKgM2, tunedController: tuned }));
    let most = 0;
    for (let i = 0; i < 3200; i++) {
      d.step(new Float32Array([i < 1200 ? 1 : 0, 0, 0, 0]), 1 / 400);
      if (i > 2400) most = Math.max(most, Math.hypot(s.roll, s.pitch));
    }
    return most;
  };
  it('stops a heavy drone from wobbling, and changes nothing about how the default one hovers', () => {
    expect(wobble('heavy-inspector', false)).toBeGreaterThan(0.3);
    expect(wobble('heavy-inspector', true)).toBeLessThan(0.02);
    expect(wobble('frontier-ducted', true)).toBe(wobble('frontier-ducted', false));
  });
});

describe('the localizer\'s sensors', () => {
  const quiet = { ...locNoise(), lidarSigma: 0, lidarSigmaRel: 0, lidarDropout: 0, beams: 4, scanEvery: 1 };
  const world = new SegmentWorld().wall(5, -9, 5, 9).wall(-9, -9, -9, 9);
  const first = (noise: LocNoise, x: number[]): number[] => {
    const s = new LocSensors(world, 1, noise, 8);
    return x.map((v) => s.read(truthOf([[v, 0, 0]], 0))).flatMap((f) => (f.scan ? [Math.round(f.scan.ranges[0]!)] : []));
  };
  it('sees where the drone was scanLagTicks ago', () => {
    expect(first(quiet, [0, 1, 2])).toEqual([5, 4, 3]);
    expect(first({ ...quiet, scanLagTicks: 1 }, [0, 1, 2])).toEqual([5, 5, 4]);
  });
});

describe('the Crazyflie 2.1 file', () => {
  it('is valid, and the other drones have none of the measured settings', () => {
    expect(validateDrone(structuredClone(DRONES['crazyflie-21']))).toMatchObject({ ok: true });
    const { cfg } = benchEpisodeSetup(trackTasks('hard')[0]!, { seed: 290001, drone: DEFAULT_DRONE });
    expect(cfg.vehicle?.thrustLossAtEmpty).toBeUndefined();
    const cf = benchEpisodeSetup(trackTasks('hard')[0]!, { seed: 290001, drone: DRONES['crazyflie-21']! }).cfg;
    expect(cf.vehicle?.thrustLossAtEmpty).toBe(0.2);
    expect(cf.noise).toMatchObject({ lidarLagTicks: 2, lidarFalloff: { fromM: 1.8, perM: 0.5 } });
  });

  it('flies a building without falling out of the air', async () => {
    const env = await createEnv();
    const { flight } = flyLabFlight(env, CONDITIONS[0]!, 290004, BASELINES['planner-view']!(), { drone: DRONES['crazyflie-21']!, seconds: 40 });
    expect(flight.crashed).toBe(false);
    expect(flight.seen).toBeGreaterThan(0.1);
  });
});
