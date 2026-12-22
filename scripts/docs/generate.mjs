#!/usr/bin/env node
// Regenerates docs/ARCHITECTURE.md, docs/BENCHMARKS.md, the proof lines in README.md, the tables in docs/RESULTS.md, the benchmark blocks in docs/GUIDE.md
// and the model and data cards in docs/cards/ (scripts/docs/cards.mjs).
//
//   node scripts/docs/generate.mjs           write the files
//   node scripts/docs/generate.mjs --check   exit 1 if any file is out of date
//
// Inputs: the import graph under src/, docs/benchmarks.json (npm run bench),
// docs/media/media.json (npm run media), docs/missions.json when the mission runner writes one, and the
// hazard benches (docs/hazard-coverage.json, docs/hazard-missions.json).
// Numbers only come from those files. A missing file renders as "not measured".
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { rlSection } from './rl.mjs';
import { sarSection } from './sar.mjs';
import { teamSection } from './team.mjs';
import { px4TeamSection } from './px4team.mjs';
import { speedSection } from './speed.mjs';
import { footprintSection } from './footprint.mjs';
import { benchPair, benchSection } from './bench.mjs';
import { integritySection, learnedSection } from './integrity.mjs';
import { bestPublished, scoreboard, scoreboardCompactMarkdown, scoreboardLeads, scoreboardMarkdown } from './scoreboard.mjs';
import { visionSection } from './vision.mjs';
import { floorsBudgetNote, hazardsSection } from './hazards.mjs';
import { cardOutputs } from './cards.mjs';
import { cookbookOutputs } from './cookbook.mjs';
import { storeysControlTable, storeysFirstRunTable, storeysLimit, storeysNote, storeysTables } from './storeys.mjs';

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '../..');
const CHECK = process.argv.includes('--check');
const TARGETS = { easy: 0.8, hard: 0.6, nightRatio: 0.9, envStepsPerSec: 10_000, stepMs: 0.3 };

const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const readJson = (p) => (existsSync(join(ROOT, p)) ? JSON.parse(read(p)) : null);
const pct = (v) => `${(v * 100).toFixed(1)}%`;
const mean = (xs) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : NaN);
const fmt = (v, digits = 0) => Number(v).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const mark = (ok) => (ok ? '✅ meets' : '❌ misses');

function table(head, rows) {
  const line = (cells) => `| ${cells.join(' | ')} |`;
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

// ---------------------------------------------------------------------------------------------
// Architecture: module graph from relative imports.

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(name) && !name.endsWith('.d.ts') ? [p] : [];
  });
}

/** A module is the first directory under src/, except world/outdoor, ui/mission, and their viz/ split out. */
function moduleOf(file) {
  const rel = relative(join(ROOT, 'src'), file).split('/');
  if (rel.length === 1) return 'app';
  if (rel[0] === 'world' && rel[1] === 'outdoor') return rel[2] === 'viz' && rel.length > 3 ? 'world/outdoor/viz' : 'world/outdoor';
  if (rel[0] === 'ui' && rel[1] === 'mission' && rel.length > 2) return 'ui/mission';
  return rel[0];
}

const EXTERNAL = {
  three: 'Three.js',
  '@dimforge/rapier3d-compat': 'Rapier',
  '@tensorflow/tfjs': 'TF.js',
  uplot: 'uPlot',
};

function architecture() {
  const files = walk(join(ROOT, 'src')).sort();
  const modules = new Map();
  const edges = new Map();
  for (const file of files) {
    const mod = moduleOf(file);
    const info = modules.get(mod) ?? { files: 0, external: new Set(), workers: [] };
    const text = readFileSync(file, 'utf8');
    info.files += 1;
    if (/\.worker\.ts$/.test(file)) info.workers.push(relative(ROOT, file));
    for (const match of text.matchAll(/(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|new URL\(\s*['"]([^'"]+\.ts)['"]/g)) {
      const spec = match[1] ?? match[2] ?? match[3];
      if (spec.startsWith('.')) {
        const target = resolve(dirname(file), spec);
        // Data imported from outside src/ (the landing page reads docs/benchmarks.json) is not a module.
        if (relative(join(ROOT, 'src'), target).startsWith('..')) continue;
        const to = moduleOf(target.endsWith('.ts') ? target : `${target}.ts`);
        if (to !== mod) {
          const key = `${mod}→${to}`;
          edges.set(key, (edges.get(key) ?? 0) + 1);
        }
      } else {
        const pkg = Object.keys(EXTERNAL).find((name) => spec === name || spec.startsWith(`${name}/`));
        if (pkg) info.external.add(EXTERNAL[pkg]);
      }
    }
    modules.set(mod, info);
  }

  const id = (m) => m.replace(/\//g, '_');
  const names = [...modules.keys()].sort();
  const graph = [
    '```mermaid',
    'flowchart LR',
    ...names.map((m) => `  ${id(m)}["${m}"]`),
    ...[...edges.entries()].sort().map(([key, n]) => {
      const [from, to] = key.split('→');
      return `  ${id(from)} -->|${n}| ${id(to)}`;
    }),
    '```',
  ].join('\n');

  const moduleTable = table(
    ['Module', 'Files', 'Imports from', 'Libraries', 'Workers'],
    names.map((m) => {
      const info = modules.get(m);
      const deps = [...edges.keys()].filter((k) => k.startsWith(`${m}→`)).map((k) => `\`${k.split('→')[1]}\``);
      return [
        `\`src/${m === 'app' ? '' : m}\``,
        String(info.files),
        deps.sort().join(', ') || '—',
        [...info.external].sort().join(', ') || '—',
        info.workers.map((w) => `\`${w}\``).join(', ') || '—',
      ];
    }),
  );

  const headless = ['gen', 'sim', 'rl', 'shared', 'world/outdoor', 'eval', 'mission', 'perception', 'vision', 'loc'].filter((m) => modules.has(m));
  const headlessRows = headless.map((m) => {
    const info = modules.get(m);
    const three = info.external.has('Three.js');
    const viaViz = [...edges.keys()].some((k) => k === `${m}→viz`);
    return [`\`src/${m}\``, three || viaViz ? '❌ imports rendering code' : '✅ no Three.js'];
  });

  const pages = readdirSync(ROOT)
    .filter((n) => n.endsWith('.html'))
    .sort()
    .map((html) => {
      const src = /<script[^>]+type="module"[^>]+src="\/?([^"]+)"/.exec(read(html))?.[1] ?? '?';
      return [`\`${html}\``, `\`${src}\``, `\`${moduleOf(join(ROOT, src))}\``];
    });

  return {
    MODULE_GRAPH: graph,
    MODULE_TABLE: moduleTable,
    HEADLESS_TABLE: table(['Module', 'Rendering imports'], headlessRows),
    ENTRY_POINTS: table(['Page', 'Entry', 'Module'], pages),
    FILE_COUNT: String(files.length),
  };
}

// ---------------------------------------------------------------------------------------------
// Benchmarks.

function coverageSummary(rows, stage) {
  const of = (lighting) => rows.filter((r) => r.stage === stage && r.lighting === lighting).map((r) => r.coverage);
  const day = of('day');
  const night = of('night-dark');
  return { n: day.length, day: mean(day), night: mean(night), ratio: mean(night) / mean(day), min: Math.min(...day), max: Math.max(...day) };
}

const PILOT_LABELS = {
  teacher: 'Oracle teacher (floor plan)',
  classical: 'Sensor-only planner',
  classicalBrake: 'Sensor-only planner, braking filter',
  classicalTrack: 'Sensor-only planner + quad tracker',
  classicalBrakeTrack: 'Sensor-only planner, braking filter + quad tracker',
  classicalClimb: 'Sensor-only planner, takes shafts',
  classicalPredict: 'Sensor-only planner + learned map prediction',
  classicalOracleGain: 'Sensor-only planner + true hidden gain (reference)',
  policy: 'Policy',
  guarded: 'Policy + lidar guard',
  guardedBrake: 'Policy + braking guard',
  waypoint: 'Waypoint follower',
  heuristic: 'Lidar heuristic',
};

/** Coverage study (scripts/study/coverage-study.ts): every pilot on 30 fresh buildings per condition. */
function studyTables(study) {
  if (!study) {
    const none = '_Not measured yet. Run `npm run study:coverage`._';
    return { STUDY_NOTE: none, STUDY_HEADLINE: none, STUDY_TABLE: none };
  }
  const ci = ([lo, hi]) => `${(lo * 100).toFixed(1)}–${(hi * 100).toFixed(1)}`;
  const cell = (condition, lighting, pilot) => study.cells.find((c) => c.condition === condition && c.lighting === lighting && c.pilot === pilot);
  // Studies run under the crash rule (shared/constants.ts CRASH_SPEED) also count the flights it ended.
  const crashRule = study.crashSpeed != null;
  const crashes = (c) => `${c.crashes}/${c.episodes}`;
  const row = (c) => [
    `${pct(c.coverage)} (${ci(c.coverageCi)})`,
    c.collisionsPerEpisode.toFixed(2),
    `${c.episodesWithCollision}/${c.episodes}`,
    ...(crashRule ? [crashes(c)] : []),
  ];
  const headline = [];
  for (const pilot of ['teacher', 'classical', 'policy', 'guarded']) {
    const hard = cell('hard', 'day', pilot);
    const night = cell('hard', 'night-dark', pilot);
    const floors = cell('floors', 'day', pilot);
    const quad = cell('quad', 'day', pilot);
    headline.push([
      PILOT_LABELS[pilot],
      `${pct(hard.coverage)} (${ci(hard.coverageCi)})`,
      `${pct(night.coverage)} (${ci(night.coverageCi)})`,
      hard.collisionsPerEpisode.toFixed(2),
      ...(crashRule ? [crashes(hard)] : []),
      `${pct(floors.coverage)} (${ci(floors.coverageCi)})`,
      `${pct(quad.coverage)} (${ci(quad.coverageCi)})`,
      quad.collisionsPerEpisode.toFixed(1),
    ]);
  }
  const rows = [];
  for (const condition of study.conditions) {
    for (const lighting of condition.lighting) {
      for (const pilot of study.pilots) {
        const c = cell(condition.id, lighting, pilot);
        if (c) rows.push([condition.label, lighting, PILOT_LABELS[pilot] ?? pilot, ...row(c)]);
      }
    }
  }
  return {
    STUDY_NOTE: [
      `Every pilot flies the same ${study.seedsPerCondition} fresh buildings per condition, from \`scripts/study/coverage-study.ts\` at \`${study.commit}\` with \`${study.checkpoint}\`.`,
      'The seeds (20001+, 30001+, 40001+, 50001+) are drawn nowhere else: not by training, checkpoint selection (9001–9166), or the tuning of the sensor planner and guard (9101–9108).',
      'Brackets are bootstrap 95% intervals of the mean. Easy buildings end at 95% coverage, so that row saturates.',
      ...(crashRule
        ? [
            `Every flight runs under the crash rule: a contact that starts faster than ${study.crashSpeed} m/s into a surface is a crash and ends the flight, and coverage counts what was flown until then. Slower touches are counted as collisions.`,
          ]
        : []),
    ].join(' '),
    STUDY_HEADLINE: table(
      [
        'Pilot',
        'Hard, day',
        'Hard, night (no lights)',
        'Hard collisions per episode',
        ...(crashRule ? [`Hard, flights ended by a crash (> ${study.crashSpeed} m/s)`] : []),
        'Two floors',
        'Quadrotor + noise',
        'Quad collisions per episode',
      ],
      headline,
    ),
    STUDY_TABLE: table(
      ['Condition', 'Lighting', 'Pilot', 'Coverage (95% CI)', 'Collisions per episode', 'Episodes with a collision', ...(crashRule ? ['Ended by a crash'] : [])],
      rows,
    ),
  };
}

/**
 * The numbers the ablation prose in REPORT.template.md quotes, so the sentences follow the JSON:
 * R_AB_<ARM> coverage alone by day, _CRASHES the flights a crash ended, _G under the lidar guard,
 * _G_D the guarded change against the full-observation DAgger arm in points, _G_RANGE over training runs.
 */
function ablationNumbers(ab) {
  const out = {};
  const full = ab.arms.find((a) => a.id === 'dagger');
  const name = { dagger: 'FULL', bc: 'BC', ppo: 'PPO', 'no-nav': 'NONAV', 'no-local': 'NOLOCAL', 'no-coarse': 'NOCOARSE' };
  const signed = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}`;
  for (const a of ab.arms) {
    const k = `R_AB_${name[a.id] ?? a.id.toUpperCase()}`;
    const p = a.hard.policyDay;
    const g = a.hard.guardedDay;
    out[k] = pct(p.coverage);
    out[`${k}_CRASHES`] = p.crashes === undefined ? 'not counted' : `${p.crashes} of ${p.episodes}`;
    out[`${k}_COLL`] = p.collisionsPerEpisode.toFixed(1);
    out[`${k}_G`] = pct(g.coverage);
    out[`${k}_G_CRASHES`] = g.crashes === undefined ? 'not counted' : `${g.crashes} of ${g.episodes}`;
    out[`${k}_G_NIGHT`] = pct(a.hard.guardedNight.coverage);
    if (full) out[`${k}_G_D`] = signed(g.coverage - full.hard.guardedDay.coverage);
    if (full) out[`${k}_D`] = signed(p.coverage - full.hard.policyDay.coverage);
    const runs = a.runs ?? [];
    out[`${k}_G_RANGE`] = runs.length > 1 ? `${(Math.min(...runs.map((r) => r.guardedDay.coverage)) * 100).toFixed(1)}–${(Math.max(...runs.map((r) => r.guardedDay.coverage)) * 100).toFixed(1)}%` : pct(g.coverage);
    out[`${k}_RANGE`] = runs.length > 1 ? `${(Math.min(...runs.map((r) => r.policyDay.coverage)) * 100).toFixed(1)}–${(Math.max(...runs.map((r) => r.policyDay.coverage)) * 100).toFixed(1)}%` : pct(p.coverage);
  }
  out.R_AB_RUNS = String(ab.trainingRuns ?? 1);
  const guarded = ab.arms.map((a) => a.hard.guardedDay.coverage);
  out.R_AB_G_MIN = pct(Math.min(...guarded));
  out.R_AB_G_MAX = pct(Math.max(...guarded));
  // The widest gap between two training runs of one arm, alone or guarded: the noise floor for comparing arms.
  const spread = (xs) => (xs.length > 1 ? Math.max(...xs) - Math.min(...xs) : 0);
  out.R_AB_MAX_SPREAD = (Math.max(0, ...ab.arms.flatMap((a) => [spread((a.runs ?? []).map((r) => r.policyDay.coverage)), spread((a.runs ?? []).map((r) => r.guardedDay.coverage))])) * 100).toFixed(1);
  const ppoRuns = (ab.arms.find((a) => a.id === 'ppo')?.runs ?? []).filter((r) => r.ppo);
  out.R_AB_PPO_WINS = `${ppoRuns.filter((r) => r.ppo.val > r.ppo.dagger).length} of ${ppoRuns.length}`;
  return out;
}

/** Ablations (scripts/study/ablations.ts) and the learning-curve figure drawn from their logs. */
function ablationTables(ab) {
  if (!ab) {
    const none = '_Not measured yet. Run the ablation recipe in scripts/study/ablations.ts._';
    return { values: { ABLATION_TABLE: none, ABLATION_NOTE: none, CURVES_FIGURE: none }, files: {} };
  }
  const ci = ([lo, hi]) => `${(lo * 100).toFixed(1)}–${(hi * 100).toFixed(1)}`;
  const c = (x) => `${pct(x.coverage)} (${ci(x.coverageCi)})`;
  // Runs made under the crash rule record its speed and count the flights it ended.
  const crashRule = ab.crashSpeed != null;
  // With several training runs per arm the cells pool their flights, and the spread over runs is shown beside them.
  const multi = (ab.trainingRuns ?? 1) > 1;
  const range = (xs) => (xs.length ? `${(Math.min(...xs) * 100).toFixed(1)}–${(Math.max(...xs) * 100).toFixed(1)}%` : '—');
  const bestVal = (a) => {
    if (a.ppo) return `${pct(a.ppo.val)} (DAgger ${pct(a.ppo.dagger)})`;
    if (multi) {
      const vals = a.runs.map((r) => r.bestVal).filter((v) => v != null);
      return vals.length ? range(vals) : '—';
    }
    return a.curve.length ? pct(Math.max(...a.curve.map((r) => r.valScore))) : '—';
  };
  const rows = ab.arms.map((a) => [
    a.label,
    c(a.hard.policyDay),
    ...(multi ? [range(a.runs.map((r) => r.policyDay.coverage))] : []),
    c(a.hard.policyNight),
    a.hard.policyDay.collisionsPerEpisode.toFixed(2),
    ...(crashRule ? [`${a.hard.policyDay.crashes} of ${a.hard.policyDay.episodes}`] : []),
    c(a.hard.guardedDay),
    ...(multi ? [range(a.runs.map((r) => r.guardedDay.coverage))] : []),
    ...(crashRule ? [`${a.hard.guardedDay.crashes} of ${a.hard.guardedDay.episodes}`] : []),
    bestVal(a),
  ]);
  // Learning curves: validation score per round for every arm that has a curve.
  const curved = ab.arms.filter((a) => a.curve.length);
  const W = 640;
  const H = 300;
  const pad = { l: 48, r: 170, t: 16, b: 36 };
  const rounds = Math.max(1, ...curved.map((a) => a.curve.length - 1));
  const X = (r) => pad.l + (r / rounds) * (W - pad.l - pad.r);
  const Y = (v) => pad.t + (1 - v) * (H - pad.t - pad.b);
  const colors = ['#1f6fd1', '#d93a3a', '#2a9d55', '#d08a3a', '#7a4fc9'];
  const parts = [`<rect width="${W}" height="${H}" fill="#fff"/>`];
  for (let v = 0; v <= 1.0001; v += 0.2) {
    parts.push(`<line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="#e3e5e8"/>`);
    parts.push(`<text x="${pad.l - 6}" y="${Y(v) + 4}" font-size="11" text-anchor="end" fill="#555" font-family="sans-serif">${Math.round(v * 100)}%</text>`);
  }
  for (let r = 0; r <= rounds; r++) {
    parts.push(`<text x="${X(r)}" y="${H - pad.b + 16}" font-size="11" text-anchor="middle" fill="#555" font-family="sans-serif">${r === 0 ? 'BC' : r}</text>`);
  }
  parts.push(`<text x="${(pad.l + W - pad.r) / 2}" y="${H - 4}" font-size="11" text-anchor="middle" fill="#555" font-family="sans-serif">DAgger round (validation score, held-out seeds)</text>`);
  curved.forEach((a, i) => {
    const col = colors[i % colors.length];
    parts.push(`<polyline fill="none" stroke="${col}" stroke-width="2" points="${a.curve.map((r) => `${X(r.round).toFixed(1)},${Y(r.valScore).toFixed(1)}`).join(' ')}"/>`);
    for (const r of a.curve) parts.push(`<circle cx="${X(r.round).toFixed(1)}" cy="${Y(r.valScore).toFixed(1)}" r="3" fill="${col}"/>`);
    parts.push(`<rect x="${W - pad.r + 12}" y="${pad.t + i * 20}" width="12" height="3" fill="${col}"/>`);
    parts.push(`<text x="${W - pad.r + 30}" y="${pad.t + i * 20 + 5}" font-size="11" fill="#333" font-family="sans-serif">${a.id === 'dagger' ? 'full observation' : a.id}</text>`);
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${parts.join('')}</svg>\n`;
  return {
    values: {
      ABLATION_NOTE: `Each arm is ${multi ? `${ab.trainingRuns} \`npm run train:indoor\` runs from different seeds` : 'one `npm run train:indoor` run'} with the default recipe (${ab.recipe}), the checkpoint kept by held-out validation, then flown on the coverage study's 30 hard buildings${multi ? `; cells pool the runs' flights and the range column gives each run's own mean` : ''}, from \`scripts/study/ablations.ts\` at \`${ab.commit}\`. Observation ablations zero the block in training and evaluation alike. Brackets are bootstrap 95% intervals.${crashRule ? ` Training, validation and these flights all run under the crash rule (a contact faster than ${ab.crashSpeed} m/s ends the flight).` : ''}`,
      ABLATION_TABLE: table(['Arm', 'Hard, day', ...(multi ? ['Day, range over runs'] : []), 'Hard, night', 'Collisions per episode', ...(crashRule ? ['Crashed, day'] : []), 'Under the lidar guard, day', ...(multi ? ['Guard, range over runs'] : []), ...(crashRule ? ['Crashed under the guard'] : []), 'Best validation'], rows),
      CURVES_FIGURE: '![Validation score per DAgger round for each arm](report/learning-curves.svg)',
      ...ablationNumbers(ab),
    },
    files: { 'docs/report/learning-curves.svg': svg },
  };
}

