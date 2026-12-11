// docs/LEADERBOARD.md tables, from bench/results/*.json (npm run bench:board) and
// bench/entries/*/result.json (submitted entries, re-scored in CI by npm run bench:verify).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// A typographic minus for the integrity track, the one score that can go below zero.
const pct = (v) => `${(v * 100).toFixed(1)}%`.replace(/^-/, '−');
/** An entry's name is its author's text: keep it from adding links, HTML or table cells. */
const plain = (name) => String(name).replace(/[|[\]<>`\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

function table(head, rows) {
  const line = (cells) => `| ${cells.join(' | ')} |`;
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

export function readResults(root, dir = 'bench/results') {
  const out = [];
  const results = join(root, dir);
  if (existsSync(results)) for (const f of readdirSync(results).sort()) if (f.endsWith('.json')) out.push({ ...JSON.parse(readFileSync(join(results, f), 'utf8')), path: `${dir}/${f}` });
  if (dir !== 'bench/results') return out;
  const entries = join(root, 'bench/entries');
  if (existsSync(entries))
    for (const d of readdirSync(entries).sort()) {
      const p = join(entries, d, 'result.json');
      if (!existsSync(p)) continue;
      const r = JSON.parse(readFileSync(p, 'utf8'));
      // A twin re-flies a baseline in another language (bench:verify checks they match); it is a check, not a new row.
      if (r.twin === undefined) out.push({ ...r, path: `bench/entries/${d}` });
    }
  return out;
}

/** Results of the current version only: a board never ranks scores flown under different rules. */
function current(rows) {
  const v = Math.max(0, ...rows.map((r) => r.bench ?? 0));
  return rows.filter((r) => (r.bench ?? 0) === v);
}

/** Flights the crash rule ended, as a share (v3 results; v2 flew without the rule). */
const crashes = (r) => {
  if (r.crashShare === undefined) return '—';
  // Counts, not a rounded share: 1 crash in 240 flights is not "0%".
  if (Array.isArray(r.episodes) && r.episodes.length) return `${r.episodes.filter((e) => e.crashed).length} of ${r.episodes.length}`;
  return `${(r.crashShare * 100).toFixed(1)}%`;
};

/** Small deterministic generator, so the board's intervals do not change between runs of the docs. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Score of `a` minus score of `b` with a paired 95% bootstrap interval: both pilots flew the same
 * buildings, so flights are resampled as pairs, within each task (the score is a mean over tasks).
 * Null when the two results do not hold the same flights.
 */
export function pairedScoreGap(a, b, resamples = 4000, value = (e) => e.coverage) {
  if (!Array.isArray(a?.episodes) || !Array.isArray(b?.episodes)) return null;
  const key = (e) => `${e.task}:${e.seed}`;
  const other = new Map(b.episodes.map((e) => [key(e), value(e)]));
  const byTask = new Map();
  for (const e of a.episodes) {
    if (!other.has(key(e))) return null;
    if (!byTask.has(e.task)) byTask.set(e.task, []);
    byTask.get(e.task).push(value(e) - other.get(key(e)));
  }
  if (a.episodes.length !== b.episodes.length || !byTask.size) return null;
  const tasks = [...byTask.values()];
  const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const gap = mean(tasks.map(mean));
  const rand = mulberry32(7);
  const draws = [];
  for (let i = 0; i < resamples; i++) {
    let sum = 0;
    for (const d of tasks) {
      let s = 0;
      for (let j = 0; j < d.length; j++) s += d[Math.floor(rand() * d.length)];
      sum += s / d.length;
    }
    draws.push(sum / tasks.length);
  }
  draws.sort((x, y) => x - y);
  return { gap, ci: [draws[Math.floor(resamples * 0.025)], draws[Math.floor(resamples * 0.975)]] };
}

const gapCell = (g) => {
  if (!g) return '—';
  const pts = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}`;
  const tied = g.ci[0] <= 0 && g.ci[1] >= 0;
  return `${pts(g.gap)} (${pts(g.ci[0])} to ${pts(g.ci[1])})${tied ? ', tied' : ''}`;
};

/** A paired gap for prose: "+4.9 points (95% interval −9.5 to +21.5)". */
export function gapPoints(g) {
  if (!g) return '—';
  const pts = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}`;
  return `${pts(g.gap)} points (95% interval ${pts(g.ci[0])} to ${pts(g.ci[1])})`;
}

function readTeam(root) {
  const out = [];
  const results = join(root, 'bench/results/team');
  if (existsSync(results)) for (const f of readdirSync(results).sort()) if (f.endsWith('.json')) out.push({ ...JSON.parse(readFileSync(join(results, f), 'utf8')), path: `bench/results/team/${f}` });
  const entries = join(root, 'bench/entries');
  if (existsSync(entries))
    for (const d of readdirSync(entries).sort()) {
      const p = join(entries, d, 'team-result.json');
      if (existsSync(p)) out.push({ ...JSON.parse(readFileSync(p, 'utf8')), path: `bench/entries/${d}` });
    }
  return out.filter((r) => r.split === 'test');
}

function teamBoard(root) {
  const rows = readTeam(root);
  if (!rows.length) return '_Run `npm run bench:team -- --board`._';
  const tasks = rows.find((r) => r.taskDefs)?.taskDefs ?? [];
  rows.sort((a, b) => b.score - a.score);
  const sec = (v) => (v === null ? '—' : `${Math.round(v)} s`);
  return table(
    ['#', 'Team', 'Drones', 'Score', ...tasks.flatMap((t) => [t.id, `${t.id}: base knows`, `${t.id}: 80% in`]), 'Commit'],
    rows.map((r, i) => [
      String(i + 1),
      r.baseline ? `${r.name} (baseline)` : `[${plain(r.name)}](../${r.path})`,
      String(r.entry.drones),
      `**${pct(r.score)}**`,
      ...tasks.flatMap((t) => {
        const s = r.tasks[t.id];
        return s ? [pct(s.coverage), pct(s.baseKnown), `${sec(s.t80)} (${Math.round(s.reached80 * 100)}%)`] : ['—', '—', '—'];
      }),
      `\`${r.commit}\``,
    ]),
  );
}

