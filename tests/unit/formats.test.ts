// Standard outputs (src/formats, docs/FORMATS.md): every format has a schema, every committed result converts
// and validates, and each format reads back to what was written.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import { describe, expect, it } from 'vitest';
import { BASELINES } from '../../src/bench/baselines';
import { trackRuns, trackTasks } from '../../src/bench/hard';
import { runBenchEpisode } from '../../src/bench/run';
import { BENCH_TASKS, benchRuns } from '../../src/bench/tasks';
import { BENCH_SCENARIOS } from '../../src/eval/missions';
import { buildingBoxes, missionFlightLog, recordBenchFlight } from '../../src/formats/flightLogs';
import { FLIGHT_COLUMNS, flightColumns, flightRecords, flightsToCsv, flightsToJsonl, parseFlightsCsv, parseFlightsJsonl, recordEpisodes, resultTrack, type FlightRecord, type FlightSource } from '../../src/formats/flights';
import { flightFailures, flightScore, flightsToJunit, parseJunit, resultToJunit } from '../../src/formats/junit';
import { FLIGHT_LOG_CHANNELS, readFlightLog, writeFlightLog, yawPitchRollQuat } from '../../src/formats/mcap';
import { createPerceptionSource } from '../../src/mission/autonomy/perception';
import { runMission } from '../../src/mission/autonomy/runner';
import { buildMissionWorld, missionForWorld } from '../../src/mission/autonomy/world';
import { missionModeOptions } from '../../src/eval/missions';
import { createEnv } from '../../src/sim/env';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

function resultFiles(dir = join(ROOT, 'bench', 'results')): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return resultFiles(path);
    return name.endsWith('.json') ? [path] : [];
  });
}

const files = resultFiles();
const load = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as FlightSource & Record<string, unknown>;

const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
ajv.addSchema(JSON.parse(read('src/formats/bench-result.schema.json')));
const validateResult = ajv.getSchema('https://frontier-fly.dev/schemas/bench-result/v1.json')!;
const validateFlight = ajv.compile(JSON.parse(read('src/formats/flight.schema.json')));

/** A CLI tool on PATH (or in an env var), or null when this machine does not have it. */
function tool(name: string, env?: string): string | null {
  const given = env ? process.env[env] : undefined;
  if (given) return given;
  return spawnSync(name, ['--version']).error ? null : name;
}

describe('committed results', () => {
  it('there are results to check, and all of them are FrontierBench results', () => {
    expect(files.length).toBeGreaterThan(200);
    for (const f of files) expect(() => resultTrack(load(f)), f).not.toThrow();
  });

  it('every committed result validates against bench-result.schema.json, and every flight against flight.schema.json', () => {
    for (const f of files) {
      const r = load(f);
      expect(validateResult(r), `${f}: ${ajv.errorsText(validateResult.errors)}`).toBe(true);
      for (const rec of flightRecords(r)) expect(validateFlight(rec), `${f}: ${ajv.errorsText(validateFlight.errors)}`).toBe(true);
    }
  });

  it('every committed result round-trips through JSON Lines and CSV, every number bit for bit', () => {
    let flights = 0;
    for (const f of files) {
      const r = load(f);
      const records = flightRecords(r);
      flights += records.length;
      const jsonl = flightsToJsonl(records);
      const fromJsonl = parseFlightsJsonl(jsonl);
      expect(fromJsonl, f).toStrictEqual(records);
      expect(flightsToJsonl(fromJsonl)).toBe(jsonl);
      const csv = flightsToCsv(records);
      const fromCsv = parseFlightsCsv(csv);
      expect(fromCsv, f).toStrictEqual(records);
      expect(flightsToCsv(fromCsv)).toBe(csv);
      expect(recordEpisodes(fromCsv), f).toStrictEqual(r.episodes);
    }
    expect(flights).toBeGreaterThan(20000);
  });

  it('tags each flight with the track its file was scored on', () => {
    expect(resultTrack(load(join(ROOT, 'bench/results/hard/planner-view.json')))).toBe('hard');
    expect(resultTrack(load(join(ROOT, 'bench/results/hard-return/nbvp.json')))).toBe('return');
    expect(resultTrack(load(join(ROOT, 'bench/results/planner.json')))).toBe('v3');
    expect(resultTrack(load(join(ROOT, 'bench/results/team/solo.json')))).toBe('team');
    expect(() => resultTrack({})).toThrow(/not a FrontierBench result/);
  });
});

