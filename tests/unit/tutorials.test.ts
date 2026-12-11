import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../../scripts/docs-site/markdown';
import { SITE_URL, linePattern, localSite, missingLines, parseTutorial } from '../../scripts/tutorials/lib.mjs';
import { loadTutorials } from '../../scripts/tutorials/run.mjs';

// The task tutorials (docs/tutorials/) and the runner that CI's `tutorials` job uses to run them. Running them
// takes minutes and a browser, so it is that job's work; this file checks that every page reads into steps the
// runner can run, that the pages are listed where readers look, and the runner's own rules.

const parse = parseTutorial;
const tutorials = loadTutorials();

describe('the tutorials', () => {
  it('are the five the plan promises', () => {
    expect(tutorials.map((t) => t.name)).toEqual(['embed-a-mission', 'evaluate-your-planner', 'gate-your-ci', 'import-your-building', 'train-a-policy']);
  });

  it.each(tutorials.map((t) => [t.name, t] as const))('%s runs something, checks its output and is listed', (_name, t) => {
    const runs = t.steps.filter((s) => s.kind === 'run' && !s.skip);
    expect(runs.length).toBeGreaterThan(0);
    expect(t.steps.some((s) => s.expect?.length)).toBe(true);
    for (const index of ['docs/tutorials/README.md', 'docs/README.md']) {
      expect(readFileSync(index, 'utf8'), index).toContain(`${index === 'docs/README.md' ? 'tutorials/' : ''}${t.name}.md`);
    }
    expect(readFileSync('README.md', 'utf8')).toContain(`docs/tutorials/${t.name}.md`);
  });

  it('install from the site, which the runner serves from this commit', () => {
    const pip = tutorials.filter((t) => t.needs.includes('python'));
    expect(pip.length).toBeGreaterThan(0);
    for (const t of pip) {
      const install = t.steps.find((s) => s.kind === 'run' && /pip install frontierfly/.test(s.script));
      expect(install?.kind === 'run' && install.script, t.name).toContain(`--extra-index-url ${SITE_URL}pip/simple/`);
    }
  });
});

describe('reading a tutorial', () => {
  const page = (body: string, needs = 'python') => `<!-- tutorial: needs=${needs} -->\n# A tutorial\n\n${body}`;

  it('turns code blocks into steps by the words after the language', () => {
    const t = parse(
      page(
        [
          '```bash\npython -m venv .venv\n```',
          '```text output\nok\n```',
          '```python file=my/pilot.py\nprint(1)\n```',
          '```bash exit=1\nfalse\n```',
          '```bash skip\ngit push\n```',
          '```bash background\npython3 -m http.server\n```',
          '```text\nshown only\n```',
          '```json\n{}\n```',
        ].join('\n\n'),
      ),
    );
    expect(t.title).toBe('A tutorial');
    expect(t.needs).toEqual(['python']);
    expect(t.steps.map((s) => (s.kind === 'run' ? `run:${s.exit}:${s.skip}:${s.background}` : s.kind))).toEqual(['run:0:false:false', 'file', 'run:1:false:false', 'run:0:true:false', 'run:0:false:true']);
    expect(t.steps[0]).toMatchObject({ script: 'python -m venv .venv\n', expect: ['ok'], line: 4 });
    expect(t.steps[1]).toMatchObject({ path: 'my/pilot.py', text: 'print(1)\n' });
  });

  it('reads indented blocks, as in a list', () => {
    const t = parse(page('- Step:\n\n  ```bash\n  echo hi\n  ```\n'));
    expect(t.steps).toMatchObject([{ kind: 'run', script: 'echo hi\n' }]);
  });

  it.each([
    ['no header', '# T\n\n```bash\nls\n```\n', 'first line'],
    ['an unknown need', '<!-- tutorial: needs=gpu -->\n# T\n', 'unknown need'],
    ['an unknown word', page('```bash fast\nls\n```'), 'unknown word "fast"'],
    ['an output block with nothing to check', page('```text output\nok\n```'), 'must follow a command'],
    ['an output block after a skipped command', page('```bash skip\nls\n```\n\n```text output\nok\n```'), 'must follow a command'],
    ['a file outside the folder', page('```python file=../x.py\n1\n```'), 'relative path'],
    ['a run word on a non-shell block', page('```python exit=1\n1\n```'), 'only shell blocks run'],
    ['a block left open', page('```bash\nls\n'), 'not closed'],
    ['needs=browser and nothing to open', page('```bash\nls\n```', 'browser'), 'no open block'],
  ])('refuses %s', (_what, source, message) => {
    expect(() => parse(source, 't')).toThrow(message);
  });
});

describe('checking output', () => {
  it('matches the words and lets numbers move', () => {
    expect(linePattern('room: 95.1% over 20 flights, 0 crashed').test('room: 52.8% over 20 flights, 20 crashed (11 s)')).toBe(true);
    expect(linePattern('score −7.9 pts (95% interval −9.3 to −6.3)').test('score −8.1 pts (95% interval −9.4 to −6.0)')).toBe(true);
    expect(linePattern("{'rooms': 7, 'droppedRooms': 0, ...").test("{'rooms': 7, 'droppedRooms': 0, 'planSize': [16.05, 10.05]}")).toBe(true);
    expect(linePattern('room: 95.1% over 20 flights').test('hard: 95.1% over 20 flights')).toBe(false);
    expect(linePattern('camera score 89.3%').test('camera score NaN%')).toBe(false);
    expect(linePattern('a  b').test('a b')).toBe(true);
  });

  it('names the lines nothing matched', () => {
    expect(missingLines(['PASS: every rule held', 'Verdict: x.md'], 'Gate: a\nPASS: every rule held\n')).toEqual(['Verdict: x.md']);
  });

  it('points what a reader fetches from the site at the local copy', () => {
    expect(localSite(`pip install frontierfly --extra-index-url ${SITE_URL}pip/simple/`, 'http://127.0.0.1:9/')).toBe('pip install frontierfly --extra-index-url http://127.0.0.1:9/pip/simple/');
  });
});

describe('the docs site', () => {
  const opts = { link: (href: string) => ({ href }), image: (src: string) => src };

  it('shows the language of a block, not the runner words, and captions a file block with its path', () => {
    const { html } = renderMarkdown('# T\n\n```python file=my_pilot/pilot.py\nx = 1\n```\n\n```bash exit=1\nfalse\n```\n', opts);
    expect(html).toContain('<figure class="doc-file"><figcaption>my_pilot/pilot.py</figcaption><pre class="doc-code"><code class="language-python">x = 1');
    expect(html).toContain('<code class="language-bash">false');
    expect(html).not.toContain('exit=1');
  });
});