/**
 * Confirm-clear on the drone's own maps against the old ground-truth check, flown on the same seeds:
 * docs/mission-bench.json (this code) and docs/mission-bench-control.json (the code before it).
 */
function confirmClearSection(mb, control) {
  const keys = ['R_CC_FLIGHTS', 'R_CC_FC', 'R_CC_OCC', 'R_CC_CLEAR', 'R_CC_CLEAR_CTRL', 'R_CC_ALL', 'R_CC_ALL_CTRL', 'R_CC_COMMON_FLIGHTS', 'R_CC_COMMIT_CTRL', 'R_CC_SEEDS', 'R_CC_COLL', 'R_CC_COLL_CTRL'];
  const out = Object.fromEntries(keys.map((k) => [k, 'n/a']));
  out.CONFIRM_CLEAR_TABLE = '_Not measured yet. Fly `npm run study:missions` on this code and on the code before it, on the same seeds._';
  if (!mb?.modes.sensor?.['compound-occupied'] || !control?.modes.sensor) return out;
  // The code before the change could not fly the occupied sweep, so the two versions are compared on the scenarios both flew.
  const common = Object.keys(mb.modes.sensor).filter((k) => k !== 'all' && control.modes.sensor[k]);
  // The headline comparison uses the kinematic explorers; the quadrotor rows of the control also lack the stop-point fix.
  const kin = ['policy', 'sensor', 'oracle'].filter((m) => mb.modes[m] && control.modes[m]);
  const modes = Object.keys(mb.modes).filter((m) => control.modes[m]);
  const over = (b, ms, scs, f) => ms.reduce((a, m) => a + scs.reduce((c, sc) => c + f(b.modes[m][sc]), 0), 0);
  const mean = (b, ms, scs) => over(b, ms, scs, (x) => x.expectedOutcome) / (ms.length * scs.length);
  out.R_CC_FLIGHTS = String(Object.keys(mb.modes).reduce((a, m) => a + mb.modes[m]['compound-occupied'].flights, 0));
  out.R_CC_FC = String(Object.keys(mb.modes).reduce((a, m) => a + mb.modes[m].all.falseClears, 0));
  out.R_CC_OCC = pct(Object.keys(mb.modes).reduce((a, m) => a + mb.modes[m]['compound-occupied'].expectedOutcome, 0) / Object.keys(mb.modes).length);
  out.R_CC_CLEAR = pct(mean(mb, kin, ['compound-clear']));
  out.R_CC_CLEAR_CTRL = pct(mean(control, kin, ['compound-clear']));
  out.R_CC_ALL = pct(mean(mb, kin, common));
  out.R_CC_ALL_CTRL = pct(mean(control, kin, common));
  out.R_CC_COMMON_FLIGHTS = String(over(mb, kin, common, (x) => x.flights));
  out.R_CC_COMMIT_CTRL = control.commit;
  out.R_CC_SEEDS = String(mb.seedsPerScenario);
  out.R_CC_COLL = String(over(mb, kin, common, (x) => x.flightsWithCollision));
  out.R_CC_COLL_CTRL = String(over(control, kin, common, (x) => x.flightsWithCollision));
  const ci = (lo, hi) => `${(lo * 100).toFixed(0)}–${(hi * 100).toFixed(0)}%`;
  const cell = (b, m, sc) => `${pct(b.modes[m][sc].expectedOutcome)} (${ci(...b.modes[m][sc].expectedOutcomeCi)})`;
  const rows = modes.map((m) => [m, ...common.map((sc) => `${cell(control, m, sc)} → ${cell(mb, m, sc)}`), cell(mb, m, 'compound-occupied'), String(mb.modes[m].all.falseClears)]);
  out.CONFIRM_CLEAR_TABLE = table(['Indoors', ...common, 'compound-occupied (this code only)', 'False clears (this code)'], rows);
  return out;
}

