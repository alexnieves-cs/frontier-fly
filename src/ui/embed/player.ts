// The embed player page (embed.html, docs/EMBED.md): one flight on a 2D canvas with play, pause, a scrubber and
// a speed menu, driven by its URL or by the message API (src/embed/protocol.ts) from the page that embeds it.
//
// URL: ?track=&task=&seed=&pilot= fly live (the default is the planner on the room task's first test seed, the
// scoreboard's flight); ?replay=<path> plays a flight log served by this site; ?wait=1 shows nothing until the
// host sends `load`. Also ?speed= (0.25 to 16), ?paused=1 and ?controls=0.
import { bounds, drawPlayer, fitView, poseAt, type PlayerCanvas, type View } from '../../embed/flight-view';
import { parseReplay, type EmbedFlight } from '../../embed/flight';
import type { LiveWorkerMessage } from '../../embed/live';
import { embedMessage, readEmbedCommand, type EmbedCommand, type EmbedEvent, type EmbedFlightInfo, type EmbedLiveSource, type EmbedSource } from '../../embed/protocol';
import { readNumberIn, readSeed } from '../../shared/urlParams';

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8, 16];
const TIME_EVENT_MS = 250;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const clock = (s: number): string => {
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${r.toString().padStart(2, '0')}`;
};

/** The source a player URL names, or null to wait for the host. */
export function sourceFromParams(params: URLSearchParams, here: string): EmbedSource | { kind: 'url'; url: string } | null {
  if (params.get('wait') === '1') return null;
  const replay = params.get('replay');
  if (replay !== null) {
    let url: URL;
    try {
      url = new URL(replay, here);
    } catch {
      throw new Error('The replay link is not a valid address.');
    }
    // The page's Content Security Policy only lets it fetch this site's own files. A replay from anywhere else
    // goes through <frontier-fly-player src=...>, which fetches it in the host page and hands the bytes over.
    if (url.origin !== new URL(here).origin) throw new Error('A replay link must point at a file on this site. To play a file from your own site, use <frontier-fly-player src="..."> (docs/EMBED.md).');
    return { kind: 'url', url: url.href };
  }
  const live: EmbedLiveSource = { kind: 'live' };
  const track = params.get('track');
  if (track && /^[a-z0-9-]{1,32}$/.test(track)) live.track = track;
  const task = params.get('task');
  const pilot = params.get('pilot');
  if (task && /^[a-z0-9-]{1,32}$/.test(task)) live.task = task;
  if (pilot && /^[a-z0-9-]{1,32}$/.test(pilot)) live.pilot = pilot;
  const seed = readSeed(params.get('seed'), 0);
  if (seed > 0) live.seed = seed;
  return live;
}

export function startPlayer(root: HTMLElement, params: URLSearchParams): void {
  const embedded = window.parent !== window;
  const send = (event: EmbedEvent) => {
    if (embedded) window.parent.postMessage(embedMessage(event), '*');
    root.dispatchEvent(new CustomEvent('ffe-event', { detail: event }));
  };

  const stage = el('div', 'ffe-stage');
  const canvas = el('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Top-down view of the drone flight');
  const caption = el('div', 'ffe-caption');
  const brand = el('a', 'ffe-brand', 'frontier-fly ↗');
  brand.href = new URL('./', location.href).href;
  brand.target = '_blank';
  brand.rel = 'noopener';
  const status = el('div', 'ffe-status');
  status.setAttribute('role', 'status');
  stage.append(canvas, caption, brand, status);

  const bar = el('div', 'ffe-bar');
  const playBtn = el('button', undefined, 'Play');
  playBtn.type = 'button';
  const scrub = el('input');
  scrub.type = 'range';
  scrub.min = '0';
  scrub.max = '0';
  scrub.step = '0.05';
  scrub.value = '0';
  scrub.setAttribute('aria-label', 'Flight time');
  const time = el('span', 'ffe-time', '0:00 / 0:00');
  const score = el('span', 'ffe-score');
  score.title = 'The task score so far';
  const speedSel = el('select');
  speedSel.setAttribute('aria-label', 'Playback speed');
  for (const s of SPEEDS) speedSel.add(new Option(`${s}×`, String(s)));
  bar.append(playBtn, scrub, time, score, speedSel);
  bar.hidden = params.get('controls') === '0';
  root.replaceChildren(stage, bar);

  const ctx = canvas.getContext('2d') as unknown as PlayerCanvas | null;
  let flight: EmbedFlight | null = null;
  let info: EmbedFlightInfo | null = null;
  let complete = false;
  let t = 0;
  let rate = readNumberIn(params.get('speed'), 0.25, 16, 1);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let playing = params.get('paused') !== '1' && !(reduced && params.get('autoplay') !== '1');
  let endedSent = false;
  let view: View | null = null;
  let size = { w: 0, h: 0, dpr: 1 };
  let lastFrame = 0;
  let lastTimeEvent = 0;
  let worker: Worker | null = null;
  let loadId = 0;
  let viewFrames = 0;
  speedSel.value = String(SPEEDS.reduce((a, b) => (Math.abs(b - rate) < Math.abs(a - rate) ? b : a)));

  const duration = () => (flight?.frames.length ? flight.frames[flight.frames.length - 1]!.t : 0);
  const progressAt = (): number | null => {
    if (!flight) return null;
    const i = Math.max(0, Math.min(flight.frames.length - 1, poseAt(flight.frames, t)?.frame ?? 0));
    return flight.frames[i]?.progress ?? null;
  };
  const flightInfo = (): EmbedFlightInfo => ({ source: info?.source ?? 'live', metadata: { ...(flight?.metadata ?? {}) }, duration: duration(), complete });

  const sendTime = () => {
    lastTimeEvent = performance.now();
    send({ type: 'time', t, duration: duration(), complete, playing, rate, progress: progressAt() });
  };

  const setStatus = (text: string, kind: 'info' | 'error' = 'info') => {
    status.textContent = text;
    status.dataset.kind = kind;
  };

  const fail = (message: string) => {
    worker?.terminate();
    worker = null;
    playing = false;
    setStatus(message, 'error');
    send({ type: 'error', message });
    root.dataset.ready = '1';
    refreshControls();
  };

  const refreshCaption = () => {
    const m = flight?.metadata ?? {};
    caption.replaceChildren();
    const who = m.pilot ?? m.pilotId;
    if (who) caption.append(el('strong', undefined, who));
    const parts = [m.taskLabel ?? m.task, m.seed ? `seed ${m.seed}` : undefined].filter(Boolean);
    if (parts.length) caption.append(document.createTextNode(`${who ? ' · ' : ''}${parts.join(' · ')}`));
  };

  const refreshControls = () => {
    const d = duration();
    playBtn.textContent = playing ? 'Pause' : t >= d && complete && d > 0 ? 'Replay' : 'Play';
    playBtn.setAttribute('aria-pressed', String(playing));
    playBtn.disabled = !flight;
    scrub.disabled = !flight;
    scrub.max = String(d);
    scrub.value = String(Math.min(t, d));
    time.textContent = `${clock(t)} / ${clock(d)}${complete ? '' : '…'}`;
    const p = progressAt();
    score.textContent = p === null ? '' : `${(p * 100).toFixed(0)}%`;
  };

  const resize = () => {
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    size = { w: Math.max(1, r.width), h: Math.max(1, r.height), dpr };
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    view = null;
  };
  new ResizeObserver(resize).observe(stage);
  resize();

  const draw = () => {
    if (!ctx || !flight) return;
    // A live flight's extent grows as it flies: refit while frames arrive (cheap: boxes dominate and do not change).
    if (!view || viewFrames !== flight.frames.length) {
      view = fitView(bounds(flight), size.w, size.h, 18);
      viewFrames = flight.frames.length;
    }
    drawPlayer(ctx, flight, t, view, size.w, size.h, size.dpr);
  };

  const tick = (now: number) => {
    const dt = lastFrame ? Math.min(0.1, (now - lastFrame) / 1000) : 0;
    lastFrame = now;
    if (flight) {
      const d = duration();
      if (playing) {
        t = Math.min(d, t + dt * rate);
        if (complete && t >= d) {
          playing = false;
          if (!endedSent) {
            endedSent = true;
            sendTime();
            send({ type: 'ended', ...flightInfo(), episode: flight.episode });
          }
        }
      }
      if (complete || flight.frames.length) setStatus(playing && !complete && t >= d ? 'Flying…' : '');
      draw();
      refreshControls();
      if (playing && now - lastTimeEvent > TIME_EVENT_MS) sendTime();
    }
    requestAnimationFrame(tick);
  };

  const begin = (next: EmbedFlight, source: 'live' | 'replay', isComplete: boolean) => {
    flight = next;
    complete = isComplete;
    t = 0;
    endedSent = false;
    view = null;
    info = { source, metadata: { ...next.metadata }, duration: 0, complete: isComplete };
    refreshCaption();
  };

  const announceReady = () => {
    send({ type: 'ready', ...flightInfo() });
    sendTime();
    root.dataset.ready = '1';
  };

  const loadLive = (source: EmbedLiveSource) => {
    const id = ++loadId;
    worker?.terminate();
    setStatus('Starting the simulator…');
    worker = new Worker(new URL('../../embed/live.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = (e) => fail(`The simulator stopped: ${e.message || 'unknown error'}`);
    worker.onmessage = (event: MessageEvent<LiveWorkerMessage>) => {
      if (id !== loadId) return;
      const m = event.data;
      if (m.type === 'start') {
        begin({ boxes: m.boxes, frames: [], log: [], scan: m.scan, metadata: m.metadata, episode: null }, 'live', false);
        setStatus('Flying…');
      } else if (m.type === 'frames' && flight) {
        const first = flight.frames.length === 0;
        for (const f of m.frames) flight.frames.push(f);
        if (first) {
          draw();
          announceReady();
        }
      } else if (m.type === 'done' && flight) {
        flight.episode = m.episode;
        flight.log = m.log;
        complete = true;
        worker?.terminate();
        worker = null;
        sendTime();
      } else if (m.type === 'error') {
        fail(m.message);
      }
    };
    worker.postMessage(source);
  };

  const loadReplay = async (bytes: Uint8Array, name?: string) => {
    const id = ++loadId;
    worker?.terminate();
    worker = null;
    setStatus(`Reading ${name ?? 'the flight log'}…`);
    try {
      const next = await parseReplay(bytes);
      if (id !== loadId) return;
      if (name && !next.metadata.name) next.metadata.name = name;
      begin(next, 'replay', true);
      setStatus('');
      draw();
      announceReady();
    } catch (error) {
      if (id === loadId) fail(error instanceof Error ? error.message : String(error));
    }
  };

  const load = (source: EmbedSource | { kind: 'url'; url: string }) => {
    if (source.kind === 'live') loadLive(source);
    else if (source.kind === 'replay') void loadReplay(new Uint8Array(source.bytes), source.name);
    else {
      const id = ++loadId;
      setStatus('Downloading the flight log…');
      fetch(source.url)
        .then((r) => {
          if (!r.ok) throw new Error(`The flight log did not download (HTTP ${r.status}).`);
          return r.arrayBuffer();
        })
        .then((buf) => {
          if (id === loadId) void loadReplay(new Uint8Array(buf), decodeURIComponent(source.url.split('/').pop() ?? ''));
        })
        .catch((error: unknown) => {
          if (id === loadId) fail(error instanceof Error ? error.message : String(error));
        });
    }
  };

  const seek = (to: number) => {
    t = Math.max(0, Math.min(duration(), to));
    if (t < duration()) endedSent = false;
    sendTime();
  };

  const play = () => {
    if (!flight) return;
    if (complete && t >= duration()) seek(0);
    playing = true;
    sendTime();
  };
  const pause = () => {
    playing = false;
    sendTime();
  };

  const run = (cmd: EmbedCommand) => {
    switch (cmd.type) {
      case 'play':
        return play();
      case 'pause':
        return pause();
      case 'seek':
        return seek(cmd.t);
      case 'speed':
        rate = Math.min(16, Math.max(0.25, cmd.rate));
        speedSel.value = String(SPEEDS.reduce((a, b) => (Math.abs(b - rate) < Math.abs(a - rate) ? b : a)));
        return sendTime();
      case 'load':
        playing = params.get('paused') !== '1';
        return load(cmd.source);
      case 'hello':
        if (flight && root.dataset.ready === '1') send({ type: 'ready', ...flightInfo() });
        return sendTime();
    }
  };

  // Commands come from the page that embeds the player (any page may: they only steer playback). The player
  // never reads anything else from its host, and posts only flight data back.
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    const cmd = readEmbedCommand(event.data);
    if (cmd) run(cmd);
  });

  playBtn.addEventListener('click', () => (playing ? pause() : play()));
  scrub.addEventListener('input', () => seek(Number(scrub.value)));
  speedSel.addEventListener('change', () => run({ type: 'speed', rate: Number(speedSel.value) }));
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) return;
    if (e.key === ' ' || e.key === 'k') {
      e.preventDefault();
      if (playing) pause();
      else play();
    } else if (e.key === 'ArrowRight') seek(t + 5);
    else if (e.key === 'ArrowLeft') seek(t - 5);
  });

  requestAnimationFrame(tick);
  // The first message tells the host the player is listening (the element queues commands until then).
  sendTime();
  try {
    const source = sourceFromParams(params, location.href);
    if (source) load(source);
    else {
      setStatus('Waiting for a flight…');
      root.dataset.ready = '1';
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
