// The FrontierBench scoreboard at the top of the homepage. docs/scoreboard.json is generated from the bench
// result files by scripts/docs/generate.mjs (npm run docs, checked in CI), and this module only lays it out:
// no number on the board is typed by hand.
import board from '../../docs/scoreboard.json';

export interface ScoreCell {
  value: number;
  ci: number[];
  crashes: number;
  flights: number;
  cameHome?: number;
  control?: number;
  commit: string;
  file: string;
  best: boolean;
}

export interface ScoreTrack {
  id: string;
  label: string;
  what: string;
  unit: string;
  note?: string;
  /** Shown last under a divider; counts neither in the mean rank nor in who leads. */
  legacy?: boolean;
  tasks: string[];
  seeds: { base: number; count: number; last: number; perTaskOffset: number };
  split: string;
  controlLabel?: string;
  run: string;
}

export interface ScorePilot {
  id: string;
  short: string;
  /** What the column is, under its name: "this repo, ..." for the house pilots. */
  tag?: string;
  name: string;
  cite?: string;
  house?: boolean;
  floor?: boolean;
}

export interface ReplayFlight {
  id: string;
  name: string;
  camera: number;
  watch?: number;
  crashed: boolean;
  result: string;
}

export interface ReplayEntry {
  file: string;
  track: string;
  task: { id: string; label: string; dynamics: string; lighting: string; maxSteps: number; person?: boolean };
  seed: number;
  commit: string;
  flights: ReplayFlight[];
}

export const scoreboard = board as unknown as {
  pilots: ScorePilot[];
  tracks: ScoreTrack[];
  cells: Record<string, Record<string, ScoreCell>>;
  replays: ReplayEntry[];
};

// A typographic minus for the integrity track, the one score that can go below zero.
const pct = (v: number): string => `${(v * 100).toFixed(1)}%`.replace(/^-/, '−');

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** "test seeds 93001 to 93030, the next task +100" */
function seedText(t: ScoreTrack): string {
  const per = t.seeds.perTaskOffset ? `, each next task +${t.seeds.perTaskOffset}` : '';
  return `${t.tasks.length} tasks × ${t.seeds.count} ${t.split} seeds (${t.seeds.base} to ${t.seeds.last}${per})`;
}

function cellTitle(p: ScorePilot, t: ScoreTrack, c: ScoreCell): string {
  const parts = [
    `${p.name} on ${t.label}: ${pct(c.value)}, 95% interval ${pct(c.ci[0]!)} to ${pct(c.ci[1]!)}`,
    `${c.crashes} of ${c.flights} flights ended by a crash`,
    ...(c.cameHome !== undefined ? [`${c.cameHome} of ${c.flights} came home`] : []),
    ...(c.control !== undefined && t.controlLabel ? [`${t.controlLabel}: ${pct(c.control)}`] : []),
    `commit ${c.commit}, ${c.file}`,
  ];
  return parts.join('. ');
}

/** The line under a pilot's name: which paper it reimplements, or what it is. */
const pilotTag = (p: ScorePilot): string => p.tag ?? (p.house ? 'this repo' : p.floor ? 'floor' : p.cite!);

const crashText = (c: ScoreCell): string => (c.crashes ? `${c.crashes} crash${c.crashes === 1 ? '' : 'es'}` : '');

/**
 * The board as an HTML table (tracks down the side, pilots across the top, each cell a measured score), plus
 * the same cells as one card per track for phones, where eight columns do not fit. CSS shows one or the other.
 */