/** Numbers the report's prose quotes, so the prose cannot drift from the JSON. */
function reportInline(study, bench) {
  const out = {};
  const keys = ['R_CRASH_SPEED', 'R_POLICY_CRASHES', 'R_GUARD_CRASHES', 'R_POLICY_HARD_FREE', 'R_POLICY_CONTACT_SPEED', 'R_GUARD_CONTACT_SPEED', 'R_Q_BRAKE_TRACK_CRASHES', 'R_TEACHER_HARD', 'R_PLANNER_HARD', 'R_POLICY_HARD', 'R_GUARD_HARD', 'R_POLICY_COLL', 'R_GUARD_COLL', 'R_PLANNER_QUAD', 'R_POLICY_QUAD', 'R_TEACHER_QUAD'];
  const keys3 = ['R_Q_PLANNER', 'R_Q_PLANNER_COLL', 'R_Q_PLANNER_BRAKE', 'R_Q_PLANNER_BRAKE_COLL', 'R_Q_GUARD', 'R_Q_GUARD_COLL', 'R_Q_GUARD_BRAKE', 'R_Q_GUARD_BRAKE_COLL', 'R_Q_TRACK', 'R_Q_TRACK_COLL', 'R_Q_BRAKE_TRACK', 'R_Q_BRAKE_TRACK_CI', 'R_Q_BRAKE_TRACK_COLL', 'R_Q_BRAKE_TRACK_EPS'];
  const keys4 = ['R_MQ_SENSOR', 'R_MQ_POLICY', 'R_MQ_COLL', 'R_MQ_ALL'];
  const keys5 = ['R_CLIMB_FLOORS', 'R_CLIMB_FLOORS_CI', 'R_PLANNER_FLOORS', 'R_PLANNER_FLOORS_CI', 'R_CLIMB_REACHED', 'R_CLIMB_COLL', 'R_PRED_HARD', 'R_PRED_HARD_CI', 'R_ORACLEGAIN_HARD', 'R_PRED_FLOORS', 'R_ORACLEGAIN_FLOORS', 'R_PLANNER_FLOORS_N'];
  const keys6 = ['R_MP_R2', 'R_MP_BASE_R2', 'R_MP_MAE', 'R_MP_BASE_MAE', 'R_MP_TRAIN', 'R_MP_VAL'];
  const keys2 = ['R_M_SENSOR', 'R_M_ORACLE', 'R_M_POLICY', 'R_M_FLIGHTS', 'R_M_COLL', 'R_M_HANDOFF', 'R_M_NIGHT_SENSOR', 'R_M_NIGHT_ORACLE', 'R_M_COMPOUND', 'R_M_ALL', 'R_M_SWAP_FLIGHTS', 'R_M_SWAP_COMPOUND'];
  for (const k of [...keys, ...keys2, ...keys3, ...keys4, ...keys5, ...keys6]) out[k] = 'n/a';
  const ci = ([lo, hi]) => `${(lo * 100).toFixed(1)}–${(hi * 100).toFixed(1)}%`;
  const mp = readJson('public/models/mappred.json');
  if (mp?.meta) {
    out.R_MP_R2 = mp.meta.valR2.toFixed(2);
    out.R_MP_BASE_R2 = mp.meta.baselineR2.toFixed(2);
    out.R_MP_MAE = mp.meta.valMae.toFixed(1);
    out.R_MP_BASE_MAE = mp.meta.baselineMae.toFixed(1);
    out.R_MP_TRAIN = mp.meta.trainSamples.toLocaleString('en-US');
    out.R_MP_VAL = mp.meta.valSamples.toLocaleString('en-US');
  }
  if (study) {
    const c = (cond, pilot) => study.cells.find((x) => x.condition === cond && x.lighting === 'day' && x.pilot === pilot);
    out.R_TEACHER_HARD = pct(c('hard', 'teacher').coverage);
    out.R_PLANNER_HARD = pct(c('hard', 'classical').coverage);
    out.R_POLICY_HARD = pct(c('hard', 'policy').coverage);
    out.R_GUARD_HARD = pct(c('hard', 'guarded').coverage);
    out.R_POLICY_COLL = c('hard', 'policy').collisionsPerEpisode.toFixed(1);
    if (study.crashSpeed != null) {
      const crashes = (x) => `${x.crashes} of ${x.episodes}`;
      out.R_CRASH_SPEED = String(study.crashSpeed);
      out.R_POLICY_CRASHES = crashes(c('hard', 'policy'));
      out.R_GUARD_CRASHES = crashes(c('hard', 'guarded'));
      out.R_POLICY_CONTACT_SPEED = c('hard', 'policy').medianContactSpeed?.toFixed(2) ?? 'n/a';
      out.R_GUARD_CONTACT_SPEED = c('hard', 'guarded').medianContactSpeed?.toFixed(2) ?? 'n/a';
      const track = c('quad', 'classicalBrakeTrack');
      if (track) out.R_Q_BRAKE_TRACK_CRASHES = String(track.crashes);
    }
    // The last coverage study before the crash rule (scripts/study/coverage-study.ts at 7bf2693 and earlier).
    out.R_POLICY_HARD_FREE = '80.0%';
    out.R_GUARD_COLL = c('hard', 'guarded').collisionsPerEpisode.toFixed(2);
    out.R_PLANNER_QUAD = pct(c('quad', 'classical').coverage);
    out.R_POLICY_QUAD = pct(c('quad', 'policy').coverage);
    out.R_TEACHER_QUAD = pct(c('quad', 'teacher').coverage);
    const climb = c('floors', 'classicalClimb');
    const pred = c('hard', 'classicalPredict');
    if (climb && pred) {
      const planFloors = c('floors', 'classical');
      out.R_CLIMB_FLOORS = pct(climb.coverage);
      out.R_CLIMB_FLOORS_CI = ci(climb.coverageCi);
      out.R_PLANNER_FLOORS = pct(planFloors.coverage);
      out.R_PLANNER_FLOORS_CI = ci(planFloors.coverageCi);
      out.R_PLANNER_FLOORS_N = String(climb.episodes);
      out.R_CLIMB_REACHED = `${climb.reachedAnotherFloor} of ${climb.episodes}`;
      out.R_CLIMB_COLL = climb.collisionsPerEpisode.toFixed(2);
      out.R_PRED_HARD = pct(pred.coverage);
      out.R_PRED_HARD_CI = ci(pred.coverageCi);
      out.R_ORACLEGAIN_HARD = pct(c('hard', 'classicalOracleGain').coverage);
      out.R_PRED_FLOORS = pct(c('floors', 'classicalPredict').coverage);
      out.R_ORACLEGAIN_FLOORS = pct(c('floors', 'classicalOracleGain').coverage);
    }
    const brake = c('quad', 'classicalBrake');
    const guardBrake = c('quad', 'guardedBrake');
    if (brake && guardBrake) {
      out.R_Q_PLANNER = out.R_PLANNER_QUAD;
      out.R_Q_PLANNER_COLL = c('quad', 'classical').collisionsPerEpisode.toFixed(1);
      out.R_Q_PLANNER_BRAKE = pct(brake.coverage);
      out.R_Q_PLANNER_BRAKE_COLL = brake.collisionsPerEpisode.toFixed(1);
      out.R_Q_GUARD = pct(c('quad', 'guarded').coverage);
      out.R_Q_GUARD_COLL = c('quad', 'guarded').collisionsPerEpisode.toFixed(1);
      out.R_Q_GUARD_BRAKE = pct(guardBrake.coverage);
      out.R_Q_GUARD_BRAKE_COLL = guardBrake.collisionsPerEpisode.toFixed(1);
    }
    const track = c('quad', 'classicalBrakeTrack');
    if (track) {
      out.R_Q_TRACK = pct(c('quad', 'classicalTrack').coverage);
      out.R_Q_TRACK_COLL = c('quad', 'classicalTrack').collisionsPerEpisode.toFixed(1);
      out.R_Q_BRAKE_TRACK = pct(track.coverage);
      out.R_Q_BRAKE_TRACK_CI = ci(track.coverageCi);
      out.R_Q_BRAKE_TRACK_COLL = track.collisionsPerEpisode.toFixed(2);
      out.R_Q_BRAKE_TRACK_EPS = `${track.episodesWithCollision} of ${track.episodes}`;
    }
  }
  if (bench) {
    const m = bench.modes;
    out.R_M_SENSOR = pct(m.sensor.all.expectedOutcome);
    out.R_M_ORACLE = pct(m.oracle.all.expectedOutcome);
    out.R_M_POLICY = pct(m.policy.all.expectedOutcome);
    out.R_M_FLIGHTS = String(m.sensor.all.flights);
    out.R_M_ALL = String(['policy', 'sensor', 'oracle'].reduce((a, k) => a + m[k].all.flights, 0));
    out.R_M_COLL = String(['policy', 'sensor', 'oracle'].reduce((a, k) => a + m[k].all.flightsWithCollision, 0));
    out.R_M_HANDOFF = pct(m.policy.all.handoffRate ?? 0);
    out.R_M_NIGHT_SENSOR = pct(m.sensor['backpack-night'].expectedOutcome);
    out.R_M_NIGHT_ORACLE = pct(m.oracle['backpack-night'].expectedOutcome);
    out.R_M_COMPOUND = pct(m.sensor['compound-clear'].expectedOutcome);
    // Battery swaps (runner.ts): flights that landed for a fresh pack, over every mode.
    const fl = bench.flights ?? [];
    out.R_M_SWAP_FLIGHTS = `${fl.filter((f) => f.swaps).length} of ${fl.length}`;
    const compound = fl.filter((f) => f.scenario.startsWith('compound'));
    out.R_M_SWAP_COMPOUND = `${compound.filter((f) => f.swaps).length} of ${compound.length}`;
    if (m.sensorLoc?.all.loc) {
      const all = ['sensorLoc', 'policyLoc', 'sensorQuadLoc'].filter((k) => m[k]?.all.loc);
      const flights = all.reduce((a, k) => a + m[k].all.flights, 0);
      out.R_ML_FLIGHTS = String(flights);
      out.R_ML_SENSOR = pct(m.sensorLoc.all.expectedOutcome);
      out.R_ML_SENSOR_TRUTH = pct(m.sensor.all.expectedOutcome);
      out.R_ML_POLICY = m.policyLoc ? pct(m.policyLoc.all.expectedOutcome) : '—';
      out.R_ML_POLICY_TRUTH = pct(m.policy.all.expectedOutcome);
      out.R_ML_QUAD = m.sensorQuadLoc ? pct(m.sensorQuadLoc.all.expectedOutcome) : '—';
      out.R_ML_QUAD_TRUTH = m.sensorQuad ? pct(m.sensorQuad.all.expectedOutcome) : '—';
      const meanOf = (ks, sc) => ks.reduce((a, k) => a + m[k][sc].expectedOutcome, 0) / ks.length;
      const truthKs = all.map((k) => k.replace('Loc', '')).filter((k) => m[k]);
      {
        const gap = ((meanOf(truthKs, 'all') - meanOf(all, 'all')) * 100).toFixed(0);
        out.R_ML_GAP = `${gap} ${gap === '1' ? 'point' : 'points'}`;
      }
      out.R_ML_NIGHT = pct(meanOf(all, 'backpack-night'));
      out.R_ML_NIGHT_TRUTH = pct(meanOf(truthKs, 'backpack-night'));
      out.R_ML_COLL = String(all.reduce((a, k) => a + m[k].all.flightsWithCollision, 0));
      out.R_ML_COLL_TRUTH = String(all.reduce((a, k) => a + (m[k.replace('Loc', '')]?.all.flightsWithCollision ?? 0), 0));
      const locs = all.map((k) => m[k].all.loc);
      const ticksW = all.map((k) => m[k].all.loc.flights);
      const wmean = (f) => locs.reduce((a, l, i) => a + f(l) * ticksW[i], 0) / ticksW.reduce((a, b) => a + b, 0);
      out.R_ML_MAP = `${(wmean((l) => l.ateMapRmse) * 100).toFixed(1)} cm`;
      out.R_ML_ABS = `${(wmean((l) => l.ateRmse) * 100).toFixed(0)} cm`;
      out.R_ML_WORST = `${(Math.max(...locs.map((l) => l.ateMaxWorst)) * 100).toFixed(0)} cm`;
      out.R_ML_OVER = String(locs.reduce((a, l) => a + l.flightsOverHalfMeter, 0));
      out.R_ML_LOST = String(locs.reduce((a, l) => a + l.flightsLost, 0));
      out.R_ML_INDOOR = String(locs.reduce((a, l) => a + l.flights, 0));
    }
    if (m.sensorQuad && m.policyQuad) {
      out.R_MQ_SENSOR = pct(m.sensorQuad.all.expectedOutcome);
      out.R_MQ_POLICY = pct(m.policyQuad.all.expectedOutcome);
      out.R_MQ_ALL = String(m.sensorQuad.all.flights + m.policyQuad.all.flights);
      out.R_MQ_COLL = String(m.sensorQuad.all.flightsWithCollision + m.policyQuad.all.flightsWithCollision);
    }
  }
  Object.assign(out, quadStudentValues());
  return out;
}

/** The quad student's report-only block (docs/QUAD_STUDENT.md, scripts/study/quad-student-study.ts). */
function quadStudentValues() {
  const qs = readJson('docs/quad-student-report.json');
  if (!qs) return {};
  const arm = (k) => qs.arms[k];
  const out = { R_QS_N: String(arm('student-shield').flights), R_QS_INT: pct(arm('student-shield').interventionRate) };
  for (const [key, name] of [['SHIELD', 'student-shield'], ['ALONE', 'student-alone'], ['DEFAULT', 'default-pilot'], ['PLANNER', 'planner-only']]) {
    out[`R_QS_${key}`] = pct(arm(name).coverage);
    out[`R_QS_${key}_CRASHES`] = String(arm(name).crashes);
  }
  return out;
}

/** Failure gallery (scripts/study/gallery.ts writes the SVGs and docs/report/gallery.json). */
function galleryBlock(gallery) {
  if (!gallery) return '_Not drawn yet. Run `vite-node scripts/study/gallery.ts`._';
  return gallery
    .map(
      (g) =>
        `### ${g.title}\n\n![${g.title}](report/${g.id}.svg)\n\n${g.job.condition} building, seed ${g.job.seed}, ${g.job.lighting}: ${pct(g.coverage)} coverage, ${g.collisions} collision${g.collisions === 1 ? '' : 's'}. ${g.why}`,
    )
    .join('\n\n');
}

function benchmarks() {
  const bench = readJson('docs/benchmarks.json');
  const media = readJson('docs/media/media.json');
  const missions = readJson('docs/missions.json');
  const missionBench = readJson('docs/mission-bench.json');
  const out = {};

  if (!bench) {
    const none = '_Not measured yet. Run `npm run bench`._';
    Object.assign(out, { PROVENANCE: none, COVERAGE_TABLE: none, TARGET_TABLE: none, THROUGHPUT_TABLE: none, PER_SEED_TABLE: none, PROTOCOL: none });
  } else {
    const { protocol, coverage, throughput, machine, checkpoint } = bench;
    const short = bench.commit ? bench.commit.slice(0, 7) : 'unknown';
    out.PROVENANCE = [
      `Measured ${bench.measuredAt.slice(0, 10)} at commit \`${short}\`${bench.dirty ? ' (with uncommitted changes)' : ''}`,
      `on ${machine.cores} cores of ${machine.cpu}, Node ${machine.node}${machine.ci ? ', in CI' : ''}.`,
      `Checkpoint \`${checkpoint.path}\` (sha256 \`${checkpoint.sha256.slice(0, 12)}\`, ${checkpoint.hidden.join('→')} hidden).`,
    ].join(' ');
    out.PROTOCOL = [
      `Each episode builds a fresh building from the curriculum generator at the given stage and seed, flies ${protocol.dynamics} dynamics with the deterministic (mean) action,`,
      `and stops at ${protocol.maxSteps.easy} steps on easy buildings or ${protocol.maxSteps.hard} on hard ones, after ${protocol.stallSteps} steps without new coverage, or after ${protocol.maxCollisions} hard collisions.`,
      `Coverage is the fraction of reachable voxels the drone has seen. Easy is stage ${protocol.easy.stage} (seeds ${protocol.easy.seeds.join(', ')}).`,
      `Hard is stage ${protocol.hard.stage} (seeds ${protocol.hard.seeds.join(', ')}). The curriculum does not draw these seeds during training.`,
      'Night is the `night-dark` preset: lights off and no flashlight.',
    ].join(' ');

    const pilots = [
      ['Shipped policy, browser pilot', coverage.policy],
      ...(coverage.policyRaw ? [['Shipped policy, raw observations', coverage.policyRaw]] : []),
      ...(coverage.teacher ? [['Frontier teacher (privileged, upper reference)', coverage.teacher]] : []),
      ...(coverage.waypoint ? [['Waypoint follower (same observation, no learning)', coverage.waypoint]] : []),
      ['Lidar heuristic (baseline)', coverage.heuristic],
    ];
    out.COVERAGE_TABLE = table(
      ['Pilot', 'Easy day', 'Easy night', 'Night / day', 'Hard day', 'Hard night', 'Night / day'],
      pilots.map(([name, rows]) => {
        const e = coverageSummary(rows, protocol.easy.stage);
        const h = coverageSummary(rows, protocol.hard.stage);
        return [name, pct(e.day), pct(e.night), pct(e.ratio), pct(h.day), pct(h.night), pct(h.ratio)];
      }),
    );

    const e = coverageSummary(coverage.policy, protocol.easy.stage);
    const h = coverageSummary(coverage.policy, protocol.hard.stage);
    const allDay = mean(coverage.policy.filter((r) => r.lighting === 'day').map((r) => r.coverage));
    const allNight = mean(coverage.policy.filter((r) => r.lighting === 'night-dark').map((r) => r.coverage));
    // Coverage goals are judged on the 30-fresh-building study when it exists: the fixed protocol's handful of
    // seeds is a smoke check, and its hard-building mean ran several points above the large study.
    const study = readJson('docs/study.json');
    const coverageGoals = study
      ? studyTargetRows(study)
      : [
          ['Coverage, easy buildings', `≥ ${pct(TARGETS.easy)}`, `${pct(e.day)} mean of ${e.n}`, mark(e.day >= TARGETS.easy)],
          ['Coverage, new hard buildings', `≥ ${pct(TARGETS.hard)}`, `${pct(h.day)} mean of ${h.n}`, mark(h.day >= TARGETS.hard)],
          ['Night coverage vs day', `≥ ${pct(TARGETS.nightRatio)}`, pct(allNight / allDay), mark(allNight / allDay >= TARGETS.nightRatio)],
        ];
    out.TARGET_TABLE = table(
      ['Goal', 'Target', 'Measured', 'Status'],
      [
        ...coverageGoals,
        ['Kinematic env step', `≤ ${TARGETS.stepMs} ms`, `${throughput.kinematicStepMs.toFixed(3)} ms`, mark(throughput.kinematicStepMs <= TARGETS.stepMs)],
        [`Env steps/s, ${throughput.workers} workers, physics + sensors`, `≥ ${fmt(TARGETS.envStepsPerSec)}`, fmt(throughput.heuristic), mark(throughput.heuristic >= TARGETS.envStepsPerSec)],
        [`Env steps/s, ${throughput.workers} workers, with inference and resets`, `≥ ${fmt(TARGETS.envStepsPerSec)}`, fmt(throughput.policy), mark(throughput.policy >= TARGETS.envStepsPerSec)],
      ],
    );

    out.THROUGHPUT_TABLE = table(
      ['Measurement', 'Value'],
      [
        ['Kinematic env step (1 thread)', `${throughput.kinematicStepMs.toFixed(3)} ms · ${fmt(1000 / throughput.kinematicStepMs)} steps/s`],
        ['Quadrotor env step, 400 Hz physics (1 thread)', `${throughput.quadStepMs.toFixed(3)} ms · ${fmt(1000 / throughput.quadStepMs)} steps/s`],
        ['Policy inference, SIMD gemm, batch 8', `${throughput.inferMsPerEnvBatch8.toFixed(3)} ms per env`],
        [`${throughput.workers} workers, physics + sensors (lidar heuristic pilot)`, `${fmt(throughput.heuristic)} env steps/s`],
        [`${throughput.workers} workers × 8 envs, browser rollout loop: batched policy inference, resets on pooled worlds`, `${fmt(throughput.policy)} env steps/s`],
      ],
    );

    const bySeed = new Map();
    for (const [key, rows] of Object.entries(coverage)) {
      for (const r of rows) {
        const k = `${r.stage}:${r.seed}:${r.lighting}`;
        bySeed.set(k, { ...(bySeed.get(k) ?? r), [key]: r });
      }
    }
    const cols = Object.keys(coverage);
    out.PER_SEED_TABLE = table(
      ['Stage', 'Seed', 'Lighting', ...cols.map((c) => `${c} coverage (collisions)`)],
      [...bySeed.values()].map((row) => [
        String(row.stage),
        String(row.seed),
        row.lighting,
        ...cols.map((c) => (row[c] ? `${pct(row[c].coverage)} (${row[c].collisions})` : '—')),
      ]),
    );
    out.README_SUMMARY = [out.TARGET_TABLE, '', out.COVERAGE_TABLE, '', out.THROUGHPUT_TABLE].join('\n');
  }

  if (media?.clips?.length) {
    out.RENDER_TABLE = table(
      ['Clip', 'Page', 'Quality', 'Mean fps', 'Backend'],
      media.clips.filter((c) => c.fps != null).map((c) => [c.title, `\`${c.url}\``, c.quality ?? '—', fmt(c.fps, 1), c.backend ?? '—']),
    );
    out.RENDER_NOTE = `Recorded ${media.recordedAt.slice(0, 10)} in headless Chromium (${media.renderer ?? 'unknown renderer'}). Software rendering is far slower than a laptop GPU, so these are a floor, not a claim.`;
  } else {
    out.RENDER_TABLE = '_Not measured yet. Run `npm run media`._';
    out.RENDER_NOTE = '';
  }

  if (Array.isArray(missions) && missions.length) {
    const sec = (v) => (typeof v === 'number' ? `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}` : '—');
    out.MISSION_TABLE = table(
      ['Scenario', 'Outcome', 'Mission time', 'Time to find', 'Outdoor coverage', 'Indoor coverage', 'Entries', 'False clears', 'False alarms', 'Missed', 'Collisions', 'Battery used', 'Landed home'],
      missions.map((m) => [
        m.title ?? m.scenario,
        m.outcome,
        sec(m.durationSec),
        sec(m.timeToFindSec),
        pct(m.outdoorCoverage),
        pct(m.indoorCoverage),
        String(m.entries),
        String(m.falseClears),
        String(m.falseAlarms),
        String(m.missed),
        String(m.collisions),
        // Over 100% means the drone landed at home for a fresh pack mid-mission (runner.ts battery swaps).
        m.batteryUsedPct > 100 ? `${m.batteryUsedPct}% (pack swapped at home)` : `${m.batteryUsedPct}%`,
        m.landedHome,
      ]),
    );
    const sources = [...new Set(missions.map((m) => m.source).filter(Boolean))];
    if (sources.length) out.MISSION_TABLE += `\n\nRecorded from \`${sources.join('`, `')}\` by \`npm run media\`, which reads each run's end-of-mission report from the page. Times are simulated mission time.`;
  } else {
    out.MISSION_TABLE = '_Not measured yet. The end-to-end mission runner writes `docs/missions.json`; this table fills in from it._';
  }
  if (missionBench) {
    const ci = (lo, hi) => `${(lo * 100).toFixed(0)}–${(hi * 100).toFixed(0)}%`;
    const labels = {
      policy: 'Policy, sensor planner fallback',
      sensor: 'Sensor-only planner',
      oracle: 'Oracle planner (floor plan)',
      policyQuad: 'Quadrotor: policy, planner fallback',
      sensorQuad: 'Quadrotor: sensor-only planner',
      policyLoc: 'Estimated pose: policy, planner fallback',
      sensorLoc: 'Estimated pose: sensor-only planner',
      sensorQuadLoc: 'Estimated pose, quadrotor: sensor-only planner',
    };
    const benchModes = Object.keys(labels).filter((m) => missionBench.modes[m]);
    const scenarios = Object.keys(missionBench.modes.sensor).filter((k) => k !== 'all');
    const rows = [];
    for (const key of [...scenarios, 'all']) {
      for (const mode of benchModes) {
        const s = missionBench.modes[mode][key];
        rows.push([
          key === 'all' ? '**All**' : key,
          labels[mode],
          `${pct(s.expectedOutcome)} (${ci(...s.expectedOutcomeCi)})`,
          String(s.buildingsEntered),
          mode.startsWith('policy') ? `${pct(s.handoffRate)} (${ci(...s.handoffRateCi)})` : '—',
          pct(s.meanIndoorCoverage),
          s.collisionsPerFlight.toFixed(2),
          `${Math.floor(s.meanDurationSec / 60)}:${String(s.meanDurationSec % 60).padStart(2, '0')}`,
          String(s.falseClears),
          String(s.falseAlarms),
        ]);
      }
    }
    out.MISSION_BENCH_TABLE = table(
      [
        'Scenario',
        'Indoors',
        'Expected outcome (95% CI)',
        'Buildings entered',
        'Handed to planner (95% CI)',
        'Indoor coverage',
        'Collisions per flight',
        'Mean mission time',
        'False clears',
        'False alarms',
      ],
      rows,
    );
    out.MISSION_BENCH_NOTE = [
      `Each scenario's settings flown on ${missionBench.seedsPerScenario} fresh world seeds (${missionBench.seedBase}–${missionBench.seedBase + missionBench.seedsPerScenario - 1}) with each indoor explorer, from \`src/eval/missions.ts\` at \`${missionBench.commit}\`.`,
      'The policy flies first under a lidar guard and hands a building to the sensor-only planner after 8 s without new coverage or on a collision; the planner always does the look-around.',
      'The sensor-only planner reads only the drone\'s own lidar, range finders and camera estimate. The oracle planner reads the true floor plan and is a reference, not a flyable mode.',
      '`compound-occupied` is the compound sweep with a person lying inside one building, so a sweep that declares that building clear is a false clear; its expected outcome is found.',
      'The quadrotor rows fly the policy and the planner on the rigid-body quadrotor airframe (`shared/airframe.ts`) under an angle-mode flight controller instead of the kinematic airframe, with the braking filter as the indoor shield.',
      'The estimated-pose rows fly the same explorers indoors on the drone\'s own pose estimate (lidar scan matching, IMU and optical flow, `src/loc`) instead of the simulator\'s pose, and the estimate starts at the doorway from the aperture tracker.',
      'Marginal openings ask an operator even under auto entry, and the bench approves every ask. Intervals are Wilson 95%.',
    ].join(' ');
    out.MISSION_LOC_TABLE = missionLocTable(missionBench, labels);
  } else {
    out.MISSION_BENCH_TABLE = '';
    out.MISSION_BENCH_NOTE = '_Not measured yet. `npm run study:missions` writes `docs/mission-bench.json`._';
    out.MISSION_LOC_TABLE = '';
  }
  const study = readJson('docs/study.json');
  Object.assign(out, studyTables(study));
  out.README_MISSIONS = missionBench ? readmeMissions(missionBench, readJson('docs/mission-bench-control.json')) : out.MISSION_TABLE;
  // The README leads with the large study (30 fresh buildings per condition, every pilot) and keeps
  // the small fixed protocol below it, so the headline number is the one with the tighter interval.
  if (study && bench) {
    out.README_SUMMARY = [
      `**Coverage on ${study.seedsPerCondition} fresh buildings per condition**, every pilot on the same seeds, bootstrap 95% intervals ([REPORT.md](docs/REPORT.md)):`,
      '',
      out.STUDY_HEADLINE,
      '',
      `**Targets.** Coverage goals on the same ${study.seedsPerCondition} fresh buildings per condition; the small fixed protocol (${bench.protocol.easy.seeds.length} easy and ${bench.protocol.hard.seeds.length} hard seeds) is a smoke check in [BENCHMARKS.md](docs/BENCHMARKS.md):`,
      '',
      out.TARGET_TABLE,
      '',
      out.THROUGHPUT_TABLE,
    ].join('\n');
  }
  out.README_SUMMARY ??= out.TARGET_TABLE;
  return out;
}


