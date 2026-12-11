import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DRONES } from '../../src/drone';
import { flightKey, flightScore, validateExperiment, type Experiment, type SweepFlight } from '../../src/sweep/experiment';
import { renderSweepReport, summarizeSweep, type SweepReportMeta } from '../../src/sweep/report';
import { readJournal, runSweep } from '../../scripts/sweep/run';
import { mergeDeep, resolveExperiment } from '../../scripts/sweep/units';

const base: Experiment = { schemaVersion: 1, name: 'try', seeds: { split: 'dev', limit: 1 }, pilots: ['planner'] };

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'sweep-test-'));
}

function writeExperiment(dir: string, e: object): string {
  const file = join(dir, 'experiment.json');
  writeFileSync(file, JSON.stringify(e));
  return file;
}

describe('experiment files', () => {
  it('accepts the shipped examples', () => {
    for (const f of ['examples/sweeps/smoke.json', 'examples/sweeps/pilots-by-drone.json']) {
      const v = validateExperiment(JSON.parse(readFileSync(f, 'utf8')));
      expect(v.issues).toEqual([]);
    }
  });

  it('names each problem with its field', () => {
    const bad = (e: object) => validateExperiment(e).issues.map((i) => i.path);
    expect(bad({ ...base, seeds: {} })).toEqual(['seeds']);
    expect(bad({ ...base, seeds: { split: 'dev', base: 300001, count: 5 } })).toEqual(['seeds']);
    expect(bad({ ...base, seeds: { base: 300001 } })).toEqual(['seeds']);
    expect(bad({ ...base, seeds: { base: 300001, count: 5, limit: 2 } })).toEqual(['seeds.limit']);
    expect(bad({ ...base, pilots: ['planner', 'planner'] })).toEqual(['pilots']);
    expect(bad({ ...base, configs: [{ name: 'a' }, { name: 'a' }] })).toEqual(['configs']);
    expect(bad({ ...base, name: 'Has Spaces' })).toEqual(['name']);
    expect(bad({ ...base, track: 'moon' })).toEqual(['track']);
    expect(bad({ ...base, surprise: 1 })).toEqual(['surprise']);
    expect(bad({ ...base, seeds: { split: 'dev', plans: 'eval' } })).toEqual(['seeds.plans']);
  });

  it('expands pilots x configs x tasks x seeds in a fixed order', () => {
    const dir = tmp();
    const r = resolveExperiment(writeExperiment(dir, { ...base, pilots: ['planner', 'waypoint'], configs: [{ name: 'default' }, { name: 'micro', drone: 'micro-whoop' }], seeds: { base: 300001, count: 3 }, tasks: ['sprint', 'large'] }), 'test');
    expect(r.units).toHaveLength(2 * 2 * 2 * 3);
    expect(new Set(r.units.map((u) => u.key)).size).toBe(r.units.length);
    expect(r.units.slice(0, 4).map((u) => `${u.pilot} ${u.config} ${u.task} ${u.seed}`)).toEqual(['planner default large 300001', 'planner default large 300002', 'planner default large 300003', 'planner default sprint 300201']);
    expect(r.drones).toEqual({ default: null, micro: DRONES['micro-whoop'] });
    expect(r.split).toBe('block-300001');
  });

  it('lays `set` over a drone and flies it under the config name', () => {
    const dir = tmp();
    const r = resolveExperiment(writeExperiment(dir, { ...base, configs: [{ name: 'windy', set: { world: { windMps: 2 } } }] }), 'test');
    expect(r.drones.windy!.id).toBe('windy');
    expect(r.drones.windy!.world?.windMps).toBe(2);
    expect(r.drones.windy!.airframe).toEqual(DRONES['frontier-ducted']!.airframe);
    expect(() => resolveExperiment(writeExperiment(dir, { ...base, configs: [{ name: 'bad', set: { airframe: { massKg: -1 } } }] }), 'test')).toThrow(/airframe.massKg/);
    expect(mergeDeep({ a: { b: 1, c: 2 }, d: [1] }, { a: { b: 3 }, d: [2, 3] })).toEqual({ a: { b: 3, c: 2 }, d: [2, 3] });
  });

  it('says what is wrong with a pilot, a drone or a task it cannot find', () => {
    const dir = tmp();
    expect(() => resolveExperiment(writeExperiment(dir, { ...base, pilots: ['nope'] }), 'test')).toThrow(/neither a built-in pilot nor a pilot file/);
    expect(() => resolveExperiment(writeExperiment(dir, { ...base, configs: [{ name: 'x', drone: 'missing.json' }] }), 'test')).toThrow(/neither a built-in drone nor a file/);
    expect(() => resolveExperiment(writeExperiment(dir, { ...base, tasks: ['moon'] }), 'test')).toThrow(/has no task "moon"/);
  });

  it('hashes the drone files it reads, so a changed drone is never resumed', () => {
    const dir = tmp();
    const drone = join(dir, 'mine.json');
    writeFileSync(drone, JSON.stringify(DRONES['micro-whoop']));
    const file = writeExperiment(dir, { ...base, configs: [{ name: 'mine', drone: 'mine.json' }] });
    const a = resolveExperiment(file, 'test').hash;
    writeFileSync(drone, JSON.stringify({ ...DRONES['micro-whoop'], name: 'Renamed' }));
    expect(resolveExperiment(file, 'test').hash).not.toBe(a);
  });
});

