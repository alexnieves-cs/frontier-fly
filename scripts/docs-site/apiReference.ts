// The API reference pages of the docs site, generated from the code: every export of the TypeScript entry
// points (src/api/, through the same compiler walk as the API report) and every public name of the Python
// package (scripts/docs-site/python_reference.py, the same rules as the report's Python half). Each page is
// written as Markdown and rendered like any other doc, so it gets anchors, an outline and search entries.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { escapeHtml } from './markdown';
import { tsReference, TS_ENTRY_POINTS, type TsReferenceItem } from '../api/typescript';

/** A generated page: its slug, its sidebar label, and Markdown whose relative links resolve from `path`. */
export interface GeneratedPage {
  slug: string;
  label: string;
  /** A repository path the page pretends to live at, so `../src/x.ts` resolves like a link in api/. */
  path: string;
  markdown: string;
}

const TIER_NOTE = {
  stable: 'Stable: within a major version it keeps working, and a removal is deprecated first.',
  experimental: 'Experimental: may change in a minor release; the change is listed in the changelog.',
};

/** A Markdown table cell on one line. A pipe ends a cell unless escaped, and any backslashes before it are doubled so they stay literal. */
function cell(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').replace(/(\\*)\|/g, (_, slashes: string) => `${slashes}${slashes}\\|`);
}

/** Code in a table cell, as HTML so no Markdown escaping applies to it. */
function codeCell(text: string): string {
  return `<code>${escapeHtml(text.replace(/\s*\n\s*/g, ' ')).replace(/\|/g, '&#124;')}</code>`;
}

/** A doc comment as Markdown: `{@link X}` becomes `X` in code. */
function tsDoc(text: string): string {
  return text.replace(/\{@link(?:code|plain)?\s+([^}|\s]+)(?:[\s|]+([^}]*))?\}/g, (_, target: string, label?: string) => (label ? `${label} (\`${target}\`)` : `\`${target}\``));
}

