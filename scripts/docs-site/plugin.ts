// Vite plugin for the docs site (scripts/docs-site/build.ts). On build it waits for docs.html, the one docs
// page Vite bundles, and writes every docs page with that page's <head> (its CSP, scripts and styles), plus
// the search indexes, versions.json and images. On the dev server it renders the same pages on request, from
// the working tree, and rebuilds when a Markdown file changes.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Plugin, ViteDevServer } from 'vite';
import { buildDocsSite, pageUrl, wrap, type DocsSite } from './build';

export function docsSite(): Plugin {
  let root = process.cwd();
  let outDir = 'dist';
  let isBuild = false;
  let dev: DocsSite | null = null;
  return {
    name: 'docs-site',
    configResolved(config) {
      root = config.root;
      outDir = resolve(config.root, config.build.outDir);
      isBuild = config.command === 'build';
    },
    closeBundle() {
      if (!isBuild) return;
      const template = readFileSync(join(outDir, 'docs.html'), 'utf8');
      const started = Date.now();
      const site = buildDocsSite({ root, template, strict: process.env.DOCS_STRICT === '1' });
      for (const w of site.warnings) this.warn(`docs site: ${w}`);
      for (const [path, content] of site.files) {
        const file = join(outDir, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, content);
      }
      const pages = site.versions.reduce((n, v) => n + v.pages.length, 0);
      this.info?.(`docs site: ${pages} pages in ${site.versions.length} version(s), ${Date.now() - started} ms`);
    },
    configureServer(server: ViteDevServer) {
      server.watcher.on('change', (file) => {
        if (file.endsWith('.md') || file.endsWith('.py')) dev = null;
      });
      server.middlewares.use(async (req, res, next) => {
        const path = decodeURIComponent((req.url ?? '/').split('?')[0]!).replace(/^\/+/, '');
        if (path !== 'docs.html' && !path.startsWith('docs/')) return next();
        try {
          dev ??= buildDocsSite({ root });
          for (const b of dev.versions) {
            const page = b.pages.find((p) => pageUrl(b.version, p.slug) === path);
            if (!page) continue;
            const template = await server.transformIndexHtml(`/${path}`, readFileSync(join(root, 'docs.html'), 'utf8'));
            const html = wrap(template, b.version, page, dev.files.get(path) as string);
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.end(html);
            return;
          }
          const file = dev.files.get(path);
          if (file === undefined) return next();
          res.setHeader('Content-Type', path.endsWith('.json') ? 'application/json' : path.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream');
          res.end(file);
        } catch (e) {
          next(e);
        }
      });
    },
  };
}
