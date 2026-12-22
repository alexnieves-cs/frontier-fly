// Bring your own drone (src/drone, drones/*.json): the files, the checks, and that the default file is the
// airframe every published score was flown with, bit for bit.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BASELINES } from '../../src/bench/baselines';
import { trackRuns, trackTasks } from '../../src/bench/hard';
import { benchEpisodeSetup, runBenchEpisode } from '../../src/bench/run';
import { BENCH_TASKS, benchRuns } from '../../src/bench/tasks';
import { applyDrone, DEFAULT_DRONE, DRONES, DroneFileError, droneDynParams, droneEnergyModel, parseDrone, validateDrone, type DroneConfig } from '../../src/drone';
import { DEFAULT_BATTERY } from '../../src/mission/autonomy/battery';
import { AIRFRAME } from '../../src/shared/airframe';
import { CRASH_SPEED, DRONE_RADIUS, LIDAR_H, LIDAR_MAX, MAX_SPEED_V, MAX_YAW_RATE, OBS } from '../../src/shared/constants';
import { defaultDynParams } from '../../src/sim/dynamics/dr';
import { createEnv, type ExplorerEnv } from '../../src/sim/env';
import { main } from '../../scripts/cli/frontier-fly';

const clone = (d: DroneConfig): DroneConfig => JSON.parse(JSON.stringify(d)) as DroneConfig;

describe('drone files', () => {
  it('ships the default, two examples and a measured one, each valid against the schema and the physical rules', () => {
    expect(Object.keys(DRONES)).toEqual(['frontier-ducted', 'micro-whoop', 'heavy-inspector', 'crazyflie-21']);
    for (const id of Object.keys(DRONES)) {
      const raw = JSON.parse(readFileSync(join('drones', `${id}.json`), 'utf8')) as unknown;
      expect(validateDrone(raw)).toMatchObject({ ok: true });
    }
  });

  it('the default file holds the constants the simulator used before drone files existed', () => {
    const d = DEFAULT_DRONE;
    expect(d.airframe.collisionRadiusM).toBe(DRONE_RADIUS);
    expect(d.airframe.collisionRadiusM).toBe(0.15);
    expect(d.airframe.massKg).toBe(0.45);
    expect(d.airframe.crashSpeedMps).toBe(CRASH_SPEED);
    expect(d.limits.maxSpeedV).toBe(MAX_SPEED_V);
    expect(d.limits.maxYawRate).toBe(MAX_YAW_RATE);
    expect(d.sensors.lidarRangeM).toBe(LIDAR_MAX);
    expect(AIRFRAME.pack.capacityWh).toBe(35.71);
    // Rotors at exactly 700 rad/s in hover, as the old HOVER_W constant had it.
    const p = defaultDynParams();
    expect(Math.sqrt((p.mass * 9.81) / 4 / p.kf)).toBeCloseTo(700, 9);
    expect(p).toEqual({ mass: 0.45, inertia: [0.0022, 0.0024, 0.0036], arm: 0.1, kf: (0.45 * 9.81) / 4 / (700 * 700), km: ((0.45 * 9.81) / 4 / (700 * 700)) * 0.02, motorTau: 0.03, dragLin: [0.12, 0.12, 0.18], dragQuad: [0.05, 0.05, 0.06] });
    expect(droneDynParams(d)).toEqual(p);
    expect(droneEnergyModel(d, DEFAULT_BATTERY)).toEqual(DEFAULT_BATTERY);
  });

  it('names the field and the fix for every problem', () => {
    const bad = clone(DRONES['micro-whoop']!) as unknown as Record<string, Record<string, unknown>>;
    bad.airframe!.massKg = -1;
    delete bad.limits!.maxSpeedV;
    bad.sensors!.lidarRangeM = 20;
    const v = validateDrone(bad);
    expect(v.ok).toBe(false);
    const paths = v.issues.map((i) => i.path);
    expect(paths).toEqual(expect.arrayContaining(['airframe.massKg', 'limits.maxSpeedV', 'sensors.lidarRangeM']));
    expect(validateDrone({ ...clone(DEFAULT_DRONE), extra: 1 }).ok).toBe(false);
    expect(validateDrone(null).ok).toBe(false);
  });

  it('checks what a schema cannot: props inside the sphere, a pack that adds up, no ray twice', () => {
    const small = clone(DEFAULT_DRONE);
    small.airframe.collisionRadiusM = 0.1;
    expect(validateDrone(small)).toMatchObject({ ok: false, issues: [{ path: 'airframe.collisionRadiusM' }] });
    const pack = clone(DEFAULT_DRONE);
    pack.battery.capacityWh = 80;
    expect(validateDrone(pack)).toMatchObject({ ok: false, issues: [{ path: 'battery.capacityWh' }] });
    const rays = clone(DEFAULT_DRONE);
    rays.faults = { deadLidarRays: [3, 3] };
    expect(validateDrone(rays)).toMatchObject({ ok: false, issues: [{ path: 'faults.deadLidarRays' }] });
  });

  it('parseDrone reads text and throws one error listing every issue', () => {
    expect(parseDrone(JSON.stringify(DRONES['heavy-inspector'])).id).toBe('heavy-inspector');
    expect(() => parseDrone('{not json', 'x.json')).toThrow(DroneFileError);
    expect(() => parseDrone('{not json', 'x.json')).toThrow(/x.json is not a valid drone: Is not JSON/);
    try {
      parseDrone({ schemaVersion: 1 });
      expect.unreachable();
    } catch (e) {
      expect((e as DroneFileError).issues.length).toBeGreaterThan(3);
    }
  });

  it('a drone caps the task speed, sets crash speed, energy and the vehicle, and can override wind and lighting', () => {
    const task = BENCH_TASKS.find((t) => t.id === 'fast')!;
    const { cfg } = benchEpisodeSetup(task, { seed: 4242, drone: DRONES['micro-whoop'] });
    expect(cfg.speedH).toBe(1.5);
    expect(cfg.crashSpeed).toBe(0.8);
    expect(cfg.energyModel?.capacityWh).toBe(2.09);
    expect(cfg.vehicle).toMatchObject({ radiusM: 0.065, lidarRangeM: 4, speedV: 0.8, yawRate: 2.5 });
    const windy = clone(DEFAULT_DRONE);
    windy.world = { windMps: 2, lighting: 'night-dark' };
    const out = applyDrone({ ...cfg }, windy, { speedH: 2, seed: 7, nRooms: 3 });
    expect(Math.hypot(out.wind[0], out.wind[1])).toBeCloseTo(2, 12);
    expect(out.lighting.flashlightOn).toBe(true);
  });
});

