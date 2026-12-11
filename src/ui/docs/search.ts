// Search over the docs site's index (docs/search.json, written by scripts/docs-site/build.ts): one entry per
// section of every page. No library and no server: the index is fetched once, on the first keystroke, and
// matched in the page. Every word of the query must appear in the section (the last one as a prefix, so
// results come while typing); words in the heading and the page title count for more.

export interface SearchIndexJson {
  version: string;
  /** Title, URL and an optional rank weight (default 1). */
  pages: { t: string; u: string; w?: number }[];
  sections: { p: number; h: string; a: string; x: string }[];
}

export interface SearchEntry {
  page: string;
  heading: string;
  url: string;
  text: string;
  weight: number;
  /** Lower-cased copies, made once. */
  title: string;
  head: string;
  body: string;
}

export interface SearchResult {
  entry: SearchEntry;
  score: number;
  /** A piece of the section text around the first match. */
  snippet: string;
}

export function prepareIndex(json: SearchIndexJson): SearchEntry[] {
  return json.sections.map((s) => {
    const page = json.pages[s.p]!;
    return { page: page.t, heading: s.h, url: `${page.u}${s.a}`, text: s.x, weight: page.w ?? 1, title: page.t.toLowerCase(), head: s.h.toLowerCase(), body: s.x.toLowerCase() };
  });
}

/** Query words: lower case, letters, digits and the joiners code names use (`bench:score`, `--split`, `OBS_DIM`). */
export function queryWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^\p{L}\p{N}_.:/-]+/u)
    .map((w) => w.replace(/^[.:/-]+|[.:/-]+$/g, ''))
    .filter(Boolean);
}

function count(haystack: string, word: string, prefix: boolean): number {
  let n = 0;
  let at = 0;
  for (;;) {
    const i = haystack.indexOf(word, at);
    if (i < 0) return n;
    const before = i === 0 ? '' : haystack[i - 1]!;
    const after = haystack[i + word.length] ?? '';
    const startsWord = !/[\p{L}\p{N}]/u.test(before);
    const endsWord = prefix || !/[\p{L}\p{N}]/u.test(after);
    if (startsWord && endsWord) n++;
    at = i + word.length;
  }
}

function snippet(text: string, words: string[], size = 160): string {
  const lower = text.toLowerCase();
  let first = -1;
  for (const w of words) {
    const i = lower.indexOf(w);
    if (i >= 0 && (first < 0 || i < first)) first = i;
  }
  if (first < 0) return text.slice(0, size) + (text.length > size ? '…' : '');
  const start = Math.max(0, first - 50);
  const piece = text.slice(start, start + size);
  return `${start > 0 ? '…' : ''}${piece}${start + size < text.length ? '…' : ''}`;
}

/** The best `limit` sections for a query, best first. */
export function search(entries: SearchEntry[], query: string, limit = 12): SearchResult[] {
  const words = queryWords(query);
  if (!words.length) return [];
  const results: SearchResult[] = [];
  for (const entry of entries) {
    let score = 0;
    let all = true;
    words.forEach((w, i) => {
      const prefix = i === words.length - 1;
      const inTitle = count(entry.title, w, prefix);
      const inHead = count(entry.head, w, prefix);
      const inBody = count(entry.body, w, prefix);
      if (!inTitle && !inHead && !inBody) all = false;
      score += inTitle * 8 + inHead * 10 + Math.min(inBody, 8);
      // A whole word beats a prefix: "BenchPilot" before "BenchPilotFactory".
      if (prefix) score += count(entry.head, w, false) * 4;
      // The top of a page whose title has the word: the page about it, before pages that mention it.
      if (!entry.heading && inTitle) score += 6;
    });
    if (!all) continue;
    // A whole-phrase match beats the same words scattered.
    if (words.length > 1 && entry.body.includes(words.join(' '))) score += 6;
    // The page's top (no heading) for a page-title match, so "safety case" finds the page before its parts.
    if (!entry.heading && words.every((w) => entry.title.includes(w))) score += 8;
    results.push({ entry, score: score * entry.weight, snippet: snippet(entry.text, words) });
  }
  return results.sort((a, b) => b.score - a.score || a.entry.page.localeCompare(b.entry.page)).slice(0, limit);
}

/** Text with each query word wrapped in <mark>, escaped for HTML. */
export function highlight(text: string, words: string[]): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  if (!words.length) return esc(text);
  const pattern = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return text
    .split(pattern)
    .map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)))
    .join('');
}
