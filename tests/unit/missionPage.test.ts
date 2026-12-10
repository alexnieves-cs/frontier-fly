// @vitest-environment happy-dom
// The mission editor end to end in a DOM test environment: draw a plan on the map with pointer
// events, save and reload its link, export and re-import it, and fly it with the same autonomy
// runner the benchmarks use. Only the canvas pixels are stand-ins (tests/helpers/fakeDom.ts).
import { beforeEach, describe, expect, it } from 'vitest';
import { suggestedTargets } from '../../src/mission/sample';
import { decodeMissionHash } from '../../src/mission/serialize';
import { mountMissionEditor } from '../../src/ui/mission/page';
import { installCanvas, openPage, wheelEvent, type DrawLog, type PageHarness } from '../helpers/fakeDom';

let page: PageHarness;
let drawn: DrawLog;

const q = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const node = page.root.querySelector<T>(`[data-testid=${id}]`);
  if (!node) throw new Error(`no element with data-testid=${id}`);
  return node;
};

async function open(query: string, keepStorage = false): Promise<void> {
  page = await openPage(`http://localhost/mission.html${query}`, { keepStorage });
  mountMissionEditor(page.root);
  await page.until(() => page.root.dataset['ready'] === '1', 'mission map');
}

/** Where a point of the site (metres east, north) sits on the map canvas. */
function screen(x: number, y: number): { clientX: number; clientY: number } {
  const d = q('mission-map').dataset;
  return {
    clientX: (x - Number(d['cx'])) / Number(d['mpp']) + Number(d['width']) / 2,
    clientY: (Number(d['cy']) - y) / Number(d['mpp']) + Number(d['height']) / 2,
  };
}

function pointer(type: string, at: { clientX: number; clientY: number }, init: PointerEventInit = {}): void {
  q('mission-map').dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, ...at, ...init }));
}

function click(x: number, y: number): void {
  const at = screen(x, y);
  pointer('pointerdown', at);
  pointer('pointerup', at);
}

function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function choose(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function key(k: string, init: KeyboardEventInit = {}): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
}

function drawSquare(): void {
  q('tool-geofence').click();
  click(10, 10);
  click(70, 10);
  click(70, 50);
  click(10, 50);
}

beforeEach(() => {
  drawn = installCanvas();
});

