/** The report in a screenful of Markdown: a pull request comment, a job summary, a terminal. */
import { CONDITIONS } from './conditions';
import { missingFlights, type LabReport } from './report';
import { resultWords } from './render';
import { RATES_NOTE } from './trust';
import { DISCLAIMER, type Grade } from './verdict';

const WORD: Record<Grade, string> = { pass: 'held up', warn: 'some trouble', fail: '**failed**' };
const cell = (s: string): string => s.replace(/[|\r\n]+/g, ' ');

export function reportMarkdown(r: LabReport): string {
  const v = r.verdict;
  const missing = missingFlights(r);
  const lines = [
    `## Crash test: ${v.title}`, '',
    `${v.summary}`, '',
    `${cell(r.subject.name)} on ${cell(r.drone.name)}, ${r.building.kind === 'brought' ? `in ${cell(r.building.name)}` : `in ${r.seeds.count} generated buildings`}: ${v.flights} simulated flights, ${v.crashed} crashed, ${v.lost} did not come back, ${Math.round(100 * v.seen)}% of the building seen.`, '',
    ...(missing ? [`Not finished: ${missing} of ${r.seeds.count * CONDITIONS.length} flights did not fly.`, ''] : []),
    '| Condition | Result | |', '| --- | --- | --- |',
    ...v.conditions.map((c) => `| ${c.label} | ${resultWords(c)} | ${WORD[c.grade]} |`), '',
  ];
  if (v.causes.length) {
    lines.push('Why it failed:', '');
    for (const c of v.causes) lines.push(`- ${c.title} (${c.flights}). ${c.fix}`);
    lines.push('');
  }
  lines.push(`${DISCLAIMER} ${RATES_NOTE}`, '');
  return lines.join('\n');
}
