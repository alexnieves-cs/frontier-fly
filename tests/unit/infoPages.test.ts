// @vitest-environment happy-dom
// The two explainer pages in a DOM test environment: "How it works" (a small frontier explorer
// that flies in the page) and the failure atlas (docs/atlas.json as tables and bars). Only the
// canvas pixels are stand-ins (tests/helpers/fakeDom.ts).
import { beforeEach, describe, expect, it } from 'vitest';
import atlas from '../../docs/atlas.json';
import { decodeCase, loadAtlasCase } from '../../src/eval/atlas/replay';
import { startAtlas } from '../../src/ui/atlas/page';
import { Explorer, STAGES } from '../../src/ui/how/explore';
import { startHow } from '../../src/ui/how/page';
import { installCanvas, openPage, type DrawLog, type PageHarness } from '../helpers/fakeDom';

let page: PageHarness;
let drawn: DrawLog;

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const node = page.root.querySelector<T>(sel);
  if (!node) throw new Error(`no element ${sel}`);
  return node;
};

beforeEach(() => {
  drawn = installCanvas();
});

describe('How it works page', () => {
  const how = (): { ready: boolean; coverage: number } => (window as unknown as { __how: { ready: boolean; coverage: number } }).__how;
  const readout = (): string => $('[data-readout]').textContent ?? '';

  it('flies the explorer in the page: four seconds of flight per second, until nothing is left to see', async () => {
    page = await openPage('http://localhost/how.html');
    startHow(page.root);
    expect(page.root.dataset['ready']).toBe('1');
    expect(readout()).toMatch(/^Seed 4242 · 16 × 16 m · 0 s flown · \d\.\d% covered$/); // only the spawn is seen
    expect($('[data-play]').textContent).toBe('Pause');
    await page.until(() => true); // the canvas reports as visible
    page.frames(1); // the first frame only starts the clock
    page.frames(10, 100);
    expect(readout()).toContain(' 4 s flown');
    const early = how().coverage;
    expect(early).toBeGreaterThan(0);
    expect(drawn.get('arc')).toBeGreaterThan(0);

    $('[data-play]').click();
    expect($('[data-play]').textContent).toBe('Play');
    page.frames(10, 100);
    expect(how().coverage).toBe(early);
    $('[data-play]').click();

    for (let i = 0; i < 3000 && !readout().includes('no frontiers left'); i++) page.frames(1, 100);
    expect(readout()).toContain('no frontiers left');
    expect(how().coverage).toBeGreaterThan(0.9);
    expect($('[data-play]').textContent).toBe('Replay');
    $('[data-play]').click(); // Replay flies the same building again
    expect(readout()).toMatch(/^Seed 4242 .* 0 s flown · \d\.\d% covered$/);
    expect($('[data-play]').textContent).toBe('Pause');
  });

  it('builds another floor plan for a new stage or seed, and can show the true walls', async () => {
    page = await openPage('http://localhost/how.html', { reducedMotion: true });
    startHow(page.root);
    expect($('[data-play]').textContent).toBe('Play'); // less motion: starts paused
    const stage = $<HTMLSelectElement>('[data-stage]');
    const sizes = new Set<string>();
    for (const id of Object.keys(STAGES)) {
      stage.value = id;
      stage.dispatchEvent(new Event('change', { bubbles: true }));
      sizes.add(/· (\d+ × \d+) m ·/.exec(readout())![1]!);
    }
    expect(sizes.size).toBe(Object.keys(STAGES).length);
    $('[data-seed]').click();
    expect(readout()).not.toContain('Seed 4242 ');
    expect(readout()).toMatch(/^Seed \d+ · /);
    const before = drawn.get('fillRect')!;
    const truth = $<HTMLInputElement>('[data-truth]');
    truth.checked = true;
    truth.dispatchEvent(new Event('change', { bubbles: true }));
    expect(drawn.get('fillRect')).toBeGreaterThan(before);
  });

  it('the explorer covers every stage size from any start without leaving the floor', () => {
    for (const id of Object.keys(STAGES).map(Number)) {
      const e = new Explorer(31, id);
      for (let i = 0; i < 20_000 && !e.done; i++) {
        e.step(0.1);
        expect(e.open[Math.floor(e.y / 0.5) * e.vw + Math.floor(e.x / 0.5)]).toBe(1);
      }
      expect(e.done).toBe(true);
      expect(e.coverage).toBeGreaterThan(0.9);
    }
  });
});

