import { beforeAll, describe, expect, it } from 'vitest';
import { BASELINES } from '../../src/bench/baselines';
import { DEFAULT_DRONE } from '../../src/drone';
import { CONDITIONS, conditionById, flyLabFlight, type LabFlight } from '../../src/lab';
import {
  BREAK_SHARE, DIALS, MEASURE_SEED, MIN_FLIGHTS, SCOUT_SEED, binomialAtMost, breakingKey, breakingLog, breakingPoint, buildBreakingReport, dialById, dialFlight, limitFrom, measuredLevels,
  nextFlights, readBreakingReport, risingShares, type BreakingOptions, type BreakingUnit, type Dial, type LevelResult,
} from '../../src/lab/breaking';
import { RNG } from '../../src/shared/rng';
import { createEnv, type ExplorerEnv } from '../../src/sim/env';

const setup = { drone: DEFAULT_DRONE, seconds: 120 };
const draught = dialById('draught')!;
const flight = (u: BreakingUnit, crashed: boolean, over: Partial<LabFlight> = {}): LabFlight => ({
  condition: u.dial, seed: u.seed, crashed, returned: !crashed, touched: false, seen: 0.9, seconds: 100, energyWh: 1, end: [1, 1, 1], homeM: 0,
  ...(crashed ? { crash: { at: [1, 1, 1] as [number, number, number], hit: 'wall' as const, speed: 1, cause: 'pushed' as const, evidence: 'x' } } : {}), ...over,
});
const row = (level: number, crashed: number, flights = 60, over: Partial<LevelResult> = {}): LevelResult => ({
  level, flights, crashed, lost: 0, shutIn: 0, seen: 0.9, crashSeeds: Array.from({ length: crashed }, (_, j) => MEASURE_SEED + j), causes: {}, ...over,
});

/** Search with a made-up pilot instead of the simulator. */
function search(dials: readonly Dial[], crashes: (u: BreakingUnit) => boolean, options: BreakingOptions = {}) {
  const log = breakingLog([]);
  let rounds = 0;
  for (let units = nextFlights(dials, log, options); units.length; units = nextFlights(dials, log, options)) {
    if (++rounds > 50) throw new Error('the search does not end');
    for (const u of units) log.set(breakingKey(u), flight(u, crashes(u)));
  }
  return log;
}

describe('the dials', () => {
  it('cover every condition that has something to turn up', () => {
    expect(DIALS.map((d) => d.id)).toEqual(CONDITIONS.filter((c) => c.id !== 'calm').map((c) => c.id));
    for (const d of DIALS) {
      expect(d.ladder[0]).toBe(0);
      expect([...d.ladder].sort((a, b) => a - b)).toEqual(d.ladder);
      expect(d.standard).toBeLessThan(d.ladder.at(-1)!);
    }
  });

  it('are the crash test itself at its standard strength', () => {
    for (const d of DIALS.filter((x) => x.id !== 'flow-fault')) {
      const f = dialFlight({ dial: d.id, level: d.standard }, 366001, setup);
      const c = conditionById(d.id)!;
      expect(f.setup.drone, d.id).toEqual(DEFAULT_DRONE);
      expect({ ...f.condition, weakMotor: f.condition.weakMotor?.toFixed(9) }, d.id).toEqual({ ...c, weakMotor: c.weakMotor?.toFixed(9) });
    }
  });

  it('are the healthy flight at zero, shared between dials', () => {
    expect(dialFlight({ dial: 'draught', level: 0 }, 1, setup).condition.id).toBe('calm');
    expect(dialFlight({ dial: 'lidar-fault', level: 0 }, 1, setup).condition).toEqual(conditionById('own-position'));
    expect(breakingKey({ dial: 'people', level: 0, seed: 1 })).toBe(breakingKey({ dial: 'draught', level: 0, seed: 1 }));
    expect(breakingKey({ dial: 'lidar-fault', level: 0, seed: 1 })).toBe(breakingKey({ dial: 'own-position', level: 1, seed: 1 }));
  });

  it('never change the conditions or the drone they start from', () => {
    const before = JSON.stringify([CONDITIONS, DEFAULT_DRONE]);
    for (const d of DIALS) dialFlight({ dial: d.id, level: d.ladder.at(-1)! }, 366001, setup);
    expect(JSON.stringify([CONDITIONS, DEFAULT_DRONE])).toBe(before);
  });

  it('refuse a strength off the scale', () => {
    expect(() => dialFlight({ dial: 'weak-motor', level: 200 }, 1, setup)).toThrow(/goes from 0/);
    expect(() => dialFlight({ dial: 'nope', level: 1 }, 1, setup)).toThrow(/no condition/);
  });

  describe('in the simulator', () => {
    let env: ExplorerEnv;
    beforeAll(async () => {
      env = await createEnv();
    });
    const short = { drone: DEFAULT_DRONE, seconds: 10 };
    const fly = (dial: string, level: number) => {
      // A lidar sector fails up to 45 s in.
      const f = dialFlight({ dial, level }, 366001, dial === 'lidar-fault' ? { ...short, seconds: 60 } : short);
      return flyLabFlight(env, f.condition, 366001, BASELINES.planner!(), f.setup).flight;
    };
    it.each(DIALS.map((d) => d.id))('turning up %s changes the flight', (id) => {
      const d = dialById(id)!;
      expect(fly(id, d.ladder.at(-1)!)).not.toEqual({ ...fly(id, 0), condition: id });
    });
    it('more position-sensor error means a worse position', () => {
      expect(fly('own-position', 10).positionErrorM!).toBeGreaterThan(fly('own-position', 1).positionErrorM!);
    });
  });
});