/** The member name a report line describes (`  readonly name?: T`, `  static x(...)`, `  'a-b': T`). */
function memberName(line: string): string | null {
  const m = line.trim().match(/^(?:static\s+)?(?:readonly\s+)?([A-Za-z_$][\w$]*|'[^']*')/);
  return m ? m[1]!.replace(/^'|'$/g, '') : null;
}

function tsItem(item: TsReferenceItem): string {
  const out: string[] = [`### \`${item.name}\``, ''];
  const where = `[${item.file}:${item.line}](../${item.file}#L${item.line})`;
  out.push(`*${item.kind}* · ${where}`, '');
  if (item.deprecated) out.push(`**Deprecated.** ${tsDoc(item.deprecated)}`, '');
  if (item.doc) out.push(tsDoc(item.doc), '');
  const [head, ...members] = item.lines;
  out.push('```ts', head!.replace(/ \/\/ @deprecated$/, ''), '```', '');
  if (members.length) {
    out.push('| Member | Description |', '| --- | --- |');
    for (const line of members) {
      const name = memberName(line);
      const doc = name && Object.hasOwn(item.memberDocs, name) ? item.memberDocs[name] : undefined;
      out.push(`| ${codeCell(line.trim().replace(/ \/\/ @deprecated$/, ''))} | ${line.includes('// @deprecated') ? '**Deprecated.** ' : ''}${doc ? cell(tsDoc(doc)) : ''} |`);
    }
    out.push('');
  }
  return out.join('\n');
}

/** One page per TypeScript entry point that exists in the tree at `root`. */
export function typescriptPages(root: string): GeneratedPage[] {
  const entries = TS_ENTRY_POINTS.filter((e) => existsSync(join(root, e.file)));
  if (!entries.length) return [];
  return tsReference(root, entries).map(({ entry, items }) => {
    const slug = `api-${entry.specifier.replace(/\//g, '-')}`;
    const md = [
      `# \`${entry.specifier}\``,
      '',
      `The ${entry.tier} TypeScript API: \`import { ... } from '${entry.specifier}'\`. ${TIER_NOTE[entry.tier]} Generated from the code of [${entry.file}](../${entry.file}); [API.md](../docs/API.md) is the contract and the [API report](frontier-fly.api.md) lists the same surface one line per member. Install it from a release with the [SDK](../docs/SDK.md).`,
      '',
      `${items.length} exports.`,
      '',
      ...items.map(tsItem),
    ].join('\n');
    return { slug, label: entry.specifier, path: 'api/reference.md', markdown: md };
  });
}

interface PyMember {
  kind: 'field' | 'method';
  name: string;
  signature: string;
  doc: string;
  tier: 'stable' | 'experimental';
}

interface PyItem {
  kind: 'function' | 'class' | 'constant';
  name: string;
  signature: string;
  doc: string;
  line: number;
  tier: 'stable' | 'experimental';
  members: PyMember[];
}

interface PyModule {
  module: string;
  file: string;
  doc: string;
  items: PyItem[];
}

/**
 * A docstring as Markdown. The package writes reStructuredText-flavoured plain text: ``code``, :class:`X`,
 * a `::` before a literal block, and Google-style Args/Returns sections.
 */
export function docstringMarkdown(doc: string): string {
  const lines = doc
    .replace(/:(?:class|func|meth|attr|mod|data|obj):`~?([^`]+)`/g, '`$1`')
    .replace(/``([^`]+)``/g, '`$1`')
    .split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const section = line.match(/^(Args|Arguments|Parameters|Returns|Yields|Raises|Attributes|Keyword arguments):\s*$/);
    if (section) {
      out.push(`**${section[1]}**`, '');
      // Entries at the first indent; deeper lines continue the entry above.
      let indent = -1;
      while (i + 1 < lines.length && (lines[i + 1]!.trim() === '' || /^\s+/.test(lines[i + 1]!))) {
        const next = lines[++i]!;
        if (!next.trim()) {
          if (i + 1 < lines.length && /^\s+/.test(lines[i + 1]!)) continue;
          break;
        }
        const lead = next.match(/^\s*/)![0].length;
        if (indent < 0) indent = lead;
        if (lead <= indent) {
          const entry = next.trim().match(/^([\w*]+)(\s*\([^)]*\))?:\s*(.*)$/);
          out.push(entry ? `- \`${entry[1]}\`${entry[2] ? ` *${entry[2].trim()}*` : ''}: ${entry[3]}` : `- ${next.trim()}`);
        } else out[out.length - 1] += ` ${next.trim()}`;
      }
      out.push('');
      continue;
    }
    if (/::\s*$/.test(line)) {
      out.push(line.replace(/::\s*$/, line.trim() === '::' ? '' : ':'), '', '```');
      i++;
      while (i < lines.length && lines[i]!.trim() === '') i++;
      while (i < lines.length && (lines[i]!.trim() === '' || /^\s+/.test(lines[i]!))) {
        if (lines[i]!.trim() || (i + 1 < lines.length && /^\s+/.test(lines[i + 1]!))) out.push(lines[i]!.replace(/^ {4}/, ''));
        i++;
      }
      i--;
      out.push('```', '');
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

function pyItem(mod: PyModule, item: PyItem): string {
  const out: string[] = [];
  const title = item.kind === 'function' ? `${item.name}()` : item.name;
  out.push(`### \`${mod.module}.${title}\``, '');
  out.push(`*${item.kind}*${item.tier === 'experimental' ? ' · **experimental**' : ''} · [${mod.file}:${item.line}](../${mod.file}#L${item.line})`, '');
  out.push('```python', item.signature, '```', '');
  if (item.doc) out.push(docstringMarkdown(item.doc), '');
  const fields = item.members.filter((m) => m.kind === 'field');
  if (fields.length) {
    out.push('| Field | Description |', '| --- | --- |');
    for (const f of fields) out.push(`| ${codeCell(f.signature)} | ${cell(docstringMarkdown(f.doc))} |`);
    out.push('');
  }
  for (const m of item.members.filter((x) => x.kind === 'method')) {
    out.push(`#### \`${item.name}.${m.name}()\``, '');
    if (m.tier === 'experimental') out.push('**Experimental.**', '');
    out.push('```python', m.signature, '```', '');
    if (m.doc) out.push(docstringMarkdown(m.doc), '');
  }
  return out.join('\n');
}

/** The Python page, or null when the tree has no package or Python 3 is not installed. */
export function pythonPage(root: string, python = process.env.PYTHON ?? 'python3'): GeneratedPage | null {
  if (!existsSync(join(root, 'python', 'frontierfly', '__init__.py'))) return null;
  const script = join(import.meta.dirname, 'python_reference.py');
  const json = execFileSync(python, ['-I', script, 'python/frontierfly'], { cwd: root, encoding: 'utf8' });
  const modules = JSON.parse(json) as PyModule[];
  const md = [
    '# Python `frontierfly`',
    '',
    'The Python package: a Gymnasium env, the FrontierBench scorer and the pilot interface. Generated from the code of [python/frontierfly](../python/frontierfly); install and examples are in its [README](../python/README.md), and [API.md](../docs/API.md) is the contract. Names marked experimental may change in a minor release.',
    '',
    ...modules.flatMap((mod) => [`## \`${mod.module}\``, '', `[${mod.file}](../${mod.file})`, '', mod.doc ? docstringMarkdown(mod.doc) : '', '', ...mod.items.map((item) => pyItem(mod, item))]),
  ].join('\n');
  return { slug: 'api-python', label: 'Python frontierfly', path: 'api/reference.md', markdown: md };
}
