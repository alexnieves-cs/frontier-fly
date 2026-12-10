// @vitest-environment happy-dom
// The mission console (demo.html) in a DOM test environment: it loads a scenario, flies it with
// the same runner the benchmarks use, stops for the operator, and writes the report. Only the
// pixels are stand-ins (tests/helpers/fakeDom.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeCase } from '../../src/eval/atlas/replay';
import { nominalProposal, sampleCase } from '../../src/eval/atlas/space';
import { SCENARIOS } from '../../src/mission/autonomy/scenarios';
import { startDemo } from '../../src/ui/demo/page';
import { FakeRenderer, installCanvas, openPage, type DrawLog, type PageHarness } from '../helpers/fakeDom';

vi.mock('three', async (orig) => (await import('../helpers/fakeDom')).fakeThree(await orig<typeof import('three')>()));
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    loadAsync(): Promise<never> {
      return Promise.reject(new Error('no rig file in unit tests'));
    }
  },
}));

let page: PageHarness;
let drawn: DrawLog;

const q = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const node = page.root.querySelector<T>(`[data-testid="${id}"]`);
  if (!node) throw new Error(`no element with data-testid=${id}`);
  return node;
};
const data = (): DOMStringMap => page.root.dataset;

async function open(query: string): Promise<void> {
  page = await openPage(`http://localhost/demo.html${query}`);
  startDemo(page.root);
  await page.until(() => data()['ready'] === '1' || data()['error'] !== undefined, 'mission console');
}

/** Run animation frames until the page asks the operator or the mission is done. */
function fly(maxFrames = 4000): void {
  for (let i = 0; i < maxFrames && q('operator-prompt').hidden && data()['done'] !== '1'; i++) page.frames(1, 100);
}

beforeEach(() => {
  drawn = installCanvas();
});

