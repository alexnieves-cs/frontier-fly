/**
 * The fidelity table: how closely the simulator matches real flight logs, one row per thing compared.
 * docs/fidelity.json holds it, docs/FIDELITY.md explains it, and a report can cite the rows that bear
 * on what it tested.
 */

export const FIDELITY_SCHEMA_VERSION = 1;

/**
 * `matched`: within the row's stated tolerance on flights the comparison was not fitted to.
 * `off`: outside it; `kinder` says which way. `no-data`: no public log with a usable licence covers it.
 */
export type FidelityStatus = 'matched' | 'off' | 'no-data';

export const FIDELITY_AREAS = ['flight', 'control', 'power', 'range', 'position', 'failure', 'contact', 'world'] as const;
export type FidelityArea = (typeof FIDELITY_AREAS)[number];

/** The crash test's conditions (docs of the crash-test lab), so a report can pick the rows that bear on it. */
export const FIDELITY_CONDITIONS = ['calm', 'dark', 'draught', 'people', 'doors', 'own-position', 'lidar-fault', 'flow-fault', 'weak-motor', 'bad-day'] as const;
export type FidelityCondition = (typeof FIDELITY_CONDITIONS)[number];

export interface FidelityRow {
  id: string;
  area: FidelityArea;
  /** What was compared, in plain words. */
  title: string;
  status: FidelityStatus;
  /** One sentence a reader of a crash-test report can use. */
  finding: string;
  /** What the two numbers measure, and their unit. Absent on `no-data` rows, like the next five. */
  metric?: string;
  unit?: string;
  real?: number;
  /** The simulator as it ships. */
  sim?: number;
  /** The simulator with the settings fitted to the fit flights (drones/crazyflie-21.json, loc/measured.ts), where there are any. */
  simMeasured?: number;
  /** 95% interval of `real`, resampling whole flights, where there are enough of them. */
  realInterval?: [number, number];
  /** How close counts as matched. */
  tolerance?: string;
  /** `sim`: the shipped simulator is easier to fly than reality here. `real`: it is harder. `neither`: just less exact. Only on `off` rows. */
  kinder?: 'sim' | 'real' | 'neither';
  /** Held-out flights and samples behind `real`. */
  flights?: number;
  samples?: number;
  source?: string;
  /** Conditions of the crash test this row bears on. */
  conditions: FidelityCondition[];
  /** What a reader must know before leaning on the row. */
  caveat?: string;
}

export interface FidelitySource {
  id: string;
  title: string;
  url: string;
  licence: string;
  /** Commit or dataset revision the numbers were computed from. */
  revision: string;
  vehicle: string;
  /** Which flights set the fitted values and which only scored them. */
  fit: string;
  judge: string;
}

export interface FidelityTable {
  schemaVersion: typeof FIDELITY_SCHEMA_VERSION;
  /** Day the table was computed, YYYY-MM-DD. */
  date: string;
  page: string;
  summary: { matched: number; off: number; noData: number; simKinder: number };
  /** Values fitted on the fit flights. */
  fitted: Record<string, number>;
  sources: FidelitySource[];
  rows: FidelityRow[];
}

export function summarize(rows: readonly FidelityRow[]): FidelityTable['summary'] {
  const n = (s: FidelityStatus): number => rows.filter((r) => r.status === s).length;
  return { matched: n('matched'), off: n('off'), noData: n('no-data'), simKinder: rows.filter((r) => r.kinder === 'sim').length };
}

/** Problems with a table, in plain words; empty when it is sound. */
export function checkFidelity(t: FidelityTable): string[] {
  const out: string[] = [];
  if (t.schemaVersion !== FIDELITY_SCHEMA_VERSION) out.push(`schemaVersion is ${String(t.schemaVersion)}, not ${FIDELITY_SCHEMA_VERSION}`);
  const sources = new Set(t.sources.map((s) => s.id));
  const seen = new Set<string>();
  for (const r of t.rows) {
    if (seen.has(r.id)) out.push(`${r.id}: listed twice`);
    seen.add(r.id);
    if (!FIDELITY_AREAS.includes(r.area)) out.push(`${r.id}: unknown area ${r.area}`);
    for (const c of r.conditions) if (!FIDELITY_CONDITIONS.includes(c)) out.push(`${r.id}: unknown condition ${c}`);
    if (r.source !== undefined && !sources.has(r.source)) out.push(`${r.id}: unknown source ${r.source}`);
    if (r.status === 'no-data') {
      if (r.real !== undefined) out.push(`${r.id}: has a real value but says no-data`);
      continue;
    }
    for (const k of ['metric', 'unit', 'source', 'tolerance', 'flights'] as const) if (r[k] === undefined) out.push(`${r.id}: ${k} is missing`);
    if (!Number.isFinite(r.real) || !Number.isFinite(r.sim)) out.push(`${r.id}: real and sim must be numbers`);
    if ((r.status === 'off') !== (r.kinder !== undefined)) out.push(`${r.id}: kinder belongs on off rows, and every off row needs it`);
  }
  const s = summarize(t.rows);
  if (JSON.stringify(s) !== JSON.stringify(t.summary)) out.push('summary does not add up');
  return out;
}

/** The rows that bear on any of these conditions, worst news first: off, then no-data, then matched. */
export function rowsFor(t: FidelityTable, conditions: readonly FidelityCondition[]): FidelityRow[] {
  const rank: Record<FidelityStatus, number> = { off: 0, 'no-data': 1, matched: 2 };
  return t.rows.filter((r) => r.conditions.some((c) => conditions.includes(c))).sort((a, b) => rank[a.status] - rank[b.status]);
}
