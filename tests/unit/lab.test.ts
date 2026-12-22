import { beforeAll, describe, expect, it } from 'vitest';
import { BASELINES } from '../../src/bench/baselines';
import type { BenchPilot } from '../../src/bench/pilot';
import { runBenchEpisode } from '../../src/bench/run';
import { DEFAULT_DRONE, DRONES } from '../../src/drone';
import {
  CONDITIONS, CRASH_TEST_SEED, LabReportError, buildLabReport, conditionById, conditionDrone, conditionRun, conditionTask, crashInterval, flightSeconds, flyLabFlight,
  judge, labUnits, missingFlights, parseLabReport, pickReplays, readLabReport, verdictExitCode, type LabFlight, type LabReport,
} from '../../src/lab';
import { diagnoseCrash, shutIn, type Moment } from '../../src/lab/diagnose';
import { topCause } from '../../src/lab/verdict';
import { CELL, SURFACE } from '../../src/shared/constants';
import type { PhysicsWorld } from '../../src/sim/world';
import type { BuildingSpec } from '../../src/shared/types';
import { createEnv, type ExplorerEnv } from '../../src/sim/env';

let env: ExplorerEnv;
beforeAll(async () => {
  env = await createEnv();
});

const setup = { drone: DEFAULT_DRONE, seconds: 20 };
const subject = { kind: 'built-in', id: 'planner', name: 'Planner' } as const;
const flight = (condition: string, seed: number, over: Partial<LabFlight> = {}): LabFlight => ({
  condition, seed, crashed: false, returned: true, touched: false, seen: 0.95, seconds: 100, energyWh: 1, end: [1, 1, 1], homeM: 0.2, ...over,
});
const crash = (cause: 'blind' | 'late-brake' = 'late-brake'): Partial<LabFlight> => ({ crashed: true, returned: false, crash: { at: [1, 2, 1], hit: 'wall', speed: 1.5, cause, evidence: 'It was fast.' } });
/** A full test of `n` seeds, every flight fine but for `bad`. */
const all = (n: number, bad: Record<string, Partial<LabFlight>> = {}): LabFlight[] => labUnits(n).map((u) => flight(u.condition, u.seed, bad[`${u.condition}:${u.seed - CRASH_TEST_SEED}`]));

describe('crash-test conditions', () => {
  it('change one thing at a time, and never the drone they were given', () => {
    const before = structuredClone(DRONES['micro-whoop']!);
    for (const c of CONDITIONS) conditionDrone(c, DRONES['micro-whoop']!);
    expect(DRONES['micro-whoop']).toEqual(before);
    for (const c of CONDITIONS.filter((x) => x.id !== 'bad-day')) {
      expect([c.task?.lighting, c.task?.dynamic, c.task?.drift, c.windMps, c.weakMotor].filter((v) => v !== undefined).length, c.id).toBeLessThanOrEqual(1);
    }
    expect(conditionDrone(conditionById('weak-motor')!, DEFAULT_DRONE).faults?.motorThrust).toEqual([0.75, 1, 1, 1]);
  });

  it('fly every seed under every condition, a whole building at a time', () => {
    const units = labUnits(3);
    expect(units).toHaveLength(30);
    expect(new Set(units.slice(0, 10).map((u) => u.seed))).toEqual(new Set([CRASH_TEST_SEED]));
  });

  it('give bigger buildings longer, within limits', () => {
    expect([flightSeconds(80), flightSeconds(400), flightSeconds(800), flightSeconds(9000)]).toEqual([120, 120, 240, 300]);
  });
});

