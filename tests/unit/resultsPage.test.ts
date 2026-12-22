// @vitest-environment happy-dom
// The blind test results page: what it says with no round, with only our own pilots, and with an outside one.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { byResult, OUR_TEAM, rowOf, type BlindRound } from '../../src/blind/round';
import { parseLabReport } from '../../src/lab';
import { VERDICT_TITLES } from '../../src/lab/verdict';
import { HOSTED_REPORT, startLab } from '../../src/ui/lab/page';
import { startResults, VERDICTS } from '../../src/ui/results/page';
import { installCanvas } from '../helpers/fakeDom';

const KEY = 'c4'.repeat(32);
const example = parseLabReport(readFileSync('public/lab/example.json', 'utf8'));
const report = { ...example, seeds: { ...example.seeds, key: KEY } };
const entry = (id: string, team: string, name = report.subject.name) => rowOf({ id, name, team, about: 'About <it>.', pilot: 'pilot.py', sha256: '0'.repeat(64) }, report, []);
const round = (entries: BlindRound['entries'], n = 1): BlindRound => ({
  format: 'frontier-fly/blind-round', schemaVersion: 1, round: n, test: 'crash-test@1', frontierFly: '1.5.0', drawn: '2026-12-22T01:02:03.000Z', commit: 'ab'.repeat(20), run: 'https://github.com/alexnieves-cs/frontier-fly/actions/runs/1/attempts/1',
  key: KEY, drone: report.drone.id, seconds: report.seconds, seeds: { base: report.seeds.base, count: report.seeds.count }, entries: entries.sort(byResult),
});
let files: Record<string, unknown>;
const $ = (s: string): HTMLElement => document.querySelector<HTMLElement>(s)!;
const list = (...rounds: number[]) => ({ format: 'frontier-fly/blind-rounds', rounds: rounds.map((r) => ({ round: r, drawn: '2026-12-22T01:02:03.000Z', entries: 1 })) });
const open = async (search = '') => {
  history.replaceState(null, '', `/results.html${search}`);
  document.body.innerHTML = '<div id="app" data-ready="0"></div>';
  await startResults($('#app'));
  expect($('#app').dataset.ready).toBe('1');
};

beforeEach(() => {
  installCanvas();
  files = {};
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const f = files[String(url).split('/blind/')[1] ?? ''];
    return f === undefined ? new Response('', { status: 404 }) : new Response(JSON.stringify(f));
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('the results page', () => {
  it('says so when no round has been flown, and when the results cannot be read', async () => {
    files['rounds.json'] = list();
    await open();
    expect($('#res-round').textContent).toContain('No round has been flown yet');
    files = {};
    await open();
    expect($('[role="alert"]').textContent).toContain('could not be loaded (404)');
    files = { 'rounds.json': list(1), 'round-1/round.json': { ...round([]), schemaVersion: 2 } };
    await open();
    expect($('[role="alert"]').textContent).toContain('does not read');
  });

  it('never implies outside pilots that do not exist', async () => {
    files = { 'rounds.json': list(1), 'round-1/round.json': round([entry('a', OUR_TEAM), entry('b', OUR_TEAM)]) };
    await open();
    expect($('#res-who').textContent).toContain('Nobody outside this project has entered yet');
    expect([...document.querySelectorAll('.res-team')].map((e) => e.textContent)).toEqual(['ours', 'ours']);
    files['round-1/round.json'] = round([entry('a', OUR_TEAM), entry('b', '<b>Lab</b>', 'P <img src=x>')]);
    await open();
    expect($('#res-who').textContent).toContain('1 of the 2 pilots below was entered from outside');
    expect(document.querySelector('.res-table img, .res-team b')).toBeNull();
    expect($('.res-table').textContent).toContain('by <b>Lab</b>');
  });

  it('calls a verdict what the report calls it', () => {
    for (const [id, title] of Object.entries(VERDICT_TITLES)) expect(title.startsWith(VERDICTS[id as keyof typeof VERDICTS])).toBe(true);
  });

  it('shows a row’s numbers, links its report, and opens an older round', async () => {
    files = { 'rounds.json': list(2, 1), 'round-2/round.json': round([entry('b', OUR_TEAM)], 2), 'round-1/round.json': round([entry('a', OUR_TEAM)]) };
    await open();
    expect($('.res-table').textContent).toContain(`${report.verdict.crashed} of ${report.verdict.flights}`);
    expect(document.querySelectorAll('.res-conds li')).toHaveLength(10);
    expect($('.res-proof').textContent).toContain(KEY);
    const href = $('.res-open').getAttribute('href')!;
    expect(href).toBe('./lab.html?report=blind/round-2/b');
    expect(href.split('report=')[1]).toMatch(HOSTED_REPORT);
    await open('?round=1');
    expect($('.res-rounds [aria-current]').textContent).toBe('Round 1');
    expect($('.res-open').getAttribute('href')).toContain('round-1/a');
  });
});

describe('the crash-test page', () => {
  it('opens a published report by name, and nothing else by address', async () => {
    files['round-1/a.json'] = report;
    const visit = async (name: string) => {
      history.replaceState(null, '', `/lab.html?report=${encodeURIComponent(name)}`);
      document.body.innerHTML = '<div id="app"></div>';
      startLab($('#app'));
      await vi.waitFor(() => expect($('#app').dataset.ready).toBe('1'));
    };
    await visit('blind/round-1/a');
    expect($('#lab-source').textContent).toContain('published blind test report');
    expect($('#lab-report').textContent).toContain(KEY);
    vi.mocked(fetch).mockClear();
    for (const bad of ['https://evil.example/x', '//evil.example/x', 'blind/round-1/../../x', 'lab/example', 'blind/round-0/a']) {
      await visit(bad);
      expect($('#lab-open-error').textContent).toContain('not the name of a report');
    }
    expect(vi.mocked(fetch).mock.calls.some(([u]) => /evil|round-0|\.\./.test(String(u)))).toBe(false);
  });
});
