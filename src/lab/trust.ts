/**
 * How far a report's results go: what the comparison with real flights (docs/FIDELITY.md) says about the
 * simulator, and which kindnesses of it this drone file has not switched off.
 */
import { DEFAULT_DRONE, type DroneConfig } from '../drone';
import { FIDELITY } from '../fidelity';
import type { PlanRecord } from '../plans/types';

/** What every report says about its own rates. */
export const RATES_NOTE = 'Use these crash rates to compare pilots, drones and conditions. They do not predict how often a real drone would crash: no public data says that.';

export function fidelityLine(): string {
  const s = FIDELITY.summary;
  return `Checked against public logs of real flights, the simulator agreed in ${s.matched} comparisons and differed in ${s.off}. In ${s.simKinder} of those ${s.off} it is easier to fly than reality, and ${s.noData} things could not be checked.`;
}

/** How a brought floor plan differs from the building that was flown. */
export function planLine(plan: Pick<PlanRecord, 'fit'>): string {
  return `The floor plan was flown on a 1 m grid with walls 1 m thick, so the simulated building is larger outside than the real one. ${plan.fit === 'widths' ? 'Corridors and rooms keep their clear width to the nearest metre, or come out wider where another wall crosses their line: a 1.4 m corridor is flown 1 m wide and a 1.6 m one 2 m wide.' : 'Corridors and rooms may be up to a metre narrower or wider than the real ones.'} Every doorway is 1 m wide, and the furniture is the simulator's own.`;
}

/** Ways the simulator is easier on this drone than reality would be, that its drone file could switch on. */
export function kindnesses(d: DroneConfig): string[] {
  const out: string[] = [];
  if (!d.battery.thrustLossAtEmpty) out.push('Its thrust never falls as the battery runs down. A real drone\'s does, so a good result with a weak motor is flattering. Set battery.thrustLossAtEmpty to include it.');
  if (!d.sensors.noise?.lidarLagTicks) out.push('Its range readings arrive with no delay. Small real sensors were about 85 ms late, which is 9 cm at 1 m/s. Set sensors.noise.lidarLagTicks to include it.');
  const mass = d.airframe.massKg / DEFAULT_DRONE.airframe.massKg;
  if (!d.airframe.tunedController && (mass < 0.5 || mass > 2)) out.push(`It weighs ${(d.airframe.massKg * 1000).toFixed(0)} g and flies with a controller tuned for ${(DEFAULT_DRONE.airframe.massKg * 1000).toFixed(0)} g. Set airframe.tunedController for one tuned to it.`);
  return out;
}
