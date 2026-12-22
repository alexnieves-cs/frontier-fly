/** The report in a screenful of Markdown: a pull request comment, a job summary, a terminal. */
import { CONDITIONS } from './conditions';
import { missingFlights, type LabReport } from './report';
import { crashSpread, levelWords, limitWords, resultWords } from './render';
import { RATES_NOTE } from './trust';
import { DISCLAIMER, judge, topCause, type Grade } from './verdict';

const WORD: Record<Grade, string> = { pass: 'held up', warn: 'some trouble', fail: '**failed**' };
const cell = (s: string): string => s.replace(/[|\r\n]+/g, ' ');

export function reportMarkdown(r: LabReport): string {
  const v = r.verdict;
  const missing = missingFlights(r);
  const ref = r.reference ? judge(r.reference.flights) : null;
  const top = topCause(v)?.title;
  const lines = [
    `## Crash test: ${v.title}`, '',
    `${v.summary}${top ? ` The most common cause: ${top[0]!.toLowerCase()}${top.slice(1)}.` : ''}`, '',
    `${cell(r.subject.name)} on ${cell(r.drone.name)}, ${r.building.kind === 'brought' ? `in ${cell(r.building.name)}` : `in ${r.seeds.count} generated buildings`}: ${v.flights} simulated flights, ${v.crashed} crashed (${crashSpread(r)}), ${v.lost} did not come back, ${Math.round(100 * v.seen)}% of the building seen.`, '',
    ...(ref ? [`${cell(r.reference!.subject.name)} on the same flights: ${ref.crashed} of ${ref.flights} crashed, ${ref.lost} did not come back.`, ''] : []),
    ...(missing ? [`Not finished: ${missing} of ${r.seeds.count * CONDITIONS.length} flights did not fly.`, ''] : []),
    '| Condition | Result | |', '| --- | --- | --- |',
    ...v.conditions.map((c) => `| ${c.label} | ${resultWords(c)} | ${WORD[c.grade]} |`), '',
  ];
  if (v.causes.length) {
    lines.push('Why it failed:', '');
    for (const c of v.causes) lines.push(`- ${c.title} (${c.flights}). ${c.fix}`);
    lines.push('');
  }
  if (r.breaking?.length) {
    lines.push('How much it takes before it crashes:', '', '| Condition | Limit | The test flies it at |', '| --- | --- | --- |');
    for (const p of r.breaking) lines.push(`| ${p.label} | ${limitWords(p)} | ${levelWords(p, p.standard)} |`);
    lines.push('');
  }
  lines.push(`${DISCLAIMER} ${RATES_NOTE}`, '');
  return lines.join('\n');
}
