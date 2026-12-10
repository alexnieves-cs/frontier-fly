/**
 * What a page shows when it cannot start. Without WebGL three.js throws "Error creating WebGL context",
 * and without WebAssembly the physics engine throws "WebAssembly is not defined"; neither tells a visitor
 * anything, so both get a plain explanation and a way to still see the drone fly: the recorded flights in
 * the README. tests/e2e/browsers.spec.ts switches each feature off and checks every page says so.
 */

const README_URL = 'https://github.com/alexnieves-cs/frontier-fly#readme';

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

/** Fill `el` with the reason the page could not start. */
export function showStartError(el: HTMLElement, error: unknown): void {
  if (!isUnsupportedBrowserError(error)) {
    el.textContent = errorMessage(error);
    return;
  }
  // One inline block, so pages whose boot box is a flex container keep the text and link together.
  const note = document.createElement('span');
  note.dataset.unsupported = isWebglError(error) ? 'webgl' : 'wasm';
  note.style.cssText = 'display:inline-block;max-width:36em;text-align:center;line-height:1.5';
  note.textContent = `${isWebglError(error) ? NO_WEBGL_TEXT : NO_WASM_TEXT} `;
  const link = document.createElement('a');
  link.href = README_URL;
  link.textContent = 'Watch the recorded flights instead.';
  note.append(link);
  el.replaceChildren(note);
}
