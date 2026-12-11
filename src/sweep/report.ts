/**
 * The sweep report: one HTML file with its styles, charts and data inside, so it opens anywhere and can be
 * attached to an issue or a pull request. It is a pure function of the experiment and its flights: no clock,
 * no machine name, no run time. A sweep that was stopped and resumed writes the same bytes as one that ran
 * straight through, and tests/unit/sweep.test.ts holds it to that.
 *
 * Statistics: a cell's score is the mean over tasks of each task's mean flight score, as the scoreboard
 * scores a pilot. Intervals are 95% bootstrap intervals, resampling flights within each task (2,000
 * resamples, fixed seed). Comparisons are paired: the same task, seed and plan flown both ways.
 */
import { RNG } from '../shared/rng';
import { SAFE_COLLISIONS } from '../bench/tasks';
import { experimentConfigs, flightKey, flightScore, scoreLabel, seedsTag, type Experiment, type SweepFlight, type SweepTrack } from './experiment';

export interface SweepReportMeta {
  /** sha256 of the resolved experiment (pilot files and drone files included): what a resume checks. */
  experimentHash: string;
  /** frontier-fly version that flew it. */
  version: string;
  /** Task ids in the track's order (only the ones flown). */
  tasks: readonly string[];
  /** Flights the experiment asks for; the report says so when it holds fewer. */
  expected: number;
  /** The command that runs (or resumes) the sweep, without --out. */
  command: string;
}

const RESAMPLES = 2000;

export interface Stat {
  mean: number;
  ci: [number, number];
  n: number;
}

/** Mean of task means, with a bootstrap interval that resamples within each task. Groups in a fixed order. */
export function stratified(groups: readonly number[][], label: string): Stat {
  const gs = groups.filter((g) => g.length);
  const n = gs.reduce((a, g) => a + g.length, 0);
  if (!gs.length) return { mean: 0, ci: [0, 0], n: 0 };
  const mean = gs.reduce((a, g) => a + g.reduce((x, y) => x + y, 0) / g.length, 0) / gs.length;
  const rng = new RNG(7, `sweep:${label}`);
  const means = new Float64Array(RESAMPLES);
  for (let b = 0; b < RESAMPLES; b++) {
    let total = 0;
    for (const g of gs) {
      let sum = 0;
      for (let i = 0; i < g.length; i++) sum += g[Math.floor(rng.next() * g.length)]!;
      total += sum / g.length;
    }
    means[b] = total / gs.length;
  }
  means.sort();
  return { mean, ci: [means[Math.floor(RESAMPLES * 0.025)]!, means[Math.floor(RESAMPLES * 0.975)]!], n };
}

export interface SweepCell {
  pilot: string;
  config: string;
  flights: number;
  score: Stat;
  crashed: number;
  safe: number;
  /** Mean flight score per task, by task id. */
  tasks: Record<string, number>;
}

export interface SweepComparison {
  /** What is compared: a pilot against the baseline pilot on one config, or a config against the baseline config for one pilot. */
  kind: 'pilot' | 'config';
  pilot: string;
  config: string;
  against: string;
  /** Paired flights (same task, seed and plan). */
  pairs: number;
  diff: Stat;
  better: number;
  worse: number;
}

export interface SweepSummary {
  name: string;
  track: SweepTrack;
  scoreLabel: string;
  split: string;
  flights: number;
  expected: number;
  experimentHash: string;
  version: string;
  pilots: string[];
  configs: string[];
  tasks: string[];
  cells: SweepCell[];
  comparisons: SweepComparison[];
}

