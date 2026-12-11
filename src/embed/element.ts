// <frontier-fly-player>: a flight in any web page with two lines (docs/EMBED.md).
//
//   <script type="module" src="https://alexnieves-cs.github.io/frontier-fly/embed.js"></script>
//   <frontier-fly-player task="hard" seed="91001" pilot="planner-view"></frontier-fly-player>
//
// The element puts the player (embed.html) in an iframe beside the script and speaks the message API
// (protocol.ts) to it, so a page steers it with methods (play, pause, seek) and listens for DOM events
// (ready, timeupdate, ended, error). A `src` replay is fetched by the host page, with the host's own access to
// it, and handed to the player as bytes: the player itself never fetches from another site.
//
// Nothing here runs at import time but the definitions: the class is made by definePlayer(), so importing this
// module in Node or a worker is harmless.
import { embedMessage, readEmbedEvent, type EmbedCommand, type EmbedEvent, type EmbedFlightInfo } from './protocol';

export const PLAYER_TAG = 'frontier-fly-player';

/** Attributes the element reads. A change after it starts reloads the flight. */
export const PLAYER_ATTRIBUTES = ['track', 'task', 'seed', 'pilot', 'src', 'speed', 'paused', 'controls', 'player'] as const;

/** The player element's own methods and state, for TypeScript hosts. */
export interface FrontierFlyPlayerElement extends HTMLElement {
  play(): void;
  pause(): void;
  /** Jump to this many simulated seconds from take-off. */
  seek(t: number): void;
  /** Playback rate, 0.25 to 16. */
  speed: number;
  readonly currentTime: number;
  readonly duration: number;
  readonly playing: boolean;
  /** The flight on show, once `ready` has fired. */
  readonly flight: EmbedFlightInfo | null;
  /** The scored episode, once `ended` has fired on a flight that has one. */
  readonly episode: Record<string, unknown> | null;
}

/** The DOM events the element fires; each CustomEvent's `detail` is the player's message. */
export interface FrontierFlyPlayerEventMap {
  ready: CustomEvent<Extract<EmbedEvent, { type: 'ready' }>>;
  timeupdate: CustomEvent<Extract<EmbedEvent, { type: 'time' }>>;
  ended: CustomEvent<Extract<EmbedEvent, { type: 'ended' }>>;
  error: CustomEvent<Extract<EmbedEvent, { type: 'error' }>>;
}

const EVENT_NAME: Record<EmbedEvent['type'], keyof FrontierFlyPlayerEventMap> = { ready: 'ready', time: 'timeupdate', ended: 'ended', error: 'error' };

/** The player page's address next to a script URL (embed.js sits beside embed.html). */
export function playerUrl(scriptUrl: string, attrs: Partial<Record<(typeof PLAYER_ATTRIBUTES)[number], string | null>>): string {
  const url = new URL(attrs.player ?? 'embed.html', scriptUrl);
  if (attrs.src) url.searchParams.set('wait', '1');
  else {
    for (const k of ['track', 'task', 'seed', 'pilot'] as const) if (attrs[k]) url.searchParams.set(k, attrs[k]!);
  }
  if (attrs.speed) url.searchParams.set('speed', attrs.speed);
  if (attrs.paused != null && attrs.paused !== 'false') url.searchParams.set('paused', '1');
  if (attrs.controls === 'none' || attrs.controls === 'false') url.searchParams.set('controls', '0');
  return url.href;
}

/**
 * Define `<frontier-fly-player>` in this window (once; later calls return the same class). `scriptUrl` is where
 * the player page lives next to: embed.js passes its own URL. Returns the element class.
 */
