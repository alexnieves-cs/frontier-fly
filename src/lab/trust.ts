/**
 * How far a report's results go: what the comparison with real flights (docs/FIDELITY.md) says about the
 * simulator, and which kindnesses of it this drone file has not switched off.
 */
import { DEFAULT_DRONE, type DroneConfig } from '../drone';
import { FIDELITY } from '../fidelity';

/** What every report says about its own rates. */
export const RATES_NOTE = 'Use these crash rates to compare pilots, drones and conditions. They do not predict how often a real drone would crash: no public data says that.';

export function fidelityLine(): string {
  const s = FIDELITY.summary;
  return `Checked against public logs of real flights, the simulator agreed in ${s.matched} comparisons and differed in ${s.off}. In ${s.simKinder} of those ${s.off} it is easier to fly than reality, and ${s.noData} things could not be checked.`;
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