describe('CSV', () => {
  const base: FlightRecord = { pilot: 'entry:me', track: 'hard', split: 'test', task: 'large', seed: 1, coverage: 0.5, crashed: false, halfS: null };

  it('writes the documented columns in the documented order, then unknown ones', () => {
    const rows: FlightRecord[] = [
      { ...base, camera: { footprint: 0.9, area: 0.5, halfS: 12 } },
      { ...base, seed: 2, futureField: 3, nested: { deep: true } },
    ];
    const cols = flightColumns(rows);
    expect(cols.slice(0, 5)).toEqual(['pilot', 'track', 'split', 'task', 'seed']);
    expect(cols.indexOf('coverage')).toBeLessThan(cols.indexOf('camera.footprint'));
    expect(cols.slice(-2)).toEqual(['futureField', 'nested.deep']);
    for (const c of cols.slice(0, -2)) expect(FLIGHT_COLUMNS).toContain(c);
    expect(parseFlightsCsv(flightsToCsv(rows))).toStrictEqual(rows);
  });

  it('quotes what needs quoting and keeps text that looks like a number, a boolean or null as text', () => {
    const rows: FlightRecord[] = [
      { ...base, plan: 'Flat 3, "north", wing\nB' },
      { ...base, seed: 2, plan: 'null' },
      { ...base, seed: 3, plan: '12', drone: 'true' },
      { ...base, seed: 4, note: '0.5', other: 'false', blank: '', padded: ' x ' },
      { ...base, seed: 5, coverage: -0, energyWh: 1e-7, collisions: 3 },
    ];
    const csv = flightsToCsv(rows);
    expect(csv).toContain('"Flat 3, ""north"", wing\nB"');
    const back = parseFlightsCsv(csv);
    expect(back).toStrictEqual(rows);
    expect(Object.is(back[4]!.coverage, -0)).toBe(true);
  });

  it('tells an absent field from a null one', () => {
    const rows: FlightRecord[] = [{ ...base }, { ...base, seed: 2, halfS: 4.5, returned: true }];
    const csv = flightsToCsv(rows);
    const back = parseFlightsCsv(csv);
    expect(back[0]).not.toHaveProperty('returned');
    expect(back[0]!.halfS).toBeNull();
    expect(back[1]!.returned).toBe(true);
  });

  it('reads CRLF files and refuses what it cannot read', () => {
    const csv = flightsToCsv([base]).replace(/\n/g, '\r\n');
    expect(parseFlightsCsv(csv)).toStrictEqual([base]);
    expect(parseFlightsCsv('')).toEqual([]);
    expect(() => parseFlightsCsv('a,b\n1,2\n')).toThrow(/no pilot column/);
    expect(() => parseFlightsCsv('pilot,track,split,task,seed\nx,y,z,w\n')).toThrow(/row 2 has 4 cells/);
    expect(() => parseFlightsCsv('pilot,track,split,task,seed\n"x,y,z,w,1\n')).toThrow(/unterminated/);
    expect(() => flightsToCsv([{ ...base, list: [1, 2] }])).toThrow(/a list/);
    expect(() => flightsToCsv([{ ...base, coverage: Number.NaN }])).toThrow(/finite/);
  });

  it('JSON Lines skips blank lines and names a bad one', () => {
    expect(parseFlightsJsonl(`\n${JSON.stringify(base)}\n\n`)).toStrictEqual([base]);
    expect(() => parseFlightsJsonl('{"a":1}\nnope\n')).toThrow(/line 2 is not JSON/);
    expect(() => parseFlightsJsonl('[1]\n')).toThrow(/line 1 is not a JSON object/);
  });
});

