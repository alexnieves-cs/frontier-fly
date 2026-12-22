/**
 * What the gaps in docs/FIDELITY.md do to a crash test: the same drone, pilot, buildings and seeds, flown with
 * the settings the simulator ships and with the ones measured from real flights.
 *
 *   npx vite-node scripts/fidelity/study.ts -- --seed 291101 --flights 30 [--condition calm] [--json]
 */
import { BASELINES } from '../../src/bench/baselines';
import { DRONES, type DroneConfig } from '../../src/drone';
import { CONDITIONS, flyLabFlight } from '../../src/lab';
import { createEnv } from '../../src/sim/env';

const args = process.argv.slice(2);
const opt = (k: string): string | undefined => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : undefined);
const seed = Number(opt('seed') ?? 291101);
const n = Number(opt('flights') ?? 30);
const pilot = opt('pilot') ?? 'planner-view';

/** The example micro quad, and the same one with everything the real 41 g quad showed that its file leaves out. */
const whoop = DRONES['micro-whoop']!;
const base: DroneConfig = { ...whoop, airframe: { ...whoop.airframe, tunedController: true } };
const real = DRONES['crazyflie-21']!;
const range: DroneConfig['sensors'] = { ...base.sensors, noise: { ...base.sensors.noise, lidarFalloff: real.sensors.noise!.lidarFalloff!, lidarLagTicks: real.sensors.noise!.lidarLagTicks! } };
const power: Partial<DroneConfig> = { airframe: { ...base.airframe, motorTauS: real.airframe.motorTauS }, battery: { ...base.battery, thrustLossAtEmpty: real.battery.thrustLossAtEmpty! } };
const arms: Record<string, DroneConfig> = {
  shipped: base,
  range: { ...base, sensors: range },
  power: { ...base, ...power },
  measured: { ...base, ...power, sensors: range },
  crazyflie: real,
};

const env = await createEnv();
for (const c of CONDITIONS.filter((x) => (opt('condition') ?? 'calm').split(',').includes(x.id))) {
  for (const [arm, drone] of Object.entries(arms)) {
    const f = Array.from({ length: n }, (_, j) => flyLabFlight(env, c, seed + j, BASELINES[pilot]!(), { drone, seconds: 120 }).flight);
    const mean = (g: (x: (typeof f)[number]) => number): number => f.reduce((a, x) => a + g(x), 0) / n;
    console.log(JSON.stringify({ condition: c.id, arm, flights: n, crashed: f.filter((x) => x.crashed).length, touched: f.filter((x) => x.touched).length, returned: f.filter((x) => x.returned).length, seen: Math.round(1000 * mean((x) => x.seen)) / 1000, crashedSeeds: f.filter((x) => x.crashed).map((x) => x.seed) }));
  }
}
