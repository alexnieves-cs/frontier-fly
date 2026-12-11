// Markdown to HTML for the docs site (scripts/docs-site/build.mjs). GitHub-flavoured, with GitHub's heading
// anchors, so a link that works on GitHub works on the site. Links and images go through the caller, which
// knows which files are site pages and which stay on GitHub.
//
// The input is this repository's own Markdown (the working tree, or a release tag's copy), not visitor
// input. Raw HTML is still limited to the tags the docs use: anything else is shown as text, as GitHub
// would not render it either.
import { Marked, type RendererObject, type Token, type Tokens } from 'marked';

/** HTML tags the docs may write by hand. Others are escaped and shown as written. */
const ALLOWED_TAGS = new Set(['a', 'img', 'br', 'details', 'summary', 'sub', 'sup', 'kbd', 'b', 'i', 'em', 'strong', 'code', 'p', 'div', 'span', 'hr', 'picture', 'source', 'table', 'thead', 'tbody', 'tr', 'th', 'td']);

export function escapeHtml(text: unknown): string {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/**
 * GitHub's heading anchor (github-slugger): lower case, punctuation dropped except `-` and `_`, spaces to
 * dashes. `seen` counts slugs already used on the page, and a repeat gets `-1`, `-2`, as on GitHub.
 */
export function slugify(text: string, seen: Map<string, number> = new Map()): string {
  const base = String(text)
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\p{M}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
  let slug = base;
  while (seen.has(slug)) {
    seen.set(base, seen.get(base)! + 1);
    slug = `${base}-${seen.get(base)}`;
  }
  seen.set(slug, 0);
  return slug;
}

/** Plain text of inline tokens: what a heading or a search entry reads as. */
function plain(tokens: Token[] | undefined): string {
  let out = '';
  for (const t of tokens ?? []) {
    if ('tokens' in t && t.tokens) out += plain(t.tokens);
    else if (t.type === 'codespan') out += (t as Tokens.Codespan).text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    else if (t.type === 'html' || t.type === 'br') out += ' ';
    else if ('text' in t) out += (t as { text: string }).text;
  }
  return out.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

/** Searchable text of a block token. */
function blockText(t: Token): string {
  switch (t.type) {
    case 'paragraph':
    case 'heading':
    case 'text':
      return plain((t as Tokens.Text).tokens ?? [{ type: 'text', raw: '', text: (t as Tokens.Text).text } as Tokens.Text]);
    case 'blockquote':
      return (t as Tokens.Blockquote).tokens.map(blockText).join(' ');
    case 'list':
      return (t as Tokens.List).items.map((i) => i.tokens.map(blockText).join(' ')).join(' ');
    case 'table': {
      const table = t as Tokens.Table;
      return [...table.header, ...table.rows.flat()].map((c) => plain(c.tokens)).join(' ');
    }
    case 'code':
      return (t as Tokens.Code).lang === 'mermaid' ? '' : (t as Tokens.Code).text;
    case 'html':
      return (t as Tokens.HTML).text.replace(/<[^>]*>/g, ' ');
    default:
      return '';
  }
}

/** Rewrites href/src attributes of hand-written HTML and escapes tags the docs do not use. */
function cleanHtml(html: string, { link, image }: RenderOptions): string {
  return html.replace(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g, (whole, close, name, attrs) => {
    const tag = name.toLowerCase();
    if (!ALLOWED_TAGS.has(tag) || /\son\w+\s*=/i.test(attrs) || /javascript:/i.test(attrs)) return escapeHtml(whole);
    if (close) return `</${tag}>`;
    const fixed = attrs
      .replace(/\s(href)\s*=\s*"([^"]*)"/gi, (_: string, a: string, v: string) => ` ${a}="${escapeHtml(link(v).href)}"`)
      .replace(/\s(src|srcset)\s*=\s*"([^"]*)"/gi, (_: string, a: string, v: string) => ` ${a}="${escapeHtml(image(v) ?? '')}"`);
    return `<${tag}${tag === 'img' && !/\sloading=/i.test(fixed) ? fixed.replace(/\s*\/?$/, '') + ' loading="lazy"' : fixed}>`;
  });
}

export interface RenderOptions {
  /** Where a Markdown link points on the site. */
  link: (href: string) => { href: string; external?: boolean };
  /** Where an image is served from, or null when it is not on the site (it becomes a link). */
  image: (src: string) => string | null;
  /** HTML for a mermaid block. */
  mermaid?: (code: string) => string;
}

export interface Heading {
  depth: number;
  text: string;
  id: string;
}

export interface Section {
  heading: string;
  id: string;
  depth: number;
  text: string;
}

