// Why atlas flights end the way they do: flies plain draws from the atlas's declared mix and tags each
// flight that did not end as expected with the first reason the mission log gives for stopping.
//   vite-node scripts/study/atlas-causes.ts -- --base 268001 --from 0 --to 200 --out causes.jsonl [--mode policyQuad]
//     [--failsafe '{"windLimitMps":4}'] [--min-wind 3] (fly only cases with at least this mean wind)
import { readFileSync, writeFileSync } from 'node:fs';
import { caseSetup, nominalProposal, sampleCase } from '../../src/eval/atlas/space';
import { buildMissionWorld, missionForWorld } from '../../src/mission/autonomy/world';
import { createPerceptionSource } from '../../src/mission/autonomy/perception';
import { runMission } from '../../src/mission/autonomy/runner';
import { policyFromFile } from '../../src/mission/autonomy/policy';
import { SHIPPED_CHECKPOINT_PATH } from '../../src/rl/checkpoint';
import { missionModeOptions, type MissionMode } from '../../src/eval/missions';

const arg = (n: string, f: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1]! : f;
};
const base = Number(arg('base', '268001'));
const from = Number(arg('from', '0'));
const to = Number(arg('to', '50'));
const out = arg('out', 'causes.jsonl');
const mode = arg('mode', 'policyQuad') as MissionMode;
const failsafe = JSON.parse(arg('failsafe', '{}')) as Record<string, number>;
const minWind = Number(arg('min-wind', '-1'));
const shipped = policyFromFile(readFileSync(SHIPPED_CHECKPOINT_PATH));
const lines: string[] = [];
for (let i = from; i < to; i++) {
  const c = sampleCase(nominalProposal(), base, i);
  const setup = caseSetup(c);
  if (setup.decoded.wind.meanMps < minWind) continue;
  const world = buildMissionWorld(setup.world);
  const mission = missionForWorld(world, setup.mission);
  const src = createPerceptionSource(world, {});
  const run = await runMission(mission, world, src, {
    dt: 0.05,
    operator: () => 'approve',
    ...missionModeOptions(mode, shipped),
    ...(setup.faults.length ? { faults: { plan: setup.faults, seed: world.seed } } : {}),
    failsafe,
  });
  const d = setup.decoded;
  const expected = run.outcome === (d.mission === 'sweep-empty' ? 'clear' : 'found') && run.landedHome;
  const home = run.log.find((l) => /^Returning home/.test(l.message))?.message ?? null;
  const stop = run.log.find((l) => /limit|Safety:|abort|Aborting|Landing now|time budget|Time limit/i.test(l.message))?.message ?? null;
  lines.push(
    JSON.stringify({
      i,
      seed: base + i,
      mission: d.mission,
      buildings: d.buildings,
      fault: d.fault,
      wind: Math.round(d.wind.meanMps * 10) / 10,
      outcome: run.outcome,
      expected,
      landedHome: run.landedHome,
      t: Math.round(run.tSec),
      collisions: run.collisions.length,
      crashed: run.outcome === 'crashed',
      home,
      stop,
      tail: run.log.slice(-4).map((l) => `${Math.round(l.tSec)} ${l.message}`),
    }),
  );
  writeFileSync(out, lines.join('\n') + '\n');
}