describe('mission editor: planning', () => {
  it('opens the sample for the seed with the generated site listed and no errors', async () => {
    await open('?seed=11');
    expect(page.root.dataset['site']).toBe('outdoor-world');
    expect(q('site-list').textContent).toContain('Tree canopy');
    expect(q('site-list').textContent).toContain('Shed');
    expect(q('mission-issues').textContent).toContain('No errors');
    expect(q('mission-summary').textContent).toMatch(/Geofence \d+ corners\. 2 no-fly zones\./);
    expect(q<HTMLInputElement>('mission-seed').value).toBe('11');
    expect(q<HTMLButtonElement>('mission-save').disabled).toBe(false);
    expect(document.title).toContain('Plan a mission');
    expect(drawn.get('fillRect')).toBeGreaterThan(0);
    expect(q('tool-edit').getAttribute('aria-pressed')).toBe('true');
  });

  it('draws a geofence click by click, places the start, saves a link and reads it back', async () => {
    await open('?blank=1&seed=11');
    expect(q('mission-summary').textContent).toContain('Geofence is not closed.');
    expect(q<HTMLButtonElement>('mission-save').disabled).toBe(true);
    drawSquare();
    expect(page.root.dataset['draft']).toBe('4');
    click(10, 10); // back on the first corner closes the ring
    expect(page.root.dataset['corners']).toBe('4');
    expect(page.root.dataset['draft']).toBe('0');
    expect(q('tool-edit').getAttribute('aria-pressed')).toBe('true');

    q('tool-start').click();
    click(20, 40);
    type(q<HTMLInputElement>('mission-name'), 'Lot sweep');
    expect(q('mission-summary').textContent).toContain('Start E 20.0 m, N 40.0 m');
    expect(q<HTMLButtonElement>('mission-save').disabled).toBe(false);

    q('mission-save').click();
    const link = q<HTMLInputElement>('mission-link').value;
    expect(link).toMatch(/seed=11#m=/);
    expect(link).not.toContain('blank=1');
    expect(q('save-status').textContent).toMatch(/Link (updated|copied)/);
    const decoded = decodeMissionHash(new URL(link).hash);
    expect(decoded.ok).toBe(true);
    expect(decoded.mission!.geofence.points).toHaveLength(4);

    await open(new URL(link).search + new URL(link).hash);
    expect(q<HTMLInputElement>('mission-name').value).toBe('Lot sweep');
    expect(page.root.dataset['corners']).toBe('4');
    expect(q('mission-summary').textContent).toContain('Start E 20.0 m, N 40.0 m');
    expect(q('mission-issues').textContent).toContain('No errors');
  });

  it('keeps the draft in the tab, and says so when a link cannot be read', async () => {
    await open('?blank=1&seed=11');
    drawSquare();
    key('Enter');
    type(q<HTMLInputElement>('mission-name'), 'Kept in the tab');
    await open('', true); // no seed in the address: the stored draft comes back
    expect(q<HTMLInputElement>('mission-name').value).toBe('Kept in the tab');
    expect(page.root.dataset['corners']).toBe('4');

    await open('?seed=11#m=not-a-mission');
    expect(q('link-banner').hidden).toBe(false);
    expect(q('link-banner').textContent!.length).toBeGreaterThan(10);
    expect(q('mission-summary').textContent).toMatch(/Geofence \d+ corners/);
  });

  it('follows the keyboard: tools, finish a ring, cancel a draft, delete a corner, save', async () => {
    await open('?blank=1&seed=11');
    key('g');
    expect(q('tool-geofence').getAttribute('aria-pressed')).toBe('true');
    click(10, 10);
    click(70, 10);
    key('Escape');
    expect(page.root.dataset['draft']).toBe('0');
    click(10, 10);
    click(70, 10);
    click(70, 50);
    click(40, 60);
    click(10, 50);
    key('Enter');
    expect(page.root.dataset['corners']).toBe('5');

    // Pick the fourth corner up, move it, then delete it.
    const corner = screen(40, 60);
    pointer('pointerdown', corner);
    pointer('pointermove', screen(40, 56));
    pointer('pointerup', screen(40, 56));
    expect(q('map-readout').textContent).toBe('E 40.0 m   N 56.0 m');
    key('Delete');
    expect(page.root.dataset['corners']).toBe('4');
    key('Delete'); // nothing selected now
    expect(page.root.dataset['corners']).toBe('4');

    // A click on an edge adds a corner there.
    click(40, 10);
    expect(page.root.dataset['corners']).toBe('5');

    key('n');
    expect(q('tool-nofly').getAttribute('aria-pressed')).toBe('true');
    key('s');
    expect(q('tool-start').getAttribute('aria-pressed')).toBe('true');
    click(30, 30);
    key('e');
    expect(q('tool-edit').getAttribute('aria-pressed')).toBe('true');

    // Keys typed into a field are text, not tool shortcuts.
    q('mission-name').dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
    expect(q('tool-edit').getAttribute('aria-pressed')).toBe('true');

    key('s', { ctrlKey: true });
    expect(q<HTMLInputElement>('mission-link').value).toContain('#m=');
  });

  it('draws, names, selects and deletes no-fly zones', async () => {
    await open('?blank=1&seed=11');
    drawSquare();
    key('Enter');
    q('tool-start').click();
    click(15, 15);
    q('tool-nofly').click();
    click(30, 20);
    click(40, 20);
    click(40, 30);
    click(30, 30);
    click(30, 20);
    expect(q('mission-summary').textContent).toContain('1 no-fly zone.');
    const card = q('nofly-list').querySelector<HTMLElement>('.zone')!;
    const [name] = card.querySelectorAll('input');
    type(name!, 'Power line');
    type(card.querySelector('textarea')!, 'Wires at 8 m.');
    card.click();
    expect(q('nofly-list').querySelector('.zone')!.classList.contains('selected')).toBe(true);
    q('mission-save').click();
    const saved = decodeMissionHash(new URL(q<HTMLInputElement>('mission-link').value).hash).mission!;
    expect(saved.noFlyZones.map((z) => [z.name, z.reason])).toEqual([['Power line', 'Wires at 8 m.']]);

    [...q('nofly-list').querySelectorAll('button')].find((b) => b.textContent === 'Delete zone')!.click();
    expect(q('mission-summary').textContent).toContain('No no-fly zones.');
    expect(q('nofly-list').textContent).toContain('None.');
  });

  it('reports a bad number next to its field and blocks saving until it is fixed', async () => {
    await open('?seed=11');
    type(q<HTMLInputElement>('battery'), '');
    expect(q('mission-issues').textContent).toContain('Battery needs a number.');
    expect(q<HTMLButtonElement>('mission-save').disabled).toBe(true);
    expect(q('battery').getAttribute('aria-invalid')).toBe('true');
    q('mode-run').click(); // refuses to fly a plan with errors
    expect(q('link-banner').textContent).toContain('Fix the errors');
    expect(q('mode-plan').getAttribute('aria-selected')).toBe('true');
    type(q<HTMLInputElement>('battery'), '80');
    expect(q<HTMLButtonElement>('mission-save').disabled).toBe(false);

    type(q<HTMLInputElement>('altitude-min'), '30');
    type(q<HTMLInputElement>('altitude-max'), '10');
    expect(q<HTMLButtonElement>('mission-save').disabled).toBe(true);
    expect(q('altitude-max').getAttribute('aria-invalid')).toBe('true');
    type(q<HTMLInputElement>('altitude-min'), '8');
    type(q<HTMLInputElement>('altitude-max'), '14');
    type(q<HTMLInputElement>('confidence'), '85');
    type(q<HTMLInputElement>('time-min'), '12');
    type(q<HTMLInputElement>('start-z'), '9');
    type(q<HTMLInputElement>('start-yaw'), '90');
    choose(q<HTMLSelectElement>('mission-type'), 'safety_sweep');
    q<HTMLInputElement>('policy-never').checked = true;
    q('policy-never').dispatchEvent(new Event('change', { bubbles: true }));
    // A sweep that confirms an area clear needs a clearance target; the suggestion supplies one.
    expect(q('mission-issues').textContent).toContain('needs a clearance target');
    [...page.root.querySelectorAll('button')].find((b) => /suggest/i.test(b.textContent ?? ''))!.click();
    expect(q('mission-issues').textContent).toContain('No errors');
    q('mission-save').click();
    const saved = decodeMissionHash(new URL(q<HTMLInputElement>('mission-link').value).hash).mission!;
    expect(saved.altitude).toEqual({ minM: 8, maxM: 14 });
    expect(saved.requiredConfidence).toBeCloseTo(0.85, 6);
    expect(saved.budgets).toEqual({ batteryPct: 80, timeSec: 720 });
    expect(saved.startPose.z).toBe(9);
    expect(saved.startPose.yawRad).toBeCloseTo(Math.PI / 2, 4); // links keep four decimals
    expect(saved.missionType).toBe('safety_sweep');
    expect(saved.entryPolicy).toBe('never');
  });

  it('edits the target list: add, relabel, suggest for the mission type, remove', async () => {
    await open('?seed=11');
    const cards = (): HTMLElement[] => [...q('target-list').querySelectorAll<HTMLElement>('.target')];
    const before = cards().length;
    q('add-target').click();
    expect(cards()).toHaveLength(before + 1);
    const added = cards().at(-1)!;
    const [label, count] = added.querySelectorAll('input');
    type(label!, 'Blue backpack');
    type(count!, '2');
    choose(added.querySelector('select')!, 'object');
    q('mission-save').click();
    const saved = decodeMissionHash(new URL(q<HTMLInputElement>('mission-link').value).hash).mission!;
    expect(saved.targets.at(-1)).toMatchObject({ label: 'Blue backpack', minCount: 2, kind: 'object' });

    [...cards().at(-1)!.querySelectorAll('button')].find((b) => b.textContent === 'Remove')!.click();
    expect(cards()).toHaveLength(before);
    choose(q<HTMLSelectElement>('mission-type'), 'safety_sweep');
    [...page.root.querySelectorAll('button')].find((b) => /suggest/i.test(b.textContent ?? ''))!.click();
    expect(cards().map((card) => card.querySelector('select')!.value)).toEqual(suggestedTargets('safety_sweep').map((t) => t.kind));

    type(q<HTMLInputElement>('mission-seed'), '23');
    q('load-sample').click();
    expect(q('site-list').textContent).toContain('seed 23');
    expect(q('mission-issues').textContent).toContain('No errors');
  });

  it('pans with a held button, zooms with the wheel and fits the plan back in view', async () => {
    await open('?seed=11');
    const view = (): { cx: number; cy: number; mpp: number } => {
      const d = q('mission-map').dataset;
      return { cx: Number(d['cx']), cy: Number(d['cy']), mpp: Number(d['mpp']) };
    };
    const start = view();
    q('mission-map').dispatchEvent(wheelEvent(-100, 480, 300)); // at the centre: zooms without moving the view
    expect(view().mpp).toBeCloseTo(start.mpp / 1.12, 6);
    pointer('pointerdown', { clientX: 300, clientY: 300 }, { button: 2, buttons: 2 });
    pointer('pointermove', { clientX: 340, clientY: 280 }, { button: 2, buttons: 2 });
    pointer('pointerup', { clientX: 340, clientY: 280 }, { button: 2 });
    expect(view().cx).toBeCloseTo(start.cx - 40 * view().mpp, 3);
    expect(view().cy).toBeCloseTo(start.cy - 20 * view().mpp, 3);
    q('fit-map').click();
    page.frames(1);
    expect(view()).toEqual(start);

    q('tool-start').click();
    pointer('pointermove', screen(33.4, 21.6));
    expect(q('map-readout').textContent).toBe('E 33.0 m   N 22.0 m'); // snapped to the 1 m grid
    q<HTMLInputElement>('snap').checked = false;
    q('snap').dispatchEvent(new Event('change', { bubbles: true }));
    pointer('pointermove', screen(33.4, 21.6));
    expect(q('map-readout').textContent).toBe('E 33.4 m   N 21.6 m');
    q('mission-map').dispatchEvent(new PointerEvent('pointerleave'));
    expect(q('map-readout').textContent).toBe('E —   N —');
  });

  it('on a touch screen two fingers zoom, one finger pans and a tap places a corner', async () => {
    await open('?blank=1&seed=11');
    q('tool-geofence').click();
    const view = (): { cx: number; cy: number; mpp: number } => {
      const d = q('mission-map').dataset;
      return { cx: Number(d['cx']), cy: Number(d['cy']), mpp: Number(d['mpp']) };
    };
    const touch = (kind: string, id: number, x: number, y: number): void =>
      pointer(kind, { clientX: x, clientY: y }, { pointerId: id, pointerType: 'touch' });
    const before = view();
    touch('pointerdown', 11, 300, 300);
    touch('pointerdown', 12, 400, 300);
    touch('pointermove', 11, 250, 300);
    touch('pointermove', 12, 450, 300);
    touch('pointerup', 11, 250, 300);
    touch('pointerup', 12, 450, 300);
    expect(view().mpp).toBeCloseTo(before.mpp / 2, 5);
    expect(page.root.dataset['draft']).toBe('0');

    const zoomed = view();
    touch('pointerdown', 11, 300, 300);
    touch('pointermove', 11, 360, 330);
    touch('pointerup', 11, 360, 330);
    expect(view().cx).toBeCloseTo(zoomed.cx - 60 * zoomed.mpp, 3);
    expect(page.root.dataset['draft']).toBe('0');

    touch('pointerdown', 11, 300, 300);
    touch('pointerup', 11, 302, 301);
    expect(page.root.dataset['draft']).toBe('1');
    touch('pointerdown', 11, 500, 300);
    touch('pointercancel', 11, 500, 300);
    expect(page.root.dataset['draft']).toBe('1');
  });
});

describe('mission editor: export', () => {
  const openPanel = (): HTMLDetailsElement => {
    const panel = q<HTMLDetailsElement>('export-panel');
    panel.open = true;
    panel.dispatchEvent(new Event('toggle'));
    return panel;
  };

  it('previews the sweep, downloads a QGroundControl plan and reads its fence back in', async () => {
    await open('?seed=11');
    expect(q<HTMLButtonElement>('export-download').disabled).toBe(false);
    const panel = openPanel();
    expect(Number(panel.dataset['items'])).toBeGreaterThan(5);
    expect(q('export-summary').textContent).toMatch(/\d+ mission items, \d+ waypoints/);

    q('export-download').click();
    await page.until(() => page.downloads[0]?.text !== '', 'download');
    expect(page.downloads[0]!.name).toMatch(/\.plan$/);
    const plan = JSON.parse(page.downloads[0]!.text) as { fileType: string; mission: { items: unknown[] }; geoFence: { polygons: unknown[] } };
    expect(plan.fileType).toBe('Plan');
    expect(plan.mission.items).toHaveLength(Number(panel.dataset['items']));
    expect(plan.geoFence.polygons.length).toBe(3); // the fence and the sample's two no-fly zones

    choose(q<HTMLSelectElement>('export-format'), 'wpl');
    choose(q<HTMLSelectElement>('export-firmware'), 'ardupilot');
    choose(q<HTMLSelectElement>('export-origin'), 'ardupilot-sitl');
    expect(Number(q<HTMLInputElement>('export-lat').value)).toBeLessThan(0); // Canberra
    q('export-download').click();
    await page.until(() => (page.downloads[1]?.text ?? '') !== '', 'second download');
    expect(page.downloads[1]!.text.startsWith('QGC WPL 110')).toBe(true);

    choose(q<HTMLSelectElement>('export-origin'), 'custom');
    expect(q('export-lat').closest<HTMLElement>('.pair')!.hidden).toBe(false);
    q<HTMLInputElement>('export-lat').value = '95';
    q('export-lat').dispatchEvent(new Event('change', { bubbles: true }));
    expect(q<HTMLButtonElement>('export-download').disabled).toBe(true);
    expect(q('export-summary').textContent).toContain('latitude within 85');

    // Import the plan into a blank mission: the fence and both zones come back.
    await open('?blank=1&seed=11');
    const input = q<HTMLInputElement>('export-import');
    const file = new File([JSON.stringify(plan)], 'woods.plan', { type: 'application/json' });
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await page.until(() => q('export-import-status').textContent !== '', 'import');
    expect(q('export-import-status').dataset['state']).toBe('ok');
    expect(q('export-import-status').textContent).toContain('2 no-fly zones from woods.plan');
    expect(q('mission-summary').textContent).toMatch(/Geofence \d+ corners\. 2 no-fly zones\./);

    const bad = new File(['{"fileType":"Nope"}'], 'bad.plan');
    Object.defineProperty(input, 'files', { configurable: true, value: [bad] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await page.until(() => q('export-import-status').dataset['state'] === 'error', 'import error');
    expect(q('export-import-status').textContent).toContain('Could not import bad.plan');
  });

  it('will not export a mission that has errors', async () => {
    await open('?blank=1&seed=11');
    const panel = openPanel();
    expect(q<HTMLButtonElement>('export-download').disabled).toBe(true);
    expect(panel.dataset['items']).toBe('0');
    expect(q('export-summary').textContent).toContain('Fix the mission errors');
  });
});

describe('mission editor: flying the plan', () => {
  /** Play at 64x until the drone asks to enter a building or the report is up. */
  function flyToNextStop(): void {
    for (let i = 0; i < 4000 && q('approval-prompt').hidden && q('mission-report').hidden; i++) page.frames(1, 100);
  }

  async function startRun(): Promise<void> {
    q('mode-run').click();
    expect(q('mission-phase').textContent).toContain('Building the site');
    expect(q<HTMLButtonElement>('play').disabled).toBe(true);
    await page.until(() => page.root.dataset['flight'] === 'ready', 'flight');
    choose(q<HTMLSelectElement>('speed'), '64');
  }

  it('flies the sample, asks before each building, and reports the outcome when kept outside', async () => {
    await open('?seed=11');
    await startRun();
    expect(page.fetched).toContain('/checkpoints/policy.bin');
    expect(q('mode-run').getAttribute('aria-selected')).toBe('true');
    expect(q<HTMLButtonElement>('tool-geofence').disabled).toBe(true);
    expect(q('plan-side').hidden).toBe(true);
    expect(q('flight-note').hidden).toBe(true); // the sample starts on the site's cleared pad

    q('play').click();
    expect(q<HTMLButtonElement>('pause').disabled).toBe(false);
    flyToNextStop();
    expect(q('approval-prompt').hidden).toBe(false);
    expect(q('approval-prompt').textContent).toMatch(/fly into .+ through opening \d+/);
    expect(q('approval-prompt').textContent).toContain('safety score');
    expect(q('flight-log').textContent).toMatch(/opening/i);
    expect(q('mission-phase').textContent).toBe('Waiting for the operator');
    expect(q<HTMLButtonElement>('play').disabled).toBe(true);
    expect(q('live-metrics').textContent).toMatch(/\d+%/);

    let asked = 0;
    while (q('mission-report').hidden && asked < 8) {
      q('approval-deny').click();
      asked++;
      flyToNextStop();
    }
    expect(asked).toBe(3); // three buildings on this site
    const report = q('mission-report');
    expect(report.hidden).toBe(false);
    expect(page.root.dataset['outcome']).toBe('not_found');
    expect(report.dataset['outcome']).toBe('not_found');
    expect(report.textContent).toContain('False clears');
    expect(report.textContent).toContain('Collisions0');
    expect(report.textContent).toContain('Entries3');
    expect(report.textContent).toContain('Landed homeyes');
    expect(q<HTMLButtonElement>('play').disabled).toBe(true);
    expect(q<HTMLButtonElement>('stop').disabled).toBe(true);

    // Back to the plan: the editor is live again and the report is put away.
    q('mode-plan').click();
    expect(q('plan-side').hidden).toBe(false);
    expect(q<HTMLButtonElement>('tool-geofence').disabled).toBe(false);
    expect(q('live-metrics').hidden).toBe(true);
  });

  it('pauses, restarts, and flies home when stopped', async () => {
    await open('?seed=11');
    q('tool-start').click();
    click(46, 46); // a planned start away from the pad
    await startRun();
    expect(q('flight-note').hidden).toBe(false);
    expect(q('flight-note').textContent).toContain("Takes off from the site's cleared pad");
    q('play').click();
    page.frames(5, 100);
    const clock = (): string => q('mission-clock').textContent ?? '';
    expect(clock()).not.toBe('0:00');
    q('pause').click();
    const paused = clock();
    page.frames(5, 100);
    expect(clock()).toBe(paused);
    expect(q<HTMLButtonElement>('play').disabled).toBe(false);

    q('restart').click();
    expect(page.root.dataset['flight']).toBe('preparing');
    await page.until(() => page.root.dataset['flight'] === 'ready', 'second flight');
    expect(clock()).toBe('0:00');

    q('play').click();
    page.frames(8, 100);
    q('stop').click(); // an abort is a command: the drone returns and lands
    flyToNextStop();
    expect(q('mission-report').hidden).toBe(false);
    expect(page.root.dataset['outcome']).toBe('aborted');
    expect(q('mission-report').textContent).toContain('Landed homeyes');
  });

  it('enters a building when allowed and searches it', async () => {
    await open('?seed=11');
    await startRun();
    q('play').click();
    flyToNextStop();
    q('approval-allow').click();
    expect(q('approval-prompt').hidden).toBe(true);
    let asked = 1;
    flyToNextStop();
    while (q('mission-report').hidden && asked < 8) {
      q('approval-allow').click();
      asked++;
      flyToNextStop();
    }
    const report = q('mission-report');
    expect(report.hidden).toBe(false);
    expect(report.textContent).toMatch(/Indoor coverage[1-9]/);
    expect(report.textContent).toContain('Collisions0');
    expect(page.root.dataset['outcome']).toMatch(/^(found|not_found|partial)/);
  }, 120_000);
});
