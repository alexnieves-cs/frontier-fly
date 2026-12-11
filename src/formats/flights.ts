// FrontierBench results as flat tables: one record per flight, as JSON Lines or CSV (docs/FORMATS.md).
//
// A result file (bench/results/*.json, `frontier-fly bench --out`) holds the whole run: its summary, its task
// table and an `episodes` array. The tables here hold the flights alone, each tagged with the pilot, track and
// split it came from, so the flights of many runs can go in one file and load straight into pandas, R, DuckDB
// or a spreadsheet. JSON Lines keeps the nested stats as objects; CSV flattens them to dotted column names
// (`camera.footprint`, `drift.loop.closures`). Both round-trip: parse what was written and you get the same
// records back, every number bit for bit.
//
// The record is specified by src/formats/flight.schema.json.

/** Version of the flight record (src/formats/flight.schema.json). A new optional field is not a new version. */
export const FLIGHT_FORMAT_VERSION = 1;

/**
 * The track a flight was scored on: one of the scoreboard tracks (`HARD_TRACKS`), `v3` (or `v2`) for the legacy
 * FrontierBench tasks, or `team` for the drone-team bench.
 */
export type FlightTrack = string;

/**
 * One flight: the pilot, track, split, task and seed it was flown on, then its measurements as the result
 * file's episode holds them. Fields a task does not measure are left out (the `camera`, `returned`, `drift`,
 * `watch`, `integrity` and `dynamic` groups; the team bench measures its own set); fields added in a later
 * minor release appear as extra keys.
 */
export interface FlightRecord {
  /** Who flew it: the result's `source`, such as `baseline:planner-view` or `entry:my-planner`. */
  pilot: string;
  track: FlightTrack;
  split: string;
  task: string;
  seed: number;
  /** The real floor plan flown, on the legacy `apartments` task. */
  plan?: string;
  /** The drone flown, when it was not the default airframe. */
  drone?: string;
  coverage?: number;
  collisions?: number;
  crashed?: boolean;
  energyWh?: number;
  halfS?: number | null;
  steps?: number;
  footprint?: number;
  area?: { flown: number; footprint: number };
  footprintHalfS?: number | null;
  camera?: { footprint: number; area: number; halfS: number | null; seen?: number };
  returned?: boolean;
  drift?: { mean: number; max: number; final: number; lostTicks: number; loop?: Record<string, number>; other?: { mean: number; max: number; final: number } };
  watch?: { score: number; found: boolean; findS: number | null; kept: number; losses: number; reacquireS: number | null; breachS: number };
  integrity?: { score: number; availability: number; hmiRate: number; badShare: number; misleadShare: number; caught: number | null };
  dynamic?: { walkers: number; doorsShut: number; doors: number; closePassS: number; blockedS: number; heldS: number; personTouch: number; doorTouch: number };
  [extra: string]: unknown;
}

/**
 * The parts of a result file the tables read: its version (`hard` for the scoreboard, with its `track`, absent
 * meaning `hard`; `bench` for the legacy tasks; `teamBench` for drone teams), the `source`, the `split` and
 * the flights.
 */
export interface FlightSource {
  bench?: number;
  hard?: number;
  teamBench?: number;
  track?: string;
  source: string;
  split: string;
  episodes: readonly object[];
}

/** The tag fields in front of every record, in column order. */
const TAG_FIELDS = ['pilot', 'track', 'split', 'task', 'seed', 'plan', 'drone'] as const;

/**
 * The CSV columns in their order: the tags, then the flight's own fields, flattened. A file holds the ones its
 * flights use; fields this list does not know go after these, in the order they first appear.
 */
