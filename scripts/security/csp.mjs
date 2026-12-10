// The site's Content Security Policy, one place for the build (vite.config.ts), the page check
// (scripts/check-pages.mjs) and the unit test (tests/unit/csp.test.ts).
//
// GitHub Pages cannot send response headers, so the policy travels in a <meta http-equiv> tag that the
// build writes first in every page's <head>. A meta policy cannot carry frame-ancestors, report-uri or
// sandbox; everything else applies as it would from a header.
import { createHash } from 'node:crypto';

/**
 * Every directive and why it allows what it does. Nothing loads from another origin: the site, its
 * models, textures, checkpoints and replays are all served next to the pages.
 */
export const CSP_DIRECTIVES = {
  'default-src': ["'self'"],
  // 'wasm-unsafe-eval' compiles Rapier's physics WebAssembly; it does not allow eval() or new Function().
  // The page's own inline scripts are allowed by hash (added at build time), never by 'unsafe-inline'.
  'script-src': ["'self'", "'wasm-unsafe-eval'"],
  // Simulation workers, the rollout pool and coi-serviceworker.js are all same-origin files.
  'worker-src': ["'self'"],
  // Stylesheets are files; a few templates set style="" on elements (swatch colours, widths).
  'style-src': ["'self'"],
  'style-src-attr': ["'unsafe-inline'"],
  // Canvas snapshots and downloads use data: and blob: URLs.
  'img-src': ["'self'", 'data:', 'blob:'],
  'media-src': ["'self'", 'blob:'],
  'font-src': ["'self'", 'data:'],
  // fetch() reads the site's own JSON and binaries; three.js loaders decode embedded data: and blob: buffers.
  // The PX4 page talks to a bridge on this machine only (src/shared/urlParams.ts readLoopbackWs).
  'connect-src': ["'self'", 'data:', 'blob:', 'ws://127.0.0.1:*', 'ws://localhost:*'],
  'object-src': ["'none'"],
  'frame-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'none'"],
};

/** sha256 source expression for one inline script's text, as the browser hashes it. */
export function scriptHash(text) {
  return `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
}

/**
 * The inline <script> bodies (no src) in one of the site's own pages, in order, to hash them. This reads
 * trusted build output, not visitor input. An end tag closes a script whatever follows its name, as in an
 * HTML parser (`</script >`, `</SCRIPT\n>`), so a hash always covers the body the browser runs.
 */
export function inlineScripts(html) {
  const out = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)) {
    if (/\bsrc\s*=/i.test(m[1])) continue;
    out.push(m[2]);
  }
  return out;
}

/** The policy string for one page: the shared directives plus a hash for each of its inline scripts. */
export function cspFor(html = '') {
  const hashes = [...new Set(inlineScripts(html).map(scriptHash))];
  return Object.entries(CSP_DIRECTIVES)
    .map(([name, values]) => [name, ...values, ...(name === 'script-src' ? hashes : [])].join(' '))
    .join('; ');
}

const META_RE = /\s*<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i;

const CHARSET_RE = /\s*<meta\s+charset=["']?[\w-]+["']?\s*\/?>/i;

/**
 * The page with its policy at the top of <head>, so it governs every script and stylesheet after it. The
 * charset declaration moves up with it and stays first.
 */
export function withCsp(html) {
  let clean = html.replace(META_RE, '');
  const charset = clean.match(CHARSET_RE)?.[0].trim() ?? '<meta charset="UTF-8" />';
  clean = clean.replace(CHARSET_RE, '');
  const meta = `<meta http-equiv="Content-Security-Policy" content="${cspFor(clean)}" />`;
  if (!/<head[^>]*>/i.test(clean)) throw new Error('page has no <head>');
  return clean.replace(/<head[^>]*>/i, (head) => `${head}\n    ${charset}\n    ${meta}`);
}

/** The policy a built page carries, or null. */
export function readCsp(html) {
  const m = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i);
  return m ? m[1] : null;
}
