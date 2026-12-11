// A pip package index on the project site: `pip install frontierfly` without PyPI.
//
//   node scripts/py/pip-index.mjs <dir with wheels/sdists> <site dir>     (npm run pip:index -- dist-py dist)
//
// Writes the PEP 503 "simple" repository API as static files, which GitHub Pages serves as is:
//
//   <site>/pip/simple/index.html               the project list (one project, frontierfly)
//   <site>/pip/simple/frontierfly/index.html   every file, with its sha256 and Requires-Python
//   <site>/pip/files/<file>                    the wheel and sdist themselves
//
// pip then installs with
//   pip install frontierfly --extra-index-url https://alexnieves-cs.github.io/frontier-fly/pip/simple/
// and fetches the dependencies (numpy, gymnasium, and Node.js itself as nodejs-wheel-binaries) from PyPI.
// pages.yml runs this on every deploy of main, so the index serves the package as main builds it.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** PEP 503 normalized project name. */
export function normalize(name) {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The index pages for `files` ({name, sha256}), all of project `project`, needing Python `requiresPython`.
 * Returns {path: html} relative to the site's pip/ folder.
 */
export function indexPages(project, files, requiresPython) {
  const norm = normalize(project);
  const rows = [...files]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((f) => `    <a href="../../files/${encodeURIComponent(f.name)}#sha256=${f.sha256}"${requiresPython ? ` data-requires-python="${escape(requiresPython)}"` : ''}>${escape(f.name)}</a><br>`)
    .join('\n');
  const page = (title, body) => `<!DOCTYPE html>\n<html>\n  <head>\n    <meta name="pypi:repository-version" content="1.0">\n    <title>${title}</title>\n  </head>\n  <body>\n${body}\n  </body>\n</html>\n`;
  return {
    'simple/index.html': page('Simple index', `    <a href="${norm}/">${norm}</a><br>`),
    [`simple/${norm}/index.html`]: page(`Links for ${norm}`, `    <h1>Links for ${norm}</h1>\n${rows}`),
  };
}

/** Requires-Python from pyproject.toml (a plain `requires-python = "..."` line). */
export function requiresPythonOf(pyproject) {
  const m = /^requires-python\s*=\s*"([^"]+)"/m.exec(pyproject);
  return m ? m[1] : null;
}

function main() {
  const [src, site] = process.argv.slice(2);
  if (!src || !site) {
    console.error('usage: node scripts/py/pip-index.mjs <dist dir> <site dir>');
    process.exit(2);
  }
  const names = readdirSync(src).filter((n) => n.startsWith('frontierfly-') && (n.endsWith('.whl') || n.endsWith('.tar.gz')));
  if (!names.some((n) => n.endsWith('.whl'))) {
    console.error(`no frontierfly wheel in ${src}: build one with python -m build python --outdir ${src}`);
    process.exit(1);
  }
  const out = join(site, 'pip');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'files'), { recursive: true });
  const files = names.map((name) => {
    const bytes = readFileSync(join(src, name));
    copyFileSync(join(src, name), join(out, 'files', name));
    return { name, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  const requires = requiresPythonOf(readFileSync('python/pyproject.toml', 'utf8'));
  for (const [path, html] of Object.entries(indexPages('frontierfly', files, requires))) {
    mkdirSync(join(out, path, '..'), { recursive: true });
    writeFileSync(join(out, path), html);
  }
  for (const f of files) console.log(`${out}/files/${f.name}  sha256 ${f.sha256}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
