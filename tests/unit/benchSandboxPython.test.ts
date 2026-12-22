// Python pilots (pilot.py, docs/PILOTS.md) in the bench sandbox: the same context, observation and frame
// a TypeScript pilot gets, through a child process. Needs a Python with numpy and gymnasium (CI's test
// job installs them); without one the suite is skipped and says so.
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { pythonCommand, sandboxedPilot } from '../../scripts/bench/sandbox';
import { BASELINES } from '../../src/bench/baselines';
import { runBenchEpisode } from '../../src/bench/run';
import { BENCH_TASKS, benchRuns } from '../../src/bench/tasks';
import { createEnv } from '../../src/sim/env';
import type { SensorFrame } from '../../src/sim/sensorPlanner';
import { strayWakes } from '../helpers/strayWakes';

const hasPython = spawnSync(pythonCommand(), ['-c', 'import numpy, gymnasium'], { stdio: 'ignore' }).status === 0;
if (!hasPython) {
  // CI sets this, so a missing Python fails the job instead of skipping the suite.
  if (process.env.FRONTIER_FLY_REQUIRE_PYTHON) throw new Error(`${pythonCommand()} with numpy and gymnasium is required (FRONTIER_FLY_REQUIRE_PYTHON is set)`);
  console.warn(`benchSandboxPython: skipped, ${pythonCommand()} with numpy and gymnasium not found`);
}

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

