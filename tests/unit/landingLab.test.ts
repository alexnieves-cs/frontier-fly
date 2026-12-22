import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { crashTest } from '../../docs/headline.json';
import { CONDITIONS } from '../../src/lab/conditions';
import { reportMarkdown } from '../../src/lab/markdown';
import { parseLabReport } from '../../src/lab/report';
import { judge } from '../../src/lab/verdict';

describe('the example crash test on the homepage', () => {
  const example = parseLabReport(readFileSync('public/lab/example.json', 'utf8'));

  it('quotes the numbers of the report it links to', () => {
    const verdict = judge(example.flights);
    expect(crashTest.pilot).toMatchObject({ title: verdict.title, flights: verdict.flights, crashed: verdict.crashed });
    expect(crashTest.conditions).toBe(CONDITIONS.length);
  });

  it('is right that the project\'s own planner is not ready either', () => {
    const own = judge(example.reference!.flights);
    expect(example.reference!.subject.id).toBe('planner-view');
    expect(own.verdict).toBe('not-ready');
    expect(crashTest.reference).toMatchObject({ flights: own.flights, crashed: own.crashed });
    // The terminal and pull-request summary say it too, and name the most common cause.
    expect(reportMarkdown(example)).toContain(`on the same flights: ${own.crashed} of ${own.flights} crashed`);
    expect(reportMarkdown(example)).toMatch(/The most common cause: it braked too late\./);
  });

  it('says what it is in the same words on the page, the README, the link preview and the package', () => {
    const line = /IDENTITY = '([^']+)'/.exec(readFileSync('src/landing/main.ts', 'utf8'))![1]!;
    for (const file of ['README.md', 'index.html', 'package.json', 'scripts/media/social-preview.mjs']) expect(readFileSync(file, 'utf8'), file).toContain(line);
  });
});
