import type { FidelityRow, FidelityStatus, FidelityTable } from '../../src/fidelity/table';

const START = (name: string): string => `<!-- fidelity-${name}:start -->`;
const END = (name: string): string => `<!-- fidelity-${name}:end -->`;

const line = (cells: string[]): string => `| ${cells.join(' | ')} |`;
const grid = (head: string[], rows: string[][]): string => [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');

const num = (v: number | undefined, unit: string): string => {
  if (v === undefined) return '–';
  if (unit === 'fraction' || unit.startsWith('fraction')) return `${Math.round(100 * v)}%`;
  if (unit === 's' && v < 1) return `${Math.round(1000 * v)} ms`;
  if (unit === 'm' && v < 1) return v < 0.1 ? `${(100 * v).toFixed(1)} cm` : `${Math.round(100 * v)} cm`;
  return unit === 'exponent' ? `${v}` : `${v} ${unit}`;
};
const interval = (r: FidelityRow): string => (r.realInterval ? ` (${num(r.realInterval[0], r.unit!)} to ${num(r.realInterval[1], r.unit!)})` : '');
const kinder = (r: FidelityRow): string => (r.kinder === 'sim' ? 'The simulator' : r.kinder === 'real' ? 'Reality' : 'Neither');

export function tableFor(t: FidelityTable, status: FidelityStatus): string {
  const rows = t.rows.filter((r) => r.status === status);
  if (status === 'no-data') return grid(['Not covered', 'Why, and what the simulator does instead'], rows.map((r) => [r.title, r.finding]));
  const off = status === 'off';
  return grid(
    ['Compared', 'Real', 'Simulator as shipped', 'With measured settings', ...(off ? ['Easier to fly in'] : []), 'Held-out flights', 'Reading it'],
    rows.map((r) => [
      `**${r.title}** (${r.metric})`,
      `${num(r.real, r.unit!)}${interval(r)}`,
      num(r.sim, r.unit!),
      num(r.simMeasured, r.unit!),
      ...(off ? [kinder(r)] : []),
      String(r.flights),
      `${r.finding}${r.caveat ? ` *${r.caveat}*` : ''}`,
    ]),
  );
}

export function blocks(t: FidelityTable): Record<string, string> {
  const s = t.summary;
  return {
    summary: `**${s.matched} matched, ${s.off} off, ${s.noData} with no data.** Of the ${s.off} that are off, the simulator is easier to fly than reality in ${s.simKinder}. Computed ${t.date}.`,
    off: tableFor(t, 'off'),
    matched: tableFor(t, 'matched'),
    'no-data': tableFor(t, 'no-data'),
    sources: grid(['Data', 'Licence', 'What flew', 'Fitted on', 'Scored on'], t.sources.map((x) => [`[${x.title}](${x.url}) at \`${x.revision.slice(0, 10)}\``, x.licence, x.vehicle, x.fit, x.judge])),
  };
}

/** Write each generated block between its markers in the page. */
export function fillPage(page: string, t: FidelityTable): string {
  let out = page;
  for (const [name, text] of Object.entries(blocks(t))) {
    const a = out.indexOf(START(name));
    const b = out.indexOf(END(name));
    if (a < 0 || b < a) throw new Error(`docs/FIDELITY.md has no ${name} block`);
    out = `${out.slice(0, a + START(name).length)}\n${text}\n${out.slice(b)}`;
  }
  return out;
}