describe('a crash-test flight', () => {
  it.each(['calm', 'bad-day', 'lidar-fault'])('is the bench flight, unchanged, on %s', (id) => {
    const c = conditionById(id)!;
    const got = flyLabFlight(env, c, 365001, BASELINES.planner!(), setup).flight;
    const plain = runBenchEpisode(env, conditionTask(c, 20), conditionRun(c, DEFAULT_DRONE, 365001), BASELINES.planner!());
    expect(got.seconds).toBeCloseTo(plain.steps * 0.05, 2);
    expect(got.crashed).toBe(plain.crashed);
    expect(got.returned).toBe(plain.returned);
    expect(got.seen).toBeCloseTo(plain.camera!.seen!, 3);
    expect(got.energyWh).toBeCloseTo(plain.energyWh, 2);
  });

  it('flies the same way twice', () => {
    const c = conditionById('bad-day')!;
    const fly = () => flyLabFlight(env, c, 365002, BASELINES.yamauchi!(), setup);
    expect(fly()).toEqual(fly());
  });

  it('says what a pilot that flies straight ahead hit, and why', () => {
    const ram: BenchPilot = { name: 'ram', reset() {}, act: () => Float32Array.of(1, 0, 0, 0) };
    const { flight: f, trace, scene } = flyLabFlight(env, conditionById('calm')!, 365003, ram, setup);
    expect(f.crashed).toBe(true);
    expect(f.crash!.cause).toBe('steered-in');
    expect(f.crash!.speed).toBeGreaterThan(1);
    expect(trace.p.length % 4).toBe(0);
    expect(trace.end).toBe(f.seconds);
    expect(scene.boxes.length).toBeGreaterThan(4);
    // The last sample is where it ended.
    expect(trace.p.slice(-4, -2)).toEqual([Math.round(f.end[0] * 100), Math.round(f.end[1] * 100)]);
  });

  it('refuses a pilot that returns nonsense, and says what it returned', () => {
    const nan: BenchPilot = { name: 'nan', reset() {}, act: () => Float32Array.of(NaN, 0, 0, 0) };
    expect(() => flyLabFlight(env, conditionById('calm')!, 365001, nan, setup)).toThrow(/not a number/);
    const short = { name: 'short', reset() {}, act: () => [1] } as unknown as BenchPilot;
    expect(() => flyLabFlight(env, conditionById('calm')!, 365001, short, setup)).toThrow(/four numbers/);
  });

  it('keeps the simulator safe from a pilot that writes on its inputs', () => {
    const c = conditionById('lidar-fault')!;
    const honest = flyLabFlight(env, c, 365004, BASELINES.heuristic!(), setup).flight;
    const inner = BASELINES.heuristic!();
    const vandal: BenchPilot = { name: 'v', reset: (x) => inner.reset(x), act: (o, f) => { const a = inner.act(o, f).slice(); o.fill(7); return a; } };
    expect(flyLabFlight(env, c, 365004, vandal, setup).flight).toEqual(honest);
  });
});

describe('what a crash is put down to', () => {
  // An empty 10 m room; `solid` is a box: its centre and half size.
  const spec = { cellSize: 1, floorHeight: 3, floors: [{ w: 10, d: 10, cells: new Uint8Array(100).fill(CELL.EMPTY) }] } as unknown as BuildingSpec;
  const put = (over: Partial<Parameters<typeof diagnoseCrash>[0]>, solid: { x: number; top: number }, moves: Partial<Moment> & { drop?: number } = {}) => {
    const cast = (x: number, _y: number, z: number, dx: number) => (z <= solid.top && dx > 0.98 ? { dist: solid.x - x, surface: SURFACE.WOOD } : null);
    const far = new Float64Array(32).fill(8);
    const moments = Array.from({ length: 30 }, (_, k): Moment => ({
      t: k * 0.05, pos: [5, 5, 1 + (moves.drop ?? 0) * (29 - k) / 20], vel: [1, 0, 0], yaw: 0, est: null, lidar: far, truth: far, command: [0.5, 0, 0, 0], ...moves,
    }));
    return diagnoseCrash({ moments, end: [5, 5, 1], world: { cast } as unknown as PhysicsWorld, spec, radius: 0.15, maxSpeed: 2, walkers: [], doors: [], ...over });
  };

  it('a table top just under the level lidar rays is something they do not look at', () => {
    expect(put({}, { x: 5.14, top: 0.95 })).toMatchObject({ cause: 'unseen', hit: 'furniture' });
    expect(put({}, { x: 5.14, top: 2 })).toMatchObject({ cause: 'steered-in', hit: 'furniture' });
  });

  it('an edge diagonally below the drone is furniture, not the floor', () => {
    // ArduPilot, lights off, building 360008: a furniture edge 0.19 m away that every level ray passed over.
    flyLabFlight(env, conditionById('dark')!, 360008, BASELINES.heuristic!(), { ...setup, seconds: 1 });
    const end: [number, number, number] = [4.64, 16.17, 1.07];
    const far = new Float64Array(32).fill(8);
    const moment: Moment = { t: 0, pos: end, vel: [0.1, 0.5, 0], yaw: 0, est: null, lidar: far, truth: far, command: [0.5, 0, 0, 0] };
    const got = diagnoseCrash({ moments: [moment], end, world: env.world!, spec: env.building!, radius: DEFAULT_DRONE.airframe.collisionRadiusM, maxSpeed: 2, walkers: [], doors: [] });
    expect(got).toMatchObject({ hit: 'furniture', cause: 'unseen' });
  });

  it('a fall is a fall whatever it lands on, and so is a speed no pilot can ask for', () => {
    expect(put({}, { x: 5.14, top: 2 }, { drop: 0.8 })).toMatchObject({ cause: 'vertical', hit: 'furniture' });
    expect(put({}, { x: 5.14, top: 2 }, { vel: [9, 0, 0] })).toMatchObject({ cause: 'vertical' });
    expect(put({ walkers: [[5.2, 5]] }, { x: 9, top: 2 }, { vel: [3.5, 0, 0] })).toMatchObject({ cause: 'person' });
  });

  it('a door on the only way home shuts it in, and one elsewhere does not', () => {
    const cells = new Uint8Array(100).fill(CELL.WALL);
    for (let x = 1; x < 9; x++) cells[50 + x] = x === 5 ? CELL.DOOR : CELL.EMPTY;
    const hall = { ...spec, spawn: [2, 5.5, 1], floors: [{ w: 10, d: 10, cells }] } as unknown as BuildingSpec;
    expect(shutIn(hall, [7.5, 5.5, 1], [{ c: [5.5, 5.5, 1] }])).toBe(true);
    expect(shutIn(hall, [3.5, 5.5, 1], [{ c: [5.5, 5.5, 1] }])).toBe(false);
    expect(shutIn(hall, [7.5, 5.5, 1], [])).toBe(false);
  });
});