export const FLIGHT_COLUMNS = [
  ...TAG_FIELDS,
  'coverage',
  'collisions',
  'crashed',
  'energyWh',
  'halfS',
  'steps',
  'footprint',
  'area.flown',
  'area.footprint',
  'footprintHalfS',
  'camera.footprint',
  'camera.area',
  'camera.halfS',
  'camera.seen',
  'returned',
  'drift.mean',
  'drift.max',
  'drift.final',
  'drift.lostTicks',
  'drift.other.mean',
  'drift.other.max',
  'drift.other.final',
  'watch.score',
  'watch.found',
  'watch.findS',
  'watch.kept',
  'watch.losses',
  'watch.reacquireS',
  'watch.breachS',
  'integrity.score',
  'integrity.availability',
  'integrity.hmiRate',
  'integrity.badShare',
  'integrity.misleadShare',
  'integrity.caught',
  'dynamic.walkers',
  'dynamic.doorsShut',
  'dynamic.doors',
  'dynamic.closePassS',
  'dynamic.blockedS',
  'dynamic.heldS',
  'dynamic.personTouch',
  'dynamic.doorTouch',
] as const;

/** Columns that always hold text, so a plan named `true` or `12` stays a string. */
const STRING_COLUMNS: ReadonlySet<string> = new Set(['pilot', 'track', 'split', 'task', 'plan', 'drone']);

/** A cell that reads as a number. */
const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

/** The track a result file was scored on (`v3` for the legacy board). */
export function resultTrack(result: Pick<FlightSource, 'bench' | 'hard' | 'teamBench' | 'track'>): FlightTrack {
  if (result.hard !== undefined) return result.track ?? 'hard';
  if (result.bench !== undefined) return `v${result.bench}`;
  if (result.teamBench !== undefined) return 'team';
  throw new Error('not a FrontierBench result: it has no `hard`, `bench` or `teamBench` version');
}

/** A result file's flights as records, in the file's order. */
export function flightRecords(result: FlightSource): FlightRecord[] {
  const track = resultTrack(result);
  return result.episodes.map((episode) => {
    const { task, seed, plan, drone, ...rest } = episode as Record<string, unknown>;
    if (typeof task !== 'string' || typeof seed !== 'number') throw new Error('a flight without a task and a seed');
    return {
      pilot: result.source,
      track,
      split: result.split,
      task,
      seed,
      ...(plan === undefined ? {} : { plan }),
      ...(drone === undefined ? {} : { drone }),
      ...rest,
    } as FlightRecord;
  });
}

/** The episodes back from records: the tag fields taken off, the flight's own fields in their order. */
export function recordEpisodes(records: readonly FlightRecord[]): Record<string, unknown>[] {
  return records.map((r) => {
    const episode: Record<string, unknown> = { ...r };
    delete episode.pilot;
    delete episode.track;
    delete episode.split;
    return episode;
  });
}

// ------------------------------------------------------------------------------------------- JSON Lines

/** Records as JSON Lines: one JSON object per line, newline-terminated. */
export function flightsToJsonl(records: readonly FlightRecord[]): string {
  return records.map((r) => `${JSON.stringify(r)}\n`).join('');
}

/** Parse JSON Lines written by flightsToJsonl (or by hand): blank lines are skipped, a bad line names its number. */
export function parseFlightsJsonl(text: string): FlightRecord[] {
  const out: FlightRecord[] = [];
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (e) {
      throw new Error(`line ${i + 1} is not JSON: ${(e as Error).message}`, { cause: e });
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`line ${i + 1} is not a JSON object`);
    out.push(value as FlightRecord);
  });
  return out;
}

// ------------------------------------------------------------------------------------------- CSV

function flatten(value: Record<string, unknown>, prefix: string, into: Map<string, unknown>): void {
  for (const [k, v] of Object.entries(value)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) flatten(v as Record<string, unknown>, key, into);
    else into.set(key, v);
  }
}

/** The CSV columns for these records: the known ones they use, in the documented order, then any others. */
export function flightColumns(records: readonly FlightRecord[]): string[] {
  const used = new Set<string>();
  const extra: string[] = [];
  for (const r of records) {
    const flat = new Map<string, unknown>();
    flatten(r, '', flat);
    for (const k of flat.keys()) {
      if (used.has(k)) continue;
      used.add(k);
      if (!(FLIGHT_COLUMNS as readonly string[]).includes(k)) extra.push(k);
    }
  }
  return [...FLIGHT_COLUMNS.filter((c) => used.has(c)), ...extra];
}