/** Baselines that reimplement published exploration methods (src/sim/explorers), beside the house planner. */
const PUBLISHED = ['planner', 'planner-view', 'info-gain', 'nbvp', 'rapid-frontier', 'yamauchi', 'boustrophedon', 'random-walk'];

function publishedTable(rows) {
  rows = current(rows);
  const by = Object.fromEntries(rows.filter((r) => r.baseline).map((r) => [r.source?.replace('baseline:', ''), r]));
  const have = PUBLISHED.filter((id) => by[id]);
  if (have.length < 2) return '_Run `npm run bench:board -- --only yamauchi,nbvp,boustrophedon`._';
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const over = (r, f) => {
    const xs = Object.values(r.tasks).map(f).filter((v) => v !== null && v !== undefined);
    return xs.length ? mean(xs) : null;
  };
  return table(
    ['Pilot', 'Score (flown)', 'Footprint score', 'Footprint curve area', 'Half seen, s', 'Flights ended by a crash', 'Flights that touched nothing'],
    have.map((id) => {
      const r = by[id];
      const area = over(r, (t) => t.area?.footprint);
      const half = over(r, (t) => t.footprintHalfS);
      return [
        id === 'planner' || id === 'planner-view' ? `${r.name} (this repository)` : r.name,
        pct(r.score),
        r.footprintScore === undefined ? '—' : pct(r.footprintScore),
        area === null ? '—' : area.toFixed(2),
        half === null ? '—' : half.toFixed(1),
        crashes(r),
        `${Math.round(r.safeShare * 100)}%`,
      ];
    }),
  );
}