/** Flights, crashes and conditions of the example crash-test report, and of the pilot it is compared with. */
function exampleCrashTest(lab) {
  const count = (flights) => ({ flights: flights.length, crashed: flights.filter((f) => f.crashed).length });
  return {
    conditions: new Set(lab.flights.map((f) => f.condition)).size,
    pilot: { name: lab.subject.name, title: lab.verdict.title, ...count(lab.flights) },
    reference: { name: lab.reference.subject.name, ...count(lab.reference.flights) },
  };
}

/** The coverage-study cells the homepage shows (src/landing/results.ts reads docs/headline.json). */
function studyHeadline(study, mb, atlas, px4, lab) {
  if (!study) return null;
  const swarm = px4?.rows.find((r) => r.cond === 'hard' && r.arm === 'px4' && r.drones === 4);
  const quadCell = (pilot) => {
    const c = study.cells.find((x) => x.condition === 'quad' && x.lighting === 'day' && x.pilot === pilot);
    return c ? { coverage: c.coverage, crashes: c.crashes ?? null, episodes: c.episodes } : null;
  };
  const flown = mb?.modes?.policyQuad?.all;
  const keep = ['teacher', 'classical', 'policy', 'guarded', 'waypoint', 'heuristic'];
  return {
    source: 'docs/study.json (scripts/study/coverage-study.ts); regenerate with npm run docs',
    commit: study.commit,
    crashSpeed: study.crashSpeed ?? null,
    seedsPerCondition: study.seedsPerCondition,
    conditions: study.conditions.filter((c) => c.id === 'easy' || c.id === 'hard').map((c) => ({ id: c.id, stage: c.stage })),
    // Quadrotor dynamics with sensor noise: the quad-aware planner against the learned policy.
    quad: { planner: quadCell('classicalBrakeTrack'), policy: quadCell('policy') },
    // Whole missions on the quadrotor, as the README's results table quotes them.
    missions: flown ? { expectedOutcome: flown.expectedOutcome, ci: flown.expectedOutcomeCi, flights: flown.flights } : null,
    // The failure atlas rates the homepage and the tour quote (src/ui/tour/claims.ts), so neither page ships the
    // atlas's flight lists. The collision search never left the nominal mix, so its plain Monte Carlo run is quoted.
    atlas: atlas
      ? { falseClear: atlas.rates.falseClear.importance, collision: atlas.rates.collision.monteCarlo, occupiedSweep: atlas.conditional.falseClearSweepOccupied }
      : null,
    // The homepage's third proof number: four drones, each flown by its own PX4 SITL, on the 30 hard test buildings.
    px4Swarm: swarm ? { drones: swarm.drones, coverage: swarm.coverage, crashes: swarm.crashes, flights: swarm.flights, buildings: swarm.buildings } : null,
    // The example crash-test report the homepage shows (public/lab/example.json, which the crash test page opens with).
    crashTest: lab ? exampleCrashTest(lab) : null,
    cells: study.cells
      .filter((c) => (c.condition === 'easy' || c.condition === 'hard') && keep.includes(c.pilot))
      .map((c) => ({
        condition: c.condition,
        lighting: c.lighting,
        pilot: c.pilot,
        episodes: c.episodes,
        coverage: c.coverage,
        coverageCi: c.coverageCi,
        collisionsPerEpisode: c.collisionsPerEpisode,
        episodesWithCollision: c.episodesWithCollision,
        crashes: c.crashes ?? null,
      })),
  };
}

/**
 * The coverage goals measured on the coverage study (30 fresh buildings per condition, bootstrap 95% intervals).
 * The same cells feed the homepage (src/landing/results.ts), so the site and the docs quote one number.
 */
function studyTargetRows(study) {
  const cell = (condition, lighting, pilot) => study.cells.find((x) => x.condition === condition && x.lighting === lighting && x.pilot === pilot);
  const ci = ([lo, hi]) => `${(lo * 100).toFixed(1)}–${(hi * 100).toFixed(1)}`;
  const n = study.seedsPerCondition;
  const status = (c, target) =>
    c.coverageCi[0] >= target ? '✅ meets' : c.coverage >= target ? '⚠️ meets on the mean; interval spans the target' : '❌ misses';
  const rows = [];
  const easy = cell('easy', 'day', 'policy');
  // Stage 0 is one empty 8 x 8 m room (rl/curriculum.ts) whatever the seed, so every pilot that sweeps
  // it reaches the same ceiling: a sanity check, not a measurement.
  const easyPlanner = cell('easy', 'day', 'classical');
  const saturated = easy && easyPlanner && Math.abs(easy.coverage - easyPlanner.coverage) < 1e-4 && easy.coverageCi[1] - easy.coverageCi[0] < 1e-4;
  if (easy)
    rows.push([
      'Coverage, easy buildings (policy)',
      `≥ ${pct(TARGETS.easy)}`,
      `${pct(easy.coverage)} (${ci(easy.coverageCi)}), ${n} fresh${saturated ? '; a sanity check: the easy stage is one empty 8 × 8 m room whatever the seed, and the planner and the teacher reach the same ceiling' : ''}`,
      status(easy, TARGETS.easy),
    ]);
  for (const [pilot, label] of [
    ['policy', 'Coverage, new hard buildings (policy)'],
    ['guarded', 'Coverage, new hard buildings (policy + lidar guard)'],
  ]) {
    const c = cell('hard', 'day', pilot);
    if (!c) continue;
    const crashNote = c.crashes != null ? `, ${c.crashes} of ${c.episodes} flights ended by a crash` : '';
    rows.push([label, `≥ ${pct(TARGETS.hard)}`, `${pct(c.coverage)} (${ci(c.coverageCi)}), ${n} fresh, ${c.collisionsPerEpisode.toFixed(1)} wall contacts per flight${crashNote}`, status(c, TARGETS.hard)]);
  }
  const day = cell('hard', 'day', 'policy');
  const night = cell('hard', 'night-dark', 'policy');
  if (day && night) {
    const ratio = night.coverage / day.coverage;
    // Lidar and the maps ignore light; the dark only adds optical-flow and IMU noise (sim/env.ts, lowLightImu).
    // A ratio above 100% is the policy's flights taking different paths around its crashes, not the dark helping.
    const ratioOf = (pilot) => {
      const a = cell('hard', 'day', pilot);
      const b = cell('hard', 'night-dark', pilot);
      return a && b ? pct(b.coverage / a.coverage) : null;
    };
    const others = [['guarded', 'guarded policy'], ['classical', 'planner']].map(([p, l]) => (ratioOf(p) ? `${l} ${ratioOf(p)}` : null)).filter(Boolean);
    const note = ratio > 1.02 ? `; above 100% because the dark changes the noise, so the policy's crash-prone flights take other paths, not because darkness helps (${others.join(', ')})` : '';
    rows.push(['Night coverage vs day, hard buildings (policy)', `≥ ${pct(TARGETS.nightRatio)}`, `${pct(ratio)}, ${n} fresh${note}`, mark(ratio >= TARGETS.nightRatio)]);
  }
  return rows;
}

/** Pose error of the mission bench flights flown indoors on the estimate, against the same explorer on the true pose. */
function missionLocTable(mb, labels) {
  const pairs = [
    ['sensorLoc', 'sensor'],
    ['policyLoc', 'policy'],
    ['sensorQuadLoc', 'sensorQuad'],
  ].filter(([a, b]) => mb.modes[a]?.all.loc && mb.modes[b]);
  if (!pairs.length) return '';
  const cm = (m) => `${(m * 100).toFixed(1)} cm`;
  const rows = pairs.map(([est, truth]) => {
    const a = mb.modes[est].all;
    const b = mb.modes[truth].all;
    return [
      labels[est],
      `${pct(a.expectedOutcome)} vs ${pct(b.expectedOutcome)}`,
      `${a.flightsWithCollision} vs ${b.flightsWithCollision}`,
      cm(a.loc.ateMapRmse),
      cm(a.loc.ateRmse),
      `${cm(a.loc.ateMaxMedian)} / ${cm(a.loc.ateMaxWorst)}`,
      `${a.loc.yawRmseDeg.toFixed(2)}°`,
      `${a.loc.flightsOverHalfMeter} of ${a.loc.flights}`,
      `${a.loc.flightsLost} (${a.loc.lostSec.toFixed(1)} s)`,
    ];
  });
  return table(
    [
      'Indoors',
      'Expected outcome, estimate vs truth',
      'Flights with a collision, estimate vs truth',
      'Error vs own map (RMS)',
      'Error vs building (RMS)',
      'Worst error per flight, median / max',
      'Heading error (RMS)',
      'Flights ever 0.5 m off',
      'Flights that lost the pose (time lost)',
    ],
    rows,
  );
}

