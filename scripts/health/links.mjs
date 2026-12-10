// Link check over every Markdown file in the repository (weekly health check `links`).
//
//   node scripts/health/links.mjs            check every tracked *.md file
//   node scripts/health/links.mjs --local    files and folders only, no network
//
// A relative link must name a file or folder that exists (anchors and queries are ignored). A web link
// must answer below 400 after a retry. Some sites refuse scripted requests (401, 403, 429, 999): those
// count as unverified, are listed, and do not fail the check. Hosts that only exist on a developer's
// machine (localhost, example.com) are skipped.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_HOSTS = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|(.+\.)?example\.(com|org|net))$/;
/** Answers that mean "this site will not talk to scripts", not "this page is gone". */
const UNVERIFIED = new Set([401, 403, 429, 999]);
const TIMEOUT_MS = 20_000;
const CONCURRENCY = 8;

/** Every link target in a Markdown text: [text](url), ![alt](url), <a href>, <img src>, <url>. Code is skipped. */
export function extractLinks(text) {
  // Fenced and inline code hold example commands and paths, not links.
  const prose = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  const links = [];
  for (const m of prose.matchAll(/!?\[(?:[^\][]|\[[^\]]*\])*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) links.push(m[1]);
  for (const m of prose.matchAll(/<(?:a|img|source|video)\b[^>]*?\s(?:href|src|poster)="([^"]+)"/g)) links.push(m[1]);
  for (const m of prose.matchAll(/<(https?:\/\/[^>\s]+)>/g)) links.push(m[1]);
  // Reference-style definitions: [label]: url
  for (const m of prose.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm)) links.push(m[1]);
  return links;
}

/** Sort a link: web (to fetch), local (a path to check), or skip (mailto, in-page anchors, dev hosts). */
export function classify(link, fromFile) {
  if (/^(mailto|tel|data|javascript):/i.test(link) || link.startsWith('#')) return { kind: 'skip' };
  if (/^https?:\/\//i.test(link)) {
    let host;
    try {
      host = new URL(link).hostname;
    } catch {
      return { kind: 'bad', reason: 'not a valid URL' };
    }
    return SKIP_HOSTS.test(host) ? { kind: 'skip' } : { kind: 'web', url: link.replace(/#.*$/, '') };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(link)) return { kind: 'skip' };
  let path = link.replace(/[?#].*$/, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    // keep it as written
  }
  if (!path) return { kind: 'skip' };
  const target = path.startsWith('/') ? normalize(path.slice(1)) : normalize(join(dirname(fromFile), path));
  return { kind: 'local', path: target };
}

async function fetchStatus(url) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      // HEAD first; some servers answer HEAD with 404/405 and GET with 200.
      for (const method of ['HEAD', 'GET']) {
        const res = await fetch(url, {
          method,
          redirect: 'follow',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { 'User-Agent': 'Mozilla/5.0 (link check; frontier-fly health)' },
        });
        await res.body?.cancel();
        if (res.status < 400 || method === 'GET') {
          if (res.status < 400 || UNVERIFIED.has(res.status) || attempt === 1) return res.status;
          break;
        }
      }
    } catch (error) {
      if (attempt === 1) return `${error?.cause?.code ?? error?.name ?? 'error'}`;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return 'error';
}

async function main() {
  const localOnly = process.argv.includes('--local');
  // Templates (*.template.md) are rendered into docs/, where their links are checked from the right folder.
  const files = execFileSync('git', ['ls-files', '*.md'], { encoding: 'utf8' })
    .split('\n')
    .filter((f) => f && !f.endsWith('.template.md'));
  const broken = [];
  const web = new Map();
  for (const file of files) {
    for (const link of extractLinks(readFileSync(file, 'utf8'))) {
      const c = classify(link, file);
      if (c.kind === 'bad') broken.push({ file, link, why: c.reason });
      else if (c.kind === 'local' && !existsSync(c.path)) broken.push({ file, link, why: 'no such file or folder' });
      else if (c.kind === 'web') web.set(c.url, [...(web.get(c.url) ?? []), file]);
    }
  }
  const unverified = [];
  if (!localOnly) {
    const urls = [...web.keys()];
    let next = 0;
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        while (next < urls.length) {
          const url = urls[next++];
          const status = await fetchStatus(url);
          const where = [...new Set(web.get(url))].join(', ');
          if (typeof status === 'number' && status < 400) continue;
          if (UNVERIFIED.has(status)) unverified.push({ url, status, where });
          else broken.push({ file: where, link: url, why: String(status) });
        }
      }),
    );
  }
  console.log(`${files.length} Markdown files, ${web.size} distinct web links${localOnly ? ' (not fetched)' : ''}.`);
  for (const u of unverified) console.log(`unverified (${u.status}) ${u.url}  in ${u.where}`);
  for (const b of broken) console.log(`BROKEN ${b.link}  in ${b.file}: ${b.why}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = broken.map((b) => `| ${b.link} | ${b.file} | ${b.why} |`);
    const summary = broken.length
      ? ['### Broken links', '', '| Link | In | Why |', '|---|---|---|', ...rows]
      : [`### Links: all ${web.size} web links and every local link resolve`];
    if (unverified.length) summary.push('', `${unverified.length} sites refused a scripted check (listed in the log).`);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
  }
  if (broken.length) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
