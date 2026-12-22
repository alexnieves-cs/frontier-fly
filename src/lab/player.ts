/**
 * The report's replays: the failing flight beside the same flight in calm conditions, drawn from above.
 *
 * `mountReplays` is written to stand alone: a downloaded report carries its source text (render.ts), so it may
 * use nothing from this module or any other, only its arguments and the browser. Drawing only, so Math is fine.
 */
import type { LabReport } from './report';
import type { LabScene } from './scene';
import type { LabFlight, Trace } from './flight';

export interface ReplayOptions {
  /** Flies a flight again when the report holds no replay of it. Left out in a downloaded report. */
  fly?: (condition: string, seed: number) => Promise<{ trace: Trace; scene: LabScene }>;
}

export interface ReplayPlayer {
  /** Show a flight; resolves when it is on screen, false when there is no replay of it. */
  show(condition: string, seed: number): Promise<boolean>;
  destroy(): void;
}

/** What the player reads of a report. */
export type ReplayData = Pick<LabReport, 'flights' | 'scenes' | 'replays' | 'seeds' | 'building'>;

export function mountReplays(root: HTMLElement, report: ReplayData, labels: Record<string, string>, opts: ReplayOptions = {}): ReplayPlayer {
  const box = root.querySelector<HTMLElement>('[data-player]')!;
  const q = <T extends HTMLElement>(s: string): T => box.querySelector<T>(s)!;
  const views = [...box.querySelectorAll<HTMLElement>('[data-view]')];
  const range = q<HTMLInputElement>('[data-scrub]');
  const playButton = q<HTMLButtonElement>('[data-play]');
  const clock = q('[data-clock]');
  const note = q('[data-note]');
  const key = (c: string, s: number): string => c + ':' + s;
  const flightOf = new Map<string, LabFlight>(report.flights.map((f) => [key(f.condition, f.seed), f]));
  const found = new Map<string, { trace: Trace; scene: LabScene }>();
  const brought = report.building.kind === 'brought';
  for (const r of report.replays) {
    const scene = report.scenes.find((s) => brought || s.seed === r.seed);
    if (scene) found.set(key(r.condition, r.seed), { trace: r.trace, scene });
  }
  let shown: { flight: LabFlight; trace: Trace; scene: LabScene; canvas: HTMLCanvasElement }[] = [];
  let t = 0;
  let end = 1;
  let begin = 0;
  let speed = 1;
  let playing = false;
  let last = 0;
  let raf = 0;
  let wanted = '';
  let gone = false;

  const what = (f: LabFlight): string =>
    f.crashed ? 'Crashed at ' + f.seconds.toFixed(1) + ' s' : f.returned ? 'Came back, ' + Math.round(f.seen * 100) + '% seen' : f.missed && f.missed.why === 'shut-in' ? 'Shut in by a door' : 'Ended ' + f.homeM.toFixed(1) + ' m from take-off';

  const drawOne = (v: (typeof shown)[number]): void => {
    const c = v.canvas;
    const g = c.getContext('2d');
    if (!g) return;
    const css = c.clientWidth || 480;
    const s = v.scene;
    const high = Math.max(160, Math.min(560, (css * s.d) / s.w));
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (c.width !== Math.round(css * dpr) || c.height !== Math.round(high * dpr)) {
      c.width = Math.round(css * dpr);
      c.height = Math.round(high * dpr);
      c.style.height = high + 'px';
    }
    const k = Math.min(css / s.w, high / s.d);
    const ox = (css - s.w * k) / 2;
    const oy = (high + s.d * k) / 2;
    const X = (x: number): number => ox + x * k;
    const Y = (y: number): number => oy - y * k;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0b141b';
    g.fillRect(0, 0, css, high);
    for (const b of s.boxes) {
      g.save();
      g.translate(X(b[0]!), Y(b[1]!));
      g.rotate(-b[4]! / 100);
      g.fillStyle = b[5] ? '#3a4a56' : '#8fa3b0';
      g.fillRect((-b[2]! * k) / 2, (-b[3]! * k) / 2, Math.max(1, b[2]! * k), Math.max(1, b[3]! * k));
      g.restore();
    }
    const T = v.trace;
    const n = T.p.length / 4;
    const at = Math.min(t, T.end);
    // The last sample is the end of the flight, which need not fall on the sample grid.
    let i = Math.min(n - 1, Math.floor(at / T.dt + 1e-6));
    if (i === n - 1 && at < T.end) i = Math.max(0, n - 2);
    const t0 = i * T.dt;
    const t1 = i + 1 >= n - 1 ? T.end : (i + 1) * T.dt;
    const mix = i + 1 < n && t1 > t0 ? Math.max(0, Math.min(1, (at - t0) / (t1 - t0))) : 0;
    const lerp = (a: number[], stride: number, o: number): number => a[i * stride + o]! + ((a[(i + 1) * stride + o] ?? a[i * stride + o]!) - a[i * stride + o]!) * mix;
    for (const d of T.d ?? []) {
      if (at < d[4]!) continue;
      g.fillStyle = '#ffd166';
      const w = Math.max(3, 2 * d[2]! * k);
      const h = Math.max(3, 2 * d[3]! * k);
      g.fillRect(X(d[0]!) - w / 2, Y(d[1]!) - h / 2, w, h);
    }
    const line = (upTo: number, colour: string, width: number): void => {
      g.beginPath();
      g.moveTo(X(T.p[0]!), Y(T.p[1]!));
      for (let j = 1; j <= upTo; j++) g.lineTo(X(T.p[j * 4]!), Y(T.p[j * 4 + 1]!));
      if (upTo === i) g.lineTo(X(lerp(T.p, 4, 0)), Y(lerp(T.p, 4, 1)));
      g.strokeStyle = colour;
      g.lineWidth = width;
      g.lineJoin = 'round';
      g.stroke();
    };
    line(n - 1, 'rgba(86,224,255,0.18)', 1);
    line(i, '#56e0ff', 2);
    // Take-off.
    g.beginPath();
    g.arc(X(T.p[0]!), Y(T.p[1]!), 5, 0, 7);
    g.strokeStyle = '#eef4f7';
    g.lineWidth = 1.5;
    g.stroke();
    for (let p = 0; p < (T.walkers ?? 0); p++) {
      const stride = 2 * T.walkers!;
      g.beginPath();
      g.arc(X(lerp(T.w!, stride, 2 * p)), Y(lerp(T.w!, stride, 2 * p + 1)), Math.max(4, 25 * k), 0, 7);
      g.fillStyle = '#ffd166';
      g.fill();
    }
    const x = X(lerp(T.p, 4, 0));
    const y = Y(lerp(T.p, 4, 1));
    if (T.e) {
      const ex = X(lerp(T.e, 2, 0));
      const ey = Y(lerp(T.e, 2, 1));
      if (Math.hypot(ex - x, ey - y) > 6) {
        g.beginPath();
        g.setLineDash([3, 3]);
        g.moveTo(x, y);
        g.lineTo(ex, ey);
        g.moveTo(ex + 6, ey);
        g.arc(ex, ey, 6, 0, 7);
        g.strokeStyle = '#c9a7ff';
        g.lineWidth = 1.5;
        g.stroke();
        g.setLineDash([]);
      }
    }
    if (v.flight.crashed && at >= T.end) {
      g.strokeStyle = '#ff5d73';
      g.lineWidth = 4;
      g.beginPath();
      g.moveTo(x - 8, y - 8);
      g.lineTo(x + 8, y + 8);
      g.moveTo(x + 8, y - 8);
      g.lineTo(x - 8, y + 8);
      g.stroke();
    } else {
      g.save();
      g.translate(x, y);
      g.rotate(-T.p[i * 4 + 3]! / 100);
      g.beginPath();
      g.moveTo(9, 0);
      g.lineTo(-6, 6);
      g.lineTo(-3, 0);
      g.lineTo(-6, -6);
      g.closePath();
      g.fillStyle = '#ffffff';
      g.fill();
      g.restore();
    }
  };

  const draw = (): void => {
    for (const v of shown) drawOne(v);
    range.value = String(t);
    clock.textContent = t.toFixed(1) + ' s of ' + end.toFixed(1) + ' s';
    range.setAttribute('aria-valuetext', clock.textContent);
  };
  const setPlaying = (on: boolean): void => {
    playing = on && !gone;
    playButton.textContent = playing ? 'Pause' : 'Play';
    cancelAnimationFrame(raf);
    if (playing) {
      last = performance.now();
      raf = requestAnimationFrame(tick);
    }
  };
  const tick = (now: number): void => {
    t = Math.min(end, t + ((now - last) / 1000) * speed);
    last = now;
    draw();
    if (t >= end) setPlaying(false);
    else if (playing) raf = requestAnimationFrame(tick);
  };

  const get = async (c: string, s: number): Promise<{ trace: Trace; scene: LabScene } | null> => {
    const had = found.get(key(c, s));
    if (had || !opts.fly) return had ?? null;
    const flown = await opts.fly(c, s);
    found.set(key(c, s), flown);
    return flown;
  };

  const show = async (c: string, s: number): Promise<boolean> => {
    const id = key(c, s);
    const f = flightOf.get(id);
    if (!f) return false;
    wanted = id;
    setPlaying(false);
    note.textContent = found.has(id) ? '' : 'Flying it again…';
    try {
      const calm = c === 'calm' ? undefined : flightOf.get(key('calm', s));
      const main = await get(c, s);
      const twin = calm ? await get('calm', s) : null;
      if (gone || wanted !== id) return false;
      if (!main) {
        note.textContent = 'This report has no replay of that flight.';
        return false;
      }
      box.hidden = false;
      const pairs = [{ f, r: main }, ...(calm && twin ? [{ f: calm, r: twin }] : [])];
      shown = views.slice(0, pairs.length).map((el, i) => {
        const p = pairs[i]!;
        el.hidden = false;
        el.querySelector('[data-title]')!.textContent = (labels[p.f.condition] ?? p.f.condition) + (i ? ', the same flight' : '');
        el.querySelector('[data-result]')!.textContent = what(p.f);
        const canvas = el.querySelector('canvas')!;
        canvas.setAttribute('aria-label', (labels[p.f.condition] ?? p.f.condition) + ', flight ' + (s - report.seeds.base + 1) + ', from above. ' + what(p.f) + '.');
        return { flight: p.f, trace: p.r.trace, scene: p.r.scene, canvas };
      });
      for (const el of views.slice(pairs.length)) el.hidden = true;
      end = f.crashed ? main.trace.end : Math.max(...shown.map((v) => v.trace.end));
      range.max = String(end);
      // A crash opens on its last ten seconds; the start is one drag away.
      begin = f.crashed ? Math.max(0, end - 10) : 0;
      t = begin;
      q('[data-heading]').textContent = 'Flight ' + (s - report.seeds.base + 1) + ': ' + (labels[c] ?? c).toLowerCase();
      note.textContent = f.crash ? f.crash.evidence : f.missed ? f.missed.evidence : '';
      for (const b of root.querySelectorAll('[data-flight]')) {
        if (b.getAttribute('data-flight') === id) b.setAttribute('aria-current', 'true');
        else b.removeAttribute('aria-current');
      }
      draw();
      setPlaying(!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches));
      return true;
    } catch (e) {
      if (wanted === id) note.textContent = 'That flight could not be flown again: ' + (e instanceof Error ? e.message : String(e));
      return false;
    }
  };

  const onClick = (e: Event): void => {
    const el = e.target instanceof Element ? e.target.closest('[data-flight]') : null;
    if (!el) return;
    const [c, s] = el.getAttribute('data-flight')!.split(':');
    void show(c!, Number(s)).then((ok) => {
      if (ok) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  };
  const onResize = (): void => draw();
  root.addEventListener('click', onClick);
  playButton.addEventListener('click', () => {
    if (!playing && t >= end) t = begin;
    setPlaying(!playing);
  });
  range.addEventListener('input', () => {
    setPlaying(false);
    t = Number(range.value);
    draw();
  });
  q('[data-speed]').addEventListener('change', (e) => {
    speed = Number((e.target as HTMLSelectElement).value);
  });
  window.addEventListener('resize', onResize);
  const rank = (f: LabFlight): number => (f.crashed ? 0 : f.returned ? 2 : 1);
  const first = report.replays.map((r) => flightOf.get(key(r.condition, r.seed))!).sort((a, b) => rank(a) - rank(b) || Number(a.condition === 'calm') - Number(b.condition === 'calm'))[0];
  if (first) {
    // The report opens on the moment it went wrong, standing still.
    void show(first.condition, first.seed).then((ok) => {
      setPlaying(false);
      if (!ok) return;
      t = first.crashed ? end : 0;
      draw();
    });
  }
  return {
    show,
    destroy() {
      gone = true;
      setPlaying(false);
      root.removeEventListener('click', onClick);
      window.removeEventListener('resize', onResize);
    },
  };
}
