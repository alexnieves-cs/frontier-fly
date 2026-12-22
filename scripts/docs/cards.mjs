// Model cards and data cards for everything frontier-fly ships (docs/cards/*.md), and the Hugging Face
// card for the indoor policy (scripts/hf/stage.ts). Written by `npm run docs`, checked by `npm run docs:check`.
//
// Inputs:
//   docs/cards/manifest.json   the facts that are words: what each model is, how it was trained, its limits
//   the results JSON           every number, from the same files the README, BENCHMARKS.md and the study pages
//                              are generated from (docs/headline.json, bench/results/, docs/quad-student-report.json, ...)
//   the shipped files          size, SHA-256 and parameter count, read from the files themselves
// So a retrained checkpoint, a re-run study or an edited manifest makes docs:check fail until the cards
// are regenerated.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const GH = 'https://github.com/alexnieves-cs/frontier-fly';
const pct = (x, d = 1) => `${(x * 100).toFixed(d)}%`;
const ci = (c) => `${(c[0] * 100).toFixed(1)}–${(c[1] * 100).toFixed(1)}`;
const n = (x) => Number(x).toLocaleString('en-US');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

function io(root) {
  const read = (p) => readFileSync(join(root, p), 'utf8');
  const json = (p) => JSON.parse(read(p));
  const has = (p) => existsSync(join(root, p));
  return { read, json, has, bytes: (p) => readFileSync(join(root, p)) };
}

// ---------------------------------------------------------------------------------------------
// The shipped files: size, digest and parameter count.

/** Header of a packed FFW1 checkpoint (src/rl/checkpoint.ts): magic, u32 header length, JSON header. */
export function ffw1Header(buf) {
  if (buf.subarray(0, 4).toString('latin1') !== 'FFW1') throw new Error('not an FFW1 checkpoint');
  const len = buf.readUInt32LE(4);
  return JSON.parse(buf.subarray(8, 8 + len).toString('utf8'));
}

function paramCount(root, model) {
  const { bytes, json } = io(root);
  const f = model.files[0];
  switch (model.format) {
    case 'ffw1': {
      // policy.bin is the actor alone: count that one, it is what flies.
      return ffw1Header(bytes(f)).weightShapes.reduce((a, b) => a + b, 0);
    }
    case 'picker': {
      const w = json(f).weights;
      return w.lin.length + w.w1.length + w.b1.length + w.w2.length;
    }
    case 'integrity':
      return json(f).layers.reduce((a, l) => a + l.w.length + l.b.length, 0);
    case 'tfjs':
      return json(f).weightsManifest.flatMap((g) => g.weights).reduce((a, w) => a + w.shape.reduce((x, y) => x * y, 1), 0);
    case 'mappred':
      return json(f).layers.reduce((a, l) => a + Object.values(l).filter((v) => typeof v === 'string').reduce((s, b64) => s + Buffer.from(b64, 'base64').length / 4, 0), 0);
    default:
      throw new Error(`unknown model format ${model.format}`);
  }
}

function fileRows(root, files) {
  return files.map((f) => {
    const p = join(root, f);
    if (!existsSync(p)) throw new Error(`card lists ${f}, which does not exist`);
    if (statSync(p).isDirectory()) return [`[\`${f}\`](../../${f})`, 'code', '–'];
    const buf = readFileSync(p);
    const size = buf.length >= 1e6 ? `${(buf.length / 1e6).toFixed(1)} MB` : `${(buf.length / 1e3).toFixed(1)} kB`;
    return [`[\`${f}\`](../../${f})`, size, `\`${createHash('sha256').update(buf).digest('hex').slice(0, 16)}\``];
  });
}

// ---------------------------------------------------------------------------------------------
// Results, one function per card. Each returns { source: [files], lines: [markdown] }.

function headlineCell(h, condition, lighting, pilot) {
  const c = h.cells.find((x) => x.condition === condition && x.lighting === lighting && x.pilot === pilot);
  if (!c) throw new Error(`docs/headline.json has no ${condition}/${lighting}/${pilot} cell`);
  return c;
}