function cell(v: unknown): string {
  if (v === undefined) return '';
  if (v === null) return 'null';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`cannot write ${v} to CSV: results hold finite numbers only`);
    return Object.is(v, -0) ? '-0' : String(v);
  }
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v !== 'string') throw new Error(`cannot write ${Array.isArray(v) ? 'a list' : typeof v} to a CSV cell: flight fields are numbers, booleans, text or null`);
  // Text that would read back as something else (a number, true, null, nothing) is quoted, so it stays text.
  return v === '' || v === 'null' || v === 'true' || v === 'false' || NUMBER.test(v) ? `"${v}"` : quote(v);
}

function quote(s: string): string {
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Records as CSV (RFC 4180, comma-separated, a header row, `\n` line ends). Nested fields become dotted
 * columns. An empty cell is a field the flight does not have; `null` is a field that is null (a half time
 * never reached). Numbers are written in the shortest form that reads back to the same double.
 */
export function flightsToCsv(records: readonly FlightRecord[]): string {
  const columns = flightColumns(records);
  const lines = [columns.map(quote).join(',')];
  for (const r of records) {
    const flat = new Map<string, unknown>();
    flatten(r, '', flat);
    lines.push(columns.map((c) => cell(flat.get(c))).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/** Split CSV text into rows of raw cells, with a flag for each cell that was quoted. */
function csvRows(text: string): { value: string; quoted: boolean }[][] {
  const rows: { value: string; quoted: boolean }[][] = [];
  let row: { value: string; quoted: boolean }[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    let value = '';
    let quoted = false;
    if (text[i] === '"') {
      quoted = true;
      i++;
      for (;;) {
        if (i >= n) throw new Error(`unterminated quoted cell on row ${rows.length + 1}`);
        const ch = text[i]!;
        if (ch === '"') {
          if (text[i + 1] === '"') {
            value += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += ch;
        i++;
      }
    } else {
      while (i < n && text[i] !== ',' && text[i] !== '\n' && text[i] !== '\r') value += text[i++];
    }
    row.push({ value, quoted });
    if (text[i] === ',') {
      i++;
      continue;
    }
    if (text[i] === '\r') i++;
    if (text[i] === '\n') i++;
    rows.push(row);
    row = [];
  }
  return rows.filter((r) => !(r.length === 1 && r[0]!.value === '' && !r[0]!.quoted));
}

function typed(column: string, raw: { value: string; quoted: boolean }): unknown {
  const { value, quoted } = raw;
  if (!quoted && value === '') return undefined;
  if (quoted || STRING_COLUMNS.has(column)) return value;
  if (value === 'null') return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (NUMBER.test(value)) return Number(value);
  return value;
}

function setPath(target: Record<string, unknown>, path: string, v: unknown): void {
  const parts = path.split('.');
  let at = target;
  for (const p of parts.slice(0, -1)) {
    const next = at[p];
    if (next === undefined) at = at[p] = {};
    else if (next !== null && typeof next === 'object') at = next as Record<string, unknown>;
    else throw new Error(`column ${path} is under ${p}, which is not a group`);
  }
  at[parts[parts.length - 1]!] = v;
}

/**
 * Parse CSV written by flightsToCsv back into records: dotted columns nest again, empty cells are left out,
 * `null`, `true`, `false` and numbers are typed (the text columns pilot, track, split, task, plan and drone
 * always stay strings).
 */
export function parseFlightsCsv(text: string): FlightRecord[] {
  const rows = csvRows(text);
  if (!rows.length) return [];
  const header = rows[0]!.map((c) => c.value);
  for (const required of ['pilot', 'track', 'split', 'task', 'seed']) if (!header.includes(required)) throw new Error(`the CSV has no ${required} column`);
  return rows.slice(1).map((cells, r) => {
    if (cells.length !== header.length) throw new Error(`row ${r + 2} has ${cells.length} cells; the header has ${header.length}`);
    const record: Record<string, unknown> = {};
    header.forEach((column, c) => {
      const v = typed(column, cells[c]!);
      if (v !== undefined) setPath(record, column, v);
    });
    return record as FlightRecord;
  });
}