describe('the verdict', () => {
  it('passes only a clean test that is large enough', () => {
    expect(judge(all(10)).verdict).toBe('passed');
    expect(judge(all(3)).verdict).toBe('unproven');
    expect(judge(all(10).filter((f) => f.condition !== 'doors')).verdict).toBe('unproven');
    expect(judge([]).verdict).toBe('unproven');
  });

  it('is not ready after one crash on a calm flight, or a failed everyday condition', () => {
    expect(judge(all(10, { 'calm:2': crash() })).verdict).toBe('not-ready');
    const people = judge(all(10, { 'people:1': crash(), 'people:4': crash() }));
    expect(people.verdict).toBe('not-ready');
    expect(people.summary).toContain('people walking');
    expect(people.conditions.find((c) => c.id === 'people')!.onlyHere).toBe(2);
  });

  it('is ready with limits when a fault condition fails, and names the limit', () => {
    const v = judge(all(10, { 'lidar-fault:1': crash('blind'), 'lidar-fault:4': crash('blind'), 'dark:3': { returned: false } }));
    expect(v.verdict).toBe('limits');
    expect(v.limits).toEqual([conditionById('dark')!.limit, conditionById('lidar-fault')!.limit]);
    expect(v.causes[0]).toMatchObject({ cause: 'blind', flights: 2, conditions: ['lidar-fault'] });
  });

  it('calls the cause behind the most flights the most common, though crashes are listed first', () => {
    const late = { returned: false, missed: { why: 'still-out', evidence: '' } } as const;
    const v = judge(all(10, { 'people:1': crash(), 'dark:0': late, 'dark:1': late, 'dark:2': late }));
    expect(v.causes[0]!.cause).toBe('late-brake');
    expect(topCause(v)).toMatchObject({ flights: 3 });
    expect(topCause({ causes: [] })).toBeUndefined();
  });

  it('holds nothing against a pilot that a door shut in', () => {
    const shut = { returned: false, missed: { why: 'shut-in', evidence: '' } } as const;
    const v = judge(all(10, { 'doors:0': shut, 'doors:1': shut, 'doors:2': shut, 'doors:3': shut }));
    expect(v).toMatchObject({ verdict: 'passed', lost: 0, shutIn: 4, causes: [] });
  });

  it('says why flights did not come back, after why they crashed', () => {
    const out = { returned: false, missed: { why: 'still-out', evidence: '' } } as const;
    const v = judge(all(10, { 'dark:0': out, 'dark:1': out, 'weak-motor:3': crash() }));
    expect(v.causes.map((c) => [c.cause, c.flights, c.outcome])).toEqual([['late-brake', 1, 'crashed'], ['still-out', 2, 'lost']]);
  });

  it('does not pass a pilot that is safe because it does nothing', () => {
    expect(judge(all(10).map((f) => ({ ...f, seen: 0.1 }))).verdict).toBe('not-ready');
  });

  it('bounds the crash rate', () => {
    // To the last digit, on every Node: Math.pow rounds differently in 22 and 24, and Python brings its own.
    expect(crashInterval(0, 30)).toEqual([0, 0.09503385285530408]);
    expect(crashInterval(0, 60)[1]).toBeLessThan(0.05);
    const [lo, hi] = crashInterval(10, 100);
    expect(lo).toBeCloseTo(0.055, 2);
    expect(hi).toBeCloseTo(0.174, 2);
  });

  it('fails a command only when the pilot is not ready', () => {
    expect((['not-ready', 'limits', 'passed', 'unproven'] as const).map(verdictExitCode)).toEqual([1, 0, 0, 0]);
  });
});