describe('JUnit', () => {
  const xmllint = tool('xmllint', 'XMLLINT');
  const validate = (xml: string) => {
    if (!xmllint) return;
    const dir = mkdtempSync(join(tmpdir(), 'ff-junit-'));
    writeFileSync(join(dir, 'r.xml'), xml);
    execFileSync(xmllint, ['--noout', '--schema', join(ROOT, 'src/formats/junit.xsd'), join(dir, 'r.xml')], { stdio: 'pipe' });
  };

  it('a failed case per crash and per missed return, matching the result file', () => {
    const r = load(join(ROOT, 'bench/results/hard-return/nbvp.json'));
    const records = flightRecords(r);
    const xml = resultToJunit(r, { properties: { commit: String(r.commit) } });
    validate(xml);
    const report = parseJunit(xml);
    const failed = records.filter((x) => flightFailures(x).length);
    expect(failed.length).toBeGreaterThan(0);
    expect(report.tests).toBe(records.length);
    expect(report.failures).toBe(failed.length);
    expect(report.suites.length).toBe(new Set(records.map((x) => x.task)).size);
    const cases = report.suites.flatMap((s) => s.cases);
    expect(cases.length).toBe(records.length);
    cases.forEach((c, i) => {
      const rec = records[i]!;
      expect(c.name).toBe(`seed ${rec.seed}`);
      expect(c.classname).toBe(`frontierbench.return.${rec.task}`);
      expect(c.time).toBeCloseTo(rec.steps! / 20, 2);
      expect(c.failure?.type.split(' ') ?? []).toEqual(flightFailures(rec));
      expect(c.systemOut).toContain(`score ${flightScore(rec)}`);
    });
    expect(report.suites[0]!.properties).toMatchObject({ pilot: 'baseline:nbvp', track: 'return', split: 'test', commit: String(r.commit) });
  });

  it('--fail-below fails low scorers too, and each committed result writes a valid report', () => {
    const r = load(join(ROOT, 'bench/results/hard/planner-view.json'));
    const strict = parseJunit(resultToJunit(r, { failBelow: 0.9 }));
    const lax = parseJunit(resultToJunit(r));
    expect(strict.failures).toBeGreaterThan(lax.failures);
    expect(strict.failures).toBe(flightRecords(r).filter((x) => flightFailures(x, 0.9).length).length);
    expect(() => resultToJunit(r, { failBelow: 1.5 })).toThrow(/between 0 and 1/);
    // One report over every committed flight: the schema accepts all of them.
    const all = files.flatMap((f) => flightRecords(load(f)));
    const xml = flightsToJunit(all, { failBelow: 0.5 });
    validate(xml);
    expect(parseJunit(xml).tests).toBe(all.length);
  });

  it('escapes names and drops characters XML cannot hold', () => {
    const rec: FlightRecord = { pilot: 'entry:<a & "b">', track: 'hard', split: 'test', task: 't', seed: 1, plan: "it's\u0001", coverage: 0.1, crashed: true, steps: 10 };
    const xml = flightsToJunit([rec], { name: 'R&D' });
    validate(xml);
    const back = parseJunit(xml);
    expect(back.name).toBe('R&D');
    expect(back.suites[0]!.properties.pilot).toBe('entry:<a & "b">');
    expect(back.suites[0]!.cases[0]!.name).toBe("seed 1 (it's)");
    expect(back.suites[0]!.cases[0]!.failure!.type).toBe('crash');
    expect(() => parseJunit('<x/>')).toThrow(/no <testsuites>/);
  });
});