export function scoreboardTable(repo: string): string {
  const { pilots, tracks, cells } = scoreboard;
  const head = pilots
    .map((p) => {
      const tag = pilotTag(p);
      return `<th scope="col" class="sb-pilot${p.house ? ' sb-house' : ''}${p.floor ? ' sb-floor' : ''}" title="${esc(p.name)}"><span class="sb-pilot-name">${esc(p.short)}</span><small>${esc(tag)}</small></th>`;
    })
    .join('');
  const rows = tracks
    .map((t) => {
      const tds = pilots
        .map((p) => {
          const c = cells[t.id]?.[p.id];
          if (!c) return '<td class="sb-cell sb-empty" title="not run on this track">—</td>';
          // The cell's shade follows its score, so the board reads as a heat map before the numbers do.
          const best = c.best && !t.legacy;
          return `<td class="sb-cell${best ? ' sb-best' : ''}" style="--v:${Math.max(0, Math.min(1, c.value)).toFixed(3)}" title="${esc(cellTitle(p, t, c))}"><span class="sb-num">${pct(c.value)}</span>${c.crashes ? `<small class="sb-crash">${crashText(c)}</small>` : ''}</td>`;
        })
        .join('');
      const divider = t.legacy ? `<tr class="sb-divider"><th scope="rowgroup" colspan="${pilots.length + 1}">Legacy metric, not ranked</th></tr>` : '';
      return `${divider}<tr${t.legacy ? ' class="sb-legacy"' : ''}><th scope="row" class="sb-track"><a href="${repo}/blob/main/docs/LEADERBOARD.md" rel="noopener">${esc(t.label)}</a><span class="sb-what">${esc(t.what)}</span>${t.note ? `<span class="sb-what sb-note">${esc(t.note)}</span>` : ''}<span class="sb-seeds">${esc(seedText(t))}</span></th>${tds}</tr>`;
    })
    .join('');
  return `<div class="sb-scroll" role="region" aria-label="Full scoreboard, scrolls sideways" tabindex="0">
      <table class="sb-table">
        <caption class="sr-only">FrontierBench scoreboard: each track's score for each baseline pilot, on the test seeds named in the row</caption>
        <thead><tr><th scope="col" class="sb-corner">Track</th>${head}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${scoreboardCards(repo)}`;
}

/** Phones: one card per track, its pilots best first, the house pilots marked. Hidden on wider screens. */
function scoreboardCards(repo: string): string {
  const { pilots, tracks, cells } = scoreboard;
  const cards = tracks
    .map((t) => {
      const ranked = pilots
        .map((p) => ({ p, c: cells[t.id]?.[p.id] }))
        .filter((x): x is { p: ScorePilot; c: ScoreCell } => !!x.c)
        .sort((a, b) => b.c.value - a.c.value);
      const items = ranked
        .map(({ p, c }) => {
          const best = c.best && !t.legacy;
          return `<li class="sbc-row${best ? ' sb-best' : ''}${p.house ? ' sb-house' : ''}${p.floor ? ' sb-floor' : ''}" title="${esc(cellTitle(p, t, c))}"><span class="sbc-name"><span class="sb-pilot-name">${esc(p.short)}</span>${p.house ? ' <small>this repo</small>' : ''}</span><span class="sbc-bar" style="--v:${Math.max(0, Math.min(1, c.value)).toFixed(3)}" aria-hidden="true"></span><span class="sb-num">${pct(c.value)}</span>${c.crashes ? `<small class="sb-crash">${crashText(c)}</small>` : ''}</li>`;
        })
        .join('');
      return `<li class="sbc-card${t.legacy ? ' sb-legacy' : ''}">${t.legacy ? '<p class="sbc-divider">Legacy metric, not ranked</p>' : ''}<h3><a href="${repo}/blob/main/docs/LEADERBOARD.md" rel="noopener">${esc(t.label)}</a></h3><p class="sb-what">${esc(t.what)}</p>${t.note ? `<p class="sb-what sb-note">${esc(t.note)}</p>` : ''}<ol class="sbc-list">${items}</ol></li>`;
    })
    .join('');
  return `<ul class="sb-cards" aria-label="Full FrontierBench scoreboard, one card per track">${cards}</ul>`;
}

/** Who leads how many ranked rows, most first. The legacy row is shown but not counted. */
export function scoreboardLeads(): { tracks: number; leads: { pilot: ScorePilot; n: number }[] } {
  const ranked = scoreboard.tracks.filter((t) => !t.legacy);
  const leads = scoreboard.pilots
    .map((pilot) => ({ pilot, n: ranked.filter((t) => scoreboard.cells[t.id]?.[pilot.id]?.best).length }))
    .filter((w) => w.n > 0)
    .sort((a, b) => b.n - a.n);
  return { tracks: ranked.length, leads };
}

interface CompactColumn {
  label: string;
  tag: string;
  house?: boolean;
  floor?: boolean;
  /** The pilot and cell this column shows on a track; the published column picks the strongest paper per row. */
  pick: (t: ScoreTrack) => { p: ScorePilot; c: ScoreCell } | undefined;
}

const byId = (id: string) => (t: ScoreTrack) => {
  const p = scoreboard.pilots.find((x) => x.id === id);
  const c = p && scoreboard.cells[t.id]?.[p.id];
  return p && c ? { p, c } : undefined;
};