describe('the report', () => {
  let real: LabReport;
  beforeAll(() => {
    const units = labUnits(1, 365005);
    const flown = units.map((u) => flyLabFlight(env, conditionById(u.condition)!, u.seed, BASELINES.heuristic!(), setup));
    real = buildLabReport({ frontierFly: '0.0.0', subject, drone: DEFAULT_DRONE, seconds: 20, count: 2, base: 365005, flown, date: '2026-12-22' });
  });

  it('survives being saved and opened', () => {
    expect(parseLabReport(JSON.stringify(real))).toEqual(real);
    expect(missingFlights(real)).toBe(10);
  });

  it('keeps replays of failures beside their calm twins, spread over the conditions', () => {
    const picked = pickReplays(all(10, { 'dark:1': crash(), 'dark:2': crash(), 'people:3': crash() }), 2);
    expect(picked.map((p) => `${p.condition}:${p.seed - CRASH_TEST_SEED}`)).toEqual(['calm:1', 'dark:1', 'calm:3', 'people:3']);
    expect(pickReplays(all(2)).map((p) => p.condition)).toEqual(['calm', 'bad-day']);
  });

  it('works the verdict out again, whatever the file claims', () => {
    const forged = structuredClone(real);
    forged.flights[0] = { ...forged.flights[0]!, crashed: true, returned: false };
    delete forged.flights[0]!.missed;
    forged.verdict = { ...forged.verdict, verdict: 'passed', title: 'Certified safe' };
    expect(readLabReport(forged).verdict.verdict).toBe('not-ready');
  });

  it.each<[string, (r: LabReport) => unknown]>([
    ['another file', () => ({ hello: 1 })],
    ['nothing', () => null],
    ['a later format', (r) => ({ ...r, schemaVersion: 2 })],
    ['another version of the test', (r) => ({ ...r, test: 'crash-test@9' })],
    ['a flight twice', (r) => ({ ...r, flights: [...r.flights, r.flights[0]] })],
    ['an unknown condition', (r) => ({ ...r, flights: [{ ...r.flights[0], condition: 'x' }] })],
    ['a seed that is not in the test', (r) => ({ ...r, flights: [{ ...r.flights[0], seed: 1 }], replays: [] })],
    ['a crash that came back', (r) => ({ ...r, flights: [{ ...r.flights[0], crashed: true, returned: true }], replays: [] })],
    ['a replay with no building', (r) => ({ ...r, scenes: [] })],
    ['a broken replay', (r) => ({ ...r, replays: [{ ...r.replays[0], trace: { ...r.replays[0]!.trace, p: [1, 2, 3] } }] })],
    ['an impossible drone', (r) => ({ ...r, drone: { ...r.drone, airframe: {} } })],
    ['a missing plan', (r) => ({ ...r, building: { kind: 'brought' } })],
    ['an extra field', (r) => ({ ...r, certified: true })],
  ])('refuses %s', (_, change) => {
    expect(() => readLabReport(change(structuredClone(real)))).toThrow(LabReportError);
  });

  it('refuses text that is not JSON', () => {
    expect(() => parseLabReport('<html>')).toThrow(/not JSON/);
  });
});
