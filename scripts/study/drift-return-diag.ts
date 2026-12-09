// Dev diagnostic for the own-pose return (bench/homeReturn.ts): per flight, home or not, crash and the
// supervisor's mode at the crash, on hard drift dev seeds only.
//   vite-node scripts/study/drift-return-diag.ts -- --tasks tof-long-quad --base 110001 --count 20
import { trackRuns, trackTasks } from '../../src/bench/hard';
import { BenchEpisodeRecorder } from '../../src/bench/run';
import { DriftFrames } from '../../src/bench/drift';
import { createEnv } from '../../src/sim/env';
import { loadPilot } from '../bench/lib';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const only = arg('tasks', 'tof-long-quad').split(',');
const base = Number(arg('base', '110001'));
const count = Number(arg('count', '20'));
if (base < 110001 || base + count > 110100) throw new Error('dev seeds only: 110001-110099 per task');
const env = await createEnv();
const pilot = (await (await loadPilot('planner-view')).make()) as Awaited<ReturnType<Awaited<ReturnType<typeof loadPilot>>['make']>> & { homeMode?: () => string | null };
trackTasks('drift-hard').forEach((t, ti) => {
  if (!only.includes(t.id)) return;
  for (const run of trackRuns('drift-hard', { base, count }, ti)) {
    const rec = new BenchEpisodeRecorder(env, t, run);
    pilot.reset(rec.ctx);
    const drift = new DriftFrames(env, run.seed, t.lighting !== 'day', t.faults ?? null, t.driftProfile);
    let obs = rec.obs;
    let first = true;
    let steps = 0;
    let crashMode = '';
    for (;;) {
      const a = pilot.act(obs, rec.decorate(drift.frame(obs, first)));
      const s = env.step(a);
      first = false;
      obs = s.obs;
      steps += 1;
      if (s.info.crashed && !crashMode) crashMode = `${pilot.homeMode?.()} at ${(steps / 20).toFixed(0)} s, speed ${Math.hypot(env.snapshot().vel[0], env.snapshot().vel[1]).toFixed(2)}`;
      if (rec.record(s)) break;
    }
    const ep = rec.finish();
    console.log(`${t.id} ${run.seed} ${ep.returned ? 'home' : 'miss'} seen ${((ep.camera!.seen ?? 0) * 100).toFixed(0)}%${crashMode ? ` CRASH (${crashMode})` : ''}`);
  }
});
env.dispose();
