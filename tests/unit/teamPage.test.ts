// @vitest-environment happy-dom
// The drone team page in a DOM test environment: it simulates a team live in the page with the
// benchmark's own code, draws the truth and the base's view, and reports against the published
// bench. Only the canvas pixels are stand-ins (tests/helpers/fakeDom.ts).
import { beforeEach, describe, expect, it } from 'vitest';
import { cells as BENCH_CELLS } from '../../docs/team-bench.json';
import { armId, startTeam, type TeamPageState } from '../../src/ui/team/page';
import { installCanvas, openPage, type DrawLog, type PageHarness } from '../helpers/fakeDom';

// A building far above every benchmark and tuning block: nothing was scored or tuned on it.
const SEED = 910_001;

let page: PageHarness;
let drawn: DrawLog;

const team = (): TeamPageState => window.__team!;
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const node = page.root.querySelector<T>(sel);
  if (!node) throw new Error(`no element ${sel}`);
  return node;
};
const pressed = (sel: string): string[] => [...page.root.querySelectorAll<HTMLElement>(sel)].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent ?? '');

async function open(query: string, opts: { reducedMotion?: boolean } = {}): Promise<void> {
  page = await openPage(`http://localhost/team.html${query}`, opts);
  startTeam(page.root);
  await page.until(() => team().status !== 'loading', 'team');
}

/** Wait for the team the controls now describe. */
async function settled(want: Partial<NonNullable<TeamPageState['setup']>>): Promise<void> {
  await page.until(() => {
    const s = team().setup;
    return team().status !== 'loading' && s !== null && Object.entries(want).every(([k, v]) => s[k as keyof typeof s] === v);
  }, 'new team');
}

beforeEach(() => {
  drawn = installCanvas();
});