const BENCH_FILES = ['guarded', 'policy', 'planner', 'waypoint'];

/** The indoor policy's two tables, shared by its docs card and its Hugging Face card. */
export function indoorPolicyTables(root = process.cwd()) {
  const { json } = io(root);
  const h = json('docs/headline.json');
  const bench = Object.fromEntries(BENCH_FILES.map((f) => [f, json(`bench/results/${f}.json`)]));
  const label = { guarded: 'Shipped policy under its lidar guard', policy: 'Shipped policy alone', teacher: 'Privileged teacher (imitation source)', classical: 'Sensor-only frontier planner' };
  const coverage = table(
    ['Pilot', 'Day', 'Day crashes', 'Lights off', 'Lights-off crashes'],
    ['guarded', 'policy', 'teacher', 'classical'].map((p) => {
      const d = headlineCell(h, 'hard', 'day', p);
      const nn = headlineCell(h, 'hard', 'night-dark', p);
      return [label[p], `${pct(d.coverage)} (${ci(d.coverageCi)}%)`, `${d.crashes} of ${d.episodes}`, pct(nn.coverage), `${nn.crashes} of ${nn.episodes}`];
    }),
  );
  const tasks = Object.keys(bench.guarded.tasks);
  const fb = table(
    ['Pilot', 'Score', ...tasks, 'Ended by a crash', 'Touched nothing'],
    BENCH_FILES.map((f) => {
      const r = bench[f];
      return [r.name, `**${pct(r.score)}**`, ...tasks.map((t) => (r.tasks[t] ? pct(r.tasks[t].coverage) : '–')), r.crashShare === undefined ? '–' : pct(r.crashShare), pct(r.safeShare)];
    }),
  );
  return {
    h,
    bench,
    g: headlineCell(h, 'hard', 'day', 'guarded'),
    gn: headlineCell(h, 'hard', 'night-dark', 'guarded'),
    p: headlineCell(h, 'hard', 'day', 'policy'),
    coverage,
    fb,
  };
}