export function definePlayer(scriptUrl: string, tag = PLAYER_TAG): CustomElementConstructor {
  const existing = customElements.get(tag);
  if (existing) return existing;

  class FrontierFlyPlayer extends HTMLElement implements FrontierFlyPlayerElement {
    static get observedAttributes(): readonly string[] {
      return PLAYER_ATTRIBUTES;
    }
    #frame: HTMLIFrameElement | null = null;
    #origin = '';
    #queue: EmbedCommand[] = [];
    #loaded = false;
    #time: Extract<EmbedEvent, { type: 'time' }> | null = null;
    #flight: EmbedFlightInfo | null = null;
    #episode: Record<string, unknown> | null = null;
    #rate = 1;
    #fetch: AbortController | null = null;
    #onMessage = (event: MessageEvent) => {
      if (!this.#frame || event.source !== this.#frame.contentWindow || event.origin !== this.#origin) return;
      const msg = readEmbedEvent(event.data);
      if (!msg) return;
      // The player says something as soon as it listens; commands wait for that, not for the frame's load
      // event, which can come before the player's script runs.
      if (!this.#loaded) {
        this.#loaded = true;
        for (const cmd of this.#queue.splice(0)) this.#post(cmd);
      }
      if (msg.type === 'time') {
        this.#time = msg;
        this.#rate = msg.rate;
      } else if (msg.type === 'ready') {
        this.#flight = { source: msg.source, metadata: msg.metadata, duration: msg.duration, complete: msg.complete };
      } else if (msg.type === 'ended') {
        this.#episode = msg.episode;
        this.#flight = { source: msg.source, metadata: msg.metadata, duration: msg.duration, complete: msg.complete };
      }
      this.dispatchEvent(new CustomEvent(EVENT_NAME[msg.type], { detail: msg }));
    };

    connectedCallback(): void {
      window.addEventListener('message', this.#onMessage);
      if (!this.shadowRoot) {
        const root = this.attachShadow({ mode: 'open' });
        const style = document.createElement('style');
        style.textContent =
          ':host{display:block;position:relative;width:100%;aspect-ratio:16/10;min-height:200px;background:#05080b;border-radius:10px;overflow:hidden}' +
          ':host([hidden]){display:none}iframe{position:absolute;inset:0;width:100%;height:100%;border:0;display:block}';
        root.append(style);
      }
      this.#mount();
    }

    disconnectedCallback(): void {
      window.removeEventListener('message', this.#onMessage);
      this.#fetch?.abort();
    }

    attributeChangedCallback(name: string, before: string | null, after: string | null): void {
      if (before === after || !this.isConnected || !this.#frame) return;
      if (name === 'speed' && after) {
        this.speed = Number(after);
        return;
      }
      this.#mount();
    }

    #attrs() {
      return Object.fromEntries(PLAYER_ATTRIBUTES.map((k) => [k, this.getAttribute(k)])) as Record<(typeof PLAYER_ATTRIBUTES)[number], string | null>;
    }

    #mount(): void {
      const root = this.shadowRoot!;
      this.#frame?.remove();
      this.#fetch?.abort();
      this.#loaded = false;
      this.#queue = [];
      this.#time = null;
      this.#flight = null;
      this.#episode = null;
      const attrs = this.#attrs();
      const src = playerUrl(scriptUrl, attrs);
      this.#origin = new URL(src).origin;
      const frame = document.createElement('iframe');
      frame.title = this.getAttribute('title') ?? 'Drone flight player (frontier-fly)';
      frame.loading = 'lazy';
      frame.referrerPolicy = 'no-referrer';
      frame.allow = '';
      frame.src = src;
      this.#frame = frame;
      root.append(frame);
      if (attrs.src) void this.#loadReplay(attrs.src);
    }

    async #loadReplay(src: string): Promise<void> {
      const ctl = new AbortController();
      this.#fetch = ctl;
      try {
        const url = new URL(src, document.baseURI);
        const res = await fetch(url, { signal: ctl.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bytes = await res.arrayBuffer();
        if (ctl.signal.aborted) return;
        this.#send({ type: 'load', source: { kind: 'replay', bytes, name: decodeURIComponent(url.pathname.split('/').pop() ?? '') } });
      } catch (error) {
        if (ctl.signal.aborted) return;
        const message = `The flight log ${src} did not download: ${error instanceof Error ? error.message : String(error)}`;
        this.dispatchEvent(new CustomEvent('error', { detail: { type: 'error', message } }));
      }
    }

    #post(cmd: EmbedCommand): void {
      const target = this.#frame?.contentWindow;
      if (!target) return;
      const transfer = cmd.type === 'load' && cmd.source.kind === 'replay' ? [cmd.source.bytes] : [];
      target.postMessage(embedMessage(cmd), this.#origin, transfer);
    }

    #send(cmd: EmbedCommand): void {
      if (this.#loaded) this.#post(cmd);
      else this.#queue.push(cmd);
    }

    play(): void {
      this.#send({ type: 'play' });
    }
    pause(): void {
      this.#send({ type: 'pause' });
    }
    seek(t: number): void {
      if (Number.isFinite(t)) this.#send({ type: 'seek', t });
    }
    get speed(): number {
      return this.#rate;
    }
    set speed(rate: number) {
      if (!Number.isFinite(rate) || rate <= 0) return;
      this.#rate = Math.min(16, Math.max(0.25, rate));
      this.#send({ type: 'speed', rate: this.#rate });
    }
    get currentTime(): number {
      return this.#time?.t ?? 0;
    }
    get duration(): number {
      return this.#time?.duration ?? this.#flight?.duration ?? 0;
    }
    get playing(): boolean {
      return this.#time?.playing ?? false;
    }
    get flight(): EmbedFlightInfo | null {
      return this.#flight;
    }
    get episode(): Record<string, unknown> | null {
      return this.#episode;
    }
  }

  customElements.define(tag, FrontierFlyPlayer);
  return FrontierFlyPlayer;
}