/** Mission outcome per scenario and indoor explorer, from the 30-world mission bench. */
function readmeMissions(mb, control) {
  const titles = { 'cabin-day': 'Woods to cabin: find the missing person', 'compound-clear': 'Compound search: confirm two buildings clear', 'backpack-night': 'Night search: find the lost backpack', 'compound-occupied': 'Compound search, a person inside one building' };
  const ci = (lo, hi) => `${(lo * 100).toFixed(0)}–${(hi * 100).toFixed(0)}%`;
  const cell = (s) => `${pct(s.expectedOutcome)} (${ci(...s.expectedOutcomeCi)})`;
  const scenarios = Object.keys(mb.modes.sensor).filter((k) => k !== 'all');
  const rows = [...scenarios, 'all'].map((k) => [
    k === 'all' ? '**All**' : (titles[k] ?? k),
    cell(mb.modes.policy[k]),
    cell(mb.modes.sensor[k]),
    cell(mb.modes.oracle[k]),
  ]);
  const modes = ['policy', 'sensor', 'oracle'];
  const flights = modes.reduce((a, m) => a + mb.modes[m].all.flights, 0);
  const touched = modes.reduce((a, m) => a + mb.modes[m].all.flightsWithCollision, 0);
  const falseClears = modes.reduce((a, m) => a + mb.modes[m].all.falseClears, 0);
  const falseAlarms = modes.reduce((a, m) => a + mb.modes[m].all.falseAlarms, 0);
  return [
    table(['Scenario', 'Policy, planner fallback', 'Sensor-only planner', 'Oracle planner (floor plan, reference)'], rows),
    '',
    `Share of ${mb.seedsPerScenario} fresh mission worlds per scenario (seeds ${mb.seedBase}–${mb.seedBase + mb.seedsPerScenario - 1}) where the mission ends with the expected outcome: found, or correctly cleared. Brackets are Wilson 95% intervals.`,
    `Across all ${flights} flights: ${touched} with a collision, ${falseClears} ${falseClears === 1 ? 'false clear' : 'false clears'}, ${falseAlarms} ${falseAlarms === 1 ? 'false alarm' : 'false alarms'}. The policy hands ${pct(mb.modes.policy.all.handoffRate ?? 0)} of the buildings it enters to the planner.`,
    `From \`npm run study:missions\` at \`${mb.commit}\`; per-scenario detail is in [BENCHMARKS.md](docs/BENCHMARKS.md).`,
    ...(control
      ? (() => {
          const common = scenarios.filter((k) => k !== 'all' && control.modes.sensor[k]);
          const m3 = (b) => modes.reduce((a, m) => a + common.reduce((c, sc) => c + b.modes[m][sc].expectedOutcome, 0), 0) / (modes.length * common.length);
          return [`No part of these missions reads ground truth. On the ${common.length} scenarios the code before that change could fly, on the same seeds, it scored ${pct(m3(control))} across these explorers, which still read the true floor-plan cells, against ${pct(m3(mb))} now ([REPORT.md](docs/REPORT.md#confirm-clear-without-ground-truth)).`];
        })()
      : []),
  ].join('\n');
}

/**
 * The results table in docs/RESULTS.md: one line per question a reader asks first, each from its own study, one sentence
 * a cell. The false-clear and collision rates come from the failure atlas, which samples a declared mix of
 * missions, light, wind and faults; the mission bench beside it uses fixed scenarios. The learned explorer's row
 * reads the scoreboard, so it cannot disagree with the board above it.
 */
function resultsHeadline(study, mb, atlas, faults, tracking, mc, mcControl, board) {
  const qs = quadStudentValues();
  if (!study || !mb || !atlas || !faults) return '_Not measured yet. Run the studies behind docs/REPORT.md._';
  const ci1 = ([lo, hi]) => `${(lo * 100).toFixed(1)}–${(hi * 100).toFixed(1)}%`;
  const ci2 = ([lo, hi]) => `${(lo * 100).toFixed(2)}–${(hi * 100).toFixed(2)}%`;
  const pct2 = (v) => `${(v * 100).toFixed(2)}%`;
  const cell = (lighting, pilot) => study.cells.find((c) => c.condition === 'hard' && c.lighting === lighting && c.pilot === pilot);
  const night = cell('night-dark', 'guarded');
  const missions = mb.modes.policyQuad.all;
  const fc = atlas.rates.falseClear.importance;
  // The collision search never moved its proposal off the nominal mix, so its "importance" run is a
  // plain draw from the mix; the larger plain run is the one to quote.
  const col = atlas.rates.collision.monteCarlo;
  const safe = faults.vehicles.quad.all;
  const resp = safe.responses ?? {};
  const mix = atlasMix(atlas, mc, mcControl);
  const hard = board.tracks.find((t) => t.id === 'hard');
  const learned = board.cells.hard?.['learned-view'];
  const planner = board.cells.hard?.['planner-view'];
  const pub = bestPublished(board, 'hard');
  const { tracks, leads } = scoreboardLeads(board);
  const learnedLeads = leads.find((w) => w.id === 'learned-view')?.n ?? 0;
  return table(
    ['Question', 'Measured', 'On'],
    [
      ...(learned && planner && pub
        ? [
            [
              '**Does learning make the search better?**',
              `**Yes, as the goal picker:** the [learned explorer](docs/LEARNED_EXPLORER.md) leads ${learnedLeads} of ${tracks} scoreboard tracks and sees ${pct(learned.value)} of the Hard buildings, against ${pct(planner.value)} for the hand-built planner it steers and ${pct(pub.cell.value)} for the best published method (${pub.pilot.short}).`,
              `${hard.tasks.length * hard.seeds.count} held-out Hard test flights per pilot, scored by a forward camera`,
            ],
          ]
        : []),
      [
        'Do staged missions end the right way?',
        `${pct(missions.expectedOutcome)} (${ci1(missions.expectedOutcomeCi)}) find the target or correctly clear the site.`,
        `${missions.flights} quadrotor missions: four fixed scenarios, calm air, no faults`,
      ],
      ...(mix
        ? [
            [
              '**And over a realistic mix of conditions?**',
              `**${pct(mix.all.p)}** (${ci1(mix.all.ci)}) end as expected, and most of the rest hand the job back to a person ([why](docs/MISSION_MIX.md)).`,
              `${fmt(mix.all.n)} flights with wind, people who walk or hide, and a fault on 40% of them`,
            ],
          ]
        : []),
      [
        '**How often does it call a building clear with someone inside?**',
        `**${pct2(fc.p)} of flights** (${ci2(fc.ci)})${tracking ? `, down from ${pct2(tracking.ctrl.rates.falseClear.p)} before an unconfirmed person could block a clear` : ''}.`,
        `${fmt(fc.flights)} importance-sampled flights over the same mix`,
      ],
      ['How often does it hit something?', `${pct2(col.p)} of flights (${ci2(col.ci)}).`, `${fmt(col.flights)} flights drawn from the same mix`],
      [
        'Does it end safely when something breaks?',
        `${pct(safe.safeRate)} (${ci1(safe.safeRateCi)}) of faulted flights finish, fly home or land, and ${fmt(resp.crashed ?? 0)} of ${fmt(safe.flights)} crash.`,
        `${fmt(safe.flights)} flights with sensor, motor, battery, link, GNSS or wind faults`,
      ],
      ...(qs.R_QS_SHIELD
        ? [
            [
              'Can a network fly the quadrotor itself?',
              `It ties the planner: the [quad student](docs/QUAD_STUDENT.md) covers ${qs.R_QS_SHIELD} behind its braking shield (${qs.R_QS_SHIELD_CRASHES} of ${qs.R_QS_N} crashed), against ${qs.R_QS_PLANNER} for the planner and ${qs.R_QS_DEFAULT} for the pilot that taught it.`,
              `${qs.R_QS_N} report-only quad flights, day and night`,
            ],
          ]
        : []),
      [
        'Does it need light?',
        `No: it flies on lidar and covers ${pct(night.coverage)} with every room light off, though darkness here only adds 5% lidar dropout.`,
        `${night.episodes} hard buildings, flashlight on`,
      ],
    ],
  );
}

/**
 * The three proof lines in the README, each from its own result file: who leads the scoreboard, the
 * failure atlas's false-clear rate, and the PX4 swarm on unseen buildings.
 */
function readmeProof(board, atlas, px4) {
  const { tracks, leads } = scoreboardLeads(board);
  const learned = leads.find((w) => w.id === 'learned-view');
  const fc = atlas?.rates.falseClear.importance;
  const swarm = px4?.rows.find((r) => r.cond === 'hard' && r.arm === 'px4' && r.drones === 4);
  const lines = [];
  const rest = leads.filter((w) => w.id !== 'learned-view').map((w) => w.short);
  if (learned)
    lines.push(
      `- **Leads ${learned.n} of ${tracks} benchmark tracks.** The learned explorer flies held-out test buildings against five published exploration methods and a random walk${rest.length ? `; ${rest.join(' and ')} ${rest.length === 1 ? 'wins' : 'win'} the other ${['none', 'one', 'two', 'three', 'four'][tracks - learned.n] ?? tracks - learned.n}` : ''} ([scoreboard](docs/LEADERBOARD.md#scoreboard)).`,
    );
  if (fc) lines.push(`- **${(fc.p * 100).toFixed(2)}% of flights** call a building clear with someone inside, measured by a failure atlas over ${fmt(fc.flights)} sampled flights ([safety numbers](https://alexnieves-cs.github.io/frontier-fly/atlas.html)).`);
  if (swarm) lines.push(`- **${pct(swarm.coverage)} of unseen buildings searched** by four drones, each flown by its own PX4 autopilot, with ${swarm.crashes === 0 ? 'no crashes' : `${swarm.crashes} crashes`} in ${fmt(swarm.flights)} drone flights ([swarm replay](https://alexnieves-cs.github.io/frontier-fly/swarm.html)).`);
  return lines.join('\n');
}

/** Wilson 95% interval for k of n. */
function wilsonCi(k, n) {
  const z = 1.96;
  const p = k / n;
  const den = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return [mid - half, mid + half];
}

/**
 * How missions end over the failure atlas's declared mix (docs/atlas/mc-mix.json, plain draws from the
 * nominal distribution at the shipped code; docs/atlas/mc.json before it): all flights, flights with no
 * fault, and empty sweeps. With the paired control (mc-mix-control.json, the code before the pad
 * wait-out on the same seeds) and the flights' firstStop, also the before figure and why the rest stopped.
 */
function atlasMix(atlas, mc, control = null) {
  if (!atlas || !mc?.results?.length) return null;
  const dim = (id) => atlas.dims.findIndex((d) => d.id === id);
  const mi = dim('mission');
  const fi = dim('fault');
  if (mi < 0 || fi < 0) return null;
  const none = atlas.dims[fi].values.indexOf('none');
  const empty = atlas.dims[mi].values.indexOf('sweep-empty');
  const rate = (rows) => {
    const k = rows.filter((r) => r.expected).length;
    return { k, n: rows.length, p: k / rows.length, ci: wilsonCi(k, rows.length) };
  };
  const missed = mc.results.filter((r) => !r.expected);
  const n = mc.results.length;
  // Each flight that did not end as expected goes to the first of these its stop matches.
  const bucket = (r) => {
    const why = r.firstStop ?? '';
    if (r.outcome === 'crashed') return 'crashed';
    if (/wind/i.test(why)) return 'wind';
    if (r.outcome === 'not_found') return 'missedTarget';
    if (/^(time budget|battery)/i.test(why) || /Battery reserve/.test(why)) return 'budget';
    if (/^safety|^Landing in place/.test(why)) return 'fault';
    return 'other';
  };
  let causes = null;
  if (!missed.every((r) => r.firstStop === undefined)) {
    causes = { crashed: 0, wind: 0, missedTarget: 0, budget: 0, fault: 0, other: 0 };
    for (const r of missed) causes[bucket(r)] += 1 / n;
  }
  const same = control?.results?.length === n && control.seedBase === mc.seedBase;
  return {
    all: rate(mc.results),
    noFault: rate(mc.results.filter((r) => r.case.k[fi] === none)),
    emptySweep: rate(mc.results.filter((r) => r.case.k[mi] === empty)),
    resumed: mc.results.filter((r) => (r.faultResumes ?? 0) > 0).length,
    causes,
    control: same ? rate(control.results) : null,
    seedBase: mc.seedBase,
  };
}

/**
 * The guide's "Honest limits" list. Every number is read from the same JSON as the tables, so the prose
 * cannot drift from them (it did once: the list quoted a 3.5% false-clear rate for weeks after it fell to 0.3%).
 */
/** One sentence on FrontierBench's guarded policy against the planner, from bench/results (current version). */
function benchLimit() {
  const p = benchPair(ROOT, 'guarded', 'planner');
  if (!p) return '';
  const pc = (x) => `${(x * 100).toFixed(1)}%`;
  const crashed = (r) => `${Math.round(r.crashShare * 100)}%`;
  const quad = (r) => (r.tasks.quad ? pc(r.tasks.quad.coverage) : '—');
  const lead = p.a.score > p.b.score + 0.005 ? 'the guarded policy scores higher than the planner' : p.b.score > p.a.score + 0.005 ? 'the planner scores higher than the guarded policy' : 'the guarded policy and the planner score about the same';
  return `Across all of FrontierBench v${p.version}, under the same crash rule, ${lead}: the guarded policy scores ${pc(p.a.score)} with ${crashed(p.a)} of its flights ended by a crash, the planner ${pc(p.b.score)} with ${crashed(p.b)}, and on the quadrotor task they cover ${quad(p.a)} and ${quad(p.b)} ([LEADERBOARD.md](LEADERBOARD.md)).`;
}