const RESULTS = {
  'indoor-policy': (root) => {
    const t = indoorPolicyTables(root);
    return {
      source: ['docs/headline.json', ...BENCH_FILES.map((f) => `bench/results/${f}.json`)],
      headline: `Under its lidar guard it covers ${pct(t.g.coverage)} of held-out hard buildings in daylight with ${t.g.crashes} crash${t.g.crashes === 1 ? '' : 'es'} in ${t.g.episodes} flights; alone it crashes in ${t.p.crashes} of ${t.p.episodes}.`,
      lines: [
        `Coverage of ${t.g.episodes} held-out hard buildings (rooms, hallways and loops) per lighting, with 95% bootstrap intervals. A flight ends in a crash when it hits a surface faster than ${t.h.crashSpeed} m/s. Measured at ${t.h.commit}.`,
        '',
        t.coverage,
        '',
        `FrontierBench v${t.bench.guarded.bench} (test split; [leaderboard](../LEADERBOARD.md)): mean coverage over its tasks, the share of flights a crash ended, and the share that touched nothing. Scored at ${t.bench.guarded.commit}.`,
        '',
        t.fb,
      ],
    };
  },
  'quad-student': (root) => {
    const r = io(root).json('docs/quad-student-report.json');
    const arms = [
      ['student-shield', 'Quad student + braking shield'],
      ['student-alone', 'Quad student alone'],
      ['planner-only', 'Planner-only quad pilot'],
      ['default-pilot', 'Default quad pilot (its teacher)'],
    ];
    const a = r.arms['student-shield'];
    return {
      source: ['docs/quad-student-report.json'],
      headline: `Behind its braking shield it covers ${pct(a.coverage)} of report-only buildings on the randomized quadrotor with ${a.crashes} crashes in ${n(a.flights)} flights.`,
      lines: [
        `Report block ${r.seeds[0]}-${r.seeds[1]}, day and dark night, flown once after the checkpoint and its ${r.gain} gain were frozen. Coverage with 95% intervals.`,
        '',
        table(
          ['Pilot', 'Coverage', 'Crashes', 'Shield changed'],
          arms.map(([k, label]) => {
            const x = r.arms[k];
            return [label, `${pct(x.coverage)} (${ci(x.ci95)}%)`, `${x.crashes} of ${n(x.flights)}`, x.interventionRate ? pct(x.interventionRate) + ' of commands' : '–'];
          }),
        ),
      ],
    };
  },
  'quad-picker': (root) => {
    const s = io(root).json('results/picker/default-report/summary.json');
    const rows = [
      ['default', '**Default quad pilot (picker, new braking)**'],
      ['frozen-ppo', 'Picker, as first published'],
      ['rule', 'Planner-only pilot, as published'],
      ['rule-safe', 'Planner-only pilot, new braking'],
    ];
    const d = s.summary.default;
    return {
      source: ['results/picker/default-report/summary.json'],
      headline: `As part of the default quad pilot it covers ${d.coverage.toFixed(1)}% of report-only buildings with ${d.crashes} crash${d.crashes === 1 ? '' : 'es'} in ${n(d.n)} flights.`,
      lines: [
        `Report-only block ${s.block}.`,
        '',
        table(
          ['Pilot', 'Coverage', 'Day', 'Dark night', 'Crashes'],
          rows.map(([k, label]) => {
            const x = s.summary[k];
            return [label, `${x.coverage.toFixed(1)}%`, `${x.day.toFixed(1)}%`, `${x.night.toFixed(1)}%`, `${x.crashes} of ${n(x.n)}`];
          }),
        ),
      ],
    };
  },
  'learned-explorer': (root) => {
    const { json } = io(root);
    const j = json('docs/learned-explorer.json');
    const board = json('docs/scoreboard.json');
    const label = Object.fromEntries(board.tracks.map((t) => [t.id, t.label]));
    const hard = j.rows.find((r) => r.track === 'hard');
    return {
      source: ['docs/learned-explorer.json', 'docs/scoreboard.json'],
      headline: `On the hard report block it scores ${pct(hard.learned.score)} against ${pct(hard.viewFirst.score)} for the rule it replaces (${hard.learned.crashes} crashes in ${hard.flights} flights).`,
      lines: [
        'Report blocks flown once after the network was frozen; the same buildings for every pilot, differences paired by flight.',
        '',
        table(
          ['Track', 'Block', 'Learned explorer', 'View-first rule', 'Information gain', 'Learned − rule (95% CI)'],
          j.rows.map((r) => [
            label[r.track] ?? r.track,
            `${r.block}+`,
            `${pct(r.learned.score)}, ${r.learned.crashes} crashes`,
            `${pct(r.viewFirst.score)}, ${r.viewFirst.crashes}`,
            `${pct(r.infoGain.score)}, ${r.infoGain.crashes}`,
            `${(r.vsViewFirst.diff * 100).toFixed(1)} (${(r.vsViewFirst.ci[0] * 100).toFixed(1)} to ${(r.vsViewFirst.ci[1] * 100).toFixed(1)})`,
          ]),
        ),
      ],
    };
  },
  'integrity-monitor': (root) => {
    const j = io(root).json('docs/integrity-learned.json');
    const g = j.guarantee;
    return {
      source: ['docs/integrity-learned.json'],
      headline: `On ${j.flights} test flights its hazardous share is ${pct(g.hazard.mean, 2)} against a promised ${pct(g.alpha, 0)}.`,
      lines: [
        `Test seeds ${j.seeds}, ${j.flights} flights, scored once. Score: the integrity board's score (higher is better); hazard: share of a flight's steps where the true error was over the ${j.rules.alertLimit} m alert limit while the level said it was within.`,
        '',
        table(
          ['Monitor', 'Score', 'Availability', 'Hazard rate'],
          j.rows.map((r) => [r.label, pct(r.score), pct(r.availability), pct(r.hazardRate, 2)]),
        ),
        '',
        `Guarantee (conformal risk control, α = ${g.alpha}, ${j.model.calibration.flights} calibration flights ${j.model.calibration.seeds}): hazardous share on test ${pct(g.hazard.mean, 2)} (95% CI ${pct(g.hazard.ci[0], 2)} to ${pct(g.hazard.ci[1], 2)}).`,
      ],
    };
  },
  'vision-detector': (root) => {
    const j = io(root).json('docs/vision-detector.json');
    return {
      source: ['docs/vision-detector.json'],
      headline: `mAP@0.5 ${j.mAP50.toFixed(3)} on ${n(j.frames)} held-out rendered frames; calibrated confidence error ${j.eceCalibrated}.`,
      lines: [
        `Held-out rendered frames from worlds ${j.evalSeeds}: ${n(j.frames)} frames (${n(j.dayFrames)} day, ${n(j.nightFrames)} night). mAP@0.5 ${j.mAP50.toFixed(3)}; expected calibration error ${j.eceRaw} raw, ${j.eceCalibrated} after calibration.`,
        '',
        table(
          ['Class', 'AP@0.5', 'Labels'],
          Object.entries(j.perClass).map(([k, v]) => [k, v.ap.toFixed(3), n(v.labels)]),
        ),
      ],
    };
  },
  'map-predictor': (root) => {
    const { json } = io(root);
    const m = json('public/models/mappred.json').meta;
    const s = json('docs/study.json');
    const cell = (pilot) => s.cells.find((c) => c.condition === 'hard' && c.lighting === 'day' && c.pilot === pilot);
    const pred = cell('classicalPredict');
    const base = cell('classical');
    return {
      source: ['public/models/mappred.json (meta)', 'docs/study.json'],
      headline: `R² ${m.valR2.toFixed(2)} on held-out candidates against ${m.baselineR2.toFixed(2)} for counting unknown voxels; flown coverage ${pct(pred.coverage)} against ${pct(base.coverage)} without it.`,
      lines: [
        table(
          ['Held-out candidates', 'Mean abs. error (voxels)', 'Spearman', 'R²'],
          [
            [`Map predictor (${n(m.valSamples)} candidates, trained on ${n(m.trainSamples)})`, m.valMae.toFixed(1), m.valSpearman.toFixed(2), m.valR2.toFixed(2)],
            ['Least-squares fit of the unknown-voxel count', m.baselineMae.toFixed(1), m.baselineSpearman.toFixed(2), m.baselineR2.toFixed(2)],
          ],
        ),
        '',
        table(
          ['Hard buildings, day', 'Coverage', 'Crashes'],
          [
            ['Planner + map predictor', `${pct(pred.coverage)} (${ci(pred.coverageCi)}%)`, `${pred.crashes} of ${pred.episodes}`],
            ['Planner', `${pct(base.coverage)} (${ci(base.coverageCi)}%)`, `${base.crashes} of ${base.episodes}`],
          ],
        ),
      ],
    };
  },
};

