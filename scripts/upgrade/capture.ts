// Writes the library-level golden files of a release: mission files and share links, flight-plan exports,
// checkpoints and a swarm replay, each with what that release read back from it. Run it from a checkout of
// the release being captured (it imports that release's code), into tests/fixtures/<version>/:
//
//   git worktree add /tmp/old v1.4.0 && cp scripts/upgrade/capture.ts /tmp/old/scripts/upgrade/
//   (cd /tmp/old && npm ci --ignore-scripts && npx vite-node scripts/upgrade/capture.ts -- "$PWD/tests/fixtures/v1.4.0")
//
// The command-line outputs (results, reports, plans) come from that release's CLI, by the commands that
// tests/fixtures/<version>/manifest.json lists; `npm run upgrade:check` re-runs them on today's code.
// Only names that exist in every release since 1.4.0 are imported, so this file also type-checks today.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFlightPlan, type ExportOptions } from '../../src/mission/export/flightPlan';
import { mavlinkJson, qgcPlanJson, toWpl } from '../../src/mission/export/formats';
import { GEO_ORIGINS } from '../../src/mission/export/geo';
import { importQgcPlan } from '../../src/mission/export/importPlan';
import { routeFromPreview } from '../../src/mission/export/route';
import { woodsSampleMission } from '../../src/mission/outdoorWorld';
import { blankMission, sampleMission, suggestedTargets } from '../../src/mission/sample';
import { canonicalMission, decodeMissionHash, missionToHash } from '../../src/mission/serialize';
import type { Mission } from '../../src/mission/types';
import { validateMission } from '../../src/mission/validate';
import { type Checkpoint, parseCheckpoint, serializeCheckpoint, serializeCheckpointBinary } from '../../src/rl/checkpoint';
import { memWeightShapes } from '../../src/rl/memPolicy';

const out = process.argv[process.argv.length - 1]!;
if (!out || out.endsWith('.ts')) throw new Error('usage: capture.ts -- <fixture folder>');
const write = (rel: string, data: string | Uint8Array) => {
  mkdirSync(join(out, rel, '..'), { recursive: true });
  writeFileSync(join(out, rel), data);
};
const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

// Mission files: what the planner page saves (canonical JSON) for every mission type, an edited one, the
// woods mission the CLI flies, and an unfinished draft (saved, but not valid yet).
const missions: Record<string, Mission> = {};
for (const type of ['find_objects', 'find_person', 'safety_sweep', 'building_inspection', 'composite'] as const) {
  const m = sampleMission(11);
  missions[`sample-${type}`] = { ...m, id: `msn-${type}`, missionType: type, targets: suggestedTargets(type) };
}
const edited = sampleMission(4242);
missions['edited'] = {
  ...edited,
  name: 'Ridge trail, north slope',
  notes: 'Two hikers overdue since 18:00. Simulated.',
  altitude: { minM: 4.5, maxM: 32 },
  requiredConfidence: 0.92,
  entryPolicy: 'auto',
  budgets: { batteryPct: 55.5, timeSec: 1500 },
  targets: [
    { id: 'hiker-a', kind: 'person', label: 'Hiker in a red jacket', minCount: 1, minConfidence: 0.85 },
    { id: 'packs', kind: 'object', label: 'Backpacks', minCount: 2, minConfidence: null },
  ],
};
missions['woods-4242'] = woodsSampleMission(4242);
missions['draft-7'] = blankMission(7);

const missionReads: Record<string, unknown> = {};
const links: { name: string; hash: string; read: unknown }[] = [];
for (const [name, m] of Object.entries(missions)) {
  const text = `${JSON.stringify(m, null, 2)}\n`;
  write(`missions/${name}.json`, text);
  const v = validateMission(JSON.parse(text));
  missionReads[name] = { ok: v.ok, issues: v.issues, canonical: v.ok && v.mission ? canonicalMission(v.mission) : null };
  if (v.ok) {
    const hash = missionToHash(m);
    links.push({ name, hash, read: decodeMissionHash(hash) });
  }
}
write('expected/missions.json', json(missionReads));
write('missions/links.json', json(links.map(({ name, hash }) => ({ name, hash }))));
write('expected/links.json', json(Object.fromEntries(links.map(({ name, read }) => [name, read]))));