/** The v2 board (no crash rule, the old airframe's power model), kept so earlier citations can be checked. */
function v2Board(root) {
  const rows = readResults(root, 'bench/results/v2').filter((r) => r.split === 'test' && r.bench === 2);
  if (!rows.length) return '';
  const tasks = rows.find((r) => r.taskDefs)?.taskDefs ?? [];
  rows.sort((a, b) => b.score - a.score);
  return table(
    ['#', 'Pilot', 'Score', ...tasks.map((t) => t.id), 'Flights that touched nothing', 'Commit'],
    rows.map((r, i) => [String(i + 1), plain(r.name), pct(r.score), ...tasks.map((t) => (r.tasks[t.id] ? pct(r.tasks[t.id].coverage) : '—')), `${Math.round(r.safeShare * 100)}%`, `\`${r.commit}\``]),
  );
}

/** Two baselines' scores, for prose that compares them (null when either is missing). */
export function benchPair(root, a, b) {
  const rows = current(readResults(root).filter((r) => r.split === 'test' && r.baseline));
  const by = (id) => rows.find((r) => r.source === `baseline:${id}`);
  const ra = by(a);
  const rb = by(b);
  return ra && rb ? { a: ra, b: rb, version: ra.bench } : null;
}

/** FrontierBench Hard (src/bench/hard.ts): bench/results/hard/*.json, ranked by the camera footprint. */
function hardBoard(root) {
  return {
    ...trackBoard(root, 'bench/results/hard', 'BENCH_HARD', ''),
    ...trackBoard(root, 'bench/results/hard-return', 'BENCH_RETURN', ' --track return'),
    ...trackBoard(root, 'bench/results/hard-drift', 'BENCH_DRIFT', ' --track drift', 'bench/results/hard-drift-truth'),
    ...trackBoard(root, 'bench/results/hard-drift-hard', 'BENCH_DRIFT_HARD', ' --track drift-hard', 'bench/results/hard-drift-hard-truth'),
    ...trackBoard(root, 'bench/results/hard-sensor', 'BENCH_SENSOR', ' --track sensor', 'bench/results/hard-sensor-healthy', 'Same flights, healthy sensors'),
    ...watchBoard(root),
    ...integrityBoard(root),
    ...trackBoard(root, 'bench/results/hard-dynamic', 'BENCH_DYNAMIC', ' --track dynamic', 'bench/results/hard-dynamic-still', 'Same flights, nothing moving'),
  };
}

/** Test rows of a Hard track that carry `field`, at the newest bench version, best first by it. */
function currentBy(root, dir, field) {
  const rows = readResults(root, dir).filter((r) => r.split === 'test' && r[field] !== undefined);
  const v = Math.max(0, ...rows.map((r) => r.hard ?? 0));
  return rows.filter((r) => (r.hard ?? 0) === v).sort((a, b) => b[field] - a[field]);
}