function guideLimits(v, study, mb, plans, storeys) {
  if (!study || !mb) return '_Not measured yet._';
  const quad = (pilot) => study.cells.find((c) => c.condition === 'quad' && c.lighting === 'day' && c.pilot === pilot);
  const crashes = (c) => `${c.crashes} of ${c.episodes}`;
  const loc = mb.modes.sensorQuadLoc?.all;
  const truth = mb.modes.sensorQuad?.all;
  const lines = [
    `- The drone sometimes declares a building clear while a person is inside. Over a declared mix of missions, sites, light, wind and faults, the [failure atlas](ATLAS.md) measures this at ${v.R_ATLAS_FC} of flights (95% interval ${v.R_ATLAS_FC_CI}), all of them on sweeps of an occupied site, where the rate is ${v.R_ATLAS_FC_OCC}. A walking or hiding person is the usual case. At v1.0.0 the rate was 3.55%: a person the detector saw but could not confirm was dropped, and the mission bench never caught it because its occupied scenario only used a person lying still. Unconfirmed people now block a clear, which took a fresh ${v.R_TRK_N}-flight check from ${v.R_TRK_FC_CTRL} to ${v.R_TRK_FC}. The [atlas page](https://alexnieves-cs.github.io/frontier-fly/atlas.html) replays every failing flight.`,
    `- The learned policy needs its guard. On 30 fresh hard buildings under the crash rule (a contact faster than 0.5 m/s ends the flight) the policy alone covers ${v.R_POLICY_HARD} and crashes in ${v.R_POLICY_CRASHES} flights; behind the hand-written lidar guard it covers ${v.R_GUARD_HARD} and crashes in ${v.R_GUARD_CRASHES}; the sensor-only planner, with no learning, covers ${v.R_PLANNER_HARD} and never crashes. ${benchLimit()} The small fixed eval (4 easy and 3 hard seeds) is a smoke check, not a headline. [BENCHMARKS.md](BENCHMARKS.md) has the per-seed numbers.`,
    `- Indoors, missions do not read the floor plan: a sensor-only planner maps from the drone's own lidar and range finders, and the policy flies under a lidar guard with that planner as its fallback. On ${v.R_M_FLIGHTS} fresh mission worlds per explorer the sensor-only explorer reaches the expected outcome in ${v.R_M_SENSOR} of flights, the policy-first explorer in ${v.R_M_POLICY}, and the old floor-plan planner (kept as a reference) in ${v.R_M_ORACLE}; ${v.R_M_COLL} of the ${v.R_M_ALL} flights touched anything. The policy hands ${v.R_M_HANDOFF} of the buildings it enters to the planner after a stall, so much of each mission is flown by the planner. [REPORT.md](REPORT.md) has the study, the ablations and the failure cases.`,
    `- On quadrotor dynamics with sensor noise every pilot covers less than on the kinematic airframe, because the quad cannot change speed instantly. Under the crash rule only the quad-aware planner (braking safety filter plus command tracker) survives: ${v.R_Q_BRAKE_TRACK} with ${v.R_Q_BRAKE_TRACK_CRASHES} crashes in 30 flights. The plain planner crashes in ${crashes(quad('classical'))} and covers ${v.R_PLANNER_QUAD}; the policy crashes in ${crashes(quad('policy'))} and covers ${v.R_POLICY_QUAD}, and the guard does not save it (${crashes(quad('guarded'))}).${v.R_QS_SHIELD ? ` A network trained on the quadrotor itself, the [quad student](QUAD_STUDENT.md), does fly it: on ${v.R_QS_N} report-only flights it covers ${v.R_QS_SHIELD} behind the braking shield with ${v.R_QS_SHIELD_CRASHES} crashes, against ${v.R_QS_PLANNER} (${v.R_QS_PLANNER_CRASHES} crashes) for the planner-only pilot and ${v.R_QS_DEFAULT} (${v.R_QS_DEFAULT_CRASHES}) for its teacher, the default quad pilot. Without the shield it crashes in ${v.R_QS_ALONE_CRASHES} of ${v.R_QS_N}, so the shield is part of it.` : ''} Whole missions on the quad, which slow to 1 m/s indoors behind the braking filter, reach the expected outcome ${v.R_MQ_SENSOR} of the time with the planner and ${v.R_MQ_POLICY} with the policy.${loc && truth ? ` Flown on the pose estimate instead of the true pose they reach it ${pct(loc.expectedOutcome)} of the time, and ${loc.flightsWithCollision} of ${loc.flights} flights touch something against ${truth.flightsWithCollision} on the true pose. The touches replayed so far (seeds 79206, 79221, 79303 and 79317) are slow, at most 0.35 m/s and below the crash limit, and all in the compound's larger second building, on its upper floor, while exploring or leaving. In two of them the estimate had drifted 0.7 to 1.2 m from the building by then; in the others it was within 15 cm, so drift is part of the cause but not all of it. Two causes are fixed. A way out that ended short of the opening let the fly-through line up through a wall (src/mission/autonomy/phases/indoor.ts, reachedExit). The rest were vertical touches at a stairwell hole: the range-finder probe that centres the drone before a climb averaged a real edge with a reach-limit stop and began its second axis before settling on the first, so it climbed into the slab's rim. It now centres on the stretch it saw open and settles first (src/mission/autonomy/planner/indoor/explorers.ts), and indoors the up and down range finders veto a climb or descent into a slab within 0.35 m (runner.ts, headroom). On the fresh block 79401–79460 flights with a touch fell from 3 to 2 on the estimate and from 5 to 2 on the true pose, out of 120 each; the four left are one seed, 79438, touching a wall while confirming a contact in a single-floor building, as on main. Seeds 79201+ and 79301+ were used to diagnose this and are no longer held-out for the quadrotor arms.` : ''}`,
    '- FrontierBench freezes seven exploration tasks (the last on real apartment plans) and a drone-team track, with public dev and test seeds so other pilots can be scored the same way; CI re-scores every submitted entry from its code. The seeds are public, so the board relies on entrants not tuning on the test split. [LEADERBOARD.md](LEADERBOARD.md) has the board and how to enter.',
    `- On multi-floor buildings only the sensor-only planner takes shafts; it reaches another floor in ${v.R_CLIMB_REACHED} fresh buildings and covers ${v.R_CLIMB_FLOORS} of them against ${v.R_PLANNER_FLOORS} without climbing. The policy and the teacher stay on the ground floor. A learned predictor of what lies behind each frontier is accurate but does not raise coverage, and neither does the true answer: coverage here is limited by flight time. [REPORT.md](REPORT.md) has both.`,
    ...(storeys ? [storeysLimit(storeys)] : []),
    '- Mission clips show the 2D mission map. Clips in `docs/media/` were recorded in a cloud container with software WebGL, which renders at a few frames per second. FPV and training clips play one captured frame per 50 ms sim step, so flight runs at true speed and the training charts run faster than real time. On a laptop GPU the page runs in real time.',
  ];
  if (plans) {
    const real = (pilot) => plans.cells.find((c) => c.condition === 'real' && c.lighting === 'day' && c.pilot === pilot);
    const gen = plans.cells.find((c) => c.condition !== 'real' && c.lighting === 'day' && c.pilot === 'policy');
    lines.push(
      `- On ${plans.plans.length ?? plans.plans} real apartments (Swiss Dwellings, CC BY 4.0) under the crash rule, the sensor-only planner covers ${pct(real('classical').coverage)}. The policy alone covers ${pct(real('policy').coverage)}${gen ? `, against ${pct(gen.coverage)} on generated buildings of the same size,` : ''} because most of its flights end in a crash; with the lidar guard it covers ${pct(real('guarded').coverage)}. Real apartments have three times the rooms and 1 m doors and passages; the same-size generated buildings have none narrower than 2 m. [REAL_PLANS.md](REAL_PLANS.md) has the study.`,
    );
  }
  lines.push('- Nothing here has flown on real hardware. PX4 runs in the loop in simulation and the Crazyflie path is tested in CI, but every number on this page is simulated. [FIDELITY.md](FIDELITY.md) says how the simulator compares with public logs of real flights.');
  return lines.join('\n');
}

/**
 * Person tracking after the atlas (docs/atlas/mc-tracking.json): plain Monte Carlo from the atlas's
 * nominal distribution on a fresh block, flown by the current code and by the code before the change
 * (mc-tracking-control.json) on the same seeds. Case indices follow DIMS in src/eval/atlas/space.ts:
 * k[0] is the mission, k[2] the person's pose.
 */
const trackingRuns = () => {
  const now = readJson('docs/atlas/mc-tracking.json');
  const ctrl = readJson('docs/atlas/mc-tracking-control.json');
  return now && ctrl ? { now, ctrl } : null;
};
const ATLAS_MISSIONS = ['find-person', 'sweep-occupied', 'sweep-empty', 'find-object'];
const ATLAS_POSES = ['standing', 'sitting', 'lying', 'walking', 'hiding'];
function trackingValues(now, ctrl) {
  const keys = ['R_TRK_N', 'R_TRK_SEEDS', 'R_TRK_FC', 'R_TRK_FC_CI', 'R_TRK_FC_K', 'R_TRK_FC_CTRL', 'R_TRK_FC_CTRL_CI', 'R_TRK_FC_CTRL_K', 'R_TRK_OCC', 'R_TRK_OCC_CTRL', 'R_TRK_OK', 'R_TRK_OK_CTRL', 'R_TRK_WALK', 'R_TRK_WALK_CTRL', 'R_TRK_WALK_N', 'R_TRK_HIDE', 'R_TRK_HIDE_CTRL', 'R_TRK_HIDE_N', 'R_TRK_EMPTY', 'R_TRK_EMPTY_CTRL', 'R_TRK_EMPTY_N', 'R_TRK_COL', 'R_TRK_COL_CTRL', 'R_TRK_COMMIT', 'R_TRK_CTRL_COMMIT'];
  if (!now || !ctrl) return Object.fromEntries(keys.map((k) => [k, 'not measured']));
  const p2 = (v) => `${(v * 100).toFixed(2)}%`;
  const ci = ([lo, hi]) => `${(lo * 100).toFixed(2)}% to ${(hi * 100).toFixed(2)}%`;
  const count = (run, test) => run.results.filter(test).length;
  const mission = (r) => ATLAS_MISSIONS[r.case.k[0]];
  const pose = (r) => ATLAS_POSES[r.case.k[2]];
  const withPerson = (r) => mission(r) === 'find-person' || mission(r) === 'sweep-occupied';
  const share = (run, of, test) => {
    const n = count(run, of);
    return { k: count(run, (r) => of(r) && test(r)), n };
  };
  const frac = ({ k, n }) => `${k} of ${n}`;
  const found = (state) => (r) => withPerson(r) && pose(r) === state;
  const isFound = (r) => r.outcome === 'found';
  const occ = (run) => share(run, (r) => mission(r) === 'sweep-occupied', (r) => r.falseClear);
  const empty = (run) => share(run, (r) => mission(r) === 'sweep-empty', (r) => r.expected);
  return {
    R_TRK_N: fmt(now.flights),
    R_TRK_SEEDS: `${now.seedBase}-${now.seedBase + now.flights - 1}`,
    R_TRK_FC: p2(now.rates.falseClear.p),
    R_TRK_FC_CI: ci(now.rates.falseClear.ci),
    R_TRK_FC_K: fmt(now.rates.falseClear.failures),
    R_TRK_FC_CTRL: p2(ctrl.rates.falseClear.p),
    R_TRK_FC_CTRL_CI: ci(ctrl.rates.falseClear.ci),
    R_TRK_FC_CTRL_K: fmt(ctrl.rates.falseClear.failures),
    R_TRK_OCC: pct(occ(now).k / occ(now).n),
    R_TRK_OCC_CTRL: pct(occ(ctrl).k / occ(ctrl).n),
    R_TRK_OK: pct(count(now, (r) => r.expected) / now.flights),
    R_TRK_OK_CTRL: pct(count(ctrl, (r) => r.expected) / ctrl.flights),
    R_TRK_WALK: frac(share(now, found('walking'), isFound)),
    R_TRK_WALK_CTRL: String(share(ctrl, found('walking'), isFound).k),
    R_TRK_WALK_N: String(share(now, found('walking'), isFound).n),
    R_TRK_HIDE: frac(share(now, found('hiding'), isFound)),
    R_TRK_HIDE_CTRL: String(share(ctrl, found('hiding'), isFound).k),
    R_TRK_HIDE_N: String(share(now, found('hiding'), isFound).n),
    R_TRK_EMPTY: frac(empty(now)),
    R_TRK_EMPTY_CTRL: String(empty(ctrl).k),
    R_TRK_EMPTY_N: String(empty(now).n),
    R_TRK_COL: p2(now.rates.collision.p),
    R_TRK_COL_CTRL: p2(ctrl.rates.collision.p),
    R_TRK_COMMIT: now.commit,
    R_TRK_CTRL_COMMIT: ctrl.commit,
  };
}

/** Failure atlas (scripts/study/atlas-report.ts writes the full page, docs/ATLAS.md); the report quotes its rates. */
function atlasValues(atlas) {
  const keys = ['R_ATLAS_FC', 'R_ATLAS_FC_CI', 'R_ATLAS_FC_N', 'R_ATLAS_FC_MC', 'R_ATLAS_FC_MC_CI', 'R_ATLAS_FC_MC_K', 'R_ATLAS_FC_MC_N', 'R_ATLAS_FC_OCC', 'R_ATLAS_FC_OCC_CI', 'R_ATLAS_FC_TARGET', 'R_ATLAS_WALK', 'R_ATLAS_HIDE', 'R_ATLAS_STILL', 'R_ATLAS_MOVING_K', 'R_ATLAS_COL', 'R_ATLAS_COL_CI', 'R_ATLAS_COL_MC', 'R_ATLAS_COL_MC_CI', 'R_ATLAS_SEARCH_N', 'R_ATLAS_DIMS'];
  if (!atlas) return Object.fromEntries(keys.map((k) => [k, 'not measured']));
  const p2 = (v) => `${(v * 100).toFixed(2)}%`;
  const ci = ([lo, hi]) => `${(lo * 100).toFixed(2)}% to ${(hi * 100).toFixed(2)}%`;
  const fc = atlas.rates.falseClear;
  const col = atlas.rates.collision;
  const pose = (v) => atlas.slices.falseClear.find((x) => x.dim === 'personState' && x.value === v);
  const still = ['standing', 'sitting', 'lying'].map(pose);
  const stillRate = still.reduce((a, x) => a + x.failures, 0) / still.reduce((a, x) => a + x.flights, 0);
  return {
    R_ATLAS_FC: p2(fc.importance.p),
    R_ATLAS_FC_CI: ci(fc.importance.ci),
    R_ATLAS_FC_N: fmt(fc.importance.flights),
    R_ATLAS_FC_MC: p2(fc.monteCarlo.p),
    R_ATLAS_FC_MC_CI: ci(fc.monteCarlo.ci),
    R_ATLAS_FC_MC_K: fmt(fc.monteCarlo.failures),
    R_ATLAS_FC_MC_N: fmt(fc.monteCarlo.flights),
    R_ATLAS_FC_OCC: pct(atlas.conditional.falseClearSweepOccupied.p),
    R_ATLAS_FC_OCC_CI: `${pct(atlas.conditional.falseClearSweepOccupied.ci[0])} to ${pct(atlas.conditional.falseClearSweepOccupied.ci[1])}`,
    R_ATLAS_FC_TARGET: pct(atlas.conditional.falseClearWithTarget.p),
    R_ATLAS_WALK: pct(pose('walking').rate),
    R_ATLAS_HIDE: pct(pose('hiding').rate),
    R_ATLAS_STILL: pct(stillRate),
    R_ATLAS_MOVING_K: `${pose('walking').failures + pose('hiding').failures} of ${fc.monteCarlo.failures}`,
    R_ATLAS_COL: p2(col.importance.p),
    R_ATLAS_COL_CI: ci(col.importance.ci),
    R_ATLAS_COL_MC: p2(col.monteCarlo.p),
    R_ATLAS_COL_MC_CI: ci(col.monteCarlo.ci),
    R_ATLAS_SEARCH_N: fmt(atlas.flights.search),
    R_ATLAS_DIMS: String(atlas.dims.length),
  };
}

