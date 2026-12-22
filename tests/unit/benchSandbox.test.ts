import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { sandboxedPilot, waitForChange } from '../../scripts/bench/sandbox';
import type { SensorFrame } from '../../src/sim/sensorPlanner';

const frame = (): SensorFrame => ({
  seen: new Uint8Array([0, 0, 0, 7, 0, 0, 0, 0]),
  visited: new Uint8Array(8),
  vw: 2,
  vd: 2,
  floors: 2,
  floorHeight: 3,
  pos: [1, 2, 0.5],
  yaw: 0.25,
  lidar: new Float64Array([4, 0.125, 4]),
  alt: 1.5,
  vel: [0.5, 0],
});

describe('waiting for the pilot to answer', () => {
  it('sleeps through a notify that comes without an answer', async () => {
    const ctrl = new Int32Array(new SharedArrayBuffer(8));
    // Notifies until it has woken a waiter three times, and only then counts an answer.
    const w = new Worker(
      `const { workerData: c } = require('node:worker_threads');
       for (let woken = 0; woken < 3; ) woken += Atomics.notify(c, 0);
       Atomics.store(c, 1, 42);
       Atomics.add(c, 0, 1);
       Atomics.notify(c, 0);`,
      { eval: true, workerData: ctrl },
    );
    expect(waitForChange(ctrl, 0, 0, 10_000)).toBe(true);
    expect(ctrl[1]).toBe(42);
    await w.terminate();
  });

  it('gives up after its time', () => {
    expect(waitForChange(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)).toBe(false);
  });
});

describe('bench pilot sandbox', () => {
  it('hands the pilot the step and nothing of the scorer', async () => {
    (globalThis as { __scorerSecret?: number }).__scorerSecret = 1;
    process.env.PILOT_TEST_SECRET = 'x';
    const pilot = await sandboxedPilot('tests/fixtures/pilots/echo.ts');
    try {
      expect(pilot.name).toBe('echo');
      pilot.reset({ speedH: 1.5, maxSteps: 10, dynamics: 'quad' });
      const a = pilot.act(new Float32Array([0.25, 9]), frame());
      // No global of the scorer, no environment variable; the step itself arrives intact.
      expect(Array.from(a)).toEqual([0, 0, 0.25 + 0.5 + 7 + 0.125, 1.5]);
    } finally {
      delete process.env.PILOT_TEST_SECRET;
      await pilot.close();
    }
  }, 60_000);

  it('passes the overwatch sighting and pose health in, and the protection level out', async () => {
    const pilot = await sandboxedPilot('tests/fixtures/pilots/integrity.ts');
    try {
      pilot.reset({ speedH: 1, maxSteps: 10, dynamics: 'quad' });
      const health = { ok: true, sigmaM: 0.25, sigmaMapM: 0.1, sigmaYawRad: 0.01, state: 'degraded' as const };
      const a = pilot.act(new Float32Array(2), { ...frame(), person: { pos: [3, 4, 0], range: 2.5, bearing: 0.1 }, health });
      expect(Array.from(a)).toEqual([2.5, 1, 0.25, 0]);
      expect(pilot.protectionLevel!()).toBeCloseTo(1, 6);
      const b = pilot.act(new Float32Array(2), { ...frame(), person: null });
      expect(Array.from(b)).toEqual([0, 0, -1, 0]);
      expect(pilot.protectionLevel!()).toBe(0);
      expect(pilot.act(new Float32Array(2), frame())[0]).toBe(-1);
    } finally {
      await pilot.close();
    }
  }, 60_000);

  it('passes the whole context in, the drone included', async () => {
    const pilot = await sandboxedPilot('tests/fixtures/pilots/context.ts');
    try {
      pilot.reset({ speedH: 1, maxSteps: 10, dynamics: 'quad', home: true, dynamic: true, drone: { id: 'tiny', radiusM: 0.1, lidarRangeM: 4, speedV: 1, yawRate: 2 } });
      expect(Array.from(pilot.act(new Float32Array(2), frame()))).toEqual([9, 4, 4, 6]);
      // Flags that are off arrive absent, as runBenchEpisode leaves them.
      pilot.reset({ speedH: 1, maxSteps: 10, dynamics: 'kinematic', person: true, stairs: true });
      expect(Array.from(pilot.act(new Float32Array(2), frame()))).toEqual([6, -1, -1, 5]);
    } finally {
      await pilot.close();
    }
  }, 60_000);

  it('fails the run when the pilot throws', async () => {
    const pilot = await sandboxedPilot('tests/fixtures/pilots/throws.ts');
    pilot.reset({ speedH: 1, maxSteps: 10, dynamics: 'kinematic' });
    expect(() => pilot.act(new Float32Array(2), frame())).toThrow(/pilot blew up/);
    expect(() => pilot.act(new Float32Array(2), frame())).toThrow();
    await pilot.close();
  }, 60_000);

  it('fails the run when the pilot hangs', async () => {
    const pilot = await sandboxedPilot('tests/fixtures/pilots/hangs.ts', { stepMs: 500 });
    pilot.reset({ speedH: 1, maxSteps: 10, dynamics: 'kinematic' });
    expect(() => pilot.act(new Float32Array(2), frame())).toThrow(/longer than/);
    await pilot.close();
  }, 60_000);

  it('reports a module that is not a pilot', async () => {
    await expect(sandboxedPilot('tests/fixtures/pilots/missing.ts')).rejects.toThrow();
  }, 60_000);
});
