/**
 * What a page shows when it cannot start: one screen for every page, saying what happened and what to do.
 * Without WebGL three.js throws "Error creating WebGL context", and without WebAssembly the physics engine
 * throws "WebAssembly is not defined"; neither tells a visitor anything, so both get a plain explanation.
 * A file that did not download gets a reload; anything else is a bug and gets a reload and a prefilled
 * report. All end with a way to still see the drone fly: the recorded flights in the README.
 * tests/e2e/browsers.spec.ts switches each browser feature off and checks every page says so.
 */

const README_URL = 'https://github.com/alexnieves-cs/frontier-fly#readme';
const ISSUES_URL = 'https://github.com/alexnieves-cs/frontier-fly/issues/new';

export const NO_WEBGL_TEXT =
  'This page draws its 3D view with WebGL, which this browser has turned off or does not support. ' +
  'Turning on hardware (graphics) acceleration in the browser settings and reloading usually fixes it.';

export const NO_WASM_TEXT =
  'This page runs its flight physics with WebAssembly, which this browser has turned off or does not support. ' +
  'Updating the browser, or turning off a strict security mode that blocks WebAssembly, usually fixes it.';

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isWebglError(error: unknown): boolean {
  return /webgl/i.test(errorMessage(error));
}

export function isWasmError(error: unknown): boolean {
  return /webassembly/i.test(errorMessage(error));
}

/** The browser lacks something the page needs (WebGL or WebAssembly), as opposed to a bug or a failed load. */
export function isUnsupportedBrowserError(error: unknown): boolean {
  return isWebglError(error) || isWasmError(error);
}

/** A file or code chunk did not arrive: offline, a flaky connection, or a deploy that replaced the files mid-visit. */
export function isLoadError(error: unknown): boolean {
  return /failed to fetch|dynamically imported module|importing a module script failed|networkerror|load failed|failed to load|http (?:4|5)\d\d|status (?:4|5)\d\d/i.test(errorMessage(error));
}

export type StartErrorKind = 'webgl' | 'wasm' | 'load' | 'bug';

export function startErrorKind(error: unknown): StartErrorKind {
  if (isWebglError(error)) return 'webgl';
  if (isWasmError(error)) return 'wasm';
  return isLoadError(error) ? 'load' : 'bug';
}

export const LOAD_TEXT = 'Part of this page did not download. Check the connection and reload the page.';
export const BUG_TEXT = 'This is a bug in the page, not in your browser. Reloading often gets past it; if it happens again, please report it.';

/** A prefilled GitHub issue: which page, what it said and which browser, nothing else. */
export function reportUrl(error: unknown, page = typeof location === 'undefined' ? '' : location.pathname, agent = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  const title = `Page error on ${page || 'the site'}: ${errorMessage(error).slice(0, 80)}`;
  const body = `**Page:** ${page}\n**Error:** ${errorMessage(error)}\n**Browser:** ${agent}\n\nWhat I did before it happened:\n`;
  return `${ISSUES_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

function action(note: HTMLElement, el: HTMLElement): void {
  note.append(' ', el);
}

/**
 * Fill `el` with the one error screen every page shows when it cannot start: what happened, then the
 * next step (reload, turn a browser feature on, or report a bug), then a way to still see the drone fly.
 * `lead` names what failed ("Could not build the film"); the error's own message follows it.
 */
export function showStartError(el: HTMLElement, error: unknown, lead = 'This page could not start'): void {
  const kind = startErrorKind(error);
  // One inline block, so pages whose boot box is a flex container keep the text and links together.
  const note = document.createElement('span');
  note.dataset.startError = kind;
  if (kind === 'webgl' || kind === 'wasm') note.dataset.unsupported = kind;
  note.setAttribute('role', 'alert');
  note.style.cssText = 'display:inline-block;max-width:36em;text-align:center;line-height:1.5';
  const next = kind === 'webgl' ? NO_WEBGL_TEXT : kind === 'wasm' ? NO_WASM_TEXT : kind === 'load' ? LOAD_TEXT : BUG_TEXT;
  note.textContent = kind === 'webgl' || kind === 'wasm' ? next : `${lead}: ${errorMessage(error)}. ${next}`;
  if (kind === 'load' || kind === 'bug') {
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.textContent = 'Reload';
    reload.addEventListener('click', () => location.reload());
    action(note, reload);
  }
  if (kind === 'bug') {
    const report = document.createElement('a');
    report.href = reportUrl(error);
    report.rel = 'noopener';
    report.target = '_blank';
    report.textContent = 'Report it';
    action(note, report);
  }
  const link = document.createElement('a');
  link.href = README_URL;
  link.textContent = 'Watch the recorded flights instead.';
  action(note, link);
  el.replaceChildren(note);
}
