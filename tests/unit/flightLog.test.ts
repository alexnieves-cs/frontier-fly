import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { caseSetup, nominalProposal, sampleCase } from '../../src/eval/atlas/space';
import { FlightRecorder, phaseSpans, recordFlight, sampleFlight, type FlightFrame, type FlightLog } from '../../src/film/flight';
import { flightLogFromPx4, px4Facts, PX4_FILM_SCHEMA, type Px4FilmFile, type Px4FlightFacts } from '../../src/film/px4Film';
import type { AutonomyReport, ConfirmedContact, Contact, Phase, RunnerSnapshot, RunRecord, V3 } from '../../src/mission/autonomy/contracts';
import { policyFromFile } from '../../src/mission/autonomy/policy';
import { scenarioById } from '../../src/mission/autonomy/scenarios';
import { buildMissionWorld } from '../../src/mission/autonomy/world';
import { SHIPPED_CHECKPOINT_PATH } from '../../src/rl/checkpoint';

/** A frame at time t. Only t, pos, yaw and phase matter to sampleFlight and phaseSpans. */
function frame(t: number, phase: Phase = 'coverage', pos: V3 = [0, 0, 0], yaw = 0): FlightFrame {
  return { t, pos, yaw, vel: [0, 0, 0], phase, inside: null, battery: 100, plan: 0, hits: [], confirmed: 0 };
}

/** A log of frames alone: sampleFlight and phaseSpans read nothing else. */
function logOf(frames: FlightFrame[], dt: number): FlightLog {
  return { frames, dt } as unknown as FlightLog;
}

/** Frames every dt from t = 0, as runs of [phase, ticks]. dt = 0.5 keeps every time exact. */
function runs(dt: number, list: [Phase, number][]): FlightLog {
  const frames: FlightFrame[] = [];
  for (const [phase, n] of list) for (let k = 0; k < n; k++) frames.push(frame(frames.length * dt, phase));
  return logOf(frames, dt);
}

function snapshot(tSec: number, over: Partial<RunnerSnapshot> = {}): RunnerSnapshot {
  return {
    tSec,
    phase: 'coverage',
    pose: { pos: [1, 2, 3], yaw: 0.5, vel: [0.1, 0.2, 0.3] },
    batteryPct: 90,
    inside: null,
    plan: [],
    track: [],
    contacts: [],
    confirmed: [],
    pendingEntry: null,
    log: [],
    done: false,
    ...over,
  };
}

function contact(id: string, tSec: number, kind: Contact['truth']['kind'] = 'tp'): Contact {
  return {
    id,
    tSec,
    classId: 'person',
    confidence: 0.87,
    estimate: [4, 5, 6],
    range: 3,
    bearing: [1, 0, 0],
    buildingId: 'bldg-0',
    sensor: { eye: [0, 0, 0], ray: [1, 0, 0], range: 3 },
    truth: { targetId: 'tgt', trueClass: 'person', kind },
  };
}

function confirmed(contactId: string): ConfirmedContact {
  const c = contact(contactId, 0);
  return { contactId, classId: c.classId, confidence: c.confidence, views: 3, estimate: c.estimate, tSec: 0, buildingId: null, truth: c.truth };
}

