// @vitest-environment happy-dom
// The mission film page without a GPU: it flies a scenario headless, builds the scene and plays
// it with the page's own controls. Covers the standalone page, the embedded player the landing
// page uses, record mode (scripts/media) and a replay of a flight flown through PX4.
import * as THREE from 'three';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { caseSetup, nominalProposal, sampleCase } from '../../src/eval/atlas/space';
import { FlightRecorder } from '../../src/film/flight';
import { startFilm, type FilmApi, type FilmStatus } from '../../src/film/page';
import { PX4_FILM_SCHEMA, type Px4FilmFile } from '../../src/film/px4Film';
import { createPerceptionSource } from '../../src/mission/autonomy/perception';
import { buildReport } from '../../src/mission/autonomy/report';
import { createMissionRunner } from '../../src/mission/autonomy/runner';
import { SCENARIOS } from '../../src/mission/autonomy/scenarios';
import { buildMissionWorld, missionForWorld } from '../../src/mission/autonomy/world';
import { FakeRenderer, installCanvas, openPage, type PageHarness } from '../helpers/fakeDom';

vi.mock('three', async (orig) => (await import('../helpers/fakeDom')).fakeThree(await orig<typeof import('three')>()));
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    loadAsync(): Promise<never> {
      return Promise.reject(new Error('no rig file in unit tests'));
    }
  },
}));
vi.mock('three/addons/postprocessing/EffectComposer.js', async () => (await import('../helpers/fakeDom')).fakePost);
vi.mock('three/addons/postprocessing/OutputPass.js', async () => (await import('../helpers/fakeDom')).fakePost);
vi.mock('three/addons/postprocessing/RenderPass.js', async () => (await import('../helpers/fakeDom')).fakePost);
vi.mock('three/addons/postprocessing/ShaderPass.js', async () => (await import('../helpers/fakeDom')).fakePost);
vi.mock('three/addons/postprocessing/SMAAPass.js', async () => (await import('../helpers/fakeDom')).fakePost);
vi.mock('three/addons/postprocessing/UnrealBloomPass.js', async () => (await import('../helpers/fakeDom')).fakePost);

const film = (): FilmApi => window.__film!;
const settled = (): boolean => film().status === 'ready' || film().status === 'error';

beforeEach(() => {
  installCanvas();
});