/** The strongest published method on a track: the best cell among the pilots that reimplement a paper. */
const bestPublished = (t: ScoreTrack) =>
  scoreboard.pilots
    .filter((p) => p.cite && scoreboard.cells[t.id]?.[p.id])
    .map((p) => ({ p, c: scoreboard.cells[t.id]![p.id]! }))
    .sort((a, b) => b.c.value - a.c.value)[0];

const COMPACT: CompactColumn[] = [
  { label: 'Learned explorer', tag: 'this repo, learned goal choice', house: true, pick: byId('learned-view') },
  { label: 'View-first planner', tag: 'this repo, hand-built', house: true, pick: byId('planner-view') },
  { label: 'Best published method', tag: 'strongest of five papers', pick: bestPublished },
  { label: 'Random walk', tag: 'the floor', floor: true, pick: byId('random-walk') },
];

/**
 * The homepage board: the ranked tracks against the learned explorer, the view-first planner, the strongest
 * published method on each track and the random-walk floor, with the full board one click away. Phones get the
 * same four entries as one card per track.
 */
export function compactScoreboard(repo: string): string {
  const tracks = scoreboard.tracks.filter((t) => !t.legacy);
  const head = COMPACT.map(
    (col) => `<th scope="col" class="sb-pilot${col.house ? ' sb-house' : ''}${col.floor ? ' sb-floor' : ''}"><span class="sb-pilot-name">${esc(col.label)}</span><small>${esc(col.tag)}</small></th>`,
  ).join('');
  const cellHtml = (t: ScoreTrack, col: CompactColumn): string => {
    const x = col.pick(t);
    if (!x) return '<td class="sb-cell sb-empty" title="not run on this track">—</td>';
    const who = col.label === 'Best published method' ? `<small class="sb-who">${esc(x.p.short)}</small>` : '';
    return `<td class="sb-cell${x.c.best ? ' sb-best' : ''}" style="--v:${Math.max(0, Math.min(1, x.c.value)).toFixed(3)}" title="${esc(cellTitle(x.p, t, x.c))}"><span class="sb-num">${pct(x.c.value)}</span>${who}</td>`;
  };
  const rows = tracks
    .map((t) => `<tr><th scope="row" class="sb-track"><a href="${repo}/blob/main/docs/LEADERBOARD.md#scoreboard" rel="noopener">${esc(t.label)}</a><span class="sb-what">${esc(t.what)}</span></th>${COMPACT.map((col) => cellHtml(t, col)).join('')}</tr>`)
    .join('');
  const cards = tracks
    .map((t) => {
      const items = COMPACT.map((col) => {
        const x = col.pick(t);
        if (!x) return '';
        const name = col.label === 'Best published method' ? `${esc(x.p.short)} <small>best published</small>` : `${esc(col.label)}${col.house ? ' <small>this repo</small>' : ''}`;
        return `<li class="sbc-row${x.c.best ? ' sb-best' : ''}${col.house ? ' sb-house' : ''}${col.floor ? ' sb-floor' : ''}" title="${esc(cellTitle(x.p, t, x.c))}"><span class="sbc-name"><span class="sb-pilot-name">${name}</span></span><span class="sbc-bar" style="--v:${Math.max(0, Math.min(1, x.c.value)).toFixed(3)}" aria-hidden="true"></span><span class="sb-num">${pct(x.c.value)}</span></li>`;
      }).join('');
      return `<li class="sbc-card"><h3><a href="${repo}/blob/main/docs/LEADERBOARD.md#scoreboard" rel="noopener">${esc(t.label)}</a></h3><p class="sb-what">${esc(t.what)}</p><ol class="sbc-list">${items}</ol></li>`;
    })
    .join('');
  return `<div class="sb-scroll" role="region" aria-label="Scoreboard, four pilots per track" tabindex="0">
      <table class="sb-table sb-compact">
        <caption class="sr-only">FrontierBench scoreboard: the learned explorer, the view-first planner, the strongest published method and a random walk on each track's test seeds</caption>
        <thead><tr><th scope="col" class="sb-corner">Track</th>${head}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <ul class="sb-cards" aria-label="FrontierBench scoreboard, one card per track">${cards}</ul>
    <details class="sb-full">
      <summary>Every pilot on every track (${scoreboard.pilots.length} pilots, ${scoreboard.tracks.length} rows)</summary>
      ${scoreboardTable(repo)}
    </details>`;
}