/** Every number the report shows, from the flights alone. */
export function summarizeSweep(e: Experiment, landed: readonly SweepFlight[], meta: SweepReportMeta): SweepSummary {
  // Sums of floats depend on their order: put the flights in one fixed order, whatever order they landed in.
  const flights = canonical(landed);
  const track = e.track ?? 'hard';
  const configs = experimentConfigs(e).map((c) => c.name);
  const score = (f: SweepFlight) => flightScore(track, f as unknown as Record<string, unknown>);
  const byCell = new Map<string, SweepFlight[]>();
  for (const f of flights) {
    const k = `${f.pilot}|${f.config}`;
    let list = byCell.get(k);
    if (!list) byCell.set(k, (list = []));
    list.push(f);
  }
  const groups = (fs: readonly SweepFlight[], value: (f: SweepFlight) => number) => meta.tasks.map((t) => fs.filter((f) => f.task === t).map(value));
  const cells: SweepCell[] = [];
  for (const pilot of e.pilots) {
    for (const config of configs) {
      const fs = byCell.get(`${pilot}|${config}`) ?? [];
      const g = groups(fs, score);
      const tasks: Record<string, number> = {};
      meta.tasks.forEach((t, i) => {
        if (g[i]!.length) tasks[t] = g[i]!.reduce((a, b) => a + b, 0) / g[i]!.length;
      });
      cells.push({ pilot, config, flights: fs.length, score: stratified(g, `${pilot}|${config}`), crashed: fs.filter((f) => f.crashed === true).length, safe: fs.filter((f) => typeof f.collisions === 'number' && f.collisions <= SAFE_COLLISIONS).length, tasks });
    }
  }
  const comparisons: SweepComparison[] = [];
  const pair = (kind: 'pilot' | 'config', pilot: string, config: string, basePilot: string, baseConfig: string) => {
    const base = new Map<string, number>();
    for (const f of byCell.get(`${basePilot}|${baseConfig}`) ?? []) base.set(flightKey({ ...f, pilot: '', config: '' }), score(f));
    const diffs = new Map<string, number[]>();
    let better = 0;
    let worse = 0;
    let pairs = 0;
    for (const f of byCell.get(`${pilot}|${config}`) ?? []) {
      const b = base.get(flightKey({ ...f, pilot: '', config: '' }));
      if (b === undefined) continue;
      const d = score(f) - b;
      pairs++;
      if (d > 1e-9) better++;
      else if (d < -1e-9) worse++;
      let list = diffs.get(f.task);
      if (!list) diffs.set(f.task, (list = []));
      list.push(d);
    }
    const diff = stratified(meta.tasks.map((t) => diffs.get(t) ?? []), `${kind}|${pilot}|${config}`);
    comparisons.push({ kind, pilot, config, against: kind === 'pilot' ? basePilot : baseConfig, pairs, diff, better, worse });
  };
  for (const config of configs) for (const pilot of e.pilots.slice(1)) pair('pilot', pilot, config, e.pilots[0]!, config);
  for (const pilot of e.pilots) for (const config of configs.slice(1)) pair('config', pilot, config, pilot, configs[0]!);
  return { name: e.name, track, scoreLabel: scoreLabel(track), split: seedsTag(e.seeds), flights: flights.length, expected: meta.expected, experimentHash: meta.experimentHash, version: meta.version, pilots: [...e.pilots], configs, tasks: [...meta.tasks], cells, comparisons };
}

/** Flights in one fixed order: by pilot, config, task, seed and plan. */
export function canonical(flights: readonly SweepFlight[]): SweepFlight[] {
  return flights.map((f) => [flightKey(f), f] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((x) => x[1]);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const pts = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)}`;

/** A single-hue ramp from a pale to a deep blue; text turns white on the dark half. Reads the same in light and dark mode. */
function heat(v: number): string {
  const t = Math.max(0, Math.min(1, v));
  const lo = [238, 244, 251];
  const hi = [22, 70, 140];
  const c = lo.map((l, i) => Math.round(l + (hi[i]! - l) * t));
  return `background:rgb(${c.join(',')});color:${t > 0.55 ? '#fff' : '#10233d'}`;
}

/** One row of dots, a flight each, on a 0 to 100% axis; crashed flights are drawn as red rings. */
function strip(track: SweepTrack, fs: readonly SweepFlight[]): string {
  const w = 220;
  const h = 18;
  const dots = fs
    .map((f) => {
      const x = (4 + flightScore(track, f as unknown as Record<string, unknown>) * (w - 8)).toFixed(1);
      return f.crashed === true ? `<circle cx="${x}" cy="9" r="3.2" class="crash"/>` : `<circle cx="${x}" cy="9" r="2.6"/>`;
    })
    .join('');
  return `<svg class="strip" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${fs.length} flights"><line x1="4" x2="${w - 4}" y1="9" y2="9"/>${dots}</svg>`;
}