describe('the search', () => {
  it('scouts upwards, stops once half crash, and measures on other seeds', () => {
    const log = search([draught], (u) => u.level > 4);
    const flown = [...log.keys()].map((k) => ({ level: Number(k.split('@')[1]!.split(':')[0]), seed: Number(k.split(':')[1]) }));
    const scouted = flown.filter((f) => f.seed < MEASURE_SEED);
    expect(Math.max(...scouted.map((f) => f.level))).toBe(5);
    expect(Math.min(...flown.map((f) => f.seed))).toBe(SCOUT_SEED);
    expect(measuredLevels(draught, log)).toEqual([0, 1.5, 2, 2.5, 3.25, 3.75, 4.5, 5]);
  });

  it('finds where a made-up pilot breaks', () => {
    const p = breakingPoint(draught, search([draught], (u) => u.level > 4))!;
    expect(p).toMatchObject({ status: 'limit', holdsTo: 3.75, breaksBy: 4.5 });
    expect(p.estimate).toBeGreaterThanOrEqual(3.75);
    expect(p.estimate).toBeLessThanOrEqual(4.5);
    expect(p.summary).toContain('m/s draught');
  });

  it('says so when nothing breaks it, and when everything does', () => {
    expect(breakingPoint(draught, search([draught], () => false))!).toMatchObject({ status: 'no-limit', holdsTo: 12, breaksBy: null, estimate: null });
    const always = breakingPoint(draught, search([draught], () => true))!;
    expect(always).toMatchObject({ status: 'already', holdsTo: null, estimate: null });
    expect(always.levels).toHaveLength(1);
    expect(limitFrom(draught, [row(0, 7), row(2, 9), row(4, 30)]).summary).toMatch(/^Close to the limit even without/);
  });

  it('does not claim a limit from a handful of flights', () => {
    const at = (flights: number) => breakingPoint(draught, search([draught], () => false, { flights }), { flights })!;
    const p = at(MIN_FLIGHTS - 1);
    expect(p).toMatchObject({ status: 'unproven', holdsTo: null });
    expect(at(MIN_FLIGHTS).holdsTo).toBe(12);
  });

  it('is unfinished until every flight is in, and flies shared flights once', () => {
    expect(breakingPoint(draught, breakingLog([]))).toBeNull();
    const units = nextFlights(DIALS, breakingLog([]));
    expect(new Set(units.map(breakingKey)).size).toBe(units.length);
    // Calm for five dials, own position for two (its own rung comes later), and the bad day's.
    expect(units).toHaveLength(3 * 6);
  });

  it('holds nothing against a pilot that a door shut in', () => {
    const doors = dialById('doors')!;
    const log = search([doors], () => false);
    for (const [k, f] of log) if (k.startsWith('doors@8:')) log.set(k, { ...f, returned: false, missed: { why: 'shut-in', evidence: 'x' } });
    const p = breakingPoint(doors, log)!;
    expect(p.levels.at(-1)).toMatchObject({ level: 8, crashed: 0, lost: 0, shutIn: 100 });
    expect(p).toMatchObject({ status: 'no-limit', stopsWorking: null });
  });

  it('refuses nonsense options', () => {
    for (const o of [{ flights: 0 }, { flights: 1.5 }, { flights: 5000 }, { scout: 1 }, { levels: 1 }]) expect(() => nextFlights(DIALS, breakingLog([]), o)).toThrow(/whole number/);
  });

  it('is right about each end at least 95% of the time', () => {
    // Pilots whose crash share climbs smoothly through 10% at a known draught.
    let high = 0;
    let low = 0;
    const n = 1000;
    for (let i = 0; i < n; i++) {
      const rng = new RNG(i, 'coverage');
      const truth = 2 + 6 * rng.next();
      const width = 0.2 + 1.5 * rng.next();
      const share = (v: number): number => 1 / (1 + 9 * Math.exp(-(v - truth) / width));
      const p = breakingPoint(draught, search([draught], (u) => rng.next() < share(u.level), { flights: 40 }), { flights: 40 })!;
      if (p.holdsTo !== null && p.holdsTo > truth) high += 1;
      if (p.breaksBy !== null && p.breaksBy < truth) low += 1;
    }
    // 5% of 1000 plus three standard errors.
    expect(high).toBeLessThanOrEqual(70);
    expect(low).toBeLessThanOrEqual(70);
  });
});

