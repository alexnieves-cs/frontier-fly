// The blind test's own arithmetic: keyed buildings, entries, and the published record (docs/BLIND_TEST.md). The
// container is tested where there is Docker, in tests/blind.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allEntries, ENTRIES_DIR, readEntry } from '../../scripts/blind/entries';
import { containedPilot, plain } from '../../scripts/blind/fly';
import { roundUnits } from '../../scripts/blind/run';
import { BASELINES } from '../../src/bench/baselines';
import { byResult, ENTRY_ID, OUR_TEAM, roundIssues, rowOf, type BlindRound, type RoundList } from '../../src/blind/round';
import { DEFAULT_DRONE } from '../../src/drone';
import { buildLabReport, conditionById, CONDITIONS, flyLabFlight, parseLabReport, reportHtml, type LabFlight, type LabReport } from '../../src/lab';
import { RNG, withSeedKey } from '../../src/shared/rng';
import { sha256Words } from '../../src/shared/sha256';
import { createEnv, type ExplorerEnv } from '../../src/sim/env';

const A = 'a1'.repeat(32);
const B = 'b2'.repeat(32);
const hex = (w: Uint32Array): string => [...w].map((x) => x.toString(16).padStart(8, '0')).join('');

describe('a machine that cannot run containers', () => {
  it('is said to be the problem, not the pilot', async () => {
    // What the docker command does when Docker is not running.
    const bin = mkdtempSync(join(tmpdir(), 'ff-no-docker-'));
    writeFileSync(join(bin, 'docker'), '#!/bin/sh\necho failed to connect to the docker API >&2\nexit 1\n', { mode: 0o755 });
    const was = process.env.PATH;
    process.env.PATH = `${bin}:${was}`;
    try {
      await expect(containedPilot('builtin:heuristic', null, 10)).rejects.toThrow(/Docker cannot run containers here/);
    } finally {
      process.env.PATH = was;
      rmSync(bin, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('keyed seeds', () => {
  it('hash as SHA-256 does', () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 500]) {
      const s = 'é'.repeat(n % 7) + 'x'.repeat(n);
      expect(hex(sha256Words(s))).toBe(createHash('sha256').update(s).digest('hex'));
    }
  });

  it('change every stream with the key, and nothing without one', () => {
    const draw = (seed = 7, label = 'bsp') => Array.from({ length: 4 }, ((r) => () => r.next())(new RNG(seed, label)));
    const without = draw();
    const a = withSeedKey(A, () => draw());
    expect(withSeedKey(A, () => draw())).toEqual(a);
    expect(withSeedKey(B, () => draw())).not.toEqual(a);
    expect(withSeedKey(A, () => draw(8))).not.toEqual(a);
    expect(withSeedKey(A, () => draw(7, 'surf'))).not.toEqual(a);
    expect(a).not.toEqual(without);
    expect(withSeedKey(A, () => withSeedKey(null, () => draw()))).toEqual(without);
    expect(() => withSeedKey(A, () => { throw new Error('mid-flight'); })).toThrow('mid-flight');
    expect(draw()).toEqual(without);
    expect(() => withSeedKey('short', () => 0)).toThrow(/64 hexadecimal/);
  });
});

describe('a flight drawn from a key', () => {
  let env: ExplorerEnv;
  beforeAll(async () => {
    env = await createEnv();
  });
  afterAll(() => env.dispose());
  const fly = (key?: string, seed = 1, id = 'random-walk') => flyLabFlight(env, conditionById('bad-day')!, seed, BASELINES[id]!(), { drone: DEFAULT_DRONE, seconds: 10, ...(key ? { key } : {}) });

  it('has its own building, the same one every time, and leaves keyless flights as they were', () => {
    const plainFlight = fly();
    const a = fly(A);
    expect(fly(A)).toEqual(a);
    expect(fly(B).scene.boxes).not.toEqual(a.scene.boxes);
    expect(a.scene.boxes).not.toEqual(plainFlight.scene.boxes);
    expect(fly()).toEqual(plainFlight);
  });

  it('matches the published example report without a key', () => {
    const r = parseLabReport(readFileSync('public/lab/example.json', 'utf8'));
    expect(r.seeds.key).toBeUndefined();
    for (const f of [r.flights[0]!, r.flights[9]!]) expect(flyLabFlight(env, conditionById(f.condition)!, f.seed, BASELINES[r.subject.id]!(), { drone: r.drone, seconds: r.seconds }).flight).toEqual(f);
  });

  it('does not hand the key’s streams to the pilot', () => {
    const drawn: number[] = [];
    const spy = { name: 'spy', reset: () => void drawn.push(new RNG(1, 'spy').next()), act: () => (drawn.push(new RNG(1, 'spy').next()), new Float32Array(4)) };
    flyLabFlight(env, conditionById('calm')!, 1, spy, { drone: DEFAULT_DRONE, seconds: 1, key: A });
    expect(new Set(drawn)).toEqual(new Set([new RNG(1, 'spy').next()]));
  });
});

describe('blind test entries', () => {
  const root = mkdtempSync(join(tmpdir(), 'ff-entries-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const good = { name: 'My pilot', team: 'Lab 5', about: 'Flies.' };
  const make = (id: string, json: unknown, files: Record<string, string> = { 'pilot.ts': '' }): string => {
    const d = join(root, id);
    rmSync(d, { recursive: true, force: true });
    mkdirSync(d, { recursive: true });
    if (json !== null) writeFileSync(join(d, 'entry.json'), typeof json === 'string' ? json : JSON.stringify(json));
    for (const [f, t] of Object.entries(files)) writeFileSync(join(d, f), t);
    return d;
  };

  it('are all valid here, and all ours until someone else enters', () => {
    const all = allEntries();
    expect(all.length).toBeGreaterThanOrEqual(10);
    for (const e of all) if (e.pilot.startsWith('builtin:')) expect(e.team).toBe(OUR_TEAM);
  });

  it('are hashed whole', () => {
    const one = readEntry(make('mine', good)).sha256;
    expect(readEntry(make('mine', good)).sha256).toBe(one);
    expect(readEntry(make('mine', good, { 'pilot.ts': ' ' })).sha256).not.toBe(one);
    expect(readEntry(make('mine', good, { 'pilot.ts': '', 'weights.bin': '' })).sha256).not.toBe(one);
  });

  it('are refused in words when something is wrong', () => {
    const wrong: [string, unknown, Record<string, string> | undefined, RegExp][] = [
      ['Mine', good, undefined, /lower-case/], ['a', null, undefined, /needs an entry\.json/], ['a', '{', undefined, /not JSON/], ['a', '[]', undefined, /not an object/],
      ['a', { ...good, score: 1 }, undefined, /field "score"/], ['a', { ...good, name: 'x\n| y |' }, undefined, /"name" as one line/], ['a', { ...good, name: '::error::x' }, undefined, /start with a letter/], ['a', { ...good, team: 'a\u202eb' }, undefined, /"team"/],
      ['a', { ...good, about: 'x'.repeat(301) }, undefined, /at most 300/], ['a', { ...good, link: 'javascript:alert(1)' }, undefined, /https/], ['a', { ...good, builtIn: 'toString' }, {}, /no built-in/],
      ['a', { ...good, builtIn: 'yamauchi' }, undefined, /keep one/], ['a', good, {}, /needs one pilot/], ['a', good, { 'pilot.ts': '', 'pilot.py': '' }, /needs one pilot/],
    ];
    for (const [id, json, files, want] of wrong) expect(() => readEntry(make(id, json, files)), String(want)).toThrow(want);
    const d = make('a', good);
    symlinkSync('/etc/hostname', join(d, 'notes'));
    expect(() => readEntry(d)).toThrow(/is a link/);
  });

  it('cannot put more than one plain line in a log', () => {
    expect(plain('a\n::set-output name=x::1\u001b[2J\u202e b')).toBe('a ::set-output name=x::1 [2J b');
  });
});

describe('a round', () => {
  it('never has two flights in one building close together', () => {
    const units = roundUnits(30, 1);
    expect(units).toHaveLength(300);
    expect(new Set(units.map((u) => `${u.condition}:${u.seed}`)).size).toBe(300);
    for (let i = 0; i < units.length; i++) for (let j = i + 1; j < Math.min(units.length, i + 29); j++) expect(units[j]!.seed).not.toBe(units[i]!.seed);
  });

  const report = (name: string, bad: number): LabReport => {
    const flights: LabFlight[] = CONDITIONS.flatMap((c) => [1, 2, 3, 4, 5, 6].map((seed) => ({ condition: c.id, seed, crashed: c.id === 'bad-day' && seed <= bad, returned: !(c.id === 'bad-day' && seed <= bad), touched: false, seen: 0.8, seconds: 120, energyWh: 1, end: [1, 1, 1] as [number, number, number], homeM: 0 })));
    return buildLabReport({ frontierFly: '1.5.0', subject: { kind: 'file', id: 'pilot.py', name }, drone: DEFAULT_DRONE, seconds: 120, count: 6, base: 1, key: A, flown: flights.map((flight) => ({ flight })) });
  };
  const round = (): { r: BlindRound; reports: Map<string, LabReport> } => {
    const reports = new Map([['one', report('One', 1)], ['two', report('Two', 0)]]);
    const rows = [...reports].map(([id, rep]) => rowOf({ id, name: rep.subject.name, team: 'x', about: 'x', pilot: 'pilot.py', sha256: '0'.repeat(64) }, rep, [])).sort(byResult);
    return { reports, r: { format: 'frontier-fly/blind-round', schemaVersion: 1, round: 1, test: 'crash-test@1', frontierFly: '1.5.0', drawn: '2026-12-22T00:00:00Z', commit: '0'.repeat(40), key: A, drone: DEFAULT_DRONE.id, seconds: 120, seeds: { base: 1, count: 6 }, entries: rows } };
  };

  it('puts fewer crashes first and holds together', () => {
    const { r, reports } = round();
    expect(r.entries.map((e) => e.id)).toEqual(['two', 'one']);
    expect(roundIssues(r, reports)).toEqual([]);
  });

  it('is caught when a row, a key or the order was changed', () => {
    const tampered: [(r: BlindRound, m: Map<string, LabReport>) => void, RegExp][] = [
      [(r) => (r.entries[1]!.crashed = 0), /does not match its report/], [(r) => (r.key = B), /other buildings/], [(r) => r.entries.reverse(), /not in order/],
      [(r) => r.entries.push(r.entries[0]!), /listed twice/], [(_, m) => m.delete('one'), /no report/], [(r) => (r.key = 'x'), /not 64/], [(r) => (r.entries[0]!.name = 'Other'), /about Two/],
      [(r) => (r.seconds = 60), /another drone, time/], [(r) => (r.test = 'crash-test@9'), /crash-test@9/], [(r) => (r.round = 0), /round number/], [(r) => (r.entries[0]!.id = '../x'), /not allowed/],
      [(_, m) => m.set('one', { ...m.get('one')!, flights: m.get('one')!.flights.slice(1) }), /flew 59 of 60/], [(r) => ((r as { schemaVersion: number }).schemaVersion = 2), /not a blind test round/],
    ];
    for (const [change, want] of tampered) {
      const { r, reports } = round();
      change(r, reports);
      expect(roundIssues(r, reports).join(' '), String(want)).toMatch(want);
    }
  });

  it('has a report that opens and names its key', () => {
    const r = parseLabReport(JSON.stringify(report('One', 1)));
    expect(r.seeds.key).toBe(A);
    expect(reportHtml(r)).toContain(A);
    expect(() => parseLabReport(JSON.stringify({ ...r, seeds: { ...r.seeds, key: '<b>' } }))).toThrow(/seeds\.key/);
  });
});

describe('published rounds', () => {
  const list = existsSync('public/blind/rounds.json') ? (JSON.parse(readFileSync('public/blind/rounds.json', 'utf8')) as RoundList) : null;

  it.runIf(list)('are listed, whole, and say what their reports say', () => {
    const dirs = readdirSync('public/blind').filter((n) => n.startsWith('round-'));
    expect(list!.rounds.map((r) => `round-${r.round}`).sort()).toEqual(dirs.sort());
    for (const { round: n, drawn, entries } of list!.rounds) {
      const at = `public/blind/round-${n}`;
      const r = JSON.parse(readFileSync(join(at, 'round.json'), 'utf8')) as BlindRound;
      expect(r.round).toBe(n);
      expect(r.drawn).toBe(drawn);
      expect(r.entries).toHaveLength(entries);
      expect(readdirSync(at).sort()).toEqual([...r.entries.map((e) => `${e.id}.json`), 'round.json'].sort());
      const reports = new Map(r.entries.filter((e) => ENTRY_ID.test(e.id)).map((e) => [e.id, parseLabReport(readFileSync(join(at, `${e.id}.json`), 'utf8'))]));
      expect(roundIssues(r, reports)).toEqual([]);
      for (const e of r.entries) if (e.team === OUR_TEAM) expect(existsSync(join(ENTRIES_DIR, e.id))).toBe(true);
    }
  });
});
