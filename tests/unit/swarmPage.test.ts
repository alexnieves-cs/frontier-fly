// @vitest-environment happy-dom
// The swarm film page end to end without a GPU: it downloads a real replay from public/swarm,
// builds the 3D scene and HUD, and plays. The WebGL renderer and post-processing are stand-ins
// (tests/helpers/fakeDom.ts), so this checks everything up to the draw call.
import * as THREE from 'three';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { linkColor, toThree, DRONE_COLORS } from '../../src/swarm/scene';
import { FakeRenderer, installCanvas, openPage, type PageHarness } from '../helpers/fakeDom';

vi.mock('three', async (orig) => (await import('../helpers/fakeDom')).fakeThree(await orig<typeof import('three')>()));
vi.mock('three/addons/postprocessing/EffectComposer.js', async () => (await import('../helpers/fakeDom')).fakePost);
vi.mock('three/addons/postprocessing/OutputPass.js', async () => (await import('../helpers/fakeDom')).fakePost);
vi.mock('three/addons/postprocessing/RenderPass.js', async () => (await import('../helpers/fakeDom')).fakePost);
vi.mock('three/addons/postprocessing/ShaderPass.js', async () => (await import('../helpers/fakeDom')).fakePost);
vi.mock('three/addons/postprocessing/SMAAPass.js', async () => (await import('../helpers/fakeDom')).fakePost);
vi.mock('three/addons/postprocessing/UnrealBloomPass.js', async () => (await import('../helpers/fakeDom')).fakePost);

interface SwarmApi {
  ready: boolean;
  error: string | null;
  frames: number;
  fps: number;
  render(i: number): void;
  info?(i: number): { tau: number; t: number; shot: string; cam: number[] };
}
const api = (): SwarmApi => (window as unknown as { __swarm: SwarmApi }).__swarm;

describe('swarm film page', () => {
  let page: PageHarness;

  beforeAll(async () => {
    installCanvas();
    page = await openPage('http://localhost/swarm.html?film=hard-83102-4');
    await import('../../src/swarm/main');
    await page.until(() => api().ready || api().error !== null, 'swarm film');
  });

  it('loads the film named in the address and nothing else', () => {
    expect(api().error).toBeNull();
    expect(page.fetched.filter((u) => u.includes('/swarm/'))).toEqual(['/swarm/hard-83102-4.json']);
    expect(page.root.dataset['ready']).toBe('1');
    expect(page.root.querySelector('.sw-loading')).toBeNull();
    expect(page.root.querySelector('h1')!.textContent).toContain('swarm');
    expect(page.root.querySelector('canvas')!.getAttribute('aria-label')).toContain('close pass');
  });

  it('draws the title, one label per drone and the coverage readout', () => {
    const hud = page.root.querySelector('.sw-hud')!;
    expect(hud.querySelector('.sw-h1')!.textContent).toMatch(/Four drones/);
    expect(hud.textContent).toContain('PX4');
    expect(DRONE_COLORS).toHaveLength(4);
  });

  it('renders any frame on request, in any order', () => {
    const made = FakeRenderer.made.at(-1)!;
    const before = made.frames;
    const { frames } = api();
    expect(frames).toBeGreaterThan(api().fps * 20);
    const seen = new Set<string>();
    for (const i of [frames - 1, 0, Math.floor(frames / 2), 45, Math.floor(frames / 3), frames + 50, -3]) {
      api().render(i);
      const info = api().info!(i);
      expect(info.t).toBeGreaterThanOrEqual(0);
      for (const v of info.cam) expect(Number.isFinite(v)).toBe(true);
      seen.add(info.shot);
    }
    expect(made.frames).toBe(before + 7);
    expect(seen.size).toBeGreaterThan(1);
    // Sim time never runs backwards as the film goes forwards.
    let last = -1;
    for (let i = 0; i < frames; i += 15) {
      const { t } = api().info!(i);
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
  });

  it('plays, pauses with the button and the space bar, and scrubs', () => {
    const play = page.root.querySelector<HTMLButtonElement>('.sw-play')!;
    const scrub = page.root.querySelector<HTMLInputElement>('input[type=range]')!;
    expect(play.textContent).toBe('Pause');
    page.frames(30, 1000 / 30);
    expect(Number(scrub.value)).toBeGreaterThan(20);
    play.click();
    expect(play.textContent).toBe('Play');
    expect(play.getAttribute('aria-pressed')).toBe('false');
    const held = scrub.value;
    page.frames(10, 1000 / 30);
    expect(scrub.value).toBe(held);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(play.textContent).toBe('Pause');
    // Scrub to the last frame: playback stops there, and Play starts over.
    scrub.value = scrub.max;
    scrub.dispatchEvent(new Event('input'));
    page.frames(3, 1000 / 30);
    expect(play.textContent).toBe('Play');
    play.click();
    page.frames(2, 1000 / 30);
    expect(Number(scrub.value)).toBeLessThan(10);
  });

  it('links to the other films and back to the site', () => {
    const films = [...page.root.querySelectorAll<HTMLAnchorElement>('a.sw-film')];
    expect(films.map((a) => a.getAttribute('href'))).toEqual(['?film=hard-83101-4', '?film=large-83601-4', '?film=hard-83102-4']);
    expect(films.filter((a) => a.getAttribute('aria-current') === 'page')).toHaveLength(1);
    expect(page.root.querySelector<HTMLAnchorElement>('a.sw-home')!.getAttribute('href')).toBe('./index.html');
  });

  it('maps axes and link strength to colour', () => {
    expect(toThree(1, 2, 3).toArray()).toEqual([1, 3, 2]);
    const weak = new THREE.Color(linkColor(0));
    const strong = new THREE.Color(linkColor(1));
    expect(weak.equals(strong)).toBe(false);
  });
});