describe('FlightRecorder', () => {
  it('copies pose, phase, battery and the confirmed count from each snapshot into arrays of its own', () => {
    const rec = new FlightRecorder(0.05);
    const snap = snapshot(2.5, { phase: 'inspect', inside: 'bldg-1', batteryPct: 61.5, confirmed: [confirmed('a'), confirmed('b')] });
    const f = rec.capture(snap);
    expect(f).toEqual({
      t: 2.5,
      pos: [1, 2, 3],
      yaw: 0.5,
      vel: [0.1, 0.2, 0.3],
      phase: 'inspect',
      inside: 'bldg-1',
      battery: 61.5,
      plan: 0,
      hits: [],
      confirmed: 2,
    });
    expect(rec.frames).toEqual([f]);
    snap.pose.pos[0] = 99;
    snap.pose.vel[2] = 99;
    expect(f.pos[0]).toBe(1);
    expect(f.vel[2]).toBe(0.3);
  });

  it('stores each planner path once, compared by value with the latest, and points every frame at the path in force', () => {
    const a: V3[] = [
      [0, 0, 1],
      [5, 0, 1],
    ];
    const plans: V3[][] = [
      [],
      [],
      a,
      a.map((p) => [...p] as V3), // the same path in a new array
      [a[0]!, [5, 0, 2]], // same length, one z differs
      [...a, [5, 5, 1]], // one more waypoint
      a, // back to an earlier path: stored again, the recorder compares with the latest only
    ];
    const rec = new FlightRecorder(0.05);
    const frames = plans.map((plan, k) => rec.capture(snapshot(k * 0.05, { plan })));
    expect(frames.map((f) => f.plan)).toEqual([0, 0, 1, 1, 2, 3, 4]);
    expect(rec.plans).toEqual([[], a, [a[0], [5, 0, 2]], [...a, [5, 5, 1]], a]);
    // Stored paths are copies: the runner may reuse its arrays.
    a[1]![0] = -1;
    expect(rec.plans[1]![1]).toEqual([5, 0, 1]);
  });

  it("records each detector hit once, on the tick that saw it, out of the runner's list of recent contacts", () => {
    const rec = new FlightRecorder(0.05);
    const c1 = contact('c1', 1.0);
    const c2 = contact('c2', 1.05, 'confused');
    const c3 = contact('c3', 1.08, 'fp');
    const first = rec.capture(snapshot(1.0, { contacts: [c1] }));
    const second = rec.capture(snapshot(1.05, { contacts: [c1, c2] }));
    // The runner can be snapshotted twice on one tick (recordFlight captures before the first step).
    const again = rec.capture(snapshot(1.05, { contacts: [c1, c2] }));
    const third = rec.capture(snapshot(1.1, { contacts: [c1, c2, c3] }));
    expect(first.hits.map((h) => h.id)).toEqual(['c1']);
    expect(second.hits.map((h) => h.id)).toEqual(['c2']);
    expect(again.hits).toEqual([]);
    expect(third.hits.map((h) => h.id)).toEqual(['c3']);
    expect(rec.frames).toHaveLength(4);
    expect(second.hits[0]).toEqual({ id: 'c2', classId: 'person', confidence: 0.87, estimate: [4, 5, 6], kind: 'confused' });
    expect(third.hits[0]!.kind).toBe('fp');
    c3.estimate[0] = 99;
    expect(third.hits[0]!.estimate[0]).toBe(4);
  });

  it('takes a contact up to 0.6 of a tick from the snapshot time and no further', () => {
    // dt = 0.625 makes the window exactly 0.375 s.
    const rec = new FlightRecorder(0.625);
    const near = [contact('early', 0.625), contact('late', 1.375)];
    const far = [contact('stale', 0.5), contact('ahead', 1.5)];
    const f = rec.capture(snapshot(1, { contacts: [...near, ...far] }));
    expect(f.hits.map((h) => h.id)).toEqual(['early', 'late']);
  });
});

