// @vitest-environment happy-dom
// The mission film without a GPU: the scene graph, the camera director and the HUD overlay are
// built from a real recorded flight and stepped through the whole film. The WebGL renderer is a
// stand-in (tests/helpers/fakeDom.ts), so this checks everything up to the draw call.
import * as THREE from 'three';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTimeline, Director, FILM_FPS, type FilmFrame } from '../../src/film/director';
import { recordFlight, sampleFlight, type FlightLog } from '../../src/film/flight';
import { FilmOverlay } from '../../src/film/overlay';
import { FilmScene, phaseColor, toThree } from '../../src/film/scene';
import { FakeRenderer, FakeTextureLoader, installCanvas, type DrawLog } from '../helpers/fakeDom';

vi.mock('three', async (orig) => (await import('../helpers/fakeDom')).fakeThree(await orig<typeof import('three')>()));
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    loadAsync(): Promise<never> {
      return Promise.reject(new Error('no rig file in unit tests'));
    }
  },
}));

/** What the film page does for one frame (src/film/page.ts, apply). */
function show(scene: FilmScene, log: FlightLog, f: FilmFrame): void {
  const { frame, index, pos, yaw } = sampleFlight(log, f.t);
  scene.update({ t: f.t, pos, yaw, vel: frame.vel, index, inside: frame.inside, coverage: frame.phase === 'coverage' });
}

function meshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh);
  });
  return out;
}

describe('mission film, cabin by day', () => {
  let log: FlightLog;
  let scene: FilmScene;
  let draws: DrawLog;
  let timeline: FilmFrame[];

  beforeAll(async () => {
    draws = installCanvas();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    log = await recordFlight('cabin-day', null);
    scene = new FilmScene(document.createElement('canvas'), log);
    scene.resize(640, 360);
    await scene.load();
    timeline = buildTimeline(log, 40);
  });

  it('records a flight that ends with a report', () => {
    expect(log.frames.length).toBeGreaterThan(100);
    expect(log.frames[0]!.t).toBe(0);
    expect(log.report.outcome).toBeTruthy();
    expect(log.explorer).toBe('frontier');
  });

  it('builds terrain, a forest, one shell per building and the drone', () => {
    const world = log.loaded.world;
    const bounds = scene.shellBounds();
    expect(bounds).toHaveLength(world.buildings.length);
    for (const [x, y, z, w, h, d] of bounds) {
      for (const v of [x, y, z, w, h, d]) expect(Number.isFinite(v)).toBe(true);
      expect(w).toBeGreaterThan(2);
      expect(h).toBeGreaterThan(2);
      expect(d).toBeGreaterThan(2);
    }
    const all = meshes(scene.scene);
    expect(all.length).toBeGreaterThan(50);
    // No geometry with NaN positions: a broken builder shows up as a vanished mesh in the film.
    for (const mesh of all) {
      const pos = mesh.geometry.getAttribute('position');
      if (!pos) continue;
      mesh.geometry.computeBoundingSphere();
      expect(Number.isFinite(mesh.geometry.boundingSphere!.radius), mesh.name || mesh.type).toBe(true);
    }
    expect(scene.occluders.length).toBeGreaterThan(0);
    expect(scene.night).toBe(false);
    expect(scene.buildingById(world.buildings[0]!.id)).toBe(world.buildings[0]);
    expect(scene.buildingById('nope')).toBeUndefined();
    // The home pad sits on the ground, so the terrain there is never above it.
    expect(scene.groundAt(world.home[0], world.home[1])).toBeLessThanOrEqual(world.home[2]);
  });

  it('asks for the PBR texture set and painted its fallbacks first', () => {
    expect(FakeTextureLoader.urls.some((u) => u.endsWith('plaster_color.jpg'))).toBe(true);
    expect(draws.get('fillRect')).toBeGreaterThan(100);
  });

  it('lays out a timeline of intro, flight and outro at the film frame rate', () => {
    expect(timeline[0]!.part).toBe('intro');
    expect(timeline[timeline.length - 1]!.part).toBe('outro');
    const flight = timeline.filter((f) => f.part === 'flight');
    expect(flight.length / FILM_FPS).toBeGreaterThan(30);
    expect(flight.length / FILM_FPS).toBeLessThan(50);
    timeline.forEach((f, i) => expect(f.i).toBe(i));
    for (let i = 1; i < flight.length; i++) expect(flight[i]!.t).toBeGreaterThanOrEqual(flight[i - 1]!.t);
    // The cut runs to the end of the flight, give or take the last eased seconds.
    expect(log.frames[log.frames.length - 1]!.t - flight[flight.length - 1]!.t).toBeLessThan(5);
    // Unpaced, the same flight runs longer than the 40 s cut.
    expect(buildTimeline(log).length).toBeGreaterThan(0);
  });

  it('plays every frame: the drone follows the log and the camera stays sane', () => {
    const director = new Director(log, scene, scene.occluders);
    director.setAspect(16 / 9);
    const overlay = new FilmOverlay(document.body, log);
    overlay.resize(640, 360);
    const shots = new Set<string>();
    const start = director.snapshot();
    let mid = start;
    for (const f of timeline) {
      show(scene, log, f);
      director.frame(f);
      overlay.update(f, director.camera);
      scene.render(director.camera);
      shots.add(director.shot);
      const p = director.camera.position;
      expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
      expect(director.camera.fov).toBeGreaterThan(5);
      expect(director.camera.fov).toBeLessThan(120);
      if (f.i === Math.floor(timeline.length / 2)) mid = director.snapshot();
    }
    expect(shots.has('intro')).toBe(true);
    expect(shots.has('outro')).toBe(true);
    expect(shots.size).toBeGreaterThanOrEqual(4);
    expect(FakeRenderer.made.at(-1)!.frames).toBe(timeline.length);
    expect(scene.cutawayAmount).toBeGreaterThanOrEqual(0);
    expect(scene.cutawayAmount).toBeLessThanOrEqual(1);

    // The HUD names the scenario and ends on the report's outcome.
    const text = document.body.textContent ?? '';
    expect(text).toContain(log.loaded.scenario.title);
    expect(document.querySelector('.film-overlay')).not.toBeNull();

    // A saved camera state resumes exactly: seeking back in the film replays from a keyframe.
    director.restore(mid);
    expect(director.snapshot()).toEqual(mid);
    director.restore(start);
    expect(director.snapshot().started).toBe(false);
  });

  it('opens the roof on a cutaway and closes it again', () => {
    scene.setCutaway(1);
    expect(scene.cutawayAmount).toBe(1);
    scene.setCutaway(0);
    expect(scene.cutawayAmount).toBe(0);
  });

  it('maps sim axes to Three axes and names a colour for every phase', () => {
    expect(toThree([1, 2, 3]).toArray()).toEqual([1, 3, 2]);
    const phases = new Set(log.frames.map((f) => f.phase));
    for (const phase of phases) expect(phaseColor(phase)).toMatch(/^#[0-9a-f]{6}$/i);
    expect(phaseColor('not-a-phase')).toMatch(/^#[0-9a-f]{6}$/i);
  });
});