describe('film page', () => {
  let page: PageHarness;

  beforeAll(async () => {
    installCanvas();
    page = await openPage('http://localhost/film.html?scenario=cabin-day');
    void startFilm(page.root);
    expect(page.root.querySelector('.film-loading')!.textContent).toBe('Flying the mission headless…');
    await page.until(settled, 'film');
  });

  it('flies the scenario with the shipped policy and shows the first frame', () => {
    expect(film().error).toBeUndefined();
    expect(film().scenario).toBe('cabin-day');
    expect(page.fetched).toContain('/checkpoints/policy.bin');
    expect(page.root.dataset['ready']).toBe('1');
    expect(page.root.getAttribute('role')).toBe('main');
    expect(page.root.querySelector('h1')!.textContent).toBe(`Mission film: ${SCENARIOS[0]!.title}`);
    expect(page.root.querySelector('.film-loading')).toBeNull();
    expect(film().frames).toBeGreaterThan(film().fps * 20);
    expect(FakeRenderer.made.at(-1)!.frames).toBeGreaterThan(0);
  });

  it('plays from the controls, pauses, and the space bar toggles', () => {
    const play = page.root.querySelector<HTMLButtonElement>('.film-play')!;
    const scrub = page.root.querySelector<HTMLInputElement>('.film-scrub')!;
    expect(play.textContent).toBe('Pause');
    expect(Number(scrub.max)).toBe(film().frames - 1);
    page.frames(30);
    const at = Number(scrub.value);
    expect(at).toBeGreaterThanOrEqual(13); // 30 screen frames at 60 Hz are 15 film frames at 30
    expect(at).toBeLessThanOrEqual(16);
    play.click();
    expect(play.textContent).toBe('Play');
    expect(play.getAttribute('aria-pressed')).toBe('false');
    page.frames(30);
    expect(Number(scrub.value)).toBe(at);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true }));
    expect(play.textContent).toBe('Pause');
    // Space typed on a control belongs to that control.
    scrub.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
    expect(play.textContent).toBe('Pause');
    play.click();
  });

  it('scrubs to any frame, and backwards from the nearest saved camera state', () => {
    const scrub = page.root.querySelector<HTMLInputElement>('.film-scrub')!;
    const seek = (i: number): void => {
      scrub.value = String(i);
      scrub.dispatchEvent(new Event('input', { bubbles: true }));
    };
    seek(400);
    const caption = page.root.querySelector('.film-caption')!;
    const phase = page.root.querySelector('.film-phase')!.textContent;
    expect(caption.textContent).toBe(phase);
    seek(395);
    // The camera is stateful; going back replays from the key 30 frames or fewer behind, not from frame 0.
    expect(film().stepped).toBeLessThanOrEqual(30);
    expect(film().stepped).toBeGreaterThan(0);
    seek(10);
    expect(film().stepped).toBeLessThanOrEqual(11);
  });

  it('stops at the end and Play starts over', () => {
    const play = page.root.querySelector<HTMLButtonElement>('.film-play')!;
    const scrub = page.root.querySelector<HTMLInputElement>('.film-scrub')!;
    scrub.value = String(film().frames - 3);
    scrub.dispatchEvent(new Event('input', { bubbles: true }));
    play.click();
    page.frames(20);
    expect(Number(scrub.value)).toBe(film().frames - 1);
    expect(play.textContent).toBe('Play');
    play.click();
    page.frames(4);
    expect(Number(scrub.value)).toBeLessThan(5);
    play.click();
  });

  it('links to every scenario and to the mission console for this one', () => {
    const links = [...page.root.querySelectorAll<HTMLAnchorElement>('.film-picker a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(SCENARIOS.map((s) => `?scenario=${s.id}`));
    expect(links.find((a) => a.getAttribute('aria-current'))!.textContent).toBe(SCENARIOS[0]!.title);
    expect([...page.root.querySelector<HTMLSelectElement>('.film-select')!.options].map((o) => o.value)).toEqual(SCENARIOS.map((s) => s.id));
    expect(page.root.querySelector('.film-link')!.getAttribute('href')).toBe('demo.html?scenario=cabin-day');
  });
});

