// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { BUG_TEXT, errorMessage, isLoadError, isUnsupportedBrowserError, isWasmError, isWebglError, LOAD_TEXT, NO_WEBGL_TEXT, reportUrl, showStartError, startErrorKind } from '../../src/ui/startError';

describe('start errors', () => {
  it('recognises three.js failing to get a WebGL context', () => {
    expect(isWebglError(new Error('Error creating WebGL context.'))).toBe(true);
    expect(isWebglError('Error creating WebGL context.')).toBe(true);
    expect(isUnsupportedBrowserError(new Error('Error creating WebGL context.'))).toBe(true);
  });

  it('recognises a browser without WebAssembly', () => {
    expect(isWasmError(new ReferenceError('WebAssembly is not defined'))).toBe(true);
    expect(isWebglError(new ReferenceError('WebAssembly is not defined'))).toBe(false);
    expect(isUnsupportedBrowserError('ReferenceError: WebAssembly is not defined')).toBe(true);
  });

  it('leaves other failures to show their own message', () => {
    expect(isWebglError(new Error('Failed to fetch plans.json'))).toBe(false);
    expect(isUnsupportedBrowserError(new Error('Failed to fetch plans.json'))).toBe(false);
    expect(errorMessage(new Error('Failed to fetch plans.json'))).toBe('Failed to fetch plans.json');
  });

  it('tells a failed download from a bug', () => {
    for (const m of ['Failed to fetch dynamically imported module: /assets/film-x.js', 'TypeError: Failed to fetch', 'Importing a module script failed.', 'NetworkError when attempting to fetch resource.', 'Load failed', 'plans.json: HTTP 404']) {
      expect(isLoadError(new Error(m)), m).toBe(true);
      expect(startErrorKind(new Error(m))).toBe('load');
    }
    expect(startErrorKind(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe('bug');
    expect(startErrorKind(new Error('Error creating WebGL context.'))).toBe('webgl');
    expect(startErrorKind('WebAssembly is not defined')).toBe('wasm');
  });

  it('prefills a report with the page, the error and the browser only', () => {
    const url = new URL(reportUrl(new Error('boom'), '/frontier-fly/film.html', 'TestBrowser/1'));
    expect(url.origin + url.pathname).toBe('https://github.com/alexnieves-cs/frontier-fly/issues/new');
    expect(url.searchParams.get('title')).toBe('Page error on /frontier-fly/film.html: boom');
    expect(url.searchParams.get('body')).toContain('**Error:** boom');
    expect(url.searchParams.get('body')).toContain('**Browser:** TestBrowser/1');
  });

  it('shows one screen: what happened, the next step, and a way to still watch', () => {
    const el = document.createElement('div');
    showStartError(el, new TypeError('x is undefined'), 'Could not build the film');
    const note = el.querySelector<HTMLElement>('[data-start-error]')!;
    expect(note.dataset.startError).toBe('bug');
    expect(note.getAttribute('role')).toBe('alert');
    expect(note.dataset.unsupported).toBeUndefined();
    expect(note.textContent).toContain(`Could not build the film: x is undefined. ${BUG_TEXT}`);
    expect(note.querySelector('button')!.textContent).toBe('Reload');
    expect(note.querySelector<HTMLAnchorElement>('a[href*="issues/new"]')!.textContent).toBe('Report it');
    expect(note.querySelector<HTMLAnchorElement>('a[href$="#readme"]')).not.toBeNull();

    showStartError(el, new Error('Failed to fetch dynamically imported module'));
    expect(el.querySelectorAll('[data-start-error]')).toHaveLength(1);
    expect(el.textContent).toContain(`This page could not start: Failed to fetch dynamically imported module. ${LOAD_TEXT}`);
    expect(el.querySelector('button')).not.toBeNull();
    expect(el.querySelector('a[href*="issues/new"]')).toBeNull();

    showStartError(el, new Error('Error creating WebGL context.'));
    const webgl = el.querySelector<HTMLElement>('[data-unsupported="webgl"]')!;
    expect(webgl.dataset.startError).toBe('webgl');
    expect(webgl.textContent).toContain(NO_WEBGL_TEXT);
    expect(webgl.querySelector('button')).toBeNull();
  });
});
