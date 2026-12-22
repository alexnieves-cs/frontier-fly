// @vitest-environment happy-dom
// The crash test's page: choose, fly, read, share, check. Its flying workers are stood in for here; the e2e test
// (tests/e2e/lab.spec.ts) runs the real ones.
import { readFileSync } from 'node:fs';
import { version } from '../../package.json';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlownFlight, LabReport, LabUnit } from '../../src/lab';
import { parseLabReport } from '../../src/lab';
import type { FlySetup, FromWorker, ToWorker } from '../../src/ui/lab/messages';
import { startLab } from '../../src/ui/lab/page';
import { FLIGHT_LIMIT_MS, FlightError, flyAll } from '../../src/ui/lab/pool';
import { installCanvas } from '../helpers/fakeDom';

const exampleText = readFileSync('public/lab/example.json', 'utf8');
const example = parseLabReport(exampleText);
const canned = (u: LabUnit): Required<FlownFlight> => {
  const crashed = u.level === undefined ? u.condition === 'dark' : u.level > 20;
  return {
    flight: {
      condition: u.condition, seed: u.seed, crashed, returned: !crashed, touched: crashed, seen: 0.9, seconds: 50, energyWh: 1, end: [1, 1, 1], homeM: 0.2,
      ...(crashed ? { crash: { at: [1, 1, 1], hit: 'wall' as const, speed: 1, cause: 'blind' as const, evidence: 'It could not see.' } } : {}),
    },
    trace: example.replays[0]!.trace,
    scene: { ...example.scenes[0]!, seed: u.seed },
  };
};

let mode: 'fly' | 'error' | 'hang' = 'fly';
const setups: FlySetup[] = [];
class StubWorker {
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  terminate = vi.fn();
  postMessage(m: ToWorker): void {
    const say = (data: FromWorker) => setTimeout(() => this.onmessage?.({ data } as MessageEvent<FromWorker>), 0);
    if (m.type === 'setup') {
      setups.push(m.setup);
      say({ type: 'ready', pilotName: 'Stub', seconds: 120 });
    } else if (mode === 'fly') say({ type: 'flown', unit: m.unit, flown: canned(m.unit) });
    else if (mode === 'error') say({ type: 'error', message: 'the pilot threw', unit: m.unit });
  }
}

const $ = <T extends HTMLElement>(s: string): T => document.querySelector<T>(s)!;
const pick = (s: string, value: string) => {
  $<HTMLSelectElement>(s).value = value;
  $(s).dispatchEvent(new Event('change', { bubbles: true }));
};
const run = async () => {
  $('#lab-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(window.__lab!.running).toBe(false), 20_000);
};
const open = async () => {
  document.body.innerHTML = '<div id="app"></div>';
  startLab($('#app'));
  await vi.waitFor(() => expect(window.__lab?.ready).toBe(true), 20_000);
};

beforeEach(() => {
  installCanvas();
  mode = 'fly';
  setups.length = 0;
  history.replaceState(null, '', '/lab.html');
  vi.stubGlobal('Worker', StubWorker);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).endsWith('example.json') ? new Response(exampleText) : new Response(readFileSync(`public/buildings/${String(url).split('/').pop()!}`)))));
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => vi.unstubAllGlobals());