const DATA = {
  'swiss-dwellings': (root, d) => {
    const { json } = io(root);
    const plans = json(d.plans);
    const b = json('docs/plans-bench.json');
    const cell = (cond, pilot) => b.cells.find((c) => c.condition === cond && c.lighting === 'day' && c.pilot === pilot);
    const label = { classical: 'Sensor-only planner', guarded: 'Policy under its guard', policy: 'Policy alone', teacher: 'Privileged teacher' };
    return {
      source: [d.plans, 'docs/plans-bench.json'],
      contents: `${plans.plans.length} apartments chosen by a fixed rule from ${n(plans.selection.counts.apartments)} in the release (${plans.selection.rule}). ${plans.dataset.changes}`,
      lines: [
        `The real-plan benchmark flies ${b.plans.length} of them, ${b.repeats} times each, and pairs every apartment with a generated building of the same size ("matched"). Day, coverage:`,
        '',
        table(
          ['Pilot', 'Real apartments', 'Matched generated', 'Flights'],
          ['classical', 'guarded', 'policy', 'teacher'].map((p) => [label[p], `${pct(cell('real', p).coverage)} (${ci(cell('real', p).coverageCi)}%)`, pct(cell('matched', p).coverage), n(cell('real', p).episodes)]),
        ),
      ],
    };
  },
  'swiss-homes': (root, d) => {
    const { json } = io(root);
    const homes = json(d.plans);
    const hold = json(d.holdout);
    const s = json('docs/storeys-study.json');
    const cell = (pilot, budget, set) => s.cells.find((c) => c.pilot === pilot && c.budget === budget && c.set === set);
    return {
      source: [d.plans, d.holdout, 'docs/storeys-study.json'],
      contents: `${homes.homes.length} study homes and ${hold.homes.length} held out, chosen by a fixed rule (${homes.selection.rule}). ${homes.dataset.changes}`,
      lines: [
        'Multi-floor study, view-first planner, share of the home seen by the camera (footprint) and flights that reached every floor:',
        '',
        table(
          ['Set', 'Budget', 'Footprint', 'All floors reached'],
          ['homes', 'holdout'].flatMap((set) =>
            ['bench', 'battery'].map((budget) => {
              const c = cell('planner-view', budget, set);
              const label = s.budgets.find((x) => x.id === budget).label;
              return [set === 'homes' ? 'Study homes' : 'Held-out homes', label, `${pct(c.footprint)} (${ci(c.footprintCi)}%)`, `${c.allFloorsReached} of ${c.flights}`];
            }),
          ),
        ),
      ],
    };
  },
  'intel-lab': (root) => {
    const j = io(root).json('docs/intel-lab.json');
    const arm = (id) => j.arms.find((a) => a.id === id);
    return {
      source: ['docs/intel-lab.json', 'data/intel-lab/README.md'],
      contents: `${n(j.dataset.sweeps)} laser sweeps of ${j.dataset.beams} beams over ${(j.dataset.durationSec / 60).toFixed(0)} minutes, with wheel odometry, and ${n(j.dataset.relations)} benchmark relations. The first ${n(j.dataset.devSweeps)} sweeps are the development split.`,
      lines: [
        `Relation-based translation error (Kümmerle et al. 2009), mean over all ${n(j.dataset.relations)} relations:`,
        '',
        table(
          ['Arm', 'Mean translation error (m)'],
          ['odom', 'fused', 'adapted', 'loop'].map((id) => [arm(id).label, arm(id).error.transAbs.mean.toFixed(3)]),
        ),
      ],
    };
  },
  'frontierbench-buildings': (root) => {
    const b = io(root).json('docs/scoreboard.json');
    return {
      source: ['docs/scoreboard.json'],
      contents: 'Buildings, faults, people and lighting generated from a stage and a seed by `src/world/` and the track definitions in `src/bench/`. Nothing is stored.',
      lines: [
        'The scoreboard\'s test splits. A track flies `count` seeds per task from `base`, each task offset by `perTaskOffset`; every seed range is in the seed ledger before it is flown.',
        '',
        table(
          ['Track', 'Tasks', 'Test seeds', 'Flights'],
          b.tracks.map((t) => [t.label, t.tasks.map((x) => `\`${x}\``).join(', '), `${t.seeds.base}-${t.seeds.last} (+${t.seeds.perTaskOffset} per task)`, n(t.seeds.count * t.tasks.length)]),
        ),
      ],
    };
  },
};