describe('film page: other modes', () => {
  it('starts paused when the reader asked for less motion', async () => {
    const page = await openPage('http://localhost/film.html?scenario=cabin-day&indoor=frontier', { reducedMotion: true });
    await startFilm(page.root);
    expect(film().status).toBe('ready');
    expect(page.fetched).not.toContain('/checkpoints/policy.bin'); // ?indoor=frontier flies without the policy
    const play = page.root.querySelector<HTMLButtonElement>('.film-play')!;
    expect(play.textContent).toBe('Play');
    page.frames(20);
    expect(page.root.querySelector<HTMLInputElement>('.film-scrub')!.value).toBe('0');
    play.click();
    page.frames(20);
    expect(Number(page.root.querySelector<HTMLInputElement>('.film-scrub')!.value)).toBeGreaterThan(5);
  });

  it('record mode fits the flight to a length and offers stills, phases and a digest', async () => {
    const page = await openPage('http://localhost/film.html?scenario=cabin-day&indoor=frontier&record=1&scale=0.5&length=20');
    await startFilm(page.root);
    const api = film();
    expect(api.status).toBe('ready');
    expect(page.root.classList.contains('film-recording')).toBe(true);
    expect(page.root.querySelector('.film-controls')).toBeNull();
    expect(page.root.style.getPropertyValue('--stage-scale')).toBe('0.5');
    expect(api.digest).toMatch(/^[0-9a-f]{8}$/);
    expect(api.phases).toHaveLength(api.frames);
    expect(api.phases![0]).toBe('intro');
    expect(api.phases!.at(-1)).toBe('outro');
    const flight = api.phases!.filter((p) => p !== 'intro' && p !== 'outro').length;
    expect(Math.abs(flight / api.fps - 20)).toBeLessThan(1); // ?length=20
    expect(api.shells!.length).toBeGreaterThan(0);
    expect(api.shells!.every((s) => s.length === 6 && s.every(Number.isFinite))).toBe(true);
    const renderer = FakeRenderer.made.at(-1)!;
    const before = renderer.frames;
    api.still!(Math.floor(api.frames / 2), [10, 30, 10], [0, 0, 0], 35);
    expect(renderer.frames).toBe(before + 1);
    api.render(api.frames + 100); // clamps to the last frame
    api.render(-5);
    expect(renderer.frames).toBe(before + 3);

    // The same flight on another run gives the same digest: frames rendered apart can be matched.
    const again = await openPage('http://localhost/film.html?scenario=cabin-day&indoor=frontier&record=1');
    await startFilm(again.root);
    expect(film().digest).toBe(api.digest);
  });

  it('embedded: no controls, reports progress, plays on its own and loops after the report card', async () => {
    const page = await openPage('http://localhost/index.html?scenario=backpack-night', { size: { width: 640, height: 360 } });
    const seen: FilmStatus[] = [];
    await startFilm(page.root, { embed: true, scenario: 'cabin-day', onStatus: (s) => seen.push(s) });
    expect(seen).toEqual(['flying', 'building', 'ready']);
    expect(film().scenario).toBe('cabin-day'); // the address is ignored when embedded
    expect(page.root.classList.contains('film-embed')).toBe(true);
    expect(page.root.querySelector('.film-controls')).toBeNull();
    expect(page.root.querySelector('h1')).toBeNull();
    expect(page.root.querySelector<HTMLElement>('.film-stage')!.style.transform).toContain('translate(-50%, -50%) scale(');
    const renderer = FakeRenderer.made.at(-1)!;
    const before = renderer.frames;
    page.frames(60);
    expect(renderer.frames - before).toBeGreaterThanOrEqual(28); // 1 s of film at 30 fps
    const total = film().frames;
    page.frames(Math.ceil((total / 30) * 4) + 8, 250); // to the end at the largest step the player takes
    const atEnd = renderer.frames;
    page.frames(8, 250); // holds the report card for 3 s
    page.frames(8, 250);
    expect(renderer.frames).toBeGreaterThan(atEnd); // and starts over
  });

  it('embedded with less motion: one still frame, no loop', async () => {
    const page = await openPage('http://localhost/index.html', { reducedMotion: true });
    await startFilm(page.root, { embed: true, scenario: 'cabin-day', renderScale: 0.4 });
    const renderer = FakeRenderer.made.at(-1)!;
    const before = renderer.frames;
    page.frames(60);
    expect(renderer.frames).toBe(before);
  });

  it('says what went wrong when the flight file is missing', async () => {
    const page = await openPage('http://localhost/film.html?px4=/px4/missing.film.json');
    const seen: [FilmStatus, string][] = [];
    await startFilm(page.root, { onStatus: (s, m) => seen.push([s, m]) });
    expect(film().status).toBe('error');
    expect(film().error).toContain('HTTP 404');
    expect(seen.at(-1)![0]).toBe('error');
    expect(page.root.querySelector('.film-loading')!.textContent).toContain('Could not build the film');
    expect(page.root.dataset['ready']).not.toBe('1');
  });
});