const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
const pilotCell = (r) => (r.baseline ? `${r.name} (baseline)` : `[${plain(r.name)}](../${r.path})`);
const seconds = (v) => (v === null || v === undefined ? '—' : `${v.toFixed(1)} s`);
const meanOf = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** The overwatch track's board (bench/overwatch.ts): the share of the flight the lost person was in camera view from 2 m or more. */
function watchBoard(root) {
  const cur = currentBy(root, 'bench/results/hard-overwatch', 'watchScore');
  if (!cur.length) {
    const none = Object.fromEntries(['OW_LEAD', 'OW_LEAD_FIND', 'OW_LEAD_FOUND', 'OW_HOUSE', 'OW_HOUSE_RANK', 'OW_HOUSE_FIND', 'OW_HOUSE_FOUND', 'OW_HOUSE_GAP', 'OW_KEPT_RANGE'].map((k) => [k, '—']));
    return { ...none, BENCH_OVERWATCH: '_Run `npm run bench:hard -- --track overwatch --only planner-view,nbvp --split test`._', BENCH_OVERWATCH_TASKS: '' };
  }
  const tasks = cur[0].taskDefs;
  const eps = (r) => r.episodes ?? [];
  const found = (r) => `${eps(r).filter((e) => e.watch.found).length} of ${eps(r).length}`;
  const findS = (r) => meanOf(eps(r).filter((e) => e.watch.found).map((e) => e.watch.findS));
  const kept = (r) => meanOf(eps(r).filter((e) => e.watch.found).map((e) => e.watch.kept));
  const breach = (r) => meanOf(eps(r).map((e) => e.watch.breachS));
  // Inline numbers for the results prose (scripts/docs/LEADERBOARD.template.md).
  const house = cur.find((r) => r.source === 'baseline:planner-view');
  const lead = cur[0];
  const keptAll = cur.map(kept).filter((v) => v !== null);
  const prose = {
    OW_LEAD: `${lead.name}, at ${pct(lead.watchScore)}`,
    OW_LEAD_FIND: seconds(findS(lead)),
    OW_LEAD_FOUND: found(lead),
    OW_HOUSE: house ? pct(house.watchScore) : '—',
    OW_HOUSE_RANK: house ? `${ordinal(cur.indexOf(house) + 1)} of ${cur.length}` : '—',
    OW_HOUSE_FIND: house ? seconds(findS(house)) : '—',
    OW_HOUSE_FOUND: house ? found(house) : '—',
    OW_HOUSE_GAP: house && house !== lead ? gapPoints(pairedScoreGap(house, lead, 4000, (e) => e.watch.score)) : '—',
    OW_KEPT_RANGE: keptAll.length ? `${pct(Math.min(...keptAll))} to ${pct(Math.max(...keptAll))}` : '—',
  };
  return {
    ...prose,
    BENCH_OVERWATCH: table(
      ['#', 'Pilot', 'In view', ...tasks.map((t) => t.id), 'Found', 'Time to find', 'Kept in view after the find', 'Inside 2 m', 'Flights ended by a crash', 'In view vs the row above (95% CI)', 'Commit'],
      cur.map((r, i) => [
        String(i + 1),
        pilotCell(r),
        `**${pct(r.watchScore)}**`,
        ...tasks.map((t) => (r.tasks[t.id]?.watch !== undefined ? pct(r.tasks[t.id].watch) : '—')),
        found(r),
        seconds(findS(r)),
        kept(r) === null ? '—' : pct(kept(r)),
        seconds(breach(r)),
        crashes(r),
        i === 0 ? '—' : gapCell(pairedScoreGap(r, cur[i - 1], 4000, (e) => e.watch.score)),
        `\`${r.commit}\``,
      ]),
    ),
    BENCH_OVERWATCH_TASKS: table(
      ['Task', 'What', 'Airframe', 'Budget'],
      tasks.map((t) => [`\`${t.id}\``, t.label, t.dynamics === 'quad' ? 'Quadrotor, randomized' : 'Kinematic', `${(t.maxSteps ?? 2400) / 20} s`]),
    ),
  };
}