// What the planner page's export panel writes, for both autopilots, and what the page's import reads back.
const exportsRead: Record<string, unknown> = {};
const exportCases: { name: string; mission: Mission; options: ExportOptions }[] = [
  { name: 'sample-px4', mission: missions['sample-find_person']!, options: { home: GEO_ORIGINS['px4-sitl'], firmware: 'px4', altitudeRef: 'relative', finish: 'rtl', video: false } },
  { name: 'edited-ardupilot', mission: missions['edited']!, options: { home: GEO_ORIGINS['ardupilot-sitl'], firmware: 'ardupilot', altitudeRef: 'terrain', finish: 'land', video: true, acceptanceRadiusM: 3 } },
];
for (const c of exportCases) {
  const plan = buildFlightPlan(c.mission, routeFromPreview(c.mission), c.options);
  const qgc = qgcPlanJson(plan);
  write(`exports/${c.name}.plan`, qgc);
  write(`exports/${c.name}.waypoints`, toWpl(plan));
  write(`exports/${c.name}.mavlink.json`, mavlinkJson(plan));
  exportsRead[`${c.name}.plan`] = importQgcPlan(qgc, c.mission);
}
for (const f of ['woods-px4', 'woods-ardupilot']) {
  exportsRead[`${f}.plan`] = importQgcPlan(readFileSync(join(out, 'results', `${f}.plan`), 'utf8'), woodsSampleMission(4242));
}
write('expected/imports.json', json(exportsRead));

// Checkpoints: small networks saved in every form the trainer writes (JSON, packed binary, actor only, with a
// GRU memory, and an old file without obsVersion), so the test can hold their exact numbers.
let s = 7;
const rand = () => {
  s = (Math.imul(s, 1103515245) + 12345) >>> 0;
  return Math.fround((s / 2 ** 32 - 0.5) * 0.8);
};
function tiny(memDim: number): Checkpoint {
  const obsDim = 6;
  const actDim = 4;
  const hidden = [5, 3];
  const shapes = memWeightShapes(actDim, obsDim, hidden, memDim);
  return {
    version: 1,
    obsVersion: 2,
    obsDim,
    actDim,
    hidden,
    weights: shapes.map((shape) => Array.from({ length: shape.reduce((a, b) => a * b, 1) }, rand)),
    obsMean: Array.from({ length: obsDim }, rand),
    obsVar: Array.from({ length: obsDim }, () => Math.abs(rand()) + 0.5),
    obsCount: 12345,
    rewVar: 0.75,
    stage: 3,
    ...(memDim ? { memDim } : {}),
  };
}
const ff = tiny(0);
const mem = tiny(3);
const actor = { ...ff, weights: ff.weights.slice(0, 7), actorOnly: true };
const legacy: Partial<Checkpoint> = { ...ff };
delete legacy.obsVersion;
const checkpoints: Record<string, string | Uint8Array> = {
  'tiny.json': serializeCheckpoint(ff),
  'tiny.bin': serializeCheckpointBinary(ff),
  'tiny-actor.bin': serializeCheckpointBinary(actor),
  'tiny-gru.bin': serializeCheckpointBinary(mem),
  'tiny-gru.json': serializeCheckpoint(mem),
  'tiny-obs-v1.json': JSON.stringify(legacy),
};
const checkpointReads: Record<string, unknown> = {};
for (const [name, data] of Object.entries(checkpoints)) {
  write(`checkpoints/${name}`, data);
  checkpointReads[name] = parseCheckpoint(data);
}
write('expected/checkpoints.json', json(checkpointReads));

// A swarm replay as the release wrote it (schema 1), cut to its first 120 frames to stay small.
const FRAMES = 120;
const film = JSON.parse(readFileSync('public/swarm/hard-83101-4.json', 'utf8')) as { schema: number; frames: number[][]; flown: number[] };
const flown: number[] = [];
for (let i = 0; i + 2 < film.flown.length; i += 3) if (film.flown[i]! < FRAMES) flown.push(...film.flown.slice(i, i + 3));
write('replays/swarm-hard-83101-4.json', `${JSON.stringify({ ...film, frames: film.frames.slice(0, FRAMES), flown })}\n`);
console.error(`wrote the golden files under ${out}`);