// ---------------------------------------------------------------------------------------------
// Card pages.

const GENERATED = '<!-- Generated by scripts/docs/cards.mjs from docs/cards/manifest.json and the results JSON named under "Source". Do not edit; run `npm run docs`. -->';
const USE = 'Research, teaching and benchmarking in simulation, for civilian and defensive search and rescue. Not a certified tool, and not for flying a real aircraft without independent validation; see [INTENDED_USE.md](../INTENDED_USE.md). Never for targeting, weapons or surveillance of people.';
const docLink = (p) => (p.startsWith('docs/') ? `[${p.slice(5)}](../${p.slice(5)})` : `[${p}](../../${p})`);

function modelCard(root, m) {
  const r = RESULTS[m.id](root);
  const params = paramCount(root, m);
  return [
    GENERATED,
    '',
    `# Model card: ${m.title}`,
    '',
    r.headline,
    '',
    '| | |',
    '| --- | --- |',
    `| Role | ${m.default} |`,
    `| Parameters | ${n(params)} |`,
    '| Licence | MIT, like the rest of the repository |',
    `| Intended use | ${USE} |`,
    `| More | ${m.docs.map(docLink).join(', ')} |`,
    '',
    '## What it is',
    '',
    m.what,
    '',
    '## Files',
    '',
    table(['File', 'Size', 'SHA-256 (first 16)'], fileRows(root, m.files)),
    '',
    '## Training',
    '',
    m.training,
    '',
    `**Data.** ${m.trainingData}`,
    '',
    '## Results',
    '',
    ...r.lines,
    '',
    `Source: ${r.source.map((s) => `\`${s}\``).join(', ')}.`,
    '',
    '## Limits',
    '',
    ...m.limits.map((l) => `- ${l}`),
    '- Simulation only. No frontier-fly model has flown a real aircraft.',
    '',
    '## Reproduce',
    '',
    ...m.reproduce.map((c) => (c.includes('`') ? `- ${c}` : `- \`${c}\``)),
    '',
  ].join('\n');
}