describe('the journal', () => {
  it('drops a line cut short by a hard stop and cuts it off the file', () => {
    const file = join(tmp(), 'flights.jsonl');
    writeFileSync(file, '{"pilot":"a","task":"t","seed":1,"config":"c"}\n{"pilot":"a","task":"t","seed":2,"con');
    expect(readJournal(file).map((f) => f.seed)).toEqual([1]);
    appendFileSync(file, '{"pilot":"a","task":"t","seed":3,"config":"c"}\n');
    expect(readJournal(file).map((f) => f.seed)).toEqual([1, 3]);
  });
});

describe('the report', () => {
  const e: Experiment = { ...base, pilots: ['p', 'q'], configs: [{ name: 'a' }, { name: 'b', label: 'B <wide>' }], description: 'Is <q> better?' };
  const flights: SweepFlight[] = [];
  for (const pilot of e.pilots) {
    for (const config of ['a', 'b']) {
      for (const task of ['t1', 't2']) {
        for (let seed = 1; seed <= 4; seed++) {
          const v = (pilot === 'q' ? 0.2 : 0) + (config === 'b' ? -0.1 : 0) + seed / 20 + (task === 't2' ? 0.3 : 0);
          flights.push({ pilot, track: 'hard', split: 'dev', task, seed, config, coverage: v, collisions: seed === 4 && pilot === 'q' ? 2 : 0, crashed: seed === 4 && pilot === 'q', camera: { footprint: v, area: v, halfS: null } } as unknown as SweepFlight);
        }
      }
    }
  }
  const meta: SweepReportMeta = { experimentHash: 'abc', version: 'test', tasks: ['t1', 't2'], expected: flights.length, command: 'npm run sweep -- x.json' };

  it('scores cells as the mean of task means, and pairs comparisons flight by flight', () => {
    const s = summarizeSweep(e, flights, meta);
    const pa = s.cells.find((c) => c.pilot === 'p' && c.config === 'a')!;
    expect(pa.score.mean).toBeCloseTo((0.125 + 0.425) / 2, 12);
    expect(pa.score.ci[0]).toBeLessThanOrEqual(pa.score.mean);
    expect(pa.score.ci[1]).toBeGreaterThanOrEqual(pa.score.mean);
    const qa = s.comparisons.find((c) => c.kind === 'pilot' && c.pilot === 'q' && c.config === 'a')!;
    expect(qa.diff.mean).toBeCloseTo(0.2, 12);
    expect(qa.diff.ci).toEqual([expect.closeTo(0.2, 12), expect.closeTo(0.2, 12)]);
    expect([qa.better, qa.worse, qa.pairs]).toEqual([8, 0, 8]);
    const pb = s.comparisons.find((c) => c.kind === 'config' && c.pilot === 'p' && c.config === 'b')!;
    expect(pb.diff.mean).toBeCloseTo(-0.1, 12);
    expect(s.cells.find((c) => c.pilot === 'q' && c.config === 'b')!.crashed).toBe(2);
  });

  it('is the same bytes whatever order the flights landed in, and escapes what it shows', () => {
    const html = renderSweepReport(e, flights, meta);
    expect(renderSweepReport(e, [...flights].reverse(), meta)).toBe(html);
    expect(html).toContain('Is &lt;q&gt; better?');
    expect(html).toContain('B &lt;wide&gt;');
    expect(html).not.toContain('<q>');
    expect(html).not.toMatch(/<script(?! type="application\/json")/);
    expect(html).not.toMatch(/https?:\/\/(?!json-schema)/);
  });

  it('says when it is partial', () => {
    expect(renderSweepReport(e, flights.slice(0, 5), meta)).toContain('Partial: 5 of 32 flights');
  });

  it('reads the track\'s own score off each flight', () => {
    expect(flightScore('hard', { camera: { footprint: 0.4 }, coverage: 0.9 })).toBe(0.4);
    expect(flightScore('v3', { coverage: 0.9 })).toBe(0.9);
    expect(flightScore('overwatch', { watch: { score: 0.3 } })).toBe(0.3);
    expect(flightScore('integrity', {})).toBe(0);
    expect(flightKey({ pilot: 'p', config: 'c', task: 't', seed: 3 })).toBe('p|c|t|3|');
  });
});