/** The integrity track's board (bench/integrity.ts): availability minus ten times the rate of hazardously misleading confidence. */
function integrityBoard(root) {
  const cur = currentBy(root, 'bench/results/hard-integrity', 'integrityScore');
  if (!cur.length) return { BENCH_INTEGRITY: '_Run `npm run bench:hard -- --track integrity --only planner-view,nbvp --split test`._', BENCH_INTEGRITY_TASKS: '' };
  const tasks = cur[0].taskDefs;
  const eps = (r) => r.episodes ?? [];
  const col = (r, f) => meanOf(eps(r).map((e) => e.integrity[f]));
  // Bad pose flagged: the mean over tasks of each task's share, as the score is (a task with no bad step has none).
  const caught = (r) => meanOf(Object.values(r.tasks).filter((t) => t.caught !== null && t.caught !== undefined).map((t) => t.caught));
  // A pilot that reports nothing claims a level of 0, under its true error on every step it flies.
  const reports = (r) => (col(r, 'misleadShare') > 0.99 ? 'Nothing (claims 0)' : 'A protection level');
  return {
    BENCH_INTEGRITY: table(
      ['#', 'Pilot', 'Integrity score', ...tasks.map((t) => t.id), 'Reports', 'Available', 'Hazardously misleading', 'Bad-pose steps', 'Bad pose flagged', 'Camera', 'Integrity vs the row above (95% CI)', 'Commit'],
      cur.map((r, i) => [
        String(i + 1),
        pilotCell(r),
        `**${pct(r.integrityScore)}**`,
        ...tasks.map((t) => (r.tasks[t.id]?.integrity !== undefined ? pct(r.tasks[t.id].integrity) : '—')),
        reports(r),
        pct(col(r, 'availability')),
        `${(col(r, 'hmiRate') * 100).toFixed(2)}%`,
        pct(col(r, 'badShare')),
        caught(r) === null ? '—' : pct(caught(r)),
        r.cameraScore === undefined ? '—' : pct(r.cameraScore),
        i === 0 ? '—' : gapCell(pairedScoreGap(r, cur[i - 1], 4000, (e) => e.integrity.score)),
        `\`${r.commit}\``,
      ]),
    ),
    BENCH_INTEGRITY_TASKS: table(
      ['Task', 'What', 'Airframe', 'Lighting', 'Budget'],
      tasks.map((t) => [`\`${t.id}\``, t.label, t.dynamics === 'quad' ? 'Quadrotor, randomized' : 'Kinematic', t.lighting === 'day' ? 'Day' : 'Lights off', `${(t.maxSteps ?? 2400) / 20} s`]),
    ),
  };
}

/**
 * One FrontierBench Hard track's board and task table; return tasks add the share of flights that came home.
 * With `control` (the drift track), each pilot's same flights on the true pose and its mean pose error join the row.
 */
