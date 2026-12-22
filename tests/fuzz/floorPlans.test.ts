// Floor plans: plan and home records with a field broken, dropped or blown up. Each set is refused with a
// reason or every plan in it converts to a building (or to null, "does not convert"), quickly.
import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parsePlanSet, PLAN_SET_PATH, planToBuilding, type PlanRecord } from '../../src/plans';
import { HOME_SET_PATH, homeToBuilding, parseHomeSet } from '../../src/plans/homes';
import type { HomeRecord } from '../../src/plans/types';
import { budget, mutatedJson } from './budget';

const planSet = JSON.parse(readFileSync(PLAN_SET_PATH, 'utf8')) as { dataset: unknown; plans: PlanRecord[] };
const homeSet = JSON.parse(readFileSync(HOME_SET_PATH, 'utf8')) as { dataset: unknown; homes: HomeRecord[] };
// A few small records keep each case fast; the mutations reach every field of them.
const plans = [...planSet.plans].sort((a, b) => a.walls.length - b.walls.length).slice(0, 3);
const homes = [...homeSet.homes].sort((a, b) => a.storeys.length - b.storeys.length).slice(0, 2);

function expectBuilding(conv: ReturnType<typeof planToBuilding>): void {
  if (conv === null) return;
  const [w, h] = conv.gridSize;
  expect(Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w * h <= 1_000_000).toBe(true);
  expect(conv.spec.floors.length).toBeGreaterThan(0);
}

/** Refused with an Error, or converts. Never a TypeError from deep inside the converter. */
function attempt(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).toMatch(/^not a (valid )?(plan|home) set/);
  }
}

describe('floor-plan files', () => {
  it('every shipped plan and home passes the checks', () => {
    expect(parsePlanSet(planSet).plans).toHaveLength(planSet.plans.length);
    expect(parseHomeSet(homeSet).homes).toHaveLength(homeSet.homes.length);
  });

  it('a broken plan record is refused or converts', () => {
    fc.assert(
      fc.property(fc.oneof(...plans.map((p) => mutatedJson(p))), (plan) => {
        attempt(() => {
          const set = parsePlanSet({ dataset: planSet.dataset, plans: [plan] });
          expectBuilding(planToBuilding(set.plans[0]!, { furniture: false }));
        });
      }),
      budget(0.5),
    );
  });

  it('a broken home record is refused or converts', () => {
    fc.assert(
      fc.property(fc.oneof(...homes.map((h) => mutatedJson(h))), (home) => {
        attempt(() => {
          const set = parseHomeSet({ dataset: homeSet.dataset, homes: [home] });
          expectBuilding(homeToBuilding(set.homes[0]!, { furniture: false }));
        });
      }),
      budget(0.25),
    );
  });

  it('arbitrary JSON is refused as a set', () => {
    fc.assert(
      fc.property(fc.jsonValue({ maxDepth: 4 }), (v) => {
        attempt(() => parsePlanSet(v));
        attempt(() => parseHomeSet(v));
      }),
      budget(),
    );
  });
});