const STYLE = `
:root{color-scheme:light dark;--bg:#fff;--fg:#14202e;--muted:#5b6878;--line:#d9e0e8;--card:#f6f8fb;--accent:#16468c;--good:#1d7a46;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#0e141b;--fg:#e4eaf1;--muted:#97a3b1;--line:#2a3542;--card:#151d26;--accent:#8db7ee;--good:#5fc48a;--bad:#ff8a80}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1100px;margin:0 auto;padding:32px 20px 64px}h1{font-size:28px;margin:0 0 4px}h2{font-size:19px;margin:36px 0 8px}
p{margin:6px 0}.muted{color:var(--muted)}.lede{font-size:16px;max-width:760px}
.facts{display:flex;flex-wrap:wrap;gap:8px 28px;margin:16px 0;padding:14px 16px;background:var(--card);border:1px solid var(--line);border-radius:10px}
.facts div{min-width:120px}.facts b{display:block;font-size:20px}.facts span{color:var(--muted);font-size:13px}
.banner{padding:10px 14px;border-radius:8px;border:1px solid var(--bad);color:var(--bad);margin:12px 0}
.scroll{overflow-x:auto}table{border-collapse:collapse;font-variant-numeric:tabular-nums;margin:8px 0}
th,td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap}th{font-weight:600;font-size:13px;color:var(--muted)}
th:first-child,td:first-child{text-align:left}td.heat{border:2px solid var(--bg);min-width:120px;text-align:center}
td.heat small{display:block;opacity:.85;font-size:11px}.good{color:var(--good);font-weight:600}.bad{color:var(--bad);font-weight:600}
code,pre{font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}pre{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px;overflow-x:auto}
svg.strip line{stroke:var(--line)}svg.strip circle{fill:var(--accent);fill-opacity:.45}svg.strip circle.crash{fill:none;stroke:var(--bad);stroke-width:1.4}
details{margin:8px 0}summary{cursor:pointer;color:var(--accent)}footer{margin-top:40px;color:var(--muted);font-size:13px}
`;