function trackBoard(root, dir, key, flag, control, controlLabel = 'Same flights on the true pose') {
  const rows = readResults(root, dir).filter((r) => r.split === 'test' && r.cameraScore !== undefined);
  if (!rows.length) return { [key]: `_Run \`npm run bench:hard --${flag} --only planner-view,nbvp --split test\`._`, [`${key}_TASKS`]: '' };
  const v = Math.max(...rows.map((r) => r.hard ?? 0));
  const cur = rows.filter((r) => (r.hard ?? 0) === v).sort((a, b) => b.cameraScore - a.cameraScore);
  const tasks = cur[0].taskDefs;
  const cam = (e) => e.camera.footprint;
  const home = tasks.some((t) => t.home);
  const drifty = tasks.some((t) => t.drift);
  const dyn = tasks.some((t) => t.dynamic);
  const near = (r) => {
    const eps = (r.episodes ?? []).filter((e) => e.dynamic);
    return eps.length ? seconds(eps.reduce((a, e) => a + e.dynamic.closePassS, 0) / eps.length) : '—';
  };
  const ctl = control ? readResults(root, control).filter((r) => r.split === 'test' && r.cameraScore !== undefined) : [];
  const onTruth = (r) => {
    // A loop-closure row (bench:hard --loop) shares its pilot's true-pose control.
    const c = ctl.find((x) => x.name === r.name.replace(/ \+ loop closure$/, '') && (x.hard ?? 0) === v);
    return c ? pct(c.cameraScore) : '—';
  };
  const poseErr = (r) => {
    const eps = (r.episodes ?? []).filter((e) => e.drift);
    return eps.length ? `${(eps.reduce((a, e) => a + e.drift.mean, 0) / eps.length).toFixed(2)} m` : '—';
  };
  const back = (r) => {
    const eps = (r.episodes ?? []).filter((e) => e.returned !== undefined);
    return eps.length ? `${eps.filter((e) => e.returned).length} of ${eps.length}` : '—';
  };
  return {
    [key]: table(
      ['#', 'Pilot', 'Camera score', ...tasks.map((t) => t.id), ...(home ? ['Came home'] : []), ...(control ? [controlLabel, ...(drifty ? ['Mean pose error'] : [])] : []), ...(dyn ? ['Within 1 m of a person'] : []), '360° footprint', 'Flown', 'Flights ended by a crash', 'Camera vs the row above (95% CI)', 'Commit'],
      cur.map((r, i) => [
        String(i + 1),
        r.baseline ? `${r.name} (baseline)` : `[${plain(r.name)}](../${r.path})`,
        `**${pct(r.cameraScore)}**`,
        ...tasks.map((t) => (r.tasks[t.id]?.camera !== undefined ? pct(r.tasks[t.id].camera) : '—')),
        ...(home ? [back(r)] : []),
        ...(control ? [onTruth(r), ...(drifty ? [poseErr(r)] : [])] : []),
        ...(dyn ? [near(r)] : []),
        r.footprintScore === undefined ? '—' : pct(r.footprintScore),
        pct(r.score),
        crashes(r),
        i === 0 ? '—' : gapCell(pairedScoreGap(r, cur[i - 1], 4000, cam)),
        `\`${r.commit}\``,
      ]),
    ),
    [`${key}_TASKS`]: table(
      ['Task', 'What', 'Airframe', 'Lighting', 'Budget'],
      tasks.map((t) => [`\`${t.id}\``, t.label, t.dynamics === 'quad' ? 'Quadrotor, randomized' : 'Kinematic', t.lighting === 'day' ? 'Day' : 'Lights off', `${(t.maxSteps ?? 2400) / 20} s`]),
    ),
  };
}

export function benchSection(root) {
  const rows = current(readResults(root).filter((r) => r.split === 'test'));
  const tasks = rows.find((r) => r.taskDefs)?.taskDefs ?? [];
  if (!rows.length) return { BENCH_BOARD: '_Run `npm run bench:board`._', BENCH_TASKS: '', BENCH_PUBLISHED: publishedTable(rows), BENCH_TEAM: teamBoard(root), BENCH_V2: v2Board(root), ...hardBoard(root) };
  rows.sort((a, b) => b.score - a.score);
  const board = rows.map((r, i) => [
    String(i + 1),
    r.baseline ? `${r.name} (baseline)` : `[${plain(r.name)}](../${r.path})`,
    `**${pct(r.score)}**`,
    r.footprintScore === undefined ? '—' : pct(r.footprintScore),
    ...tasks.map((t) => (r.tasks[t.id] ? pct(r.tasks[t.id].coverage) : '—')),
    crashes(r),
    `${Math.round(r.safeShare * 100)}%`,
    i === 0 ? '—' : gapCell(pairedScoreGap(r, rows[i - 1])),
    `\`${r.commit}\``,
  ]);
  return {
    BENCH_PUBLISHED: publishedTable(rows),
    BENCH_TEAM: teamBoard(root),
    BENCH_V2: v2Board(root),
    ...hardBoard(root),
    BENCH_BOARD: table(['#', 'Pilot', 'Score', 'Footprint score', ...tasks.map((t) => t.id), 'Flights ended by a crash', 'Flights that touched nothing', 'Score vs the row above (95% CI)', 'Commit'], board),
    BENCH_TASKS: table(
      ['Task', 'Buildings', 'Airframe', 'Lighting', 'Speed cap'],
      tasks.map((t) => [`\`${t.id}\``, t.label, t.dynamics === 'quad' ? 'Quadrotor, randomized' : 'Kinematic', t.lighting === 'day' ? 'Day' : 'Lights off', `${t.speedH} m/s`]),
    ),
  };
}
