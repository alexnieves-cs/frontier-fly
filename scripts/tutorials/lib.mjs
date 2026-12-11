// The parts of the tutorial runner that need no process or browser: reading a tutorial into steps, and
// checking a command's output against the output block under it. run.mjs does the running.
//
// A tutorial is a Markdown page in docs/tutorials/. Its code blocks are the steps, in page order, and the
// words after a block's language say what the runner does with it (GitHub and the docs site show only the
// language):
//
//   ```bash                     run it, in the tutorial's shell (cd, exports and an activated venv carry over)
//   ```bash exit=1              run it and expect that exit code
//   ```bash skip                show it, never run it (a clone, docker, git push); the page says why
//   ```bash background          start it and leave it running (a web server) until the tutorial ends
//   ```python file=pilot.py     write the block to that path, relative to the shell's folder at that point
//   ```text output              check the output of the step above: every line must appear, numbers may differ
//   ```text open                open the URL in Chromium; the output block under it is checked against the console
//
// Other blocks (```text, ```json with no word, ...) are shown only. The page's first line says what the
// tutorial needs from the machine: <!-- tutorial: needs=python,checkout,browser -->.

/** The site's own address: commands that fetch from it are pointed at a local copy of the site instead. */
export const SITE_URL = 'https://alexnieves-cs.github.io/frontier-fly/';

const NEEDS = new Set(['python', 'checkout', 'browser']);

/**
 * Reads a tutorial into steps. Throws on a malformed one (an unknown word, an output block with nothing to
 * check, a file block without a path), naming the line.
 * @param {string} source the Markdown
 * @param {string} [name] for messages
 */
export function parseTutorial(source, name = 'tutorial') {
  const header = /^<!--\s*tutorial:([^>]*)-->/.exec(source);
  if (!header) throw new Error(`${name}: the first line must be <!-- tutorial: needs=... -->`);
  const needs = [];
  let timeout = 900;
  for (const word of header[1].trim().split(/\s+/).filter(Boolean)) {
    const [key, value = ''] = word.split('=');
    if (key === 'needs') {
      for (const n of value.split(',').filter(Boolean)) {
        if (!NEEDS.has(n)) throw new Error(`${name}: unknown need "${n}" (${[...NEEDS].join(', ')})`);
        needs.push(n);
      }
    } else if (key === 'timeout') timeout = Number(value);
    else throw new Error(`${name}: unknown header word "${word}"`);
  }
  const title = /^# (.+)$/m.exec(source)?.[1]?.trim() ?? name;

  const steps = [];
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (!open) continue;
    const [, indent, fence, info] = open;
    const start = i + 1;
    const body = [];
    for (i++; i < lines.length && !(lines[i].startsWith(indent + fence) && lines[i].trim() === fence); i++) {
      body.push(lines[i].startsWith(indent) ? lines[i].slice(indent.length) : lines[i]);
    }
    if (i >= lines.length) throw new Error(`${name}:${start}: a code block is not closed`);
    const [lang = '', ...words] = info.trim().split(/\s+/);
    const text = body.join('\n') + '\n';
    const flags = {};
    for (const w of words) {
      const [k, v] = w.split('=');
      flags[k] = v ?? true;
    }
    const known = new Set(['exit', 'skip', 'background', 'file', 'output', 'open']);
    for (const k of Object.keys(flags)) {
      if (!known.has(k)) throw new Error(`${name}:${start}: unknown word "${k}" after \`\`\`${lang}`);
    }
    if (flags.file !== undefined) {
      if (typeof flags.file !== 'string' || !flags.file || flags.file.startsWith('/') || flags.file.split('/').includes('..')) {
        throw new Error(`${name}:${start}: file= needs a relative path inside the tutorial's folder`);
      }
      steps.push({ kind: 'file', path: flags.file, text, line: start });
    } else if (flags.output) {
      const prev = steps.at(-1);
      if (!prev || (prev.kind !== 'run' && prev.kind !== 'open') || prev.skip || prev.background) {
        throw new Error(`${name}:${start}: an output block must follow a command that runs, or an open block`);
      }
      if (prev.expect) throw new Error(`${name}:${start}: two output blocks for one step`);
      prev.expect = text.split('\n').filter((l) => l.trim());
    } else if (flags.open) {
      const url = text.trim();
      if (!/^https?:\/\/\S+$/.test(url)) throw new Error(`${name}:${start}: an open block holds one URL`);
      steps.push({ kind: 'open', url, line: start });
    } else if (lang === 'bash' || lang === 'sh' || lang === 'shell') {
      const exit = flags.exit === undefined ? 0 : Number(flags.exit);
      if (!Number.isInteger(exit)) throw new Error(`${name}:${start}: exit= needs a whole number`);
      steps.push({ kind: 'run', script: text, exit, skip: Boolean(flags.skip), background: Boolean(flags.background), line: start });
    } else if (Object.keys(flags).length) {
      throw new Error(`${name}:${start}: only shell blocks run; use file= to write a ${lang || 'text'} block`);
    }
  }
  if (needs.includes('browser') && !steps.some((s) => s.kind === 'open')) {
    throw new Error(`${name}: needs=browser but no open block`);
  }
  return { name, title, needs, timeout, steps };
}

const NUMBER = /[-+]?(?:\d+(?:[.,]\d+)*(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?/gi;

/**
 * A regular expression for one expected output line: the words must match, any number may stand where the
 * line has a number (flights are deterministic, but the numbers move when the simulator or a pilot
 * improves, and the page should not need rewriting for that), runs of spaces match any run of spaces, and
 * `...` matches anything.
 */
export function linePattern(expected) {
  const parts = expected.trim().split('...').map((piece) => {
    let out = '';
    let last = 0;
    for (const m of piece.matchAll(NUMBER)) {
      out += escapeWords(piece.slice(last, m.index));
      out += '[-+]?(?:\\d+(?:[.,]\\d+)*(?:\\.\\d+)?|\\.\\d+)(?:e[-+]?\\d+)?';
      last = m.index + m[0].length;
    }
    return out + escapeWords(piece.slice(last));
  });
  return new RegExp(parts.join('.*'), 'i');
}

function escapeWords(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
}

/** The expected lines that no line of `actual` matches. */
export function missingLines(expected, actual) {
  const got = actual.split(/\r?\n/);
  return expected.filter((e) => {
    const re = linePattern(e);
    return !got.some((g) => re.test(g));
  });
}

/** Points a command that fetches from the site at the local copy (`base`, ending in a slash). */
export function localSite(script, base) {
  return script.split(SITE_URL).join(base);
}
