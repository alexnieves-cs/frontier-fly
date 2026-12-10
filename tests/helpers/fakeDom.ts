// Stand-ins for the browser pieces a DOM test environment does not have: a 2D canvas context that
// accepts every drawing call, and a WebGL renderer that counts frames instead of drawing them.
// With these the page and scene code runs in a unit test and its DOM and scene graph can be checked.
import type * as THREE from 'three';

/** The real Texture class, handed over by fakeThree so this file never imports the module it replaces. */
let Texture: typeof THREE.Texture;

/** Every call a fake 2D context received, by method name. */
export type DrawLog = Map<string, number>;

const GRADIENT = { addColorStop(): void {} };

/** A 2D context that records what was called and returns blank pixels, gradients and text sizes. */
export function fakeContext2d(canvas: unknown, log: DrawLog = new Map()): CanvasRenderingContext2D {
  const state: Record<string, unknown> = { canvas };
  const pixels = (w: number, h: number) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h });
  const methods: Record<string, (...args: never[]) => unknown> = {
    measureText: (text: string) => ({ width: String(text).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    createLinearGradient: () => GRADIENT,
    createRadialGradient: () => GRADIENT,
    createConicGradient: () => GRADIENT,
    createPattern: () => ({}),
    getImageData: (_x: number, _y: number, w: number, h: number) => pixels(w, h),
    createImageData: (w: number, h: number) => pixels(w, h),
    getLineDash: () => [],
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    isPointInPath: () => false,
  };
  return new Proxy(state, {
    get(target, prop) {
      if (typeof prop !== 'string') return undefined;
      if (prop in target) return target[prop];
      return (...args: never[]) => {
        log.set(prop, (log.get(prop) ?? 0) + 1);
        return methods[prop]?.(...args);
      };
    },
    set(target, prop, value) {
      if (typeof prop === 'string') target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

/**
 * Give every canvas in the test document a fake 2D context (one per canvas, as in a browser).
 * Returns the shared call log.
 */
export function installCanvas(): DrawLog {
  const log: DrawLog = new Map();
  const contexts = new WeakMap<object, CanvasRenderingContext2D>();
  const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
  proto['getContext'] = function getContext(this: HTMLCanvasElement, kind: string): unknown {
    if (kind !== '2d') return null;
    let ctx = contexts.get(this);
    if (!ctx) contexts.set(this, (ctx = fakeContext2d(this, log)));
    return ctx;
  };
  proto['toDataURL'] = () => 'data:image/png;base64,';
  proto['toBlob'] = (done: (blob: Blob) => void) => done(new Blob([]));
  return log;
}

/** The parts of THREE.WebGLRenderer the scene code touches, with the drawing left out. */
export class FakeRenderer {
  static made: FakeRenderer[] = [];
  readonly domElement: HTMLCanvasElement;
  readonly shadowMap = { enabled: false, type: 0, needsUpdate: false, autoUpdate: true };
  readonly capabilities = { getMaxAnisotropy: () => 1, isWebGL2: true };
  readonly info = { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } };
  outputColorSpace = '';
  toneMapping = 0;
  toneMappingExposure = 1;
  localClippingEnabled = false;
  autoClear = true;
  frames = 0;
  disposed = false;
  lastCamera: THREE.Camera | null = null;
  private w = 300;
  private h = 150;

  constructor(opts: { canvas?: HTMLCanvasElement } = {}) {
    this.domElement = opts.canvas ?? document.createElement('canvas');
    FakeRenderer.made.push(this);
  }

  setPixelRatio(): void {}
  getPixelRatio(): number {
    return 1;
  }
  setSize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    this.domElement.width = w;
    this.domElement.height = h;
  }
  getSize(out: THREE.Vector2): THREE.Vector2 {
    return out.set(this.w, this.h);
  }
  getDrawingBufferSize(out: THREE.Vector2): THREE.Vector2 {
    return out.set(this.w, this.h);
  }
  render(_scene: THREE.Object3D, camera: THREE.Camera): void {
    this.frames++;
    this.lastCamera = camera;
  }
  compile(): void {}
  compileAsync(): Promise<void> {
    return Promise.resolve();
  }
  clear(): void {}
  setClearColor(): void {}
  setViewport(): void {}
  setScissor(): void {}
  setScissorTest(): void {}
  setRenderTarget(): void {}
  getRenderTarget(): null {
    return null;
  }
  setAnimationLoop(): void {}
  readRenderTargetPixels(): void {}
  getContext(): Record<string, never> {
    return {};
  }
  dispose(): void {
    this.disposed = true;
  }
}

/** PMREMGenerator without a GPU: hands back an empty environment texture. */
export class FakePmrem {
  fromScene(): { texture: THREE.Texture; dispose(): void } {
    return { texture: new Texture(), dispose() {} };
  }
  compileEquirectangularShader(): void {}
  dispose(): void {}
}

/** TextureLoader that answers on the next microtask: a blank texture, or a failure when `fail` is set. */
export class FakeTextureLoader {
  static fail = false;
  static urls: string[] = [];
  load(url: string, onLoad?: (t: THREE.Texture) => void, _onProgress?: unknown, onError?: (e: unknown) => void): THREE.Texture {
    const tex = new Texture();
    FakeTextureLoader.urls.push(url);
    queueMicrotask(() => (FakeTextureLoader.fail ? onError?.(new Error(`no file: ${url}`)) : onLoad?.(tex)));
    return tex;
  }
  loadAsync(url: string): Promise<THREE.Texture> {
    return new Promise((resolve, reject) => this.load(url, resolve, undefined, reject));
  }
  setPath(): this {
    return this;
  }
}

/**
 * The `three` module with the GPU-bound classes swapped for the fakes above. Use as
 * `vi.mock('three', async (orig) => fakeThree(await orig()))`.
 */
export function fakeThree<T extends object>(actual: T): T {
  Texture = (actual as unknown as typeof THREE).Texture;
  return { ...actual, WebGLRenderer: FakeRenderer, PMREMGenerator: FakePmrem, TextureLoader: FakeTextureLoader };
}

/** Post-processing passes without a GPU. Use for each `three/addons/postprocessing/*.js` module a page imports. */
export const fakePost = (() => {
  class Pass {
    enabled = true;
    uniforms: Record<string, { value: unknown }> = {};
    camera: unknown = null;
    constructor(...args: unknown[]) {
      const shader = args[0] as { uniforms?: Record<string, { value: unknown }> } | undefined;
      if (shader && typeof shader === 'object' && shader.uniforms) this.uniforms = shader.uniforms;
      if (args.length > 1) this.camera = args[1];
    }
    setSize(): void {}
    dispose(): void {}
  }
  class EffectComposer {
    static renders = 0;
    readonly passes: Pass[] = [];
    constructor(readonly renderer: FakeRenderer) {}
    addPass(pass: Pass): void {
      this.passes.push(pass);
    }
    setSize(): void {}
    setPixelRatio(): void {}
    render(): void {
      EffectComposer.renders++;
      this.renderer.frames++;
    }
    dispose(): void {}
  }
  return { EffectComposer, RenderPass: Pass, ShaderPass: Pass, OutputPass: Pass, SMAAPass: Pass, UnrealBloomPass: Pass };
})();

/** A wheel event with a pointer position (the DOM test environment's WheelEvent has none). */
export function wheelEvent(deltaY: number, clientX: number, clientY: number): WheelEvent {
  const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clientX', { value: clientX });
  Object.defineProperty(event, 'clientY', { value: clientY });
  return event;
}

export interface PageHarness {
  /** The page's mount point, `<div id="app">`. */
  root: HTMLElement;
  /** Every URL the page fetched, in order. */
  fetched: string[];
  /** Every file the page offered as a download (a click on a link with a `download` name). */
  downloads: { name: string; text: string }[];
  /** Run `n` animation frames, `stepMs` apart on the page's clock (performance.now follows it). */
  frames(n?: number, stepMs?: number): void;
  /** Let pending promises and zero-delay timers run until `done()` holds (or throw after ~5 s). */
  until(done: () => boolean, what?: string): Promise<void>;
}

/**
 * A blank page at `url` for a page module to start on: the mount point every HTML file has, a
 * fetch that serves files from public/ (the build's static root), animation frames that advance
 * only when the test says so, and the few browser APIs a DOM test environment lacks.
 */
export async function openPage(
  url: string,
  opts: {
    reducedMotion?: boolean;
    body?: string;
    size?: { width: number; height: number };
    keepStorage?: boolean;
    /** Extra files the page can fetch, by path (for example a flight the test recorded). */
    files?: Record<string, string>;
  } = {},
): Promise<PageHarness> {
  const { readFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const win = window as unknown as Window & { happyDOM?: { setURL(u: string): void } };
  win.happyDOM?.setURL(url);
  document.head.innerHTML = '';
  document.body.innerHTML = opts.body ?? '<div id="app" data-ready="0"></div>';
  const fetched: string[] = [];
  const types: Record<string, string> = { json: 'application/json', bin: 'application/octet-stream', svg: 'image/svg+xml', txt: 'text/plain' };
  const serve = async (input: unknown): Promise<Response> => {
    const href = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : (input as { url: string }).url, location.href);
    fetched.push(href.pathname + href.search);
    const extra = opts.files?.[href.pathname];
    if (extra != null) return new Response(extra, { status: 200, headers: { 'content-type': 'application/json' } });
    try {
      const data = await readFile(join(process.cwd(), 'public', decodeURIComponent(href.pathname)));
      const ext = href.pathname.split('.').pop() ?? '';
      return new Response(new Uint8Array(data), { status: 200, headers: { 'content-type': types[ext] ?? 'application/octet-stream', 'content-length': String(data.length) } });
    } catch {
      return new Response('not found', { status: 404, statusText: 'Not Found' });
    }
  };
  const g = globalThis as Record<string, unknown>;
  g['fetch'] = serve;
  (window as unknown as Record<string, unknown>)['fetch'] = serve;

  // Layout: a DOM test environment lays nothing out, so every element reports the same box.
  const size = opts.size ?? { width: 960, height: 600 };
  const box = { x: 0, y: 0, left: 0, top: 0, right: size.width, bottom: size.height, width: size.width, height: size.height, toJSON: () => ({}) };
  const elementProto = HTMLElement.prototype as unknown as Record<string, unknown>;
  elementProto['getBoundingClientRect'] = () => box;
  elementProto['setPointerCapture'] = () => {};
  elementProto['releasePointerCapture'] = () => {};
  elementProto['hasPointerCapture'] = () => false;
  elementProto['scrollIntoView'] = () => {};
  for (const [name, value] of [['clientWidth', size.width], ['clientHeight', size.height], ['offsetWidth', size.width], ['offsetHeight', size.height]] as const) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value });
  }
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: size.width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: size.height });
  if (!opts.keepStorage) {
    sessionStorage.clear();
    localStorage.clear();
  }

  // Downloads: keep what the page hands to a download link instead of navigating to it.
  const downloads: { name: string; text: string }[] = [];
  const blobs = new Map<string, Blob>();
  URL.createObjectURL = (blob: Blob): string => {
    const href = `blob:test/${blobs.size + 1}`;
    blobs.set(href, blob);
    return href;
  };
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement): void {
    const href = this.getAttribute('href') ?? '';
    const blob = blobs.get(href);
    if (!this.hasAttribute('download') || !blob) return;
    const entry = { name: this.getAttribute('download') ?? '', text: '' };
    downloads.push(entry);
    void blob.text().then((text) => (entry.text = text));
  };

  // One clock for animation frames and performance.now, so page code that mixes them sees steady time.
  let clock = Math.ceil(performance.now()) + 1000;
  performance.now = () => clock;
  let queue: { id: number; cb: FrameRequestCallback }[] = [];
  let nextId = 1;
  const raf = (cb: FrameRequestCallback): number => {
    queue.push({ id: nextId, cb });
    return nextId++;
  };
  const caf = (id: number): void => {
    queue = queue.filter((q) => q.id !== id);
  };
  // `new Option(text, value, defaultSelected, selected)`, which the DOM test environment leaves out.
  const option = function Option(text = '', value?: string, defaultSelected = false, selected = false): HTMLOptionElement {
    const node = document.createElement('option');
    node.textContent = text;
    if (value != null) node.value = value;
    if (defaultSelected) node.setAttribute('selected', '');
    if (selected) node.selected = true;
    return node;
  };
  for (const target of [g, window as unknown as Record<string, unknown>]) {
    if (typeof target['Option'] !== 'function') target['Option'] = option;
    target['requestAnimationFrame'] = raf;
    target['cancelAnimationFrame'] = caf;
    target['matchMedia'] = (query: string) => ({
      matches: Boolean(opts.reducedMotion) && query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    });
    // Reports once, a moment after observe(), the way a browser reports the first layout.
    target['ResizeObserver'] = class {
      constructor(private readonly cb: (entries: { target: Element; contentRect: { width: number; height: number } }[]) => void) {}
      observe(target: Element): void {
        queueMicrotask(() => this.cb([{ target, contentRect: { width: size.width, height: size.height } }]));
      }
      unobserve(): void {}
      disconnect(): void {}
    };
    target['IntersectionObserver'] = class {
      constructor(private readonly cb: (entries: { isIntersecting: boolean; target: Element; intersectionRatio: number }[]) => void) {}
      observe(target: Element): void {
        queueMicrotask(() => this.cb([{ isIntersecting: true, target, intersectionRatio: 1 }]));
      }
      unobserve(): void {}
      disconnect(): void {}
    };
  }
  const frames = (n = 1, stepMs = 1000 / 60): void => {
    for (let i = 0; i < n; i++) {
      const batch = queue;
      queue = [];
      clock += stepMs;
      for (const q of batch) q.cb(clock);
    }
  };
  const until = async (done: () => boolean, what = 'page'): Promise<void> => {
    for (let i = 0; i < 500; i++) {
      if (done()) return;
      frames(1);
      await new Promise((resolve) => setTimeout(resolve, i < 50 ? 0 : 10));
    }
    throw new Error(`${what} was not ready in time`);
  };
  return { root: document.querySelector('#app') as HTMLElement, fetched, downloads, frames, until };
}
