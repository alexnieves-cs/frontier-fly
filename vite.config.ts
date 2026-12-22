import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { COOP_COEP_HEADERS } from './coopHeaders';
import { noticesText } from './scripts/security/notices.mjs';
import { withCsp } from './scripts/security/csp.mjs';
import { runtimeClosure, spdxJson } from './scripts/security/sbom.mjs';
import { docsSite } from './scripts/docs-site/plugin';

const root = fileURLToPath(new URL('.', import.meta.url));

/**
 * GitHub Pages cannot send COOP/COEP headers, so the built pages load
 * public/coi-serviceworker.js first. It re-serves the site with those headers
 * and SharedArrayBuffer becomes available. The dev and preview servers already
 * send the headers, and the worker does nothing when the page is isolated.
 */
function crossOriginIsolation(): Plugin {
  return {
    name: 'coi-serviceworker',
    apply: 'build',
    // The embed player runs inside other people's pages, where it can never be cross-origin isolated (the top
    // page decides that), and needs no SharedArrayBuffer: the worker would only reload it in a loop.
    transformIndexHtml: (_html, ctx) => (ctx.path.endsWith('/embed.html') ? [] : [{ tag: 'script', attrs: { src: './coi-serviceworker.js' }, injectTo: 'head-prepend' }]),
  };
}

/**
 * embed.js at the site root: the <frontier-fly-player> element (src/embed/embed.ts) as one small module with a
 * fixed name, so other sites can load it with one script tag (docs/EMBED.md). The dev server builds it per
 * request; the build writes it once.
 */
function embedScript(): Plugin {
  const bundle = async (minify: boolean): Promise<string> => {
    const { build } = await import('esbuild');
    const out = await build({ entryPoints: [resolve(root, 'src/embed/embed.ts')], bundle: true, format: 'esm', target: 'es2022', minify, write: false, legalComments: 'none' });
    return out.outputFiles[0]!.text;
  };
  return {
    name: 'embed-script',
    configureServer(server) {
      server.middlewares.use('/embed.js', (_req, res, next) => {
        bundle(false).then((code) => {
          res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
          res.end(code);
        }, next);
      });
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'embed.js', source: `// frontier-fly embed player: https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/EMBED.md (MIT)\n${await bundle(true)}` });
    },
  };
}

/**
 * Every built page carries the site's Content Security Policy (scripts/security/csp.mjs) as the first tag in
 * its <head>, with a hash for each inline script it keeps. Build only: the dev server injects its own client.
 */
function contentSecurityPolicy(): Plugin {
  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml: { order: 'post', handler: (html) => withCsp(html) },
  };
}

/**
 * The site bundles the runtime dependencies (three, rapier, tfjs, uplot) and what they depend on. Their
 * licenses ask for the notice to travel with the copy, so the build writes every one of them, with its
 * license text and any NOTICE file, to THIRD_PARTY_LICENSES.txt at the site root (scripts/security/notices.mjs,
 * which also writes THIRD_PARTY_NOTICES.md from package-lock.json).
 */
function thirdPartyLicenses(): Plugin {
  return {
    name: 'third-party-licenses',
    apply: 'build',
    generateBundle() {
      const source = noticesText(root, { only: runtimeClosure(root), heading: 'Third-party software bundled into the frontier-fly site. Assets and data are credited in CREDITS.md.' });
      this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY_LICENSES.txt', source });
    },
  };
}

/** The same packages as a machine-readable SPDX bill of materials at the site root (scripts/security/sbom.mjs). */
function softwareBillOfMaterials(): Plugin {
  return {
    name: 'sbom',
    apply: 'build',
    generateBundle() {
      const source = spdxJson({ root, name: 'frontier-fly-site', summary: 'The frontier-fly website (GitHub Pages).', packages: runtimeClosure(root) });
      this.emitFile({ type: 'asset', fileName: 'sbom.spdx.json', source });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [crossOriginIsolation(), contentSecurityPolicy(), thirdPartyLicenses(), softwareBillOfMaterials(), docsSite(), embedScript()],
  server: {
    host: '127.0.0.1',
    port: 3000,
    headers: COOP_COEP_HEADERS,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    headers: COOP_COEP_HEADERS,
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['@dimforge/rapier3d-compat'],
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      input: {
        main: resolve(root, 'index.html'),
        lab: resolve(root, 'lab.html'),
        results: resolve(root, 'results.html'),
        sim: resolve(root, 'sim.html'),
        mission: resolve(root, 'mission.html'),
        outdoor: resolve(root, 'outdoor.html'),
        demo: resolve(root, 'demo.html'),
        film: resolve(root, 'film.html'),
        race: resolve(root, 'race.html'),
        team: resolve(root, 'team.html'),
        px4: resolve(root, 'px4.html'),
        atlas: resolve(root, 'atlas.html'),
        how: resolve(root, 'how.html'),
        swarm: resolve(root, 'swarm.html'),
        duo: resolve(root, 'duo.html'),
        build: resolve(root, 'build.html'),
        // The embed player: other sites put it in an iframe, usually through embed.js (embedScript above).
        embed: resolve(root, 'embed.html'),
        // The docs site: Vite bundles this one page and scripts/docs-site/plugin.ts writes the rest from it.
        docs: resolve(root, 'docs.html'),
      },
    },
  },
});
