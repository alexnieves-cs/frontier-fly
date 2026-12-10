import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { policyFromFile, type NormalizedPolicy } from '../mission/autonomy/policy';
import { SHIPPED_POLICY_URL } from '../rl/checkpoint';
import { DEFAULT_SCENARIO, isScenarioId, SCENARIOS, type ScenarioId } from '../mission/autonomy/scenarios';
import { buildTimeline, Director, FILM_FPS, type DirectorState, type FilmFrame } from './director';
import { recordFlight, sampleFlight, type FlightLog } from './flight';
import { fetchPx4Flight } from './px4Film';
import type { V3 } from '../mission/autonomy/contracts';
import { FilmOverlay } from './overlay';
import { FilmScene } from './scene';
import { prefetchPbrSet } from '../viz/textures';
import { isUnsupportedBrowserError, showStartError } from '../ui/startError';
import { prefersReducedMotion } from '../ui/siteNav';
import { readNumberIn } from '../shared/urlParams';

/** Width and height the film is composed at. The stage scales to fit the window. */
const STAGE_W = 1920;
const STAGE_H = 1080;

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    vignette: { value: 0.32 },
    lift: { value: new THREE.Vector3(0.0, 0.004, 0.012) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float vignette;
    uniform vec3 lift;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec2 d = vUv - 0.5;
      float v = 1.0 - vignette * smoothstep(0.18, 0.75, dot(d, d) * 1.6);
      vec3 col = c.rgb * v + lift * (1.0 - c.rgb);
      // Gentle S-curve for contrast.
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.18);
      gl_FragColor = vec4(col, c.a);
    }
  `,
};

export interface FilmApi {
  /** Camera frames the last `render` had to step through (1 when playing forward). */
  stepped?: number;
  ready: boolean;
  frames: number;
  fps: number;
  scenario: ScenarioId;
  /** Render film frame i (frames must be requested in order for the camera springs). */
  render(i: number): void;
  /**
   * Record mode only: draw the scene at frame i from a free camera (Three axes, metres), for
   * stills and look-development. Leaves the film's camera springs untouched.
   */
  still?(i: number, eye: [number, number, number], target: [number, number, number], fov?: number): void;
  /** Record mode only: building shells as [x, y, z, width, height, depth] in Three axes, to aim stills. */
  shells?: [number, number, number, number, number, number][];
  /** Record mode only: what each film frame shows, the mission phase or 'intro' / 'outro' (for scripts/media/story.mjs). */
  phases?: string[];
  /** Record mode only: no-fly polygons in sim x, y (Three x, z). */
  noFly?: [number, number][][];
  /** Hash of the flown frames, so frames rendered on different machines can be checked to come from the same flight. */
  digest?: string;
  error?: string;
  /** Latest progress state, so other scripts (the guided tour) can tell when the film is ready or failed. */
  status: FilmStatus;
}

/** FNV-1a over the JSON of the flown frames. */
function digestOf(value: unknown): string {
  const text = JSON.stringify(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

declare global {
  interface Window {
    __film?: FilmApi;
  }
}

async function shippedPolicy(): Promise<NormalizedPolicy | null> {
  try {
    const response = await fetch(SHIPPED_POLICY_URL);
    return response.ok ? policyFromFile(await response.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

export type FilmStatus = 'flying' | 'building' | 'ready' | 'error';

export interface FilmOptions {
  /**
   * Embed the film in a container on another page: no controls bar, the stage
   * fits the container instead of the window, playback starts on its own and
   * loops, and URL parameters are ignored.
   */
  embed?: boolean;
  /** Scenario to fly when embedded (the film page reads `?scenario=`). */
  scenario?: ScenarioId;
  /** Render scale when embedded. Defaults to 0.75, or 0.5 on narrow containers. */
  renderScale?: number;
  /** Progress callback, so an embedding page can show its own loading state. */
  onStatus?: (status: FilmStatus, message: string) => void;
}

export async function startFilm(root: HTMLElement, options: FilmOptions = {}): Promise<void> {
  const embed = options.embed === true;
  const params = new URLSearchParams(embed ? '' : location.search);
  const requested = embed ? (options.scenario ?? null) : params.get('scenario');
  const scenario: ScenarioId = isScenarioId(requested) ? requested : DEFAULT_SCENARIO;
  const recording = !embed && params.get('record') === '1';
  // Recording: render at `scale` x 1920x1080 (the HUD scales with it) and
  // optionally fit the flight into `length` seconds of film.
  const renderScale = recording
    ? Math.min(1, Math.max(0.25, Number(params.get('scale') ?? 1) || 1))
    : embed
      ? Math.min(1, Math.max(0.25, options.renderScale ?? (root.clientWidth < 700 ? 0.5 : 0.75)))
      : // The standalone film: no more pixels than the screen shows (a phone was rendering the full 1920x1080).
        Math.min(1, Math.max(0.5, (Math.max(window.innerWidth, window.innerHeight) * (window.devicePixelRatio || 1)) / STAGE_W));
  const flightSec = readNumberIn(params.get('length'), 0, 3600, 0) || undefined;
  const api: FilmApi = { ready: false, frames: 0, fps: FILM_FPS, scenario, status: 'flying', render: () => undefined };
  const status = (next: FilmStatus, message: string) => {
    api.status = next;
    options.onStatus?.(next, message);
  };
  window.__film = api;

  root.classList.add('film-root');
  if (recording) root.classList.add('film-recording');
  if (embed) root.classList.add('film-embed');
  if (!embed) {
    // The film is the whole page: one main landmark around the stage and its controls.
    root.setAttribute('role', 'main');
    // The title is drawn into the overlay; this gives the page a heading for screen readers.
    const heading = document.createElement('h1');
    heading.className = 'film-sr';
    heading.textContent = `Mission film: ${SCENARIOS.find((s) => s.id === scenario)?.title ?? scenario}`;
    root.appendChild(heading);
  }
  const stage = document.createElement('div');
  stage.className = 'film-stage';
  if (!embed) stage.dataset.tour = 'film-stage';
  stage.style.width = `${STAGE_W}px`;
  stage.style.height = `${STAGE_H}px`;
  root.appendChild(stage);
  const canvas = document.createElement('canvas');
  canvas.className = 'film-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '3D replay of a search-and-rescue mission flown by the autopilot');
  stage.appendChild(canvas);
  const loading = document.createElement('div');
  loading.className = 'film-loading';
  loading.textContent = !embed && params.get('px4') ? 'Loading the PX4 flight…' : 'Flying the mission headless…';
  stage.appendChild(loading);
  const fit = () => {
    const s = recording ? renderScale : embed ? embedScale(root) : Math.min(window.innerWidth / STAGE_W, (window.innerHeight - 64) / STAGE_H);
    // An embedded stage is centred on the container (see .film-embed in film.css).
    stage.style.transform = embed ? `translate(-50%, -50%) scale(${s})` : `scale(${s})`;
    // On a tall screen (a phone held upright) centre the film in the space above the controls.
    if (!embed && !recording) stage.style.marginTop = `${Math.max(0, (window.innerHeight - 64 - STAGE_H * s) / 2)}px`;
    root.style.setProperty('--stage-scale', String(s));
    root.classList.toggle('film-tiny', !recording && s < 0.42);
  };
  fit();
  if (embed) new ResizeObserver(fit).observe(root);
  else window.addEventListener('resize', fit);
  status('flying', loading.textContent);
  // The interior textures download while the mission flies headless; the scene picks them up when it builds.
  prefetchPbrSet(`${import.meta.env.BASE_URL}textures/`);

  try {
    // ?px4=<url>: replay a mission flown through PX4 SITL (scripts/px4/mission.ts --film) instead of flying one here.
    const px4Url = embed ? null : params.get('px4');
    const log = px4Url
      ? await fetchPx4Flight(new URL(px4Url, location.href).href)
      : await recordFlight(scenario, params.get('indoor') === 'frontier' ? null : await shippedPolicy());
    if (px4Url) {
      const heading = root.querySelector('h1.film-sr');
      if (heading) heading.textContent = `Mission film: ${log.loaded.scenario.title}`;
    }
    loading.textContent = 'Building the world…';
    status('building', loading.textContent);
    const scene = new FilmScene(canvas, log);
    scene.renderer.setPixelRatio(renderScale);
    scene.resize(STAGE_W, STAGE_H);
    await scene.load();
    const director = new Director(log, scene, scene.occluders);
    director.setAspect(STAGE_W / STAGE_H);
    const overlay = new FilmOverlay(stage, log);
    overlay.resize(STAGE_W, STAGE_H);
    const composer = new EffectComposer(scene.renderer);
    composer.setPixelRatio(renderScale);
    composer.setSize(STAGE_W, STAGE_H);
    composer.addPass(new RenderPass(scene.scene, director.camera));
    composer.addPass(new UnrealBloomPass(new THREE.Vector2(STAGE_W / 2, STAGE_H / 2), scene.night ? 0.55 : 0.22, 0.5, scene.night ? 0.62 : 0.88));
    composer.addPass(new OutputPass());
    composer.addPass(new ShaderPass(GradeShader));
    composer.addPass(new SMAAPass(STAGE_W * renderScale, STAGE_H * renderScale));
    const timeline = buildTimeline(log, flightSec);
    let cursor = -1;
    // The camera's state after every KEY_EVERY-th frame, so scrubbing backwards resumes from the nearest
    // one instead of replaying the whole film from frame 0 (seconds per drag event on a long flight).
    const KEY_EVERY = 30;
    const keys = new Map<number, DirectorState>();
    const start = director.snapshot();
    const step = (k: number) => {
      director.frame(timeline[k]!);
      if (k % KEY_EVERY === 0 && !keys.has(k)) keys.set(k, director.snapshot());
    };
    const show = (i: number) => {
      const target = Math.max(0, Math.min(timeline.length - 1, i));
      // The camera springs are stateful: replay any skipped frames without rendering them.
      if (target <= cursor) {
        let key = Math.floor((target - 1) / KEY_EVERY) * KEY_EVERY;
        while (key >= 0 && !keys.has(key)) key -= KEY_EVERY;
        director.restore(key >= 0 ? keys.get(key)! : start);
        cursor = key >= 0 ? key : -1;
      }
      api.stepped = target - cursor;
      for (let k = cursor + 1; k < target; k++) step(k);
      const f = timeline[target]!;
      step(target);
      apply(scene, log, f);
      composer.render();
      overlay.update(f, director.camera);
      cursor = target;
    };
    api.frames = timeline.length;
    api.render = show;
    if (recording) {
      api.digest = digestOf(log.frames);
      const free = new THREE.PerspectiveCamera(50, STAGE_W / STAGE_H, 0.05, 3000);
      const pass = composer.passes[0] as RenderPass;
      api.shells = scene.shellBounds();
      api.phases = timeline.map((f) => (f.part === 'flight' ? sampleFlight(log, f.t).frame.phase : f.part));
      api.noFly = log.loaded.world.outdoor.noFly.map((z) => z.polygon.map(([x, y]) => [x, y] as [number, number]));
      api.still = (i, eye, target, fov = 50) => {
        const f = timeline[Math.max(0, Math.min(timeline.length - 1, i))]!;
        apply(scene, log, f);
        free.fov = fov;
        free.position.set(...eye);
        free.lookAt(...target);
        free.updateProjectionMatrix();
        pass.camera = free;
        composer.render();
        pass.camera = director.camera;
        overlay.update(f, free);
      };
    }
    loading.remove();
    show(0);
    api.ready = true;
    root.dataset.ready = '1';
    status('ready', '');
    if (embed) autoplay(root, timeline, show);
    else if (!recording) controls(root, timeline, show, scenario, stage);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    api.error = message;
    if (isUnsupportedBrowserError(error)) showStartError(loading, error);
    else loading.textContent = `Could not build the film: ${message}`;
    status('error', message);
    console.error(error);
  }
}

/**
 * Scale for an embedded stage: cover the container when that crops little,
 * otherwise contain it so the HUD at the edges stays in frame.
 */
function embedScale(root: HTMLElement): number {
  const w = Math.max(1, root.clientWidth);
  const h = Math.max(1, root.clientHeight);
  const contain = Math.min(w / STAGE_W, h / STAGE_H);
  const cover = Math.max(w / STAGE_W, h / STAGE_H);
  return cover / contain <= 1.08 ? cover : contain;
}

/** Embedded playback: plays on its own, holds the report card, then loops. Pauses while hidden. */
function autoplay(root: HTMLElement, timeline: FilmFrame[], show: (i: number) => void): void {
  // Asked for less motion: hold one telling frame (the drone over the building) instead of looping the flight.
  if (prefersReducedMotion()) {
    show(Math.floor(timeline.length * 0.35));
    return;
  }
  const HOLD_SEC = 3;
  let visible = true;
  new IntersectionObserver((entries) => {
    visible = entries.some((e) => e.isIntersecting);
  }).observe(root);
  let frame = 0;
  let hold = 0;
  let last = performance.now();
  let acc = 0;
  const tick = (now: number) => {
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    if (visible && !document.hidden) {
      if (frame >= timeline.length - 1) {
        hold += dt;
        if (hold >= HOLD_SEC) {
          hold = 0;
          acc = 0;
          frame = 0;
          show(frame);
        }
      } else {
        acc += dt * FILM_FPS;
        const steps = Math.floor(acc);
        if (steps > 0) {
          acc -= steps;
          frame = Math.min(timeline.length - 1, frame + steps);
          show(frame);
        }
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function apply(scene: FilmScene, log: FlightLog, f: FilmFrame): void {
  const { frame, index, pos, yaw } = sampleFlight(log, f.t);
  // PX4 flights: EKF2's estimate interpolated between ticks like the truth, so the ring glides.
  let ekf: V3 | undefined;
  const a = frame.px4;
  const b = log.frames[index + 1]?.px4;
  if (a) {
    const next = log.frames[index + 1];
    const u = b && next && next.t > frame.t ? Math.max(0, Math.min(1, (f.t - frame.t) / (next.t - frame.t))) : 0;
    ekf = b ? [a.ekf[0] + (b.ekf[0] - a.ekf[0]) * u, a.ekf[1] + (b.ekf[1] - a.ekf[1]) * u, a.ekf[2] + (b.ekf[2] - a.ekf[2]) * u] : a.ekf;
  }
  scene.update({
    ...(a ? { px4: a, ekf } : {}),
    t: f.t,
    pos,
    yaw,
    vel: frame.vel,
    index,
    inside: frame.inside,
    coverage: frame.phase === 'coverage',
  });
}

function controls(root: HTMLElement, timeline: FilmFrame[], show: (i: number) => void, scenario: ScenarioId, stage: HTMLElement): void {
  const bar = document.createElement('div');
  bar.className = 'film-controls';
  root.appendChild(bar);
  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'film-play';
  bar.appendChild(play);
  const scrub = document.createElement('input');
  scrub.type = 'range';
  scrub.min = '0';
  scrub.max = String(timeline.length - 1);
  scrub.value = '0';
  scrub.className = 'film-scrub';
  scrub.setAttribute('aria-label', 'Mission time');
  bar.appendChild(scrub);
  const picker = document.createElement('div');
  picker.className = 'film-picker';
  for (const s of SCENARIOS) {
    const a = document.createElement('a');
    a.href = `?scenario=${s.id}`;
    a.textContent = s.title;
    if (s.id === scenario) a.setAttribute('aria-current', 'true');
    picker.appendChild(a);
  }
  bar.appendChild(picker);
  // Narrow screens hide the picker links; a select takes their place.
  const select = document.createElement('select');
  select.className = 'film-select';
  select.setAttribute('aria-label', 'Scenario');
  for (const s of SCENARIOS) select.add(new Option(s.title, s.id, false, s.id === scenario));
  select.addEventListener('change', () => location.assign(`?scenario=${select.value}`));
  bar.appendChild(select);
  const back = document.createElement('a');
  back.href = `demo.html?scenario=${scenario}`;
  back.className = 'film-link';
  back.textContent = 'Open in the mission console';
  bar.appendChild(back);
  const home = document.createElement('a');
  home.href = './index.html';
  home.className = 'film-link';
  home.textContent = 'Home';
  bar.appendChild(home);
  // On a stage too small for its HUD (film.css .film-tiny), the current phase as readable text.
  const caption = document.createElement('p');
  caption.className = 'film-caption';
  root.appendChild(caption);
  const showFrame = (i: number) => {
    show(i);
    const phase = stage.querySelector('.film-phase')?.textContent ?? '';
    if (caption.textContent !== phase) caption.textContent = phase;
  };

  // Asked for less motion: start paused; Play still runs the film.
  let playing = !prefersReducedMotion();
  let frame = 0;
  let last = performance.now();
  let acc = 0;
  const sync = () => {
    play.textContent = playing ? 'Pause' : 'Play';
    play.setAttribute('aria-pressed', String(playing));
  };
  play.addEventListener('click', () => {
    playing = !playing;
    if (frame >= timeline.length - 1) frame = 0;
    sync();
  });
  scrub.addEventListener('input', () => {
    frame = Number(scrub.value);
    showFrame(frame);
  });
  window.addEventListener('keydown', (e) => {
    // Space on a focused control (a button, a link, the tour card) belongs to that control.
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea, [contenteditable]')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      play.click();
    }
  });
  sync();
  showFrame(0);
  const tick = (now: number) => {
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    if (playing) {
      acc += dt * FILM_FPS;
      const steps = Math.floor(acc);
      if (steps > 0) {
        acc -= steps;
        frame = Math.min(timeline.length - 1, frame + steps);
        showFrame(frame);
        scrub.value = String(frame);
        if (frame >= timeline.length - 1) {
          playing = false;
          sync();
        }
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
