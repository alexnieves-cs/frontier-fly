import { beforeAll, describe, expect, it } from 'vitest';
import { evalEpisodeSetup } from '../../src/eval/coverage';
import { initPhysics } from '../../src/sim/world';
import { TeamSim, runTeam, type TeamOptions } from '../../src/team/run';

beforeAll(async () => {
  await initPhysics();
});

const RELAY: TeamOptions = { drones: 2, roles: ['explore', 'relay'], relayMargin: 7 };

async function fly(opts: TeamOptions, maxSteps: number) {
  const { spec, envSeed, cfg } = evalEpisodeSetup(3, 9101, 'day');
  cfg.maxSteps = maxSteps;
  const sim = await TeamSim.create(spec, envSeed, cfg, opts, 1);
  const changes: { relay: string; step: number }[] = [];
  try {
    let v = sim.view();
    expect(v.pos.length).toBe(2);
    expect(v.role).toEqual(opts.roles);
    expect(v.relay).toEqual(['explore', 'explore']);
    while (sim.step()) {
      v = sim.view();
      expect(v.relay[0]).toBe('explore');
      if (changes[changes.length - 1]?.relay !== v.relay[1]) changes.push({ relay: v.relay[1]!, step: v.step });
    }
    expect(v.baseKnown).toBeLessThanOrEqual(v.coverage + 1e-9);
    return { changes, result: sim.result() };
  } finally {
    sim.dispose();
  }
}

describe('team relay', () => {
  it('explores until its link to the base gets weak, backs up along its track, then parks', async () => {
    const { changes, result } = await fly(RELAY, 1100);
    expect(changes.map((c) => c.relay)).toEqual(['explore', 'return', 'hold']);
    const [, back, hold] = changes;
    // It flew back for a while before it parked, and parked well before the budget ran out.
    expect(hold!.step - back!.step).toBeGreaterThan(20);
    expect(result.relayParkedAt[0]).toBeNull();
    expect(result.relayParkedAt[1]).toBe(hold!.step - 1);
    expect(result.steps).toBeGreaterThan(hold!.step);
    expect(result.collisions).toBe(0);
  });

  it('flies the same way every time', async () => {
    const { spec, envSeed, cfg } = evalEpisodeSetup(3, 9101, 'day');
    cfg.maxSteps = 1100;
    const a = await runTeam(spec, envSeed, cfg, RELAY, 1);
    const b = await runTeam(spec, envSeed, cfg, RELAY, 1);
    expect(b.relayParkedAt).toEqual(a.relayParkedAt);
    expect(b.coverage).toBe(a.coverage);
  });

  it('never turns back while its link stays above the margin', async () => {
    const { changes, result } = await fly({ ...RELAY, relayMargin: -1000 }, 600);
    expect(changes.map((c) => c.relay)).toEqual(['explore']);
    expect(result.relayParkedAt).toEqual([null, null]);
  });
});