describe('sampleFlight', () => {
  const line = logOf([frame(0, 'coverage', [0, 0, 0], 0), frame(1, 'coverage', [2, -4, 1], 1), frame(2, 'approach', [4, -4, 3], 1.5)], 1);

  it('holds the first frame up to the start and the last from the end on', () => {
    for (const t of [-5, 0]) {
      const s = sampleFlight(line, t);
      expect(s.index).toBe(0);
      expect(s.frame).toBe(line.frames[0]);
      expect(s.pos).toEqual([0, 0, 0]);
      expect(s.yaw).toBe(0);
    }
    for (const t of [2, 50]) {
      const s = sampleFlight(line, t);
      expect(s.index).toBe(2);
      expect(s.frame).toBe(line.frames[2]);
      expect(s.pos).toEqual([4, -4, 3]);
      expect(s.yaw).toBe(1.5);
    }
  });

  it('blends position and yaw linearly between the ticks either side, and reports the earlier tick', () => {
    const s = sampleFlight(line, 0.25);
    expect(s.index).toBe(0);
    expect(s.frame).toBe(line.frames[0]);
    expect(s.pos).toEqual([0.5, -1, 0.25]);
    expect(s.yaw).toBeCloseTo(0.25, 12);
    const u = sampleFlight(line, 1.75);
    expect(u.index).toBe(1);
    expect(u.frame.phase).toBe('coverage');
    expect(u.pos).toEqual([3.5, -4, 2.5]);
    expect(u.yaw).toBeCloseTo(1.375, 12);
  });

  it('gives a tick itself, unblended, at its own time', () => {
    const s = sampleFlight(line, 1);
    expect(s.index).toBe(1);
    expect(s.pos).toEqual([2, -4, 1]);
    expect(s.yaw).toBe(1);
  });

  it('turns yaw the short way across ±π, without wrapping the result back', () => {
    const across = logOf([frame(0, 'coverage', [0, 0, 0], 3), frame(1, 'coverage', [0, 0, 0], -3)], 1);
    const short = 2 * Math.PI - 6; // +0.283 rad, not -6 rad
    expect(sampleFlight(across, 0.5).yaw).toBeCloseTo(Math.PI, 12);
    const late = sampleFlight(across, 0.75).yaw;
    expect(late).toBeCloseTo(3 + 0.75 * short, 12);
    expect(late).toBeGreaterThan(Math.PI);
    const back = logOf([frame(0, 'coverage', [0, 0, 0], -3), frame(1, 'coverage', [0, 0, 0], 3)], 1);
    expect(sampleFlight(back, 0.5).yaw).toBeCloseTo(-Math.PI, 12);
    // Several whole turns apart is no turn at all.
    const spun = logOf([frame(0, 'coverage', [0, 0, 0], 0.2), frame(1, 'coverage', [0, 0, 0], 0.2 + 4 * Math.PI)], 1);
    expect(sampleFlight(spun, 0.5).yaw).toBeCloseTo(0.2, 12);
  });

  it('finds the right pair of ticks when frames are unevenly spaced, whatever log.dt suggests', () => {
    const times = [0, 0.1, 0.2, 5, 5.1, 10, 10.05];
    const frames = times.map((t, i) => frame(t, 'coverage', [i, 0, 0]));
    for (const dt of [0.01, 0.1, 10]) {
      const log = logOf(frames, dt);
      for (let t = 0.03; t < 10.05; t += 0.37) {
        // The pair to blend: the last tick at or before t, and the one after it.
        let lo = 0;
        while (lo < frames.length - 2 && times[lo + 1]! <= t) lo++;
        const u = (t - times[lo]!) / (times[lo + 1]! - times[lo]!);
        const s = sampleFlight(log, t);
        expect(s.index, `dt ${dt}, t ${t}`).toBe(lo);
        expect(s.pos[0]).toBeCloseTo(lo + u, 9);
      }
    }
  });

  it('takes the later of two ticks that share a time', () => {
    const log = logOf([frame(0, 'coverage', [0, 0, 0]), frame(1, 'coverage', [1, 0, 0]), frame(1, 'approach', [5, 0, 0]), frame(2, 'approach', [6, 0, 0])], 1);
    const at = sampleFlight(log, 1);
    expect(at.index).toBe(2);
    expect(at.frame.phase).toBe('approach');
    expect(at.pos).toEqual([5, 0, 0]);
    expect(sampleFlight(log, 1.5).pos).toEqual([5.5, 0, 0]);
    expect(sampleFlight(log, 0.5).pos).toEqual([0.5, 0, 0]);
  });

  it('holds a one-frame log at that frame', () => {
    const log = logOf([frame(3, 'land', [1, 2, 3], 0.7)], 0.05);
    for (const t of [0, 3, 9]) expect(sampleFlight(log, t)).toMatchObject({ index: 0, pos: [1, 2, 3], yaw: 0.7 });
  });
});