describe.skipIf(!hasPython)('bench pilot sandbox, Python pilots', () => {
  it('hands the pilot the step, the whole context and nothing of the scorer', async () => {
    process.env.PILOT_TEST_SECRET = 'x';
    const pilot = await sandboxedPilot('tests/fixtures/pilots/echo.py');
    try {
      expect(pilot.name).toBe('echo');
      pilot.reset({ speedH: 1.5, maxSteps: 10, dynamics: 'quad', home: true });
      const a = pilot.act(new Float32Array([0.25, 9]), frame());
      // No environment variable; the context's flags and the step itself arrive intact.
      expect(Array.from(a)).toEqual([4, 0, 0.25 + 0.5 + 7 + 0.125, 1.5]);
      pilot.reset({ speedH: 2, maxSteps: 10, dynamics: 'kinematic' });
      expect(pilot.act(new Float32Array([0, 0]), frame())[0]).toBe(0);
      // A drone file's limits reach the pilot too.
      pilot.reset({ speedH: 2, maxSteps: 10, dynamics: 'kinematic', drone: { id: 'tiny', radiusM: 0.25, lidarRangeM: 4, speedV: 1, yawRate: 2 } });
      expect(pilot.act(new Float32Array([0, 0]), frame())[0]).toBe(4.25);
    } finally {
      delete process.env.PILOT_TEST_SECRET;
      await pilot.close();
    }
  }, 60_000);

  it('takes each answer once, whatever else wakes either side', async () => {
    const pilot = await sandboxedPilot('tests/fixtures/pilots/counter.py');
    const wakes = await strayWakes(() => pilot.reset({ speedH: 1, maxSteps: 10, dynamics: 'quad' }));
    try {
      for (let i = 1; i <= 2000; i++) expect(Array.from(pilot.act(new Float32Array([i]), frame()))).toEqual([i, i, 0, 0]);
    } finally {
      await wakes.stop();
      await pilot.close();
    }
  }, 60_000);

  it('passes the overwatch sighting and pose health in, and the protection level out', async () => {
    const pilot = await sandboxedPilot('tests/fixtures/pilots/integrity.py');
    try {
      pilot.reset({ speedH: 1, maxSteps: 10, dynamics: 'quad' });
      const health = { ok: true, sigmaM: 0.25, sigmaMapM: 0.1, sigmaYawRad: 0.01, state: 'degraded' as const };
      const a = pilot.act(new Float32Array(2), { ...frame(), person: { pos: [3, 4, 0], range: 2.5, bearing: 0.1 }, health });
      expect(Array.from(a)).toEqual([2.5, 1, 0.25, 0]);
      expect(pilot.protectionLevel!()).toBe(1);
      const b = pilot.act(new Float32Array(2), { ...frame(), person: null });
      expect(Array.from(b)).toEqual([0, 0, -1, 0]);
      expect(pilot.protectionLevel!()).toBe(0);
      expect(pilot.act(new Float32Array(2), frame())[0]).toBe(-1);
      // Infinity (no trust) crosses as Infinity.
      pilot.act(new Float32Array(2), { ...frame(), health: { ...health, sigmaM: Infinity } });
      expect(pilot.protectionLevel!()).toBe(Infinity);
    } finally {
      await pilot.close();
    }
  }, 60_000);

  it('rebuilds the voxel grids from the changes it is sent', async () => {
    const pilot = await sandboxedPilot('tests/fixtures/pilots/grids.py');
    const sums = (seen: Uint8Array, visited: Uint8Array, occupied?: Uint8Array) => [
      seen.reduce((a, v) => a + v, 0),
      visited.reduce((a, v) => a + v, 0),
      occupied ? occupied.reduce((a, v) => a + v, 0) : -1,
      seen.reduce((a, v, i) => a + v * (i + 1), 0),
    ];
    try {
      pilot.reset({ speedH: 1, maxSteps: 10, dynamics: 'kinematic' });
      const seen = new Uint8Array(1000);
      const visited = new Uint8Array(1000);
      const base = { ...frame(), vw: 10, vd: 10, floors: 10 };
      for (let step = 0; step < 12; step++) {
        // A few voxels change most steps (sent as changes), many on step 5 (sent whole), none on step 7.
        if (step !== 7) for (let k = 0; k < (step === 5 ? 600 : 3); k++) seen[(step * 37 + k * 11) % 1000] = 1 + ((step + k) % 3);
        visited[step * 7] = 1;
        const occupied = step >= 9 ? seen.map((v) => (v === 2 ? 1 : 0)) : undefined;
        const a = pilot.act(new Float32Array(2), { ...base, seen, visited, ...(occupied ? { occupied } : {}) });
        expect(Array.from(a), `step ${step}`).toEqual(sums(seen, visited, occupied));
      }
      // A new flight starts from whole grids again.
      pilot.reset({ speedH: 1, maxSteps: 10, dynamics: 'kinematic' });
      const fresh = new Uint8Array(1000).fill(1);
      expect(Array.from(pilot.act(new Float32Array(2), { ...base, seen: fresh, visited }))).toEqual(sums(fresh, visited));
    } finally {
      await pilot.close();
    }
  }, 60_000);

  it('fails the run when the pilot throws, hangs or is not a pilot', async () => {
    const throws = await sandboxedPilot('tests/fixtures/pilots/throws.py');
    throws.reset({ speedH: 1, maxSteps: 10, dynamics: 'kinematic' });
    expect(() => throws.act(new Float32Array(2), frame())).toThrow(/pilot blew up/);
    await throws.close();
    const hangs = await sandboxedPilot('tests/fixtures/pilots/hangs.py', { stepMs: 500 });
    hangs.reset({ speedH: 1, maxSteps: 10, dynamics: 'kinematic' });
    expect(() => hangs.act(new Float32Array(2), frame())).toThrow(/longer than/);
    await hangs.close();
    await expect(sandboxedPilot('tests/fixtures/pilots/missing.py')).rejects.toThrow(/make_pilot/);
  }, 60_000);

  it('flies the example entry exactly like its TypeScript twin', async () => {
    const env = await createEnv();
    const py = await sandboxedPilot('bench/entries/example-python/pilot.py');
    try {
      for (const ti of [0, 5]) {
        const task = BENCH_TASKS[ti]!;
        const run = benchRuns('dev', ti)[0]!;
        const ours = runBenchEpisode(env, task, run, py);
        const theirs = runBenchEpisode(env, task, run, BASELINES.waypoint!());
        expect(ours, task.id).toEqual(theirs);
      }
    } finally {
      await py.close();
      env.dispose();
    }
  }, 120_000);
});