describe('failure atlas page', () => {
  const pct = (v: number): string => `${(v * 100).toFixed(2)}%`;

  beforeEach(async () => {
    page = await openPage('http://localhost/atlas.html');
    startAtlas(page.root);
  });

  it('shows the two headline rates from docs/atlas.json with their intervals', () => {
    expect(page.root.dataset['ready']).toBe('1');
    expect((window as unknown as { __atlas: { failures: number } }).__atlas.failures).toBe(atlas.failures.length);
    for (const event of ['falseClear', 'collision'] as const) {
      const card = $(`[data-testid="rate-${event}"]`);
      const rate = atlas.rates[event].importance;
      expect(card.querySelector('.atlas-big')!.textContent).toContain(pct(rate.p).replace(/0%$/, '%').slice(0, 4));
      expect(card.textContent).toContain(`${rate.failures} failing of ${rate.flights.toLocaleString()} flights`);
    }
  });

  it('breaks each failure down by any factor', () => {
    const bars = $('[data-testid="atlas-bars"]');
    const first = atlas.dims[0]!;
    const rows = (event: 'falseClear' | 'collision', dim: string): number => atlas.slices[event].filter((s) => s.dim === dim).length;
    expect(bars.querySelectorAll('.atlas-bar')).toHaveLength(rows('falseClear', first.id));
    const other = atlas.dims.find((d) => d.id === 'fault') ?? atlas.dims[1]!;
    $(`[data-dim="${other.id}"]`).click();
    expect($(`[data-dim="${other.id}"]`).getAttribute('aria-pressed')).toBe('true');
    expect($(`[data-dim="${first.id}"]`).getAttribute('aria-pressed')).toBe('false');
    expect(bars.querySelectorAll('.atlas-bar')).toHaveLength(rows('falseClear', other.id));
    $('[data-event="collision"]').click();
    expect($('[data-event="collision"]').getAttribute('aria-selected')).toBe('true');
    expect(bars.querySelectorAll('.atlas-bar')).toHaveLength(rows('collision', other.id));
    const slice = atlas.slices.collision.find((s) => s.dim === other.id)!;
    expect(bars.querySelector('.atlas-bar-value')!.textContent).toContain(`${slice.failures}/${slice.flights}`);
    for (const fill of bars.querySelectorAll<HTMLElement>('.fill')) expect(parseFloat(fill.style.width)).toBeLessThanOrEqual(100);
  });

  it('lists every failing flight with a replay link that rebuilds the same mission', () => {
    const table = $('[data-testid="atlas-failures"]');
    const rows = (): HTMLTableRowElement[] => [...table.querySelectorAll<HTMLTableRowElement>('tbody tr')];
    const more = $<HTMLButtonElement>('[data-testid="atlas-more"]');
    const count = (event: string): number => atlas.failures.filter((f) => f.event === event).length;
    for (const event of ['falseClear', 'collision']) {
      $(`[data-list="${event}"]`).click();
      const total = count(event);
      expect(rows()).toHaveLength(Math.min(40, total));
      expect(more.hidden).toBe(total <= 40);
      if (total > 40) {
        expect(more.textContent).toBe(`Show all ${total}`);
        more.click();
        expect(rows()).toHaveLength(total);
      }
      expect(table.querySelector('thead')!.textContent).toContain(event === 'falseClear' ? 'Best look' : 'Where');
    }
    // Every replay link on the page decodes to a case of the atlas space, and the first one builds.
    $('[data-list="falseClear"]').click();
    const links = [...table.querySelectorAll<HTMLAnchorElement>('a.atlas-replay')];
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      const url = new URL(link.getAttribute('href')!, 'http://localhost/');
      expect(url.pathname).toBe('/demo.html');
      expect(url.searchParams.get('operator')).toBe('approve');
      expect(decodeCase(url.searchParams.get('atlas')!)).not.toBeNull();
    }
    const first = decodeCase(new URL(links[0]!.getAttribute('href')!, 'http://localhost/').searchParams.get('atlas')!)!;
    expect(rows()[0]!.querySelector('td')!.textContent).toBe(String(atlas.failures.find((f) => f.event === 'falseClear')!.seed));
    expect(loadAtlasCase(first).world.buildings.length).toBeGreaterThan(0);
  });
});
