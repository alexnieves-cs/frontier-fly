// `frontier-fly import` and `frontier-fly fly`: a floor plan read, checked, saved and flown from a terminal.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../../scripts/cli/frontier-fly';
import { planRecordIssues } from '../../src/plans/validate';

describe('frontier-fly import and fly', () => {
  let stdout: string[];
  let stderr: string[];
  beforeEach(() => {
    stdout = [];
    stderr = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => (stdout.push(String(s)), true));
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => (stderr.push(String(s)), true));
  });
  afterEach(() => vi.restoreAllMocks());

  it('imports a ROS map from its .yaml (the image read from beside it), saves it, and the saved plan flies', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-building-'));
    const plan = join(dir, 'office.json');
    const geo = join(dir, 'office.geojson');
    expect(await main(['import', 'public/buildings/office-map.yaml', '--out', plan, '--geojson', geo])).toBe(0);
    expect(stdout.join('')).toMatch(/7 rooms/);
    expect(stdout.join('')).toMatch(/reachable: yes/);
    expect(planRecordIssues(JSON.parse(readFileSync(plan, 'utf8')))).toEqual([]);
    expect(JSON.parse(readFileSync(geo, 'utf8')).type).toBe('FeatureCollection');

    stdout.length = 0;
    const result = join(dir, 'flights.json');
    expect(await main(['fly', plan, '--flights', '1', '--pilot', 'planner', '--out', result])).toBe(0);
    expect(stdout.join('')).toMatch(/Sensor-only planner in mine-office-map: flew \d+\.\d% of the reachable air/);
    const r = JSON.parse(readFileSync(result, 'utf8'));
    expect(r.episodes).toHaveLength(1);
    expect(r.episodes[0].coverage).toBeGreaterThan(0.3);
    expect(r.summary.rooms).toBe(7);
  });

  it('prints a JSON summary', async () => {
    expect(await main(['import', 'public/buildings/office.dxf', '--json'])).toBe(0);
    const j = JSON.parse(stdout.join(''));
    expect(j.ok).toBe(true);
    expect(j.format).toBe('dxf');
    expect(j.summary.rooms).toBe(7);
  });

  it('a missing file, a bad plan and a bad option exit 2 with a next step', async () => {
    expect(await main(['import'])).toBe(2);
    expect(stderr.join('')).toMatch(/name the floor plan file/);
    expect(await main(['import', 'public/buildings/nope.dxf'])).toBe(2);
    expect(stderr.join('')).toMatch(/no such file/);
    expect(await main(['import', 'package.json'])).toBe(2);
    expect(await main(['fly', 'public/buildings/office.geojson', '--lighting', 'moonlight'])).toBe(2);
    expect(stderr.join('')).toMatch(/unknown lighting/);
    expect(await main(['import', 'public/buildings/office.geojson', '--door-width', '9'])).toBe(2);
  });
});