describe('team page', () => {
  it('starts the default team on the first bench building and cites the benchmark for it', async () => {
    await open('');
    expect(team().status).toBe('running');
    expect(team().setup).toEqual({ condition: 'large', seed: 71001, drones: 3, radio: 'normal', relay: false });
    expect(page.root.dataset['ready']).toBe('1');
    expect($('#team-building').textContent).toBe('Bench #1 of 30');
    expect(pressed('[data-drones]')).toEqual(['3']);
    expect(pressed('[data-radio]')).toEqual(['Normal (0 dBm)']);
    expect(pressed('[data-speed]')).toEqual(['16×']);
    expect(location.search).toBe('?condition=large&seed=71001&drones=3&radio=normal&relay=0&speed=16');
    const cell = BENCH_CELLS.find((c) => c.condition === 'large' && c.arm === 'team3')!;
    expect($('#team-ref').textContent).toContain(`${cell.label} searched ${(cell.coverage * 100).toFixed(1)}% on average`);
    expect($('#team-legend').children).toHaveLength(3);
    expect($('#team-time').textContent).toBe('0.0 s');
  });

  it('flies a three-drone team to the end at full speed: coverage rises and the base hears about it', async () => {
    await open(`?condition=hard&seed=${SEED}&drones=3&speed=1`);
    expect($('#team-building').textContent).toBe(`Seed ${SEED}`);
    page.frames(20, 100); // 2 s at 1x
    expect($('#team-time').textContent).toBe('2.0 s');
    const early = team().coverage;
    expect(early).toBeGreaterThan(0);
    expect(drawn.get('fillRect') ?? 0).toBeGreaterThan(0);

    $('#team-pause').click();
    expect(team().status).toBe('paused');
    expect($('#team-pause').textContent).toBe('Resume');
    const step = team().step;
    page.frames(10, 100);
    expect(team().step).toBe(step);
    $('#team-pause').click();
    expect(team().status).toBe('running');

    $('[data-speed="max"]').click();
    expect(location.search).toContain('speed=max');
    for (let i = 0; i < 50 && team().status !== 'finished'; i++) page.frames(1, 100);
    expect(team().status).toBe('finished');
    expect(team().coverage).toBeGreaterThan(Math.max(early, 0.3));
    expect(team().baseKnown).toBeGreaterThan(0);
    expect(team().baseKnown).toBeLessThanOrEqual(team().coverage + 1e-9); // the base cannot know more than was flown
    expect($('#team-cov').textContent).toBe(`${(team().coverage * 100).toFixed(1)}%`);
    expect($('#team-known').textContent).toBe(`${(team().baseKnown * 100).toFixed(1)}%`);
    expect($('#team-deliv').textContent).toMatch(/^\d+%$/);
    expect($('#team-legend').textContent).toMatch(/Drone 1 .*flew \d+\.\d%/);
    const frames = team().frames;
    page.frames(5, 100);
    expect(team().frames).toBe(frames); // a finished run draws nothing more

    $('#team-restart').click();
    await page.until(() => team().status === 'running' && team().step === 0, 'restart');
    expect($('#team-time').textContent).toBe('0.0 s');
  }, 120_000);

  it('rebuilds the team when the setup changes and keeps the address in step', async () => {
    await open(`?condition=large&seed=${SEED}&drones=2&radio=weak&relay=1&speed=4`);
    expect(team().setup).toEqual({ condition: 'large', seed: SEED, drones: 2, radio: 'weak', relay: true });
    expect($('#team-relay').getAttribute('aria-pressed')).toBe('true');
    expect($('#team-legend').textContent).toBe('Drone 1 waiting to launch · flew 0.0%Drone 2 waiting to launch · flew 0.0%');
    for (let i = 0; i < 600 && !$('#team-legend').textContent!.includes('relay'); i++) page.frames(1, 100);
    expect($('#team-legend').textContent).toMatch(/Drone 1 explorer .*Drone 2 relay, /); // the last drone to launch relays
    expect($('#team-ref').textContent).toBe('The benchmark did not run this combination.');

    $('[data-drones="3"]').click();
    await settled({ drones: 3 });
    expect($('#team-ref').textContent).toContain('Benchmark, 30 held-out buildings'); // three drones, weak radio, relay: a bench arm
    expect(location.search).toContain('drones=3');

    $('[data-radio="perfect"]').click();
    await settled({ radio: 'perfect' });
    expect(team().setup!.relay).toBe(false); // a perfect radio needs no relay
    expect($<HTMLButtonElement>('#team-relay').disabled).toBe(true);
    page.frames(10, 100);
    expect(team().baseKnown).toBeGreaterThan(0);
    expect($('#team-deliv').textContent).toMatch(/^(100%|–)$/); // no packet is lost on a perfect radio

    $('[data-drones="1"]').click();
    await settled({ drones: 1 });
    expect($('#team-legend').children).toHaveLength(1);

    $('#team-next').click();
    await settled({ seed: SEED + 1 });
    $('#team-prev').click();
    await settled({ seed: SEED });
    $('#team-random').click();
    await page.until(() => team().status !== 'loading' && team().setup!.seed >= 900_000 && team().setup!.seed !== SEED, 'random building');
    expect($('#team-building').textContent).toBe(`Seed ${team().setup!.seed}`);

    const select = $<HTMLSelectElement>('#team-condition');
    select.value = 'hard';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await settled({ condition: 'hard', seed: 70001 });
    expect($('#team-building').textContent).toBe('Bench #1 of 30');
  }, 120_000);

  it('plays at 1x for a reader who asked for less motion, and repairs a bad address', async () => {
    await open('?condition=nope&seed=-4&drones=9&radio=loud', { reducedMotion: true });
    expect(team().setup).toEqual({ condition: 'large', seed: 71001, drones: 4, radio: 'normal', relay: false });
    expect(pressed('[data-speed]')).toEqual(['1×']);
  });

  it('maps each setup to the benchmark arm that ran it, or to none', () => {
    const base = { condition: 'hard', seed: 70001 };
    expect(armId({ ...base, drones: 1, radio: 'weak', relay: false })).toBe('solo');
    expect(armId({ ...base, drones: 2, radio: 'normal', relay: false })).toBe('team2');
    expect(armId({ ...base, drones: 3, radio: 'normal', relay: true })).toBe('team3-relay');
    expect(armId({ ...base, drones: 3, radio: 'weak', relay: false })).toBe('team3-weak');
    expect(armId({ ...base, drones: 3, radio: 'weak', relay: true })).toBe('team3-weak-relay');
    expect(armId({ ...base, drones: 3, radio: 'perfect', relay: false })).toBe('team3-perfect');
    expect(armId({ ...base, drones: 4, radio: 'perfect', relay: false })).toBe('');
    expect(armId({ ...base, drones: 2, radio: 'weak', relay: false })).toBe('');
    expect(armId({ ...base, drones: 2, radio: 'normal', relay: true })).toBe('');
  });
});