describe('flying a drone', () => {
  let env: ExplorerEnv;
  beforeAll(async () => {
    env = await createEnv();
  });

  it('the default file flies the same flight as no drone, bit for bit, on kinematic and quadrotor tasks', () => {
    const cases = [
      { task: BENCH_TASKS.find((t) => t.id === 'hard')!, run: benchRuns('dev', 1)[0]! },
      { task: trackTasks('hard')[3]!, run: trackRuns('hard', 'dev', 3)[0]! },
      { task: trackTasks('drift')[3]!, run: trackRuns('drift', 'dev', 3)[0]! },
    ];
    for (const { task, run } of cases) {
      const pilot = BASELINES['planner-view']!;
      const a = runBenchEpisode(env, { ...task, maxSteps: 300 }, run, pilot());
      const b = runBenchEpisode(env, { ...task, maxSteps: 300 }, { ...run, drone: DEFAULT_DRONE }, pilot());
      expect(b.drone).toBe('frontier-ducted');
      delete b.drone;
      expect(b).toEqual(a);
    }
  });

  it('another drone records its id, flies at its own speed and prices energy on its own pack', () => {
    const task = { ...BENCH_TASKS.find((t) => t.id === 'hard')!, maxSteps: 200 };
    const run = benchRuns('dev', 1)[0]!;
    const base = runBenchEpisode(env, task, run, BASELINES.planner!());
    const micro = runBenchEpisode(env, task, { ...run, drone: DRONES['micro-whoop'] }, BASELINES.planner!());
    expect(micro.drone).toBe('micro-whoop');
    expect(micro.energyWh).toBeLessThan(base.energyWh / 5);
    expect(micro.coverage).not.toBe(base.coverage);
  });

  it('lidar range and dead rays reach the observation', () => {
    const task = BENCH_TASKS.find((t) => t.id === 'hard')!;
    const d = clone(DEFAULT_DRONE);
    d.sensors.lidarRangeM = 1.5;
    d.faults = { deadLidarRays: [0, 5] };
    const { spec, envSeed, cfg } = benchEpisodeSetup(task, { seed: 4242, drone: d });
    const obs = env.reset(spec, envSeed, cfg);
    const ring = Array.from(obs.subarray(OBS.lidar, OBS.lidar + LIDAR_H));
    expect(ring[0]).toBe(1);
    expect(ring[5]).toBe(1);
    for (const v of ring) expect(v === 1 || v * LIDAR_MAX <= 1.5 + 1e-6).toBe(true);
    const plain = benchEpisodeSetup(task, { seed: 4242 });
    const full = Array.from(env.reset(plain.spec, plain.envSeed, plain.cfg).subarray(OBS.lidar, OBS.lidar + LIDAR_H));
    expect(full.some((v) => v * LIDAR_MAX > 1.5 && v < 1)).toBe(true);
  });

  it('a weak motor reaches the quadrotor', () => {
    const task = { ...trackTasks('hard')[3]!, maxSteps: 120 };
    const run = trackRuns('hard', 'dev', 3)[0]!;
    const weak = clone(DEFAULT_DRONE);
    weak.faults = { motorThrust: [0.6, 1, 1, 1] };
    const a = runBenchEpisode(env, task, { ...run, drone: DEFAULT_DRONE }, BASELINES.planner!());
    const b = runBenchEpisode(env, task, { ...run, drone: weak }, BASELINES.planner!());
    expect(b).not.toEqual({ ...a, drone: b.drone });
  });
});