function dataCard(root, d) {
  const r = DATA[d.id](root, d);
  return [
    GENERATED,
    '',
    `# Data card: ${d.title}`,
    '',
    '| | |',
    '| --- | --- |',
    `| Licence | ${d.license} |`,
    ...(d.source ? [`| Source | ${d.source} |`] : []),
    ...(d.attribution ? [`| Attribution | ${d.attribution} |`] : []),
    ...(d.importer ? [`| Importer | [\`${d.importer}\`](../../${d.importer}) |`] : []),
    `| More | ${d.docs.map(docLink).join(', ')} |`,
    '',
    '## Contents',
    '',
    r.contents,
    ...(d.changes ? ['', `Changes from the source: ${d.changes}`] : []),
    '',
    table(['File', 'Size', 'SHA-256 (first 16)'], fileRows(root, d.files)),
    '',
    '## Use in this repository',
    '',
    d.use,
    '',
    ...r.lines,
    '',
    `Source: ${r.source.map((s) => `\`${s}\``).join(', ')}.`,
    '',
    '## Limits',
    '',
    ...d.limits.map((l) => `- ${l}`),
    '',
  ].join('\n');
}

function indexPage(root, manifest) {
  return [
    GENERATED,
    '',
    '# Model and data cards',
    '',
    'One card for every learned model and every dataset frontier-fly ships. Each card is generated from [manifest.json](manifest.json) (the words) and the same results JSON the rest of the docs use (the numbers), so CI fails when a model, a study or a dataset changes and its card does not. Third-party software is listed in [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md); assets in [CREDITS.md](../../CREDITS.md).',
    '',
    '## Models',
    '',
    table(
      ['Card', 'Files', 'In one line'],
      manifest.models.map((m) => [`[${m.title}](${m.id}.md)`, m.files.map((f) => `\`${f.split('/').pop()}\``).join(', '), RESULTS[m.id](root).headline]),
    ),
    '',
    '## Data',
    '',
    table(
      ['Card', 'Licence', 'Use'],
      manifest.data.map((d) => [`[${d.title}](${d.id}.md)`, d.license, d.use.split('. ')[0].replace(/\.$/, '') + '.']),
    ),
    '',
  ].join('\n');
}

/** Every card page, as { 'docs/cards/<id>.md': text }. */
export function cardOutputs(root = process.cwd()) {
  const manifest = io(root).json('docs/cards/manifest.json');
  const out = { 'docs/cards/README.md': indexPage(root, manifest) };
  for (const m of manifest.models) {
    if (!RESULTS[m.id]) throw new Error(`no results function for model card ${m.id}`);
    out[`docs/cards/${m.id}.md`] = modelCard(root, m);
  }
  for (const d of manifest.data) {
    if (!DATA[d.id]) throw new Error(`no results function for data card ${d.id}`);
    out[`docs/cards/${d.id}.md`] = dataCard(root, d);
  }
  return out;
}