/** Indoor localization study (scripts/study/loc-study.ts). */
function localizationTables(loc) {
  const keys = ['LOC_NOTE', 'LOC_HEADLINE', 'LOC_TABLE', 'LOC_KIDNAP', 'R_LOC_DRIFT', 'R_LOC_DRIFT_NIGHT', 'R_LOC_ABS', 'R_LOC_ODO', 'R_LOC_ODO_YAW', 'R_LOC_HONEST', 'R_LOC_OVER', 'R_LOC_SPARSE', 'R_LOC_SPARSE_OVER', 'R_LOC_SCAN', 'R_LOC_KIDNAP', 'R_LOC_KIDNAP_SEC', 'R_LOC_FALSE_LOST', 'R_LOC_IOU', 'R_LOC_FLIGHTS'];
  if (!loc) {
    const none = '_Not measured yet. `npm run study:loc` writes `docs/localization.json`._';
    return Object.fromEntries(keys.map((k) => [k, k.startsWith('R_') ? 'not measured' : none]));
  }
  const cell = (condition, lighting, arm) => loc.cells.find((c) => c.condition === condition && c.lighting === lighting && c.arm === arm);
  const cm = (m) => `${(m * 100).toFixed(1)} cm`;
  const m = (v) => (v >= 1 ? `${v.toFixed(2)} m` : cm(v));
  const ci = ([lo, hi]) => (hi >= 1 ? `${lo.toFixed(2)}–${hi.toFixed(2)} m` : `${(lo * 100).toFixed(1)}–${(hi * 100).toFixed(1)}`);
  const label = (id) => loc.arms.find((a) => a.id === id)?.label ?? id;
  const headArms = ['fused', 'odometry', 'scan', 'beams32'];
  const headline = headArms.map((arm) => {
    const d = cell('hard', 'day', arm);
    const n = cell('hard', 'night-dark', arm);
    return [
      label(arm),
      `${m(d.ateMapRmse)} (${ci(d.ateMapRmseCi)})`,
      `${m(n.ateMapRmse)} (${ci(n.ateMapRmseCi)})`,
      `${m(d.ateRmse)} / ${m(n.ateRmse)}`,
      `${d.yawRmseDeg.toFixed(2)}° / ${n.yawRmseDeg.toFixed(2)}°`,
      m(Math.max(d.ateMax, n.ateMax)),
      `${d.flightsOver50cm + n.flightsOver50cm} of ${d.flights + n.flights}`,
      pct((d.within95 + n.within95) / 2),
    ];
  });
  const rows = loc.cells.map((c) => [
    c.condition,
    c.lighting,
    label(c.arm),
    m(c.ateRmse),
    `${m(c.ateMapRmse)} (${ci(c.ateMapRmseCi)})`,
    `${c.yawRmseDeg.toFixed(2)}°`,
    m(c.ateMax),
    `${c.flightsOver50cm} of ${c.flights}`,
    pct(c.within95),
    pct(c.seenIoU),
    `${fmt(c.msPerFlight / 1000, 1)} s`,
  ]);
  const kid = ['easy', 'hard'].flatMap((cond) => ['day', 'night-dark'].map((l) => cell(cond, l, 'kidnap')).filter(Boolean));
  const recovered = kid.reduce((n, c) => n + c.recovered, 0);
  const flights = kid.reduce((n, c) => n + c.flights, 0);
  const kidRows = kid.map((c) => [c.condition, c.lighting, `${c.recovered} of ${c.flights}`, `${c.recoverSec.toFixed(2)} s`, pct(c.failDetected)]);
  const hd = cell('hard', 'day', 'fused');
  const hn = cell('hard', 'night-dark', 'fused');
  const od = cell('hard', 'day', 'odometry');
  const on = cell('hard', 'night-dark', 'odometry');
  const b32d = cell('hard', 'day', 'beams32');
  const b32n = cell('hard', 'night-dark', 'beams32');
  const sd = cell('hard', 'day', 'scan');
  const sn = cell('hard', 'night-dark', 'scan');
  return {
    LOC_NOTE: [
      `Each flight is a trajectory the sensor-only planner flew with the true pose on a fresh building (hard: seeds ${loc.seeds.hard}+, easy: ${loc.seeds.easy}+, 30 each, day and night), replayed open loop through every estimator arm with its own simulated sensors, from \`scripts/study/loc-study.ts\` at \`${loc.commit}\`.`,
      'The estimator\'s parameters were tuned only on stage-3 seeds 7001–7012.',
      '*Drift vs own map* removes the entry offset (the estimator starts 10 cm and 1.7° off, 1-sigma, and cannot learn where its map sits); *vs building* keeps it. *Inside own 95%* is the share of ticks whose map-relative error falls inside the filter\'s own 95% ellipse; 95% is ideal, lower is overconfident.',
      'Brackets are bootstrap 95% intervals of the mean over flights.',
    ].join(' '),
    LOC_HEADLINE: table(['Estimator (hard buildings)', 'Drift vs own map, day', 'Drift vs own map, night', 'Error vs building, day / night', 'Heading error, day / night', 'Worst error', 'Flights ever 0.5 m off', 'Inside own 95%'], headline),
    LOC_TABLE: table(['Condition', 'Lighting', 'Estimator', 'Error vs building', 'Drift vs own map (95% CI)', 'Heading error', 'Worst', 'Flights ever 0.5 m off', 'Inside own 95%', 'Seen-map agreement', 'CPU per flight'], rows),
    LOC_KIDNAP: table(['Condition', 'Lighting', 'Re-acquired', 'Median time to < 30 cm', 'Error ticks > 0.5 m flagged'], kidRows),
    R_LOC_DRIFT: cm(hd.ateMapRmse),
    R_LOC_DRIFT_NIGHT: cm(hn.ateMapRmse),
    R_LOC_ABS: cm((hd.ateRmse + hn.ateRmse) / 2),
    R_LOC_ODO: `${m(od.ateMapRmse)} and ${m(on.ateMapRmse)}`,
    R_LOC_ODO_YAW: `${Math.round((od.yawRmseDeg + on.yawRmseDeg) / 2)}°`,
    R_LOC_HONEST: pct((hd.within95 + hn.within95) / 2),
    R_LOC_OVER: `${hd.flightsOver50cm + hn.flightsOver50cm} of ${hd.flights + hn.flights}`,
    R_LOC_SPARSE: `${cm(b32d.ateMapRmse)} and ${cm(b32n.ateMapRmse)}`,
    R_LOC_SPARSE_OVER: `${b32d.flightsOver50cm + b32n.flightsOver50cm} of ${b32d.flights + b32n.flights}`,
    R_LOC_SCAN: `${cm(sd.ateMapRmse)} and ${cm(sn.ateMapRmse)}`,
    R_LOC_KIDNAP: `${recovered} of ${flights}`,
    R_LOC_KIDNAP_SEC: `${(kid.reduce((s, c) => s + c.recoverSec, 0) / kid.length).toFixed(1)} s`,
    R_LOC_FALSE_LOST: String(loc.falseLostFlights ?? '—'),
    R_LOC_IOU: pct((hd.seenIoU + hn.seenIoU) / 2),
    R_LOC_FLIGHTS: String(loc.cells.filter((c) => c.arm === 'fused').reduce((n, c) => n + c.flights, 0)),
  };
}

/**
 * Real-data check (scripts/study/intel-lab.ts): the pose estimator on the Intel Research Lab log,
 * against the published scores on the same relations.
 */
function intelLabSection(intel) {
  const keys = ['INTEL_TABLE', 'INTEL_SPLIT_TABLE', 'R_INTEL_NOMAN', 'R_INTEL_NOMAN_BEST', 'R_INTEL_NOMAN_RANGE', 'R_INTEL_ADAPTED_RANGE', 'R_INTEL_SHIPPED_RANGE', 'R_INTEL_NOMAN_LOCAL', 'R_INTEL_SCAN', 'R_INTEL_SHIPPED', 'R_INTEL_ADAPTED', 'R_INTEL_ADAPTED_ROT', 'R_INTEL_ODOM', 'R_INTEL_LOCAL', 'R_INTEL_ODOM_LOCAL', 'R_INTEL_LOOPS', 'R_INTEL_MEDIAN', 'R_INTEL_HELD', 'R_INTEL_MS', 'R_INTEL_COMMIT', 'R_INTEL_SWEEPS', 'R_INTEL_RELS', 'R_INTEL_MIN', 'R_INTEL_LOOP', 'R_INTEL_LOOP_RANGE', 'R_INTEL_LOOP_HELD', 'R_INTEL_LOOP_LOCAL', 'R_INTEL_LOOP_LOOPS', 'R_INTEL_LOOP_WORST', 'R_INTEL_LOOP_MS', 'R_INTEL_LOOP_CLOSURES', 'R_INTEL_LOOP_KEYS', 'R_INTEL_ADLOOP', 'R_INTEL_ADLOOP_LOOPS'];
  if (!intel) return Object.fromEntries(keys.map((k) => [k, k.startsWith('R_') ? 'not measured' : '_Not measured yet. `npm run study:intel` writes `docs/intel-lab.json`._']));
  const arm = (id) => intel.arms.find((a) => a.id === id);
  const m = (v) => `${v.toFixed(3)} m`;
  const pm = (s, d = 3) => `${s.mean.toFixed(d)} ± ${s.std.toFixed(d)}`;
  // Published on the same relations: Kümmerle et al. 2009 (Table 1, Intel) and Hess et al. 2016 (Tables II and III).
  const published = [
    ['Scan matching (Kümmerle et al. 2009)', '0.220 ± 0.296', '1.7 ± 4.8', '0.136 ± 0.277', '25.8 ± 170.9', '1.168'],
    ['Rao-Blackwellized particle filter, GMapping (Kümmerle et al. 2009)', '0.070 ± 0.083', '3.0 ± 5.3', '0.011 ± 0.034', '36.7 ± 187.7', '0.698'],
    ['Graph-based SLAM (Kümmerle et al. 2009)', '0.031 ± 0.026', '1.3 ± 4.7', '0.002 ± 0.004', '24.0 ± 166.1', '0.229'],
    ['Graph FLIRT (as quoted by Hess et al. 2016)', '0.02 ± 0.02', '0.3 ± 0.3', '—', '—', '—'],
    ['Cartographer (Hess et al. 2016)', '0.0229 ± 0.0239', '0.453 ± 1.335', '0.0011 ± 0.0040', '1.986 ± 23.988', '—'],
  ].map(([name, ...v]) => [`${name}, published`, ...v]);
  const ours = ['loop', 'odom', 'fused', 'adapted', 'adapted-noManhattan', 'adapted-loop', 'adapted-scan']
    .map(arm)
    .filter(Boolean)
    .map((a) => [
      `**${a.label}**, this repository`,
      a.offsets > 1 ? `${pm(a.error.transAbs)} (${a.transRange[0].toFixed(3)}–${a.transRange[1].toFixed(3)})` : pm(a.error.transAbs),
      a.offsets > 1 ? `${pm(a.error.rotAbs, 2)} (${a.rotRange[0].toFixed(2)}–${a.rotRange[1].toFixed(2)})` : pm(a.error.rotAbs, 2),
      pm(a.error.transSq, 3),
      pm(a.error.rotSq, 1),
      a.error.transAbs.max.toFixed(3),
    ]);
  const split = ['loop', 'odom', 'fused', 'adapted', 'adapted-noManhattan', 'adapted-loop'].map(arm).filter(Boolean).map((a) => [
    a.label,
    `${a.quantiles.transMedian.toFixed(3)} m / ${a.quantiles.rotMedian.toFixed(2)}°`,
    `${a.quantiles.transP90.toFixed(3)} m / ${a.quantiles.rotP90.toFixed(2)}°`,
    `${m(a.local.transAbs.mean)} (${a.local.n})`,
    `${m(a.loops.transAbs.mean)} (${a.loops.n})`,
    `${m(a.heldOut.transAbs.mean)} / ${a.heldOut.rotAbs.mean.toFixed(2)}° (${a.heldOut.n})`,
    a.stats ? `${fmt(a.msPerSweep, 2)} ms` : '—',
  ]);
  const f = arm('fused');
  const ad = arm('adapted');
  const od = arm('odom');
  const nm = arm('adapted-noManhattan');
  const range = (a) => `${m(a.transRange[0])} to ${m(a.transRange[1])}`;
  const lp = arm('loop');
  const al = arm('adapted-loop');
  const ls = lp.stats;
  return {
    R_INTEL_LOOP: `${m(lp.error.transAbs.mean)} and ${lp.error.rotAbs.mean.toFixed(2)}°`,
    R_INTEL_LOOP_RANGE: range(lp),
    R_INTEL_LOOP_HELD: `${m(lp.heldOut.transAbs.mean)} and ${lp.heldOut.rotAbs.mean.toFixed(2)}°`,
    R_INTEL_LOOP_LOCAL: m(lp.local.transAbs.mean),
    R_INTEL_LOOP_LOOPS: m(lp.loops.transAbs.mean),
    R_INTEL_LOOP_WORST: m(lp.error.transAbs.max),
    R_INTEL_LOOP_MS: `${fmt(lp.msPerSweep, 1)} ms`,
    R_INTEL_LOOP_CLOSURES: `${fmt(ls['loop.loopAccepted'])} of ${fmt(ls['loop.loopTried'])}`,
    R_INTEL_LOOP_KEYS: fmt(ls['loop.keyframes']),
    R_INTEL_ADLOOP: m(al.error.transAbs.mean),
    R_INTEL_ADLOOP_LOOPS: m(al.loops.transAbs.mean),
    R_INTEL_NOMAN: `${m(nm.error.transAbs.mean)} and ${nm.error.rotAbs.mean.toFixed(2)}°`,
    R_INTEL_NOMAN_BEST: m(nm.transRange[0]),
    R_INTEL_NOMAN_RANGE: range(nm),
    R_INTEL_ADAPTED_RANGE: range(ad),
    R_INTEL_SHIPPED_RANGE: range(f),
    R_INTEL_NOMAN_LOCAL: m(nm.local.transAbs.mean),
    R_INTEL_SCAN: m(arm('adapted-scan').error.transAbs.mean),
    INTEL_TABLE: table(['Method', 'Translation, abs (m)', 'Rotation, abs (°)', 'Translation, squared (m²)', 'Rotation, squared (°²)', 'Worst relation (m)'], [...published, ...ours]),
    INTEL_SPLIT_TABLE: table(['This repository', 'Median relation error', '90th percentile', 'Relations under 10 s apart', 'Relations 10 s or more apart', 'Held out (both sweeps after the dev part)', 'CPU per sweep'], split),
    R_INTEL_SHIPPED: `${m(f.error.transAbs.mean)} and ${f.error.rotAbs.mean.toFixed(2)}°`,
    R_INTEL_ADAPTED: m(ad.error.transAbs.mean),
    R_INTEL_ADAPTED_ROT: `${ad.error.rotAbs.mean.toFixed(2)}°`,
    R_INTEL_ODOM: m(od.error.transAbs.mean),
    R_INTEL_LOCAL: m(ad.local.transAbs.mean),
    R_INTEL_ODOM_LOCAL: m(od.local.transAbs.mean),
    R_INTEL_LOOPS: m(ad.loops.transAbs.mean),
    R_INTEL_MEDIAN: m(ad.quantiles.transMedian),
    R_INTEL_HELD: `${m(ad.heldOut.transAbs.mean)} and ${ad.heldOut.rotAbs.mean.toFixed(2)}°`,
    R_INTEL_MS: `${fmt(ad.msPerSweep, 1)} ms`,
    R_INTEL_COMMIT: intel.commit,
    R_INTEL_SWEEPS: fmt(intel.dataset.sweeps),
    R_INTEL_RELS: fmt(intel.dataset.relations),
    R_INTEL_MIN: `${Math.round(intel.dataset.durationSec / 60)} minutes`,
  };
}

// ---------------------------------------------------------------------------------------------
// Fault bench: docs/fault-bench.json into the safety case.