describe('the limit', () => {
  it('uses exact binomial tests', () => {
    expect(binomialAtMost(0, 29, 0.1)).toBeCloseTo(0.9 ** 29, 12);
    expect(binomialAtMost(1, 2, 0.5)).toBeCloseTo(0.75, 12);
    expect(binomialAtMost(5, 5, 0.3)).toBeCloseTo(1, 12);
  });

  it('pools levels that fall back', () => {
    expect(risingShares([row(1, 0), row(2, 12), row(3, 6), row(4, 30)])).toEqual([0, 0.15, 0.15, 0.5]);
  });

  it('claims only an unbroken run of levels at either end', () => {
    // 3 of 60 at 2 m/s is not shown to hold, so the clean level above it does not count.
    expect(limitFrom(draught, [row(0, 0), row(1, 0), row(2, 3), row(3, 0), row(4, 30)])).toMatchObject({ holdsTo: 1, breaksBy: 4, status: 'limit' });
    expect(limitFrom(draught, [row(0, 0), row(1, 20), row(2, 8), row(3, 30)])).toMatchObject({ holdsTo: null, breaksBy: 3, status: 'partial' });
  });

  it('keeps the best guess between the ends', () => {
    const l = limitFrom(draught, [row(0, 0), row(2, 0), row(3, 12), row(4, 40)]);
    expect(l.estimate).toBeCloseTo(2 + BREAK_SHARE / 0.2, 3);
  });

  it('notices a pilot that is safe because it stops working', () => {
    expect(limitFrom(draught, [row(0, 0), row(6, 0, 60, { lost: 20 }), row(12, 0, 60, { lost: 50 })])).toMatchObject({ status: 'no-limit', stopsWorking: 6 });
    expect(limitFrom(draught, [row(0, 0), row(12, 0, 60, { seen: 0.2 })]).summary).toContain('20% of the building');
  });
});

describe('the breaking-points file', () => {
  const log = search(DIALS, (u) => u.level > dialById(u.dial)!.standard * 1.5);
  const report = buildBreakingReport({ frontierFly: '0.0.0', subject: { kind: 'built-in', id: 'x', name: 'X' }, drone: DEFAULT_DRONE, seconds: 120, date: '2026-12-22', log });
  const saved = () => JSON.parse(JSON.stringify(report)) as typeof report;

  it('survives being saved and opened', () => {
    expect(report.points).toHaveLength(DIALS.length);
    expect(readBreakingReport(saved())).toEqual(report);
  });

  it('works the limits out again, whatever the file claims', () => {
    const forged = saved();
    Object.assign(forged.points[1]!, { holdsTo: 99, summary: 'Certified.' });
    expect(readBreakingReport(forged)).toEqual(report);
  });

  it.each<[string, (r: typeof report) => unknown]>([
    ['another file', () => ({ hello: 1 })],
    ['nothing', () => null],
    ['crashes without seeds', (r) => { r.points[1]!.levels.at(-1)!.crashSeeds.pop(); return r; }],
    ['levels out of order', (r) => { r.points[1]!.levels.reverse(); return r; }],
    ['a level off the scale', (r) => { r.points[1]!.levels.at(-1)!.level = 500; return r; }],
    ['a condition twice', (r) => { r.points.push(r.points[0]!); return r; }],
    ['more failures than flights', (r) => { r.points[1]!.levels[0]!.lost = 101; return r; }],
    ['another version of the test', (r) => ({ ...r, test: 'crash-test@9' })],
    ['an impossible drone', (r) => ({ ...r, drone: {} })],
  ])('refuses %s', (_, change) => {
    expect(() => readBreakingReport(change(saved()))).toThrow(/not a breaking-points file/);
  });
});