/** The learned-model files a card must cover: checkpoints, browser models and the weights JSON the code imports. */
export function shippedModelFiles(root = process.cwd()) {
  const list = (dir, re) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((f) => re.test(f)).map((f) => `${dir}/${f}`) : []);
  return [
    ...list('public/checkpoints', /\.bin$/),
    ...list('public/models', /\.json$/),
    ...list('public/models/vision-detector', /\.(json|bin)$/),
    'src/bench/learnedExplorer.json',
    'src/bench/integrity-monitor.json',
    'src/sim/quadPickerDefault.json',
  ].sort();
}

// ---------------------------------------------------------------------------------------------
// The Hugging Face card for the indoor policy (scripts/hf/stage.ts): same tables, Hub front matter,
// links pinned to the staged commit.

export function hfPolicyCard(root, { repo, commit }) {
  const t = indoorPolicyTables(root);
  const { bytes } = io(root);
  const hdr = ffw1Header(bytes('public/checkpoints/policy.bin'));
  const params = hdr.weightShapes.reduce((a, b) => a + b, 0);
  const size = (statSync(join(root, 'public/checkpoints/policy.bin')).size / 1e6).toFixed(1);
  const { g, gn, p, h, bench } = t;
  return `---
license: mit
library_name: frontier-fly
pipeline_tag: reinforcement-learning
tags:
  - reinforcement-learning
  - imitation-learning
  - ppo
  - dagger
  - robotics
  - drone
  - autonomous-exploration
  - search-and-rescue
  - lidar
model-index:
  - name: frontier-fly-policy
    results:
      - task:
          type: reinforcement-learning
          name: Indoor exploration of an unseen building
        dataset:
          type: frontier-fly-hard-buildings
          name: frontier-fly coverage study, 30 fresh hard buildings
        metrics:
          - type: coverage
            name: Coverage under the lidar guard, day (%)
            value: ${(g.coverage * 100).toFixed(1)}
          - type: coverage
            name: Coverage under the lidar guard, lights off (%)
            value: ${(gn.coverage * 100).toFixed(1)}
          - type: coverage
            name: Coverage of the policy alone, day (%)
            value: ${(p.coverage * 100).toFixed(1)}
      - task:
          type: reinforcement-learning
          name: FrontierBench v${bench.guarded.bench}
        dataset:
          type: frontierbench
          name: FrontierBench v${bench.guarded.bench}, test split
        metrics:
          - type: coverage
            name: FrontierBench score, guarded (%)
            value: ${(bench.guarded.score * 100).toFixed(1)}
---

# frontier-fly policy

The indoor exploration policy of [frontier-fly](${GH}), a crash test for indoor drone
autopilots. It is part of the built-in search-and-rescue autopilot, which sweeps woods, finds a building, enters through an opening and searches it room by room. This small
network flies the indoor part on lidar alone: it was learned by imitation (DAgger) from a teacher that
sees the true floor plan, then fine-tuned with PPO on its own flights.

<p align="center"><img src="https://raw.githubusercontent.com/alexnieves-cs/frontier-fly/main/docs/media/fpv.gif" alt="The policy exploring a building, seen from the drone" width="560"></p>

It is a simulator result. It has not flown a real aircraft, and it is published for research and teaching,
civilian and defensive use only. The same card, kept in step with the repository, is
[docs/cards/indoor-policy.md](${GH}/blob/${commit}/docs/cards/indoor-policy.md).

## Results

Coverage of 30 held-out hard buildings (rooms, hallways and loops) that no model or setting was tuned on, with
95% bootstrap intervals. "Lights off" keeps the drone's flashlight on; the network flies on lidar, and darkness
only adds 5% lidar dropout in this simulator. A flight ends in a crash when it hits a surface faster than ${h.crashSpeed} m/s.
From [\`docs/headline.json\`](${GH}/blob/${h.commit}/docs/headline.json) at ${h.commit}.

${t.coverage}

Read the crash column. Alone, the network crashes on ${p.crashes} of ${p.episodes} hard flights and touches a wall in
${p.episodesWithCollision} of them (contacts slower than ${h.crashSpeed} m/s do not end a flight). Under a lidar guard that brakes
before contact it covers ${pct(g.coverage)} with ${g.crashes} crash${g.crashes === 1 ? '' : 'es'} in ${g.episodes} flights. Missions add the planner as a
fallback when the policy stalls; these coverage numbers do not.

**FrontierBench v${bench.guarded.bench}** (test split; [leaderboard](${GH}/blob/main/docs/LEADERBOARD.md)), mean coverage over
seven tasks under the same crash rule, the share of flights a crash ended, and the share that touched nothing. Scored at ${bench.guarded.commit}; the scorer
is deterministic, and CI re-scores every entry from its code.

${t.fb}

## Files

| File | What |
| --- | --- |
| \`policy.bin\` | The actor only (${size} MB): what the simulator, the CLI and the Python package fly |
| \`pretrained.bin\` | The full checkpoint with its value head and observation statistics, to fine-tune from |
| \`results/\` | The JSON the tables above are generated from |

Both are frontier-fly's packed checkpoint format \`FFW1\`: 4 magic bytes, a little-endian u32 header length, a
JSON header (\`obsDim\` ${hdr.obsDim}, \`actDim\` ${hdr.actDim}, \`hidden\` [${hdr.hidden.join(', ')}], array shapes), padding to 4 bytes,
then float32 arrays. [\`src/rl/checkpoint.ts\`](${GH}/blob/${commit}/src/rl/checkpoint.ts) reads and writes it, and
[\`src/sim/OBS_LAYOUT.md\`](${GH}/blob/${commit}/src/sim/OBS_LAYOUT.md) documents the ${hdr.obsDim} observation values
(lidar ring, local and coarse occupancy and frontier maps, velocity, heading and a waypoint to the nearest frontier). The actor is an MLP with ${hdr.hidden.join(' and ')}
hidden units and ${n(params)} parameters; it outputs ${hdr.actDim} actions (forward, lateral and vertical
velocity, and yaw rate) at 20 Hz.

## Use it

The weights need the simulator to mean anything. Three ways to fly them:

\`\`\`bash
# Browser: nothing to install
open https://alexnieves-cs.github.io/frontier-fly/

# Headless, in a container
docker run --rm ghcr.io/alexnieves-cs/frontier-fly mission --scenario cabin-day
docker run --rm ghcr.io/alexnieves-cs/frontier-fly bench --pilot guarded --split test

# Python (Gymnasium), from a checkout; see python/README.md
npm ci && npm run build:py && pip install ./python
\`\`\`

## Training

Imitation first: DAgger on a privileged teacher across a curriculum of generated buildings. Then 800 PPO updates from that checkpoint on cloud CPUs, with a small
behaviour-cloning term to keep it near the teacher. The whole pipeline is in the repository
(\`npm run train:dagger\`, \`npm run train:ppo\`), and the [tech report](${GH}/blob/main/docs/REPORT.md) has the
ablations, what failed, and the seed blocks used for tuning and for scoring.

## Limits

- Simulator only: generated and real (Swiss Dwellings, CC BY 4.0) floor plans, simulated lidar and physics.
- Alone, the network crashes on ${p.crashes} of ${p.episodes} hard buildings; it is meant to fly under the guard.
- On the quadrotor airframe the network loses to the planner: ${pct(h.quad.policy.coverage)} with ${h.quad.policy.crashes} of ${h.quad.policy.episodes} flights crashing, against ${pct(h.quad.planner.coverage)} and ${h.quad.planner.crashes} crashes for the planner ([quad policy study](${GH}/blob/main/docs/QUAD_STUDENT.md#before-the-student-a-negative-result)).
- The [project guide](${GH}/blob/main/docs/GUIDE.md#honest-limits) lists the rest.

## Citation

\`\`\`bibtex
@software{nieves_frontier_fly,
  author = {Nieves, Alex},
  title = {frontier-fly: a crash test for indoor drone autopilots, and the FrontierBench exploration benchmark},
  doi = {10.5281/zenodo.23717793},
  url = {${GH}},
  license = {MIT}
}
\`\`\`

Staged from ${GH}/tree/${commit} for \`${repo}\`.
`;
}
