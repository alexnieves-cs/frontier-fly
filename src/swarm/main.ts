import './swarm.css';
import { FILMS, FPS, STAGE_H, STAGE_W, type SwarmApi } from './config';
import { fetchSwarm } from './film';
import { isUnsupportedBrowserError, showStartError } from '../ui/startError';

async function start(root: HTMLElement): Promise<void> {
  const params = new URLSearchParams(location.search);
  const filmId = FILMS.some((f) => f.id === params.get('film')) ? params.get('film')! : FILMS[0]!.id;
  const recording = params.get('record') === '1';
  const renderScale = recording ? Math.min(1, Math.max(0.25, Number(params.get('scale') ?? 1) || 1)) : Math.min(1.5, window.devicePixelRatio || 1);
  const api: SwarmApi = { ready: false, error: null, frames: 0, fps: FPS, render: () => undefined };
  window.__swarm = api;
  root.classList.add('sw-root');
  root.setAttribute('role', 'main');
  if (recording) root.classList.add('sw-recording');
  const stage = document.createElement('div');
  stage.className = 'sw-stage';
  stage.style.width = `${STAGE_W}px`;
  stage.style.height = `${STAGE_H}px`;
  root.appendChild(stage);
  // The page's heading for assistive tech; the film draws its own title on screen.
  const h1 = document.createElement('h1');
  h1.className = 'sw-sr-only';
  h1.textContent = 'Drone swarm, PX4 in the loop';
  root.appendChild(h1);
  const canvas = document.createElement('canvas');
  canvas.className = 'sw-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `Replay of a PX4 team flight in 3D: ${FILMS.find((f) => f.id === filmId)!.label}`);
  stage.appendChild(canvas);
  // The 40 m film is a 0.6 MB replay (160 kB gzipped) and a software-GL browser can take many seconds to compile the
  // scene, so the loader says which step it is on and how much of the replay has arrived. Only the
  // film being shown is fetched; the others load when their link is followed.
  const loading = document.createElement('div');
  loading.className = 'sw-loading';
  loading.setAttribute('role', 'status');
  loading.setAttribute('aria-live', 'polite');
  const loadingText = document.createElement('p');
  loadingText.className = 'sw-loading-text';
  const bar = document.createElement('div');
  bar.className = 'sw-loading-bar';
  const fill = document.createElement('div');
  fill.className = 'sw-loading-fill';
  bar.appendChild(fill);
  loading.append(loadingText, bar);
  stage.appendChild(loading);
  const step = (text: string, share: number | null) => {
    loadingText.textContent = text;
    bar.classList.toggle('is-busy', share === null);
    fill.style.width = share === null ? '' : `${Math.round(Math.min(1, share) * 100)}%`;
  };
  const filmLabel = FILMS.find((f) => f.id === filmId)!.label;
  step(`Loading the flight · ${filmLabel}`, 0);

  const fit = () => {
    const s = recording ? renderScale : Math.min(window.innerWidth / STAGE_W, (window.innerHeight - 56) / STAGE_H);
    stage.style.transform = `scale(${s})`;
    if (!recording) stage.style.marginTop = `${Math.max(0, (window.innerHeight - 56 - STAGE_H * s) / 2)}px`;
  };
  fit();
  window.addEventListener('resize', fit);

  // The replay and the 3D player (three.js and the scene code) download side by side; the film is
  // built once both are here.
  try {
    const replay = fetchSwarm(new URL(`./swarm/${filmId}.json`, location.href).href, (loaded, total) => {
      const mb = (loaded / 1e6).toFixed(1);
      // Gzip makes the reported total the compressed size, so hold the bar short of full until done.
      step(`Loading the flight · ${filmLabel} · ${mb} MB`, total ? Math.min(0.95, loaded / total) * 0.6 : null);
    });
    const [bundle, { play }] = await Promise.all([replay, import('./player')]);
    await play({ root, stage, canvas, loading, step, api, bundle, params, recording, renderScale, filmId });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    api.error = message;
    step(`Could not build the film: ${message}`, 0);
    if (isUnsupportedBrowserError(error)) showStartError(loadingText, error);
    loading.classList.add('is-error');
  }
}

const root = document.querySelector('#app');
if (root instanceof HTMLElement) void start(root);