/** The report as one self-contained HTML document. */
export function renderSweepReport(e: Experiment, flights: readonly SweepFlight[], meta: SweepReportMeta): string {
  const s = summarizeSweep(e, flights, meta);
  const track = s.track;
  const configs = experimentConfigs(e);
  const label = (name: string) => configs.find((c) => c.name === name)?.label ?? name;
  const cell = (p: string, c: string) => s.cells.find((x) => x.pilot === p && x.config === c)!;
  const title = e.title ?? e.name;
  const seeds = e.seeds.split ? `${e.seeds.split} split${e.seeds.limit ? `, first ${e.seeds.limit} seeds of each task` : ''}` : `seed block ${e.seeds.base} (${e.seeds.count} per task)`;
  const best = [...s.cells].filter((c) => c.flights).sort((a, b) => b.score.mean - a.score.mean)[0];
  const crashes = s.cells.reduce((a, c) => a + c.crashed, 0);
  const sorted = canonical(flights);
  const out: string[] = [];
  out.push(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`);
  out.push(`<title>${esc(title)}: sweep report</title><meta name="generator" content="frontier-fly ${esc(s.version)} sweep"><style>${STYLE}</style></head><body><main>`);
  out.push(`<h1>${esc(title)}</h1><p class="muted">frontier-fly sweep report · ${esc(track)} track · ${esc(seeds)}</p>`);
  if (e.description) out.push(`<p class="lede">${esc(e.description)}</p>`);
  if (s.flights < s.expected) out.push(`<p class="banner">Partial: ${s.flights} of ${s.expected} flights so far. Run <code>${esc(meta.command)}</code> again (with the same <code>--out</code>, if one was given) to finish the sweep.</p>`);
  out.push(`<div class="facts"><div><b>${s.flights}</b><span>flights</span></div><div><b>${s.pilots.length}</b><span>pilot${s.pilots.length === 1 ? '' : 's'}</span></div><div><b>${s.configs.length}</b><span>config${s.configs.length === 1 ? '' : 's'}</span></div><div><b>${s.tasks.length}</b><span>task${s.tasks.length === 1 ? '' : 's'}</span></div><div><b>${crashes}</b><span>crashed flights</span></div>${best ? `<div><b>${pct(best.score.mean)}</b><span>best: ${esc(best.pilot)} · ${esc(label(best.config))}</span></div>` : ''}</div>`);

  out.push(`<h2>Scores</h2><p class="muted">Each cell is the ${esc(s.scoreLabel)} (mean over tasks of each task's mean flight), its 95% bootstrap interval, and crashed flights. Darker is better.</p>`);
  out.push(`<div class="scroll"><table><thead><tr><th>Pilot</th>${configs.map((c) => `<th style="text-align:center">${esc(c.label ?? c.name)}</th>`).join('')}</tr></thead><tbody>`);
  for (const p of s.pilots) {
    out.push(`<tr><td>${esc(p)}</td>${s.configs.map((c) => {
      const x = cell(p, c);
      if (!x.flights) return `<td class="heat muted">no flights</td>`;
      return `<td class="heat" style="${heat(x.score.mean)}">${pct(x.score.mean)}<small>${pct(x.score.ci[0])} to ${pct(x.score.ci[1])} · ${x.crashed}/${x.flights} crashed</small></td>`;
    }).join('')}</tr>`);
  }
  out.push(`</tbody></table></div>`);

  const comparisonTable = (rows: SweepComparison[], head: string, name: (r: SweepComparison) => string) => {
    out.push(`<div class="scroll"><table><thead><tr><th>${head}</th><th>Against</th><th>Difference</th><th>95% interval</th><th>Better</th><th>Worse</th><th>Pairs</th></tr></thead><tbody>`);
    for (const r of rows) {
      const sig = r.pairs && r.diff.ci[0] > 0 ? 'good' : r.pairs && r.diff.ci[1] < 0 ? 'bad' : '';
      out.push(`<tr><td>${esc(name(r))}</td><td>${esc(r.kind === 'pilot' ? r.against : label(r.against))}</td><td class="${sig}">${r.pairs ? `${pts(r.diff.mean)} pts` : '-'}</td><td>${r.pairs ? `${pts(r.diff.ci[0])} to ${pts(r.diff.ci[1])}` : '-'}</td><td>${r.better}</td><td>${r.worse}</td><td>${r.pairs}</td></tr>`);
    }
    out.push(`</tbody></table></div>`);
  };
  const pilotRows = s.comparisons.filter((c) => c.kind === 'pilot');
  if (pilotRows.length) {
    out.push(`<h2>Pilots against ${esc(s.pilots[0]!)}</h2><p class="muted">Paired: the same task, seed and plan flown by both pilots on the same config. Green: the interval is above zero; red: below.</p>`);
    comparisonTable(pilotRows, 'Pilot · config', (r) => `${r.pilot} · ${label(r.config)}`);
  }
  const configRows = s.comparisons.filter((c) => c.kind === 'config');
  if (configRows.length) {
    out.push(`<h2>Configs against ${esc(label(s.configs[0]!))}</h2><p class="muted">Paired: the same pilot, task, seed and plan on both configs.</p>`);
    comparisonTable(configRows, 'Config · pilot', (r) => `${label(r.config)} · ${r.pilot}`);
  }

  out.push(`<h2>By task</h2><p class="muted">Mean ${esc(s.scoreLabel)} per task.</p><div class="scroll"><table><thead><tr><th>Pilot · config</th>${s.tasks.map((t) => `<th>${esc(t)}</th>`).join('')}</tr></thead><tbody>`);
  for (const x of s.cells) out.push(`<tr><td>${esc(x.pilot)} · ${esc(label(x.config))}</td>${s.tasks.map((t) => (x.tasks[t] === undefined ? '<td class="muted">-</td>' : `<td>${pct(x.tasks[t]!)}</td>`)).join('')}</tr>`);
  out.push(`</tbody></table></div>`);

  out.push(`<h2>Every flight</h2><p class="muted">One dot per flight on a 0 to 100% axis; red rings crashed.</p><div class="scroll"><table><thead><tr><th>Pilot · config</th><th style="text-align:left">Flights</th><th>Median</th></tr></thead><tbody>`);
  for (const x of s.cells) {
    const fs = sorted.filter((f) => f.pilot === x.pilot && f.config === x.config);
    const vals = fs.map((f) => flightScore(track, f as unknown as Record<string, unknown>)).sort((a, b) => a - b);
    const median = vals.length ? (vals.length % 2 ? vals[(vals.length - 1) / 2]! : (vals[vals.length / 2 - 1]! + vals[vals.length / 2]!) / 2) : 0;
    out.push(`<tr><td>${esc(x.pilot)} · ${esc(label(x.config))}</td><td style="text-align:left">${strip(track, fs)}</td><td>${vals.length ? pct(median) : '-'}</td></tr>`);
  }
  out.push(`</tbody></table></div>`);

  const crashed = sorted.filter((f) => f.crashed === true);
  out.push(`<h2>Crashed flights</h2>`);
  if (!crashed.length) out.push(`<p>None of the ${s.flights} flights crashed.</p>`);
  else {
    out.push(`<p class="muted">${crashed.length} flight${crashed.length === 1 ? '' : 's'}${crashed.length > 50 ? '; the first 50 by pilot, config, task and seed' : ''}. Every one flies again the same way from its task and seed.</p><div class="scroll"><table><thead><tr><th>Pilot</th><th>Config</th><th>Task</th><th>Seed</th><th>Plan</th><th>Score</th><th>Steps</th></tr></thead><tbody>`);
    for (const f of crashed.slice(0, 50)) out.push(`<tr><td>${esc(f.pilot)}</td><td>${esc(label(f.config))}</td><td>${esc(f.task)}</td><td>${f.seed}</td><td>${esc(String(f.plan ?? ''))}</td><td>${pct(flightScore(track, f as unknown as Record<string, unknown>))}</td><td>${typeof f.steps === 'number' ? f.steps : ''}</td></tr>`);
    out.push(`</tbody></table></div>`);
  }

  out.push(`<h2>Reproduce</h2><p>Every flight is deterministic: the same experiment flies the same flights on any machine. Run <code>${esc(meta.command)}</code> from a frontier-fly ${esc(s.version)} checkout; a stopped run picks up where it stopped.</p>`);
  out.push(`<p class="muted">Experiment hash <code>${esc(s.experimentHash)}</code> (the file, its drone files and its pilot files).</p>`);
  out.push(`<details><summary>Experiment file</summary><pre>${esc(JSON.stringify(e, null, 2))}</pre></details>`);
  out.push(`<script type="application/json" id="sweep-summary">${JSON.stringify(s).replace(/</g, '\\u003c')}</script>`);
  out.push(`<footer>frontier-fly ${esc(s.version)} · ${s.flights} flights · ${esc(s.track)} track · ${esc(s.split)}. Simulation only.</footer></main></body></html>\n`);
  return out.join('\n');
}