export interface Rendered {
  html: string;
  title: string;
  headings: Heading[];
  sections: Section[];
}

/**
 * One Markdown document as HTML, with its title (the first h1), its headings for the page outline and its
 * sections (text under each h1 to h3) for the search index.
 */
export function renderMarkdown(source: string, opts: RenderOptions): Rendered {
  const seen = new Map<string, number>();
  const headings: Heading[] = [];
  const marked = new Marked({ gfm: true });
  const tokens = marked.lexer(source.replace(/^<!--[\s\S]*?-->\s*/, ''));

  // Heading ids first, in document order, so the search sections and the rendered headings agree.
  const ids = new Map<Token, string>();
  marked.walkTokens(tokens, (t) => {
    if (t.type !== 'heading') return;
    const text = plain((t as Tokens.Heading).tokens).trim();
    const id = slugify(text, seen);
    ids.set(t, id);
    headings.push({ depth: (t as Tokens.Heading).depth, text, id });
  });
  // The parser meets the headings in the same document order.
  let nextHeading = 0;

  const sections: Section[] = [];
  let current: Section = { heading: '', id: '', depth: 1, text: '' };
  for (const t of tokens) {
    if (t.type === 'heading' && (t as Tokens.Heading).depth <= 3) {
      if (current.heading || current.text.trim()) sections.push(current);
      current = { heading: plain((t as Tokens.Heading).tokens).trim(), id: ids.get(t)!, depth: (t as Tokens.Heading).depth, text: '' };
      continue;
    }
    current.text += ` ${blockText(t)}`;
  }
  sections.push(current);
  for (const s of sections) s.text = s.text.replace(/\s+/g, ' ').trim();

  const renderer: RendererObject = {
    heading({ tokens: inline, depth }) {
      const id = headings[nextHeading++]?.id ?? slugify(plain(inline), seen);
      const anchor = opts.link(`#${id}`).href;
      return `<h${depth} id="${escapeHtml(id)}"><a class="doc-anchor" href="${escapeHtml(anchor)}" aria-hidden="true" tabindex="-1">#</a>${this.parser.parseInline(inline)}</h${depth}>\n`;
    },
    link({ href, title, tokens: inline }) {
      const target = opts.link(href);
      const attrs = target.external ? ' rel="noopener"' : '';
      return `<a href="${escapeHtml(target.href)}"${title ? ` title="${escapeHtml(title)}"` : ''}${attrs}>${this.parser.parseInline(inline)}</a>`;
    },
    image({ href, title, text }) {
      const src = opts.image(href);
      if (src === null) return `<a href="${escapeHtml(opts.link(href).href)}">${escapeHtml(text || href)}</a>`;
      return `<img src="${escapeHtml(src)}" alt="${escapeHtml(text)}"${title ? ` title="${escapeHtml(title)}"` : ''} loading="lazy">`;
    },
    code({ text, lang: info }) {
      // The info string is the language, then words for tools: `file=<path>` names the file the block is
      // (shown as a caption), and the tutorial runner's words (scripts/tutorials/lib.mjs) are not shown.
      const [lang = '', ...words] = (info ?? '').trim().split(/\s+/);
      if (lang === 'mermaid' && opts.mermaid) return opts.mermaid(text);
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      const file = words.find((w) => w.startsWith('file='))?.slice(5);
      const pre = `<pre class="doc-code"><code${cls}>${escapeHtml(text)}</code></pre>`;
      return file ? `<figure class="doc-file"><figcaption>${escapeHtml(file)}</figcaption>${pre}</figure>\n` : `${pre}\n`;
    },
    html({ text }) {
      return cleanHtml(text, opts);
    },
    table(token) {
      const cell = (c: Tokens.TableCell, tag: string) => `<${tag}${c.align ? ` style="text-align:${c.align}"` : ''}>${this.parser.parseInline(c.tokens)}</${tag}>`;
      const head = `<tr>${token.header.map((c) => cell(c, 'th')).join('')}</tr>`;
      const body = token.rows.map((r) => `<tr>${r.map((c) => cell(c, 'td')).join('')}</tr>`).join('\n');
      return `<div class="doc-table"><table>\n<thead>${head}</thead>\n<tbody>${body}</tbody>\n</table></div>\n`;
    },
  };
  marked.use({ renderer });
  const html = marked.parser(tokens);
  const title = headings.find((h) => h.depth === 1)?.text ?? '';
  return { html, title, headings, sections };
}

/** Inline Markdown (a doc comment's first line, a table cell) as HTML, with the same link handling. */
export function renderInline(source: string, opts: RenderOptions): string {
  const { html } = renderMarkdown(source, opts);
  return html.replace(/^<p>/, '').replace(/<\/p>\n?$/, '');
}