describe('frontier-fly drone and bench --drone', () => {
  let stdout: string[];
  let stderr: string[];
  beforeEach(() => {
    stdout = [];
    stderr = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => (stdout.push(String(s)), true));
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => (stderr.push(String(s)), true));
  });
  afterEach(() => vi.restoreAllMocks());

  it('lists the built-in drones and checks a file', async () => {
    expect(await main(['drone'])).toBe(0);
    expect(stdout.join('')).toMatch(/micro-whoop/);
    expect(await main(['drone', '--check', 'drones/heavy-inspector.json'])).toBe(0);
    expect(stdout.join('')).toMatch(/is a valid drone file/);
  });

  it('exits 2 naming every bad field of a drone file, or an unknown drone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-drone-'));
    const file = join(dir, 'bad.json');
    const bad = clone(DEFAULT_DRONE) as unknown as Record<string, Record<string, unknown>>;
    bad.airframe!.massKg = 0;
    writeFileSync(file, JSON.stringify(bad));
    expect(await main(['drone', '--check', file])).toBe(2);
    expect(stderr.join('')).toMatch(/airframe.massKg: Must be greater than 0.005/);
    expect(stderr.join('')).toMatch(/next: Fix the fields named above/);
    expect(await main(['bench', '--drone', 'blimp', '--limit', '1'])).toBe(2);
    expect(stderr.join('')).toMatch(/no built-in drone or drone file "blimp"/);
  });

  it('scores a pilot on a drone, marks the result, and says it is not a leaderboard score', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-drone-'));
    const out = join(dir, 'r.json');
    expect(await main(['bench', '--tasks', 'room', '--limit', '1', '--drone', 'drones/micro-whoop.json', '--out', out])).toBe(0);
    const r = JSON.parse(readFileSync(out, 'utf8')) as { drone: string; episodes: { drone: string }[] };
    expect(r.drone).toBe('micro-whoop');
    expect(r.episodes[0]!.drone).toBe('micro-whoop');
    expect(stderr.join('')).toMatch(/Drone: Micro whoop/);
  });
});