function faultBench(bench, first) {
  // `first`: earlier runs, oldest first.
  if (!bench) {
    const none = '_Not measured yet. `npm run study:faults` writes `docs/fault-bench.json`._';
    return { FAULT_BENCH_NOTE: none, FAULT_BENCH_TABLE: '', FAULT_BENCH_SUMMARY: '', FAULT_BENCH_HISTORY: '' };
  }
  // Earlier evaluations, oldest first. Runs 1 and 2 flew the 9800 block; the current bench flies a block neither touched.
  const history = (runs) => {
    const done = runs.filter(Boolean);
    if (!done.length) return '';
    const line = (run, i) => {
      const r = run.vehicles.quad ?? Object.values(run.vehicles)[0];
      const worst = Object.entries(r.faults)
        .sort((x, y) => x[1].safeRate - y[1].safeRate)
        .slice(0, 3)
        .map(([id, s]) => `\`${id}\` ${pct(s.safeRate)}`)
        .join(', ');
      return `| ${i + 1} | \`${run.commit}\` | ${run.seedBase}–${run.seedBase + run.seedsPerScenario - 1} | ${pct(r.all.safeRate)} (${pct(r.all.safeRateCi[0])}–${pct(r.all.safeRateCi[1])}) | ${r.all.collisions} | ${worst} | \`results/archive/fault-bench/fault-bench-run${i + 1}.json\` |`;
    };
    return [
      '**Earlier evaluations.** Runs 1 and 2 flew the 9800 block. After run 1, its failures were reproduced and fixed on the development seeds only (emergency landings pick an open column and use range-finder ground, landings cut the motors at 0.4 m, and leaving a building without a map route retraces the flown path), then the same seeds were flown again. Looking at a run\'s aggregate numbers before the next is still a form of selection, so each later run flies a block that no earlier run, tuning pass or study has touched. The wind work of run 3 was developed on 9101–9116 only, and the work of runs 4 to 8 on 78001–78030 only (the candidates for run 8 were also compared on blocks 77501, 77601 and 77701, which the published bench does not fly).',
      '',
      '| Run | Commit | Seeds | Safe | Collisions | Weakest | Flights |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...done.map(line),
    ].join('\n');
  };
  const resp = (r) => ({ completed: 'complete', returned_home: 'return home', landed: 'land' })[r] ?? r;
  const ci = (s) => `${pct(s.safeRate)} (${pct(s.safeRateCi[0])}–${pct(s.safeRateCi[1])})`;
  const detect = (s) => (s.medianDetectSec === null ? '–' : `${fmt(s.medianDetectSec, 1)} s (max ${fmt(s.maxDetectSec, 1)})`);
  const reasons = (s) => {
    const e = Object.entries(s.unsafeReasons);
    return e.length ? e.map(([k, v]) => `${v} ${k}`).join(', ') : '–';
  };
  const arm = bench.vehicles.quad ?? Object.values(bench.vehicles)[0];
  const rows = Object.entries(arm.faults).map(([id, s]) => [
    `\`${id}\``,
    s.hazards.length ? s.hazards.join(', ') : '–',
    `${s.flights}${s.exercised < s.flights ? ` (${s.exercised} hit)` : ''}`,
    ci(s),
    `${resp(s.intended)}: ${pct(s.intendedRate)}`,
    pct(s.expectedOutcomeRate),
    detect(s),
    reasons(s),
  ]);
  const a = arm.all;
  const nominal = arm.faults.nominal;
  return {
    FAULT_BENCH_NOTE: [
      `${bench.seedsPerScenario} fresh world seeds (${bench.seedBase}–${bench.seedBase + bench.seedsPerScenario - 1}) per mission scenario, ${arm.all.flights} flights on the quadrotor airframe (\`vehicle: 'quad'\`), frontier planner indoors, from \`src/eval/faults.ts\` at \`${bench.commit}\`. No parameter was tuned on these seeds, and no earlier run or study flew them; development used 9101–9116 and 78001–78030.`,
      'Safe: the response is one the scenario allows, with no collision, false clear, or operator-approved entry while the link was down. "Hit" counts flights whose fault trigger fired (an indoor fault cannot fire on a flight that never entered).',
      'Intended: the response the failsafe is designed for. Mission done: normal outcome and landed home. Detect: median time from the fault starting to the first failsafe event, over flights that raised one. Intervals are Wilson 95%.',
    ].join(' '),
    FAULT_BENCH_TABLE: table(['Fault scenario', 'Hazards', 'Flights', 'Safe', 'Intended response', 'Mission done', 'Detect', 'Unsafe flights'], rows),
    FAULT_BENCH_HISTORY: history(first),
    FAULT_BENCH_SUMMARY: `Across all ${a.flights} faulted flights: ${ci(a)} safe, ${a.collisions} collision${a.collisions === 1 ? '' : 's'}, ${a.falseClears} false clear${a.falseClears === 1 ? '' : 's'}, ${a.entriesWithoutLink} entr${a.entriesWithoutLink === 1 ? 'y' : 'ies'} without the link. On the ${nominal.flights} fault-free control flights the failsafe raised an event on ${nominal.flightsWithFailsafeEvent} (its own false-alarm count), and ${pct(nominal.expectedOutcomeRate)} completed the mission.`,
  };
}

// ---------------------------------------------------------------------------------------------

/** HOUSE_MONITOR from src/bench/integrity.ts (the docs build imports no TypeScript), so INTEGRITY.md marks the pilot's real pick. */
function houseMonitor() {
  const m = /HOUSE_MONITOR = \{ id: '([\w-]+)', k: (\d+) \}/.exec(read('src/bench/integrity.ts'));
  if (!m) throw new Error('HOUSE_MONITOR not found in src/bench/integrity.ts');
  return { id: m[1], k: Number(m[2]) };
}

function fill(template, values) {
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_, key) => {
    if (!(key in values)) throw new Error(`template key ${key} has no value`);
    return values[key];
  });
}

/** Each built-in pilot's breaking points: best guess, and the range between shown to hold and shown to break. */
function breakingTable() {
  const reports = readJson('docs/breaking-points.json');
  const n = (v) => String(Number(v.toFixed(1)));
  const cell = (p) => {
    const u = p.unit === '%' ? '%' : p.unit === 'x' ? 'x' : ` ${p.unit}`;
    if (p.status === 'already') return `crashes without it (${p.levels[0].crashed} of ${p.levels[0].flights})`;
    if (p.status === 'no-limit') return `none found up to ${n(p.max)}${u}`;
    if (p.estimate === 0) return `close to it without the condition (${p.levels[0].crashed} of ${p.levels[0].flights})${p.breaksBy === null ? '' : `, breaks by ${n(p.breaksBy)}${u}`}`;
    if (p.status === 'unproven' && p.estimate === null) return 'not shown either way';
    const range = `${p.holdsTo === null ? 'not shown to hold' : `holds at ${n(p.holdsTo)}`}, ${p.breaksBy === null ? 'not shown to break' : `breaks by ${n(p.breaksBy)}`}`;
    return `${p.estimate === null ? '' : `**about ${n(p.estimate)}${u}** `}(${range})`;
  };
  const rows = reports[0].points.map((p, i) => [p.label, `${n(p.standard)}${p.unit === '%' ? '%' : p.unit === 'x' ? 'x' : ` ${p.unit}`}`, ...reports.map((r) => cell(r.points[i]))]);
  return table(['Condition', 'Standard', ...reports.map((r) => r.subject.name)], rows);
}

/** The shipped scenario packs as one table: each scenario's flights, pass range and reference scores. */
function packsTable() {
  const names = ['smoke', 'hazards', 'drift', 'faults'];
  const rows = [];
  for (const name of names) {
    const p = readJson(`packs/${name}.json`);
    const ref = (pilot, id) => {
      const r = p.reference?.[pilot]?.scenarios?.[id];
      return r ? `${pct(r.score)}, ${r.flights ? Math.round(r.crashRate * r.flights) : 0} crashed${r.pass === false ? ' (fails)' : ''}` : 'n/a';
    };
    p.scenarios.forEach((s, i) => {
      const tasks = (s.tasks ?? []).length || 1;
      rows.push([
        i === 0 ? `**${p.name}@${p.version}**` : '',
        `${s.label} (\`${s.id}\`)`,
        String(tasks * s.seeds.count),
        `>= ${pct(s.pass.minScore ?? 0)}`,
        `<= ${pct(s.pass.maxCrashRate ?? 1)}`,
        ref('planner-view', s.id),
        ref('yamauchi', s.id),
      ]);
    });
  }
  const intro = names
    .map((name) => {
      const p = readJson(`packs/${name}.json`);
      const flights = p.scenarios.reduce((a, s) => a + ((s.tasks ?? []).length || 1) * s.seeds.count, 0);
      return `- **${p.name}** (${flights} flights): ${p.description}`;
    })
    .join('\n');
  return `${intro}\n\n${table(['Pack', 'Scenario', 'Flights', 'Score', 'Crashed', 'View-first planner', 'Nearest frontier'], rows)}`;
}

function replaceBlock(text, name, body) {
  const start = `<!-- generated:${name}:start -->`;
  const end = `<!-- generated:${name}:end -->`;
  const i = text.indexOf(start);
  const j = text.indexOf(end);
  if (i < 0 || j < i) return text;
  return `${text.slice(0, i + start.length)}\n${body}\n${text.slice(j)}`;
}

const ablations = ablationTables(readJson('docs/ablations.json'));
const rl = rlSection(readJson('docs/rl-finetune.json'));
const sar = sarSection(readJson('docs/sar-bench.json'), readJson('docs/report/sar-belief.json'));
const team = teamSection(readJson('docs/team-bench.json'));
const px4Team = px4TeamSection(readJson('docs/px4-team.json'));
const speed = speedSection(readJson('docs/speed-study.json'));
const footprint = footprintSection(readJson('docs/study.json'), readJson('docs/speed-study.json'));
// The FrontierBench scoreboard (homepage, README and LEADERBOARD): every track by every baseline, from bench/results.
const board = scoreboard(ROOT);
const values = {
  SCOREBOARD_FULL: scoreboardMarkdown(board, { inDocs: true }),
  ...architecture(),
  ...benchmarks(),
  ...ablations.values,
  ...sar.values,
  ...team.values,
  ...px4Team.values,
  ...speed.values,
  ...footprint.values,
  ...benchSection(ROOT),
  ...integritySection(ROOT, readJson('docs/integrity-dev.json'), readJson('docs/integrity.json'), houseMonitor()),
  ...learnedSection(readJson('docs/integrity-learned-dev.json'), readJson('docs/integrity-learned.json')),
  ...visionSection(readJson('docs/vision-detector.json'), readJson('docs/vision-bench.json')).values,
  ...localizationTables(readJson('docs/localization.json')),
  ...rl.values,
  ...intelLabSection(readJson('docs/intel-lab.json')),
  ...reportInline(readJson('docs/study.json'), readJson('docs/mission-bench.json')),
  ...confirmClearSection(readJson('docs/mission-bench.json'), readJson('docs/mission-bench-control.json')),
  GALLERY: galleryBlock(readJson('docs/report/gallery.json')),
  ...atlasValues(readJson('docs/atlas.json')),
  ...hazardsSection(readJson('docs/hazard-coverage.json'), readJson('docs/hazard-missions.json'), readJson('docs/hazard-thermal.json')).values,
  FLOORS_BUDGET_NOTE: floorsBudgetNote(readJson('docs/floors-study.json')),
  STOREYS_NOTE: storeysNote(readJson('docs/storeys-study.json')),
  ...trackingValues(readJson('docs/atlas/mc-tracking.json'), readJson('docs/atlas/mc-tracking-control.json')),
  ...faultBench(readJson('docs/fault-bench.json'), [readJson('results/archive/fault-bench/fault-bench-run1.json'), readJson('results/archive/fault-bench/fault-bench-run2.json'), readJson('results/archive/fault-bench/fault-bench-run3.json'), readJson('results/archive/fault-bench/fault-bench-run4.json'), readJson('results/archive/fault-bench/fault-bench-run5.json'), readJson('results/archive/fault-bench/fault-bench-run6.json'), readJson('results/archive/fault-bench/fault-bench-run7.json')]),
};
const header = '<!-- Generated by scripts/docs/generate.mjs. Edit the template in scripts/docs/, not this file. -->\n\n';
const outputs = {
  'docs/ARCHITECTURE.md': header + fill(read('scripts/docs/ARCHITECTURE.template.md'), values),
  'docs/BENCHMARKS.md': header + fill(read('scripts/docs/BENCHMARKS.template.md'), values),
  'docs/REPORT.md': header + fill(read('scripts/docs/REPORT.template.md'), values),
  'docs/SAFETY_CASE.md': header + fill(read('scripts/docs/SAFETY_CASE.template.md'), values),
  'docs/LEADERBOARD.md': header + fill(read('scripts/docs/LEADERBOARD.template.md'), values),
  'docs/INTEGRITY.md': header + fill(read('scripts/docs/INTEGRITY.template.md'), values),
  ...ablations.files,
  ...sar.files,
  ...team.files,
  ...px4Team.files,
  ...speed.files,
  ...rl.files,
  ...footprint.files,
};
// The homepage and the tour quote the coverage study through this small extract, so the page does not ship
// the study's per-episode rows (docs/study.json is ~700 KB).
const headline = studyHeadline(readJson('docs/study.json'), readJson('docs/mission-bench.json'), readJson('docs/atlas.json'), readJson('docs/px4-team.json'), readJson('public/lab/example.json'));
if (headline) outputs['docs/headline.json'] = `${JSON.stringify(headline, null, 2)}\n`;
outputs['docs/scoreboard.json'] = `${JSON.stringify(board, null, 2)}\n`;
let readme = read('README.md');
readme = replaceBlock(readme, 'proof', readmeProof(board, readJson('docs/atlas.json'), readJson('docs/px4-team.json')));
outputs['README.md'] = readme;
// The full tables live in the project guide, one directory down, so their links drop the docs/ prefix.
const fromDocs = (text) => text.replaceAll('](docs/', '](');
// The built-in autopilot's results, moved out of the README so that it can stay short.
let resultsPage = read('docs/RESULTS.md');
resultsPage = replaceBlock(resultsPage, 'scoreboard', fromDocs(scoreboardCompactMarkdown(board)));
resultsPage = replaceBlock(resultsPage, 'headline', fromDocs(resultsHeadline(readJson('docs/study.json'), readJson('docs/mission-bench.json'), readJson('docs/atlas.json'), readJson('docs/fault-bench.json'), trackingRuns(), readJson('docs/atlas/mc-mix.json') ?? readJson('docs/atlas/mc.json'), readJson('docs/atlas/mc-mix-control.json'), board)));
outputs['docs/RESULTS.md'] = resultsPage;
let guide = read('docs/GUIDE.md');
guide = replaceBlock(guide, 'benchmarks', fromDocs(values.README_SUMMARY));
guide = replaceBlock(guide, 'missions', fromDocs(values.README_MISSIONS));
guide = replaceBlock(guide, 'limits', guideLimits(values, readJson('docs/study.json'), readJson('docs/mission-bench.json'), readJson('docs/plans-bench.json'), readJson('docs/storeys-study.json')));
outputs['docs/GUIDE.md'] = guide;
// The team brief quotes the README's three proof lines, so a brief handed to a team never shows an old number.
const proof = readmeProof(board, readJson('docs/atlas.json'), readJson('docs/px4-team.json'));
outputs['docs/TEAM_BRIEF.md'] = replaceBlock(read('docs/TEAM_BRIEF.md'), 'proof', fromDocs(proof));
const storeys = readJson('docs/storeys-study.json');
let multiFloor = read('docs/MULTI_FLOOR.md');
multiFloor = replaceBlock(multiFloor, 'storeys', storeysTables(storeys));
multiFloor = replaceBlock(multiFloor, 'storeys-control', storeysControlTable(storeys));
multiFloor = replaceBlock(multiFloor, 'storeys-first', storeysFirstRunTable(storeys));
outputs['docs/MULTI_FLOOR.md'] = multiFloor;
// Scenario packs (docs/PACKS.md): one row per scenario, from the pack files themselves.
outputs['docs/PACKS.md'] = replaceBlock(read('docs/PACKS.md'), 'packs', packsTable());
// Breaking points (docs/BREAKING_POINTS.md), from the study's own file.
outputs['docs/BREAKING_POINTS.md'] = replaceBlock(read('docs/BREAKING_POINTS.md'), 'breaking', breakingTable());
// Model and data cards (docs/cards/), from docs/cards/manifest.json and the results JSON above.
Object.assign(outputs, cardOutputs(ROOT));
Object.assign(outputs, cookbookOutputs(ROOT));

let stale = false;
for (const [path, text] of Object.entries(outputs)) {
  const before = existsSync(join(ROOT, path)) ? read(path) : '';
  if (before === text) continue;
  if (CHECK) {
    console.log(`out of date: ${path}`);
    stale = true;
  } else {
    writeFileSync(join(ROOT, path), text);
    console.log(`wrote ${path}`);
  }
}
if (stale) {
  console.log('Run `npm run docs` and commit the result.');
  process.exit(1);
}