describe('phaseSpans', () => {
  it('gives one span per run of a phase, from its first tick to its last, when nothing is short', () => {
    const log = runs(0.5, [
      ['preflight', 3],
      ['coverage', 4],
      ['approach', 2],
    ]);
    expect(phaseSpans(log, 0)).toEqual([
      { phase: 'preflight', t0: 0, t1: 1 },
      { phase: 'coverage', t0: 1.5, t1: 3 },
      { phase: 'approach', t0: 3.5, t1: 4 },
    ]);
    expect(phaseSpans(logOf([], 0.05))).toEqual([]);
  });

  it('folds a blip shorter than minSec into the run before it, which then rejoins the run it interrupted', () => {
    const log = runs(0.5, [
      ['coverage', 6],
      ['inspect', 2],
      ['coverage', 6],
    ]);
    expect(phaseSpans(log)).toEqual([{ phase: 'coverage', t0: 0, t1: 6.5 }]);
  });

  it('folds a chain of blips between two phases into the earlier phase', () => {
    const log = runs(0.5, [
      ['approach', 6],
      ['entry_select', 1],
      ['await_operator', 1],
      ['entry_select', 1],
      ['fly_through', 6],
    ]);
    expect(phaseSpans(log)).toEqual([
      { phase: 'approach', t0: 0, t1: 4 },
      { phase: 'fly_through', t0: 4.5, t1: 7 },
    ]);
  });

  it('measures a run from its first tick to its last, and keeps one that lasts exactly minSec', () => {
    const log = runs(0.5, [
      ['coverage', 4],
      ['inspect', 4], // 2.0 to 3.5: exactly 1.5 s, kept
      ['approach', 3], // 4.0 to 5.0: three ticks but 1.0 s, folded into inspect
      ['land', 4],
    ]);
    expect(phaseSpans(log, 1.5)).toEqual([
      { phase: 'coverage', t0: 0, t1: 1.5 },
      { phase: 'inspect', t0: 2, t1: 5 },
      { phase: 'land', t0: 5.5, t1: 7 },
    ]);
    // Just over the run's length, inspect folds into coverage and land into it after that.
    expect(phaseSpans(log, 1.6)).toEqual([{ phase: 'coverage', t0: 0, t1: 7 }]);
  });

  it('keeps a short first run, which has nothing before it to fold into', () => {
    const log = runs(0.5, [
      ['preflight', 1],
      ['coverage', 5],
    ]);
    expect(phaseSpans(log)).toEqual([
      { phase: 'preflight', t0: 0, t1: 0 },
      { phase: 'coverage', t0: 0.5, t1: 2.5 },
    ]);
  });
});