describe('the crash-test page', () => {
  it('opens on an example report, and shows the report of the test you run', async () => {
    await open();
    await vi.waitFor(() => expect($('#lab-source').textContent).toContain('An example'));
    $<HTMLInputElement>('input[name="depth"][value="quick"]').checked = true;
    await run();
    const r = window.__lab!.report!;
    expect(r.flights).toHaveLength(30);
    expect(r.verdict).toMatchObject({ verdict: 'not-ready', crashed: 3 });
    expect($('#lab-report').textContent).toContain('Lights off');
    expect(location.hash).toMatch(/^#t=/);
    // The same address opens the same report.
    await open();
    await vi.waitFor(() => expect($('#lab-source').textContent).toContain('from a link'));
    expect(window.__lab!.report!.flights).toEqual(r.flights);
  });

  it('checks a report by flying it again', async () => {
    await open();
    await vi.waitFor(() => expect($('#lab-tools').hidden).toBe(false));
    $('#lab-again').click();
    await vi.waitFor(() => expect($('#lab-tool-status').textContent).toMatch(/came out differently/));
  });

  it('finds how much of a condition the pilot takes, and keeps it in the report and its link', async () => {
    // The example as this version would have made it: a report from another version is checked first (next test).
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...example, frontierFly: version }))));
    await open();
    await vi.waitFor(() => expect($('#lab-dial-run')).not.toBeNull());
    pick('#lab-dial', 'weak-motor');
    pick('#lab-dial-flights', '30');
    $('#lab-dial-run').click();
    await vi.waitFor(() => expect(window.__lab!.report!.breaking).toHaveLength(1), 20_000);
    await vi.waitFor(() => expect(window.__lab!.running).toBe(false));
    const [p] = window.__lab!.report!.breaking!;
    expect(p).toMatchObject({ id: 'weak-motor', status: 'limit' });
    expect(p!.holdsTo!).toBeLessThanOrEqual(20);
    expect(p!.breaksBy!).toBeGreaterThan(20);
    expect($('[data-limits]').textContent).toContain('Weak motor: holds to about');
    // The flights of the test itself, and so its verdict, stay as they were.
    expect(window.__lab!.report!.verdict).toEqual(example.verdict);
    await vi.waitFor(() => expect(location.hash).toMatch(/^#t=/));
    await open();
    expect(window.__lab!.report!.breaking).toEqual([p]);
  });

  it('finds limits of a report from another version only when this one flies it the same', async () => {
    const old = (flights: LabReport['flights']) => JSON.stringify({ ...example, frontierFly: '1.0.0', flights });
    const find = async () => {
      await open();
      await vi.waitFor(() => expect($('#lab-dial-run')).not.toBeNull());
      pick('#lab-dial', 'weak-motor');
      pick('#lab-dial-flights', '30');
      $('#lab-dial-run').click();
      await vi.waitFor(() => expect(window.__lab!.running).toBe(false), 20_000);
    };
    let text = old(example.flights.map((f) => canned(f).flight));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(text)));
    await find();
    expect(window.__lab!.report!.breaking).toHaveLength(1);
    history.replaceState(null, '', '/lab.html');
    text = old(example.flights);
    await find();
    expect($('#lab-dial-status').textContent).toContain('flies it differently');
    expect($('[data-limits]').textContent).not.toContain('holds to about');
  });

  it('flies a pilot written on the page in the sample building', async () => {
    await open();
    pick('#lab-pilot', 'write');
    expect($('#lab-editor').hidden).toBe(false);
    pick('#lab-building', 'office');
    $<HTMLInputElement>('input[name="depth"][value="quick"]').checked = true;
    await run();
    // The page before this one opened a report from a link, which flies one replay by itself and may still be starting.
    const mine = setups.find((x) => x.pilot.kind === 'file');
    expect(mine).toMatchObject({ pilot: { name: 'my-pilot.ts' } });
    expect(mine!.plan).toBeDefined();
    expect(window.__lab!.report!.building.kind).toBe('brought');
    expect(window.__lab!.report!.subject.kind).toBe('file');
  });

  it('asks for the file when none was given, and passes on what the pilot threw', async () => {
    await open();
    pick('#lab-pilot', 'file');
    await run();
    expect($('#lab-form-error').textContent).not.toBe('');
    pick('#lab-pilot', 'heuristic');
    mode = 'error';
    await run();
    expect($('#lab-form-error').textContent).toMatch(/the pilot threw \(.*seed 3600\d\d\)/);
  });
});

describe('the flying pool', () => {
  const setup = { pilot: { kind: 'built-in', id: 'heuristic' } } as FlySetup;
  const units = Array.from({ length: 5 }, (_, i) => ({ condition: 'calm', seed: 360001 + i }));
  const spawn = () => new StubWorker() as unknown as Worker;

  it('stops a pilot that never answers', async () => {
    mode = 'hang';
    vi.useFakeTimers();
    try {
      const { done } = flyAll(setup, units, undefined, 2, spawn);
      const failed = expect(done).rejects.toThrow(FlightError);
      await vi.advanceTimersByTimeAsync(FLIGHT_LIMIT_MS + 1000);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for more flights when all have landed, and ends when there are none', async () => {
    const seen: number[] = [];
    let rounds = 2;
    const { done } = flyAll(setup, units.slice(0, 1), (_, __, u) => void seen.push(u.seed), 3, spawn, () => (rounds-- > 0 ? units.map((u) => ({ ...u, seed: u.seed + 10 * (rounds + 1) })) : []));
    expect((await done).flown).toHaveLength(11);
    expect(new Set(seen).size).toBe(11);
  });

  it('keeps what landed when it is stopped', async () => {
    const handle = flyAll(setup, units, (_, landed) => { if (landed === 2) handle.stop(); }, 1, spawn);
    expect((await handle.done).flown).toHaveLength(2);
  });
});
