// @vitest-environment happy-dom
// <frontier-fly-player> (src/embed/element.ts) in a DOM test environment: it puts the player in an iframe next
// to its script, holds commands until the player speaks, accepts only the player's own messages and turns
// them into DOM events. The real thing in a browser, end to end, is tests/e2e/embed.spec.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { definePlayer, type FrontierFlyPlayerElement } from '../../src/embed/element';
import { embedMessage, EMBED_PROTOCOL } from '../../src/embed/protocol';

const SCRIPT = 'http://127.0.0.1:9/site/embed.js';

function mount(attrs: Record<string, string> = {}): { el: FrontierFlyPlayerElement; frame: HTMLIFrameElement; posted: unknown[] } {
  definePlayer(SCRIPT);
  const el = document.createElement('frontier-fly-player') as FrontierFlyPlayerElement;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.body.append(el);
  const frame = el.shadowRoot!.querySelector('iframe')!;
  const posted: unknown[] = [];
  Object.defineProperty(frame, 'contentWindow', { value: { postMessage: (m: unknown, origin: string) => posted.push({ m, origin }) }, configurable: true });
  return { el, frame, posted };
}

const fromPlayer = (frame: HTMLIFrameElement, data: unknown, origin = 'http://127.0.0.1:9') =>
  window.dispatchEvent(new MessageEvent('message', { data, origin, source: frame.contentWindow as unknown as Window }));

// happy-dom does not load iframe pages and complains on the console for each one, so the frames here keep
// their address in a data attribute instead of src.
beforeEach(() => {
  vi.spyOn(HTMLIFrameElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLIFrameElement, v: string) {
    this.dataset.testSrc = v;
  });
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('<frontier-fly-player>', () => {
  it('loads the player next to its script with the flight in the link', () => {
    const { frame } = mount({ track: 'hard', task: 'large', seed: '93001', pilot: 'planner-view' });
    expect(frame.dataset.testSrc).toBe('http://127.0.0.1:9/site/embed.html?track=hard&task=large&seed=93001&pilot=planner-view');
    expect(frame.title).toMatch(/Drone flight player/);
  });

  it('holds commands until the player speaks, then sends them to its origin only', () => {
    const { el, frame, posted } = mount();
    el.play();
    el.seek(4);
    el.speed = 99;
    expect(posted).toEqual([]);
    fromPlayer(frame, embedMessage({ type: 'time', t: 0, duration: 0, complete: false, playing: false, rate: 1, progress: null }));
    expect(posted).toEqual([
      { m: { protocol: EMBED_PROTOCOL, v: 1, type: 'play' }, origin: 'http://127.0.0.1:9' },
      { m: { protocol: EMBED_PROTOCOL, v: 1, type: 'seek', t: 4 }, origin: 'http://127.0.0.1:9' },
      { m: { protocol: EMBED_PROTOCOL, v: 1, type: 'speed', rate: 16 }, origin: 'http://127.0.0.1:9' },
    ]);
    el.pause();
    expect(posted).toHaveLength(4);
  });

  it('turns the player messages into events and state, ignoring anyone else', () => {
    const { el, frame } = mount();
    const seen: string[] = [];
    for (const n of ['ready', 'timeupdate', 'ended', 'error']) el.addEventListener(n, (e) => seen.push(`${n}:${JSON.stringify((e as CustomEvent).detail.type)}`));
    const info = { source: 'live' as const, metadata: { task: 'room' }, duration: 46, complete: true };
    // Another origin, or a message that is not the protocol: ignored.
    fromPlayer(frame, embedMessage({ type: 'ready', ...info }), 'https://evil.example');
    fromPlayer(frame, { type: 'ready', ...info });
    window.dispatchEvent(new MessageEvent('message', { data: embedMessage({ type: 'ready', ...info }), origin: 'http://127.0.0.1:9', source: window }));
    expect(seen).toEqual([]);
    fromPlayer(frame, embedMessage({ type: 'ready', ...info }));
    fromPlayer(frame, embedMessage({ type: 'time', t: 46, duration: 46, complete: true, playing: false, rate: 2, progress: 0.95 }));
    fromPlayer(frame, embedMessage({ type: 'ended', ...info, episode: { coverage: 0.95 } }));
    fromPlayer(frame, embedMessage({ type: 'error', message: 'x' }));
    expect(seen).toEqual(['ready:"ready"', 'timeupdate:"time"', 'ended:"ended"', 'error:"error"']);
    expect(el.flight).toEqual(info);
    expect(el.episode).toEqual({ coverage: 0.95 });
    expect(el.currentTime).toBe(46);
    expect(el.duration).toBe(46);
    expect(el.speed).toBe(2);
    expect(el.playing).toBe(false);
  });

  it('fetches a src replay in the page and hands the bytes over', async () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(bytes));
    const { frame, posted } = mount({ src: '/logs/flight.mcap' });
    expect(frame.dataset.testSrc).toBe('http://127.0.0.1:9/site/embed.html?wait=1');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    fromPlayer(frame, embedMessage({ type: 'time', t: 0, duration: 0, complete: false, playing: false, rate: 1, progress: null }));
    const load = posted[0] as { m: { type: string; source: { kind: string; name: string; bytes: ArrayBuffer } } };
    expect(load.m.type).toBe('load');
    expect(load.m.source.kind).toBe('replay');
    expect(load.m.source.name).toBe('flight.mcap');
    expect(new Uint8Array(load.m.source.bytes)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('reloads on a changed flight attribute and is defined once', () => {
    const { el } = mount({ seed: '82001' });
    el.setAttribute('seed', '82002');
    expect(el.shadowRoot!.querySelectorAll('iframe')).toHaveLength(1);
    expect(el.shadowRoot!.querySelector('iframe')!.dataset.testSrc).toContain('seed=82002');
    expect(definePlayer('http://other/embed.js')).toBe(customElements.get('frontier-fly-player'));
  });
});