describe('recordFlight', () => {
  const id = 'backpack-night';
  let flight: FlightLog;
  beforeAll(async () => {
    flight = await recordFlight(id, null);
  });

  it('keeps one frame per control tick of the seeded mission, from the pad to done', () => {
    const scenario = scenarioById(id);
    expect(flight.loaded.scenario.id).toBe(id);
    expect(flight.dt).toBe(scenario.runner.dt);
    const { frames, dt } = flight;
    expect(frames[0]!.t).toBe(0);
    expect(frames[0]!.phase).toBe('preflight');
    expect(frames[0]!.battery).toBe(100);
    for (let i = 1; i < frames.length; i++) expect(frames[i]!.t - frames[i - 1]!.t).toBeCloseTo(dt, 9);
    const last = frames[frames.length - 1]!;
    expect(last.phase).toBe('done');
    expect(last.t).toBeCloseTo(flight.record.tSec, 9);
    expect(last.t).toBeLessThan(flight.loaded.mission.budgets.timeSec);
    expect(flight.report.outcome).toBe(scenario.expect.outcome);
    expect(flight.record.landedHome).toBe(true);
    expect(flight.confirmed).toBe(flight.record.confirmed);
    expect(flight.log).toBe(flight.record.log);
    expect(flight.explorer).toBe('frontier');
    expect(frames.some((f) => f.inside !== null)).toBe(true);
  });

  it('points every frame at a stored plan, never stores one plan twice in a row, and counts confirmations as they land', () => {
    const { frames, plans } = flight;
    expect(frames[0]!.plan).toBe(0);
    expect(frames[frames.length - 1]!.plan).toBe(plans.length - 1);
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i]!.plan - frames[i - 1]!.plan).toBeGreaterThanOrEqual(0);
      expect(frames[i]!.plan - frames[i - 1]!.plan).toBeLessThanOrEqual(1);
      expect(frames[i]!.confirmed).toBeGreaterThanOrEqual(frames[i - 1]!.confirmed);
    }
    for (let k = 1; k < plans.length; k++) expect(plans[k], `plan ${k}`).not.toEqual(plans[k - 1]);
    expect(frames[frames.length - 1]!.confirmed).toBe(flight.record.confirmed.length);
    // Each detection shows on one frame only.
    const hitIds = frames.flatMap((f) => f.hits.map((h) => h.id));
    expect(hitIds.length).toBeGreaterThan(0);
    expect(new Set(hitIds).size).toBe(hitIds.length);
    expect(hitIds).toContain(flight.record.confirmed[0]!.contactId);
  });

  it("splits into the runner's own phases, and folds the one-tick done into the landing", () => {
    const raw = phaseSpans(flight, 0);
    // Every run of frames starts where the runner says that phase started. Phases no tick saw
    // (entered and left within one tick) are the only ones missing.
    const unseen = flight.record.phases.filter((p) => !raw.some((s) => s.phase === p.phase && Math.abs(s.t0 - p.tStart) < 1e-9));
    expect(raw).toHaveLength(flight.record.phases.length - unseen.length);
    for (const p of unseen) expect(p.tEnd).toBe(p.tStart);

    const spans = phaseSpans(flight);
    expect(spans[0]!.t0).toBe(0);
    expect(spans[spans.length - 1]).toMatchObject({ phase: 'land', t1: flight.frames[flight.frames.length - 1]!.t });
    for (let k = 1; k < spans.length; k++) {
      expect(spans[k]!.phase).not.toBe(spans[k - 1]!.phase);
      expect(spans[k]!.t0).toBeCloseTo(spans[k - 1]!.t1 + flight.dt, 9);
      expect(spans[k]!.t1 - spans[k]!.t0).toBeGreaterThanOrEqual(1.5);
    }
  });

  it('samples between two recorded ticks at their midpoint', () => {
    const k = Math.floor(flight.frames.length / 2);
    const a = flight.frames[k]!;
    const b = flight.frames[k + 1]!;
    const s = sampleFlight(flight, (a.t + b.t) / 2);
    expect(s.index).toBe(k);
    for (let j = 0; j < 3; j++) expect(s.pos[j]).toBeCloseTo((a.pos[j]! + b.pos[j]!) / 2, 9);
  });

  it('records the same flight every time', async () => {
    const again = await recordFlight(id, null);
    expect(again.frames).toEqual(flight.frames);
    expect(again.plans).toEqual(flight.plans);
  });

  it('flies the trained policy indoors when it is given one', async () => {
    const shipped = policyFromFile(readFileSync(SHIPPED_CHECKPOINT_PATH));
    const withPolicy = await recordFlight(id, shipped);
    expect(withPolicy.explorer).toBe('policy');
    expect(withPolicy.report.outcome).toBe(scenarioById(id).expect.outcome);
    expect(withPolicy.frames.length).toBeGreaterThan(1);
  });
});