describe('mission console', () => {
  it('briefs the scenario and waits for Run', async () => {
    await open('');
    const first = SCENARIOS[0]!;
    expect(data()['scenario']).toBe(first.id);
    expect(q('brief-title').textContent).toBe(first.title);
    expect(q('brief-blurb').textContent).toBe(first.blurb);
    expect(q('brief-facts').textContent).toMatch(/Mission.+Seed\d+Time of day\d\d:\d\d/);
    expect(q(`scenario-${first.id}`).getAttribute('aria-pressed')).toBe('true');
    expect(q<HTMLButtonElement>('run').disabled).toBe(false);
    expect(q<HTMLButtonElement>('pause').disabled).toBe(true);
    expect(q('run').textContent).toBe('Run');
    expect(q('hud-phase').textContent).toBe('Preflight');
    expect(q('hud-battery').textContent).toBe('100%');
    expect(q('demo-report').hidden).toBe(true);
    expect(page.fetched).toContain('/checkpoints/policy.bin');
    page.frames(3);
    expect(q('hud-time').textContent).toBe('0:00'); // nothing flies until Run
    expect(drawn.get('fillRect') ?? drawn.get('fill') ?? 0).toBeGreaterThan(0);
  });

  it('flies the first scenario to its report at 16x, pausing and resuming on the way', async () => {
    await open('?speed=16');
    expect(q('speed-16').getAttribute('aria-pressed')).toBe('true');
    q('run').click();
    expect(data()['running']).toBe('1');
    page.frames(20, 100);
    const clock = q('hud-time').textContent;
    expect(clock).not.toBe('0:00');
    expect(q('event-log').children.length).toBeGreaterThan(0);
    q('pause').click();
    expect(q('run').textContent).toBe('Resume');
    page.frames(10, 100);
    expect(q('hud-time').textContent).toBe(clock);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true }));
    expect(data()['running']).toBe('1');
    q('run').dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true })); // on a button: the button's own key
    expect(data()['running']).toBe('1');

    q('speed-max').click();
    expect(location.search).toContain('speed=max');
    fly();
    expect(data()['done']).toBe('1');
    const demo = window.__demo!;
    expect(demo.scenario).toBe(SCENARIOS[0]!.id);
    expect(data()['outcome']).toBe(demo.outcome);
    expect(demo.outcome).toBe(SCENARIOS[0]!.expect.outcome);
    expect(demo.run.landedHome).toBe(true);
    expect(demo.report.collisions).toBe(0);
    expect(q('demo-report').hidden).toBe(false);
    expect(q('kpi-collisions').textContent).toBe('0Collisions');
    expect(q('kpi-false-clears').textContent).toBe(`${demo.report.falseClears}False clears`);
    expect(q('report-rows').children).toHaveLength(demo.rows.length);
    expect(q('report-notes').textContent).toContain('Landed on the home pad.');
    expect(q<HTMLButtonElement>('run').disabled).toBe(true);
    expect([...q('phase-stepper').querySelectorAll('li')].every((li) => li.dataset['state'] === 'done')).toBe(true);
    expect(q('hud-finds').textContent).toBe(String(demo.run.confirmed.length));

    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text: string) => (copied.push(text), Promise.resolve()) } });
    q('copy-report').click();
    await page.until(() => q('copy-report').textContent === 'Copied', 'copy');
    expect(copied[0]).toContain(demo.report.missionName);
  });

  it('holds the clock while the operator decides, then enters or stays out as told', async () => {
    await open('?scenario=compound-clear&speed=max&indoor=frontier');
    expect(page.fetched).not.toContain('/checkpoints/policy.bin');
    expect(q('brief-facts').textContent).toContain('Entry policyask');
    q('run').click();
    fly();
    const prompt = q('operator-prompt');
    expect(prompt.hidden).toBe(false);
    expect(q('prompt-title').textContent).toMatch(/^Enter .+\?$/);
    expect(q('prompt-body').textContent).toMatch(/m clear, \d\.\d\d m margin over the airframe\. Safety \d+%/);
    const held = q('hud-time').textContent;
    page.frames(10, 100);
    expect(q('hud-time').textContent).toBe(held);

    q('operator-deny').click();
    expect(prompt.hidden).toBe(true);
    let answered = 1;
    fly();
    while (data()['done'] !== '1' && answered < 12) {
      q('operator-approve').click();
      answered++;
      fly();
    }
    expect(data()['done']).toBe('1');
    const run = window.__demo!.run;
    expect(run.entries.length).toBeGreaterThanOrEqual(2);
    expect(run.entries.some((e) => e.decision === 'denied')).toBe(true);
    expect(run.entries.some((e) => e.decision === 'approved')).toBe(true);
    // A building it was kept out of is never called clear.
    const denied = run.entries.filter((e) => e.decision === 'denied').map((e) => e.buildingId);
    const entered = run.entries.filter((e) => e.decision === 'approved').map((e) => e.buildingId);
    const cleared = run.declaredClear.map((c) => c.scope);
    expect(cleared.filter((scope) => denied.includes(scope) && !entered.includes(scope))).toEqual([]);
    expect(cleared.length).toBeLessThan(2);
    expect(q('report-notes').textContent).toMatch(/via opening \d+: denied/);
    expect(window.__demo!.report.collisions).toBe(0);
  }, 120_000);

  it('answers for the operator with ?operator=approve and starts on ?autorun=1', async () => {
    await open('?scenario=compound-clear&speed=max&indoor=frontier&operator=approve&autorun=1');
    await page.until(() => data()['running'] === '1' || data()['done'] === '1', 'autorun');
    fly();
    expect(data()['done']).toBe('1');
    expect(q('operator-prompt').hidden).toBe(true);
    expect(q('event-log').textContent).toContain('Operator auto-approved entry.');
    const expected = SCENARIOS.find((s) => s.id === 'compound-clear')!.expect;
    expect(window.__demo!.outcome).toBe(expected.outcome);
    expect(window.__demo!.run.declaredClear.map((c) => c.scope).sort()).toEqual(['bldg-0', 'bldg-1']); // both buildings searched and called clear
  }, 120_000);

  it('switches scenario from the cards and resets a flight in progress', async () => {
    await open('?speed=16&indoor=frontier');
    q('run').click();
    page.frames(10, 100);
    expect(q('hud-time').textContent).not.toBe('0:00');
    q('reset').click();
    await page.until(() => data()['ready'] === '1', 'reset');
    page.frames(1);
    expect(q('hud-time').textContent).toBe('0:00');
    expect(q('event-log').children.length).toBeLessThanOrEqual(1); // the log starts over
    expect(data()['running']).toBe('0');

    q('scenario-backpack-night').click();
    await page.until(() => data()['ready'] === '1' && q('brief-title').textContent !== SCENARIOS[0]!.title, 'night scenario');
    expect(data()['scenario']).toBe('backpack-night');
    expect(location.search).toContain('scenario=backpack-night');
    expect(q('scenario-backpack-night').getAttribute('aria-pressed')).toBe('true');
    expect(q('brief-facts').textContent).toContain('night');
    expect(q('brief-facts').textContent).toContain('Flashlight on');
  });

  it('opens and closes the 3D chase view, which follows the drone', async () => {
    await open('?speed=16&indoor=frontier');
    const made = FakeRenderer.made.length;
    q('toggle-3d').click();
    await page.until(() => q('toggle-3d').getAttribute('aria-pressed') === 'true', '3D view');
    expect(q('pip').hidden).toBe(false);
    expect(FakeRenderer.made).toHaveLength(made + 1);
    const renderer = FakeRenderer.made.at(-1)!;
    const before = renderer.frames;
    q('run').click();
    page.frames(10, 100);
    expect(renderer.frames).toBeGreaterThanOrEqual(before + 10);
    const eye = renderer.lastCamera!.position.clone();
    page.frames(40, 100);
    expect(renderer.lastCamera!.position.distanceTo(eye)).toBeGreaterThan(0.5); // the chase camera moved with the drone
    window.dispatchEvent(new Event('resize'));
    q('scenario-compound-clear').click(); // a new site rebuilds the view's world
    await page.until(() => data()['ready'] === '1' && data()['scenario'] === 'compound-clear', 'second site');
    q('toggle-3d').click();
    expect(q('pip').hidden).toBe(true);
    expect(renderer.disposed).toBe(true);
    expect(q('toggle-3d').getAttribute('aria-pressed')).toBe('false');
  });

  it('replays a failure-atlas case from its seeds', async () => {
    const c = sampleCase(nominalProposal(), 9000, 3);
    await open(`?atlas=${encodeCase(c)}&speed=max&operator=approve&indoor=frontier`);
    expect(data()['error']).toBeUndefined();
    for (const s of SCENARIOS) expect(q(`scenario-${s.id}`).getAttribute('aria-pressed')).toBe('false');
    expect(q('brief-title').textContent).not.toBe(SCENARIOS[0]!.title);
    q('run').click();
    fly();
    expect(data()['done']).toBe('1');
    expect(window.__demo!.report.collisions).toBe(0);
    // Picking a scenario card leaves the atlas case.
    q(`scenario-${SCENARIOS[0]!.id}`).click();
    await page.until(() => q('brief-title').textContent === SCENARIOS[0]!.title, 'back to a scenario');
    expect(location.search).not.toContain('atlas=');
  }, 120_000);

  it('falls back to the default scenario and speed when the address is wrong', async () => {
    await open('?scenario=nope&speed=7');
    expect(data()['scenario']).toBe(SCENARIOS[0]!.id);
    expect(data()['speed']).toBe('1');
    expect(q('speed-1').getAttribute('aria-pressed')).toBe('true');
  });
});