describe('MCAP flight logs', () => {
  const mcap = tool('mcap', 'MCAP_CLI');
  const doctor = (bytes: Uint8Array) => {
    if (!mcap) return;
    const dir = mkdtempSync(join(tmpdir(), 'ff-mcap-'));
    writeFileSync(join(dir, 'f.mcap'), bytes);
    execFileSync(mcap, ['doctor', join(dir, 'f.mcap')], { stdio: 'pipe' });
  };

  it('a recorded bench flight is the published flight, and its log reads back', async () => {
    const env = await createEnv();
    try {
      const tasks = trackTasks('hard');
      const ti = tasks.findIndex((t) => t.id === 'sprint');
      const task = tasks[ti]!;
      const run = trackRuns('hard', 'test', ti)[0]!;
      const plain = runBenchEpisode(env, task, run, BASELINES['planner-view']!());
      const rec = recordBenchFlight(env, task, run, BASELINES['planner-view']!(), { metadata: { track: 'hard' } });
      expect(rec.episode).toStrictEqual(plain);
      const published = load(join(ROOT, 'bench/results/hard/planner-view.json')).episodes.find((e) => (e as { task: string; seed: number }).task === task.id && (e as { seed: number }).seed === run.seed);
      expect(rec.episode).toStrictEqual(published);

      const bytes = await writeFlightLog(rec.log, 'frontier-fly test');
      expect(await writeFlightLog(rec.log, 'frontier-fly test')).toStrictEqual(bytes);
      doctor(bytes);
      const back = await readFlightLog(bytes);
      expect(back.library).toBe('frontier-fly test');
      const on = (topic: string) => back.messages.filter((m) => m.topic === topic);
      const frames = rec.log.frames;
      expect(frames.length).toBe(Math.floor((plain.steps - 1) / 2) + 2);
      expect(on('/pose').length).toBe(frames.length);
      expect(on('/tf').length).toBe(frames.length);
      expect(on('/scan').length).toBe(frames.length - 1);
      expect(on('/scene').length).toBe(1);
      expect(on('/path').length).toBe(1);
      for (const m of back.messages) expect(m.schema).toBe(FLIGHT_LOG_CHANNELS[m.topic as keyof typeof FLIGHT_LOG_CHANNELS]);
      const times = back.messages.map((m) => m.logTime);
      expect([...times].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(times);
      const pose = on('/pose').map((m) => (m.data as { pose: { position: { x: number; y: number; z: number } } }).pose.position);
      pose.forEach((p, i) => expect([p.x, p.y, p.z]).toEqual([...frames[i]!.pos]));
      const last = on('/state').at(-1)!.data as { t: number };
      expect(last.t).toBeCloseTo(plain.steps / 20, 9);
      const scan = on('/scan')[0]!.data as { ranges: number[]; frame_id: string; end_angle: number };
      expect(scan.ranges.length).toBe(32);
      expect(scan.frame_id).toBe('base_link');
      expect(scan.end_angle).toBeCloseTo((31 * 2 * Math.PI) / 32, 12);
      expect(back.metadata['frontier-fly']).toMatchObject({ kind: 'bench-flight', task: 'sprint', seed: String(run.seed), track: 'hard' });
      expect(back.metadata.episode!.coverage).toBe(String(plain.coverage));
      // The building is where the drone flew: no recorded position is inside a wall.
      const walls = rec.log.boxes!.filter((b) => b.yaw === undefined);
      for (const f of frames) {
        const inside = walls.some((b) => [0, 1, 2].every((k) => Math.abs(f.pos[k]! - b.center[k]!) < b.size[k]! / 2 - 0.05));
        expect(inside).toBe(false);
      }
    } finally {
      env.dispose();
    }
  });

  it('a mission log carries the track, the phases, the log and the buildings', async () => {
    const scenario = BENCH_SCENARIOS.find((s) => s.id === 'cabin-day')!;
    const world = buildMissionWorld(scenario.world);
    const plan = missionForWorld(world, scenario.mission);
    const run = await runMission(plan, world, createPerceptionSource(world), { ...scenario.runner, operator: () => 'approve' as const, ...missionModeOptions('sensor', undefined) });
    const log = missionFlightLog(run, world, { scenario: 'cabin-day' });
    const bytes = await writeFlightLog(log);
    doctor(bytes);
    const back = await readFlightLog(bytes);
    expect(back.messages.filter((m) => m.topic === '/pose').length).toBe(run.track.length);
    expect(back.messages.filter((m) => m.topic === '/scan').length).toBe(0);
    const logs = back.messages.filter((m) => m.topic === '/log').map((m) => (m.data as { message: string }).message);
    expect(logs.length).toBe(run.log.length + run.collisions.length + 1);
    expect(logs.at(-1)).toMatch(/^Mission over: /);
    const phases = new Set(back.messages.filter((m) => m.topic === '/state').map((m) => (m.data as { phase: string }).phase));
    expect(phases.size).toBeGreaterThan(3);
    expect(back.metadata['frontier-fly']).toMatchObject({ kind: 'mission', outcome: run.outcome, scenario: 'cabin-day' });
    expect(log.boxes!.length).toBeGreaterThan(10);
  });

  it('building boxes merge wall runs and colour glass, and an empty log is still a valid file', async () => {
    const env = await createEnv();
    try {
      const task = BENCH_TASKS[0]!;
      const run = benchRuns('test', 0)[0]!;
      const rec = recordBenchFlight(env, task, run, BASELINES.planner!(), { every: 1000 });
      expect(rec.log.frames.length).toBe(Math.ceil(rec.episode.steps / 1000) + 1);
    } finally {
      env.dispose();
    }
    const spec = {
      seed: 1,
      cellSize: 1,
      floorHeight: 3,
      spawn: [1, 1, 1] as [number, number, number],
      reachableVoxels: 1,
      floors: [{ w: 4, d: 1, cells: Uint8Array.from([1, 1, 1, 0]), surfaces: Uint8Array.from([0, 0, 3, 0]), rooms: [] }],
    };
    const boxes = buildingBoxes(spec, [10, 20, 0]);
    expect(boxes.length).toBe(2);
    expect(boxes[0]).toMatchObject({ center: [11, 20.5, 1.5], size: [2, 1, 3] });
    expect(boxes[1]!.color[3]).toBeLessThan(1);
    const empty = await writeFlightLog({ frames: [] });
    doctor(empty);
    expect((await readFlightLog(empty)).messages).toEqual([]);
    const q = yawPitchRollQuat(Math.PI / 2);
    expect(q.z).toBeCloseTo(Math.SQRT1_2, 12);
    expect(q.w).toBeCloseTo(Math.SQRT1_2, 12);
  });
});