describe('film page: a flight flown through PX4', () => {
  /**
   * A film file in the shape scripts/px4/mission.ts writes. The flight is real (the runner flies
   * the atlas case here); the flight-controller samples are stand-ins derived from it: EKF2 sits
   * 0.3 m east of the truth and GNSS is denied indoors.
   */
  async function px4Film(): Promise<Px4FilmFile> {
    const c = sampleCase(nominalProposal(), 9000, 3);
    const setup = caseSetup(c);
    const world = buildMissionWorld(setup.world);
    const mission = missionForWorld(world, setup.mission);
    const source = createPerceptionSource(world);
    const runner = await createMissionRunner(mission, world, source, { dt: 0.05, operator: () => 'approve', indoor: 'frontier' });
    const recorder = new FlightRecorder(0.05);
    recorder.capture(runner.snapshot());
    for (let i = 0; i < 40_000 && !runner.done; i++) {
      runner.step();
      const frame = recorder.capture(runner.snapshot());
      const inside = frame.inside !== null;
      frame.px4 = {
        ekf: [frame.pos[0] + 0.3, frame.pos[1], frame.pos[2]],
        roll: 0.1,
        pitch: -0.05,
        motors: [0.5, 0.52, 0.99, 0.5],
        mode: frame.phase === 'land' ? 'auto.land' : 'offboard',
        armed: frame.phase !== 'done',
        denied: inside,
        vision: inside,
        sp: [frame.vel[0], frame.vel[1], frame.vel[2]],
      };
    }
    const record = runner.record();
    return {
      schema: PX4_FILM_SCHEMA,
      id: 'px4-unit',
      title: 'PX4 unit flight',
      blurb: 'A nominal atlas case.',
      case: c,
      mode: 'planner',
      dt: 0.05,
      frames: recorder.frames,
      plans: recorder.plans,
      confirmed: record.confirmed,
      log: record.log,
      record: { ...record, track: [] },
      report: buildReport(record, source, world),
      explorer: 'frontier',
      px4: {
        autopilot: 'PX4 v1.15.4 SITL',
        lockstepHz: 250,
        offboardHz: 50,
        indoorNav: 'vision',
        gnssDeniedSec: 40,
        visionSec: 40,
        ekfHorizErrRmsM: 0.3,
        ekfHorizErrMaxM: 0.3,
        lockstepTimeouts: 0,
        params: {},
        wallSec: 60,
      },
    };
  }

  it('replays it with the flight-controller panel: mode, navigation source, EKF2 error, attitude, motors', async () => {
    const file = await px4Film();
    expect(file.frames.some((f) => f.inside !== null)).toBe(true);
    const page = await openPage('http://localhost/film.html?px4=px4/unit.film.json', { files: { '/px4/unit.film.json': JSON.stringify(file) } });
    expect(new URL('px4/unit.film.json', location.href).pathname).toBe('/px4/unit.film.json');
    await startFilm(page.root);
    expect(film().error).toBeUndefined();
    expect(page.fetched).toContain('/px4/unit.film.json');
    expect(page.root.querySelector('h1')!.textContent).toBe('Mission film: PX4 unit flight');
    expect(page.root.querySelector('.film-badge-px4')!.textContent).toBe('PX4 SITL');
    const hud = page.root.querySelector<HTMLElement>('.px4-hud')!;
    expect(hud.querySelector('.px4-sub')!.textContent).toBe('PX4 v1.15.4 SITL · lockstep 250 Hz · setpoints 50 Hz');

    // A frame of the flight outdoors, then one inside a building.
    const scrub = page.root.querySelector<HTMLInputElement>('.film-scrub')!;
    const show = (i: number): void => {
      scrub.value = String(i);
      scrub.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const navText = (): string => hud.querySelector('.px4-nav')!.textContent ?? '';
    let outdoors = -1;
    let indoors = -1;
    for (let i = 0; i < film().frames && (outdoors < 0 || indoors < 0); i += 15) {
      show(i);
      if (hud.style.opacity !== '1') continue;
      if (outdoors < 0 && navText() === 'GNSS FIX · EKF2 ON GPS') outdoors = i;
      if (indoors < 0 && navText() === 'GNSS DENIED · EKF2 ON VISION') indoors = i;
    }
    expect(outdoors).toBeGreaterThanOrEqual(0);
    expect(indoors).toBeGreaterThan(outdoors);
    expect(hud.querySelector('.px4-nav')!.classList.contains('px4-denied')).toBe(true);
    expect(hud.querySelector('.px4-mode')!.textContent).toBe('OFFBOARD');
    expect(hud.querySelector('.px4-armed')!.textContent).toBe('ARMED');
    expect(hud.querySelector('.px4-err')!.textContent).toBe('0.30 m');
    expect(hud.querySelector('.px4-err-note')!.textContent).toBe('flight RMS 0.30 m · worst 0.30 m');
    expect(hud.querySelector('.px4-angles')!.textContent).toBe('ROLL 5.7°PITCH 2.9°'); // nose up reads positive
    const bars = [...hud.querySelectorAll<HTMLElement>('.px4-bar-fill')];
    expect(bars.map((b) => b.style.height)).toEqual(['50%', '52%', '99%', '50%']);
    expect(bars.map((b) => b.classList.contains('px4-sat'))).toEqual([false, false, true, false]);
    expect(hud.querySelector('.px4-track')!.textContent).toMatch(/^ASKED \d+\.\d m\/s · FLYING \d+\.\d m\/s$/);
    show(film().frames - 1);
    expect(hud.style.opacity).toBe('0'); // the panel leaves for the report card
    expect(page.root.querySelector('.film-end-px4')!.textContent).toContain('Flown by PX4 v1.15.4 SITL');
    expect(new THREE.Vector3(1, 2, 3).length()).toBeCloseTo(Math.sqrt(14)); // three itself is the real library
  }, 120_000);
});