describe('running a sweep', () => {
  it('resumes after a stop and writes the same report as a run straight through', async () => {
    const dir = tmp();
    const file = writeExperiment(dir, {
      schemaVersion: 1,
      name: 'resume',
      track: 'hard',
      tasks: ['sprint'],
      seeds: { split: 'dev', limit: 2 },
      // A built-in pilot and a pilot file, which runs in the sandbox inside the worker.
      pilots: ['waypoint', resolve('bench/entries/example/pilot.ts')],
      configs: [{ name: 'default' }, { name: 'micro', drone: 'micro-whoop' }],
    });
    const quiet = () => {};
    const straight = await runSweep(file, { out: join(dir, 'a'), jobs: 2, log: quiet });
    expect(straight).toMatchObject({ complete: true, done: 8, flown: 8 });
    const stopped = await runSweep(file, { out: join(dir, 'b'), jobs: 2, stopAfter: 3, log: quiet });
    expect(stopped).toMatchObject({ complete: false, flown: 3 });
    expect(readFileSync(stopped.report, 'utf8')).toContain('Partial: 3 of 8 flights');
    const resumed = await runSweep(file, { out: join(dir, 'b'), jobs: 2, log: quiet });
    expect(resumed).toMatchObject({ complete: true, done: 8, flown: 5 });
    for (const f of ['report.html', 'summary.json', 'flights.csv']) {
      expect(readFileSync(join(dir, 'b', f), 'utf8')).toBe(readFileSync(join(dir, 'a', f), 'utf8'));
    }
    // Nothing left to fly: a third run only rewrites the report.
    expect(await runSweep(file, { out: join(dir, 'b'), log: quiet })).toMatchObject({ complete: true, flown: 0 });
    // A second sweep cannot write to a folder a live one holds; a lock left by a killed one is taken over.
    writeFileSync(join(dir, 'b', 'sweep.lock'), String(process.ppid));
    await expect(runSweep(file, { out: join(dir, 'b'), log: quiet })).rejects.toThrow(/another sweep/);
    writeFileSync(join(dir, 'b', 'sweep.lock'), '999999999');
    expect(await runSweep(file, { out: join(dir, 'b'), log: quiet })).toMatchObject({ complete: true, flown: 0 });
    // A changed experiment refuses the old flights until told to start again.
    writeExperiment(dir, { ...JSON.parse(readFileSync(file, 'utf8')), seeds: { split: 'dev', limit: 1 } });
    await expect(runSweep(file, { out: join(dir, 'b'), log: quiet })).rejects.toThrow(/different experiment/);
  });
});