describe('PX4 film files', () => {
  const facts: Px4FlightFacts = {
    autopilot: 'PX4 v1.15.4 SITL',
    lockstepHz: 250,
    offboardHz: 50,
    indoorNav: 'vision',
    gnssDeniedSec: 12,
    visionSec: 12,
    ekfHorizErrRmsM: 0.2,
    ekfHorizErrMaxM: 0.4,
    lockstepTimeouts: 0,
    params: { MPC_TILTMAX_AIR: 55 },
    wallSec: 3,
  };

  function file(over: Partial<Px4FilmFile> = {}): Px4FilmFile {
    const frames = [frame(0, 'preflight', [0, 0, 0], 0), frame(0.05, 'preflight', [0, 0, 0.1], 0), frame(0.1, 'coverage', [0, 0.2, 0.3], 0.1)];
    frames[1]!.px4 = { ekf: [0, 0, 0.09], roll: 0, pitch: 0, motors: [0.4, 0.4, 0.4, 0.4], mode: 'offboard', armed: true, denied: false, vision: false, sp: [0, 0, 1] };
    return {
      schema: PX4_FILM_SCHEMA,
      id: 'px4-test',
      title: 'PX4 test flight',
      blurb: 'A short hand-made flight.',
      case: sampleCase(nominalProposal(), 9000, 3),
      mode: 'policyQuad',
      dt: 0.05,
      frames,
      plans: [[[0, 0, 1]]],
      confirmed: [],
      log: [],
      record: { tSec: 0.1 } as unknown as RunRecord,
      report: { outcome: 'clear' } as unknown as AutonomyReport,
      explorer: 'frontier',
      px4: facts,
      ...over,
    };
  }

  it('rebuilds the world PX4 flew in from the atlas case and passes the flight itself through', () => {
    const f = file();
    const log = flightLogFromPx4(f);
    const setup = caseSetup(f.case);
    expect(log.loaded.world.seed).toBe(buildMissionWorld(setup.world).seed);
    expect(log.loaded.mission.name).toBe(setup.mission.name);
    expect(log.loaded.scenario).toMatchObject({ id: 'px4-test', title: 'PX4 test flight', tags: ['PX4 SITL'], expect: { outcome: 'clear', landedHome: true } });
    expect(log.loaded.options).toEqual({ dt: 0.05 });
    expect(log.frames).toBe(f.frames);
    expect(log.plans).toBe(f.plans);
    expect(log.record).toBe(f.record);
    expect(log.report).toBe(f.report);
    expect(log.dt).toBe(0.05);
    expect(log.explorer).toBe('frontier');
    // The film page samples it like any recorded flight, PX4's own state included.
    const s = sampleFlight(log, 0.075);
    expect(s.index).toBe(1);
    expect(s.frame.px4?.mode).toBe('offboard');
    expect(s.pos[2]).toBeCloseTo(0.2, 9);
    expect(phaseSpans(log, 0).map((p) => p.phase)).toEqual(['preflight', 'coverage']);
  });

  it('keeps the PX4 facts beside the log rather than on it', () => {
    const log = flightLogFromPx4(file());
    expect(px4Facts(log)).toBe(facts);
    expect(Object.values(log)).not.toContain(facts);
    expect(px4Facts(logOf([frame(0)], 0.05))).toBeUndefined();
  });

  it('refuses a file with another schema', () => {
    expect(() => flightLogFromPx4(file({ schema: 'frontier-fly/px4-film@0' as typeof PX4_FILM_SCHEMA }))).toThrow(
      'Not a PX4 film file (schema frontier-fly/px4-film@0)',
    );
    expect(() => flightLogFromPx4(file({ schema: undefined as unknown as typeof PX4_FILM_SCHEMA }))).toThrow('(schema undefined)');
  });
});
