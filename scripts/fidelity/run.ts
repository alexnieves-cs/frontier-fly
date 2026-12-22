/**
 * How closely the simulator matches real flight logs (docs/FIDELITY.md).
 *
 *   npm run fidelity:fetch -- --data ../flight-logs     # about 1 GB of public logs, pinned
 *   npm run fidelity -- --data ../flight-logs           # writes docs/fidelity.json and the page's tables
 *   npm run fidelity -- --data ../flight-logs --side fit --dry   # the fitting side alone
 *
 * Values are fitted on the FIT flights only and every row is scored on the JUDGE flights only.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { cutDiameters, hoverOf, parseUsdLog, type HoverSample } from '../../src/fidelity/cfusdlog';
import { driftFlight, parseOnboard, parseTof, parseVicon, tofSamples, type DriftFlight, type PoseTrack, type TofFrame, type TofSample } from '../../src/fidelity/ethTof';
import { CRAZYFLIE, dragSums, motorLag, parseNanoBench, plantParams, rollout, sampleNoise, thrustGain, trackSetpoints, voltageExponent, type FlightLog, type PlantFit } from '../../src/fidelity/nanobench';
import { bootstrap, mean, median, quantile, robustStd, slopeThroughZero } from '../../src/fidelity/stats';
import { checkFidelity, FIDELITY_SCHEMA_VERSION, summarize, type FidelityRow, type FidelityTable } from '../../src/fidelity/table';
import { MEASURED_TOF_FLOW } from '../../src/loc/measured';
import { replay } from '../../src/loc/replay';
import { locNoise, type Caster, type LocNoise } from '../../src/loc/sensors';
import { FAULT_SCENARIOS } from '../../src/mission/autonomy/faultScenarios';
import { RNG } from '../../src/shared/rng';
import { DRONES } from '../../src/drone';
import { defaultDynParams } from '../../src/sim/dynamics/dr';
import { QuadrotorDynamics } from '../../src/sim/dynamics/quad';
import { makeDroneState } from '../../src/sim/drone';
import { fillPage } from './page';
import { SOURCES } from './sources';

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const DATA = opt('data');
if (!DATA || !existsSync(DATA)) {
  console.error('fidelity: give the folder of flight logs with --data (npm run fidelity:fetch makes it)');
  process.exit(2);
}
const SIDE = opt('side') ?? 'judge';
const DRY = args.includes('--dry');
/** Simulator seeds claimed for this comparison: 290001+ while fitting, 291001+ when scoring. */
const SEED0 = SIDE === 'fit' ? 290001 : 291001;
const uniform = ((r) => () => r.next())(new RNG(SEED0, 'fidelity-bootstrap'));
const round = (v: number, d = 3): number => Number(v.toFixed(d));

// ---- NanoBench: flight dynamics, control, battery ------------------------------------------------------------
const NB = join(DATA, 'nanobench', 'datasets', 'dataset');
const NB_FIT = /^(A1b|B2_|B6_|B12_|C4_)/;
const nb = readdirSync(NB).filter((f) => f.endsWith('.csv')).sort().map((f) => parseNanoBench(f, readFileSync(join(NB, f), 'utf8')));
const nbFit = nb.filter((l) => NB_FIT.test(l.name));
const nbJudge = SIDE === 'fit' ? nbFit : nb.filter((l) => !NB_FIT.test(l.name));

/** thrustGain of plantParams from g per Σ(u V)²: rotor speed is 1100 at full command on 4.2 V. */
const GAIN = (4 * 700 * 700) / (1100 / 4.2) ** 2;
const gainsFit = nbFit.map((l) => thrustGain(l)).filter((g) => g !== null);
const dragOf = (logs: readonly FlightLog[]): number => {
  const d = logs.map(dragSums);
  return (-d.reduce((a, x) => a + x.va, 0) / d.reduce((a, x) => a + x.vv, 0)) * CRAZYFLIE.massKg;
};
const TAUS = [0.005, 0.01, 0.015, 0.02, 0.025, 0.03, 0.035, 0.04, 0.045, 0.05, 0.055, 0.06, 0.065, 0.07, 0.08, 0.09, 0.1, 0.12];
const fitted = {
  thrustGain: mean(gainsFit.map((g) => g.perPwmVolt)) * GAIN,
  thrustGainNoVoltage: (mean(gainsFit.map((g) => g.perPwm)) * GAIN) / 3.7 ** 2,
  motorTauS: median(nbFit.map((l) => motorLag([l], TAUS)).filter(Number.isFinite)),
  dragNPerMps: dragOf(nbFit),
};
const measuredPlant: PlantFit = { thrustGain: fitted.thrustGain, motorTauS: fitted.motorTauS, drag: fitted.dragNPerMps, voltage: true };
const shippedPlant: PlantFit = { thrustGain: fitted.thrustGainNoVoltage, motorTauS: defaultDynParams().motorTau, drag: 0.02, voltage: false };

const H = 0.5;
const roll = (logs: readonly FlightLog[], fit: PlantFit) =>
  logs.map((l) => {
    const out = [];
    for (let i = 30; i < l.n - 60; i += 60) {
      const e = rollout(l, i, H, fit, true);
      // Only half-seconds in which the real drone changed its sideways velocity say anything.
      if (e && e.sideNaive > 0.1) out.push(e);
    }
    return out;
  }).filter((r) => r.length > 0);
const rMeasured = roll(nbJudge, measuredPlant);
const rShipped = roll(nbJudge, shippedPlant);
const flatMedian = <T,>(rows: readonly T[][], f: (r: T) => number): number => median(rows.flat().map(f));
/** Share of the sideways velocity change over half a second that the model predicts. */
const explained = (rows: ReturnType<typeof roll>): number => 1 - flatMedian(rows, (e) => e.side) / flatMedian(rows, (e) => e.sideNaive);

const volts = voltageExponent(nbJudge);
const voltsCi = bootstrap(volts.perFlight, (u) => u.reduce((a, f) => a + f.xy, 0) / u.reduce((a, f) => a + f.xx, 0), uniform);
const dragJudge = dragOf(nbJudge);
const dragCi = bootstrap(nbJudge.map(dragSums).filter((d) => d.n > 0), (u) => (-u.reduce((a, x) => a + x.va, 0) / u.reduce((a, x) => a + x.vv, 0)) * CRAZYFLIE.massKg, uniform);
const lagEach = nbJudge.map((l) => motorLag([l], TAUS)).filter(Number.isFinite);
const lagJudge = median(lagEach);
const gainsJudge = nbJudge.map((l) => thrustGain(l)).filter((g) => g !== null);
const gainError = median(gainsJudge.map((g) => Math.abs((g.perPwmVolt * GAIN) / fitted.thrustGain - 1)));
const track = nbJudge.map((l) => trackSetpoints(l, measuredPlant)).filter((t) => t !== null);
const usable = nbJudge.reduce((a, l) => a + l.ok.reduce((x, y) => x + y, 0), 0);
const accelNoise = median(nbJudge.flatMap((l) => ['x', 'y', 'z'].map((k) => sampleNoise(l, `imu_acc_${k}`) * 9.81)).filter(Number.isFinite));
const gyroNoise = median(nbJudge.flatMap((l) => ['x', 'y', 'z'].map((k) => sampleNoise(l, `imu_gyro_${k}`))).filter(Number.isFinite));

// ---- ETH: range sensor and position drift --------------------------------------------------------------------
const ETH = join(DATA, 'eth-tof', 'Flight DataSet');
interface EthFlight { key: string; vicon: Record<string, PoseTrack>; tof: TofFrame[]; drift: DriftFlight | null }
const eth: EthFlight[] = [];
for (const group of readdirSync(ETH).sort()) {
  if (!['Approach', 'Rotate', 'Object'].includes(group)) continue;
  for (const f of readdirSync(join(ETH, group)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))) {
    if ((Number(f.slice(1)) % 2 === 0) !== (SIDE === 'fit') && SIDE === 'fit') continue;
    const dir = join(ETH, group, f);
    const read = (n: string): string | null => (existsSync(join(dir, n)) ? readFileSync(join(dir, n), 'utf8') : null);
    const [v, t, p, a] = [read('state_Vicon.csv'), read('state_ToF.csv'), read('state_Crazyflie_group00.csv'), read('state_Crazyflie_group01.csv')];
    if (!v) continue;
    const vicon = parseVicon(v);
    if (!vicon.Drone) continue;
    eth.push({ key: `${group}/${f}`, vicon, tof: t ? parseTof(t) : [], drift: p && a ? driftFlight(`${group}/${f}`, vicon.Drone, parseOnboard(p, a)) : null });
  }
}
const isEven = (e: EthFlight): boolean => Number(e.key.match(/\d+$/)![0]) % 2 === 0;
const ethFit = eth.filter(isEven);
const ethJudge = SIDE === 'fit' ? ethFit : eth.filter((e) => !isEven(e));
/** Flights towards the tracked panel. */
const samplesOf = (set: readonly EthFlight[], lag: number): TofSample[][] =>
  set.filter((e) => e.vicon.Surface && !e.key.startsWith('Object')).map((e) => tofSamples(e.vicon.Drone!, e.vicon.Surface!, e.tof, lag)).filter((s) => s.length > 0);
const near = (s: TofSample): boolean => s.valid >= 0.5 && s.range > 0.3 && s.range < 2.4;
/** Error that follows speed is delay: the lag that leaves the least spread. */
const tofLag = (set: readonly EthFlight[]): number => {
  let best = 0;
  let least = Infinity;
  for (let k = 0; k <= 30; k++) {
    const lag = k * 0.005;
    const e = samplesOf(set, lag).flat().filter(near).map((s) => s.measured - s.range);
    const r = robustStd(e);
    if (r < least) {
      least = r;
      best = lag;
    }
  }
  return best;
};
const lagFit = tofLag(ethFit);
/** Range loss: valid = 1 - perM (range - fromM), least squares over single frames. */
const lossFit = ((s: TofSample[]) => {
  let best = { fromM: 2, perM: 0, sse: Infinity };
  for (let from = 1; from <= 3.5; from += 0.1) {
    for (let per = 0; per <= 1.5; per += 0.05) {
      const sse = s.reduce((a, x) => a + (x.valid - Math.max(0, 1 - per * Math.max(0, x.range - from))) ** 2, 0);
      if (sse < best.sse) best = { fromM: round(from, 1), perM: round(per, 2), sse };
    }
  }
  return best;
})(samplesOf(ethFit, lagFit).flat().filter((s) => s.range > 0.8));
const tof = samplesOf(ethJudge, lagFit);
const tofFar = (lo: number, hi: number) => {
  const flights = tof.map((f) => f.filter((s) => s.range >= lo && s.range < hi)).filter((f) => f.length > 0);
  const s = flights.flat();
  return { flights: flights.length, n: s.length, valid: mean(s.map((x) => x.valid)), ranges: s.map((x) => x.range), each: flights };
};
const far = tofFar(2.4, 4);
const nearErr = tof.flat().filter(near).map((s) => s.measured - s.range);
const lagJudgeTof = tofLag(ethJudge);
const shippedLoss = locNoise().lidarDropout;
const measuredValid = mean(far.ranges.map((r) => (1 - shippedLoss) * Math.max(0, 1 - MEASURED_TOF_FLOW.lidarFalloff!.perM * Math.max(0, r - MEASURED_TOF_FLOW.lidarFalloff!.fromM))));

/** Open floor: nothing for the lidar, the ground for the range finder. */
const openFloor: Caster = { cast: (_x, _y, z, _dx, _dy, dz) => (dz < 0 ? { dist: z, surface: 0 } : null) };
const SEEDS = 101;
function simDrift(d: DriftFlight, noise: Partial<LocNoise>): { end: number; max: number } {
  const end: number[] = [];
  const max: number[] = [];
  for (let k = 0; k < SEEDS; k++) {
    let e = 0;
    let m = 0;
    replay(d.truth, openFloor, { x0: -9, y0: -9, x1: 9, y1: 9 }, 1, 3, SEED0 + k, {
      noise: { ...locNoise(), ...noise },
      estimator: { mode: 'odometry' },
      initSigmaXY: 0,
      initSigmaYaw: 0,
      onTick: (t, x) => {
        e = Math.hypot(t.pos[0] - x.pos[0], t.pos[1] - x.pos[1]);
        m = Math.max(m, e);
      },
    });
    end.push(e);
    max.push(m);
  }
  return { end: median(end), max: median(max) };
}
const drifts = ethJudge.map((e) => e.drift).filter((d) => d !== null);
const measuredFlow = { ...MEASURED_TOF_FLOW };
delete measuredFlow.beams; // no walls are flown here
const dShipped = drifts.map((d) => simDrift(d, {}));
const dMeasured = drifts.map((d) => simDrift(d, measuredFlow));

// ---- CrazyPAD: damaged propellers ----------------------------------------------------------------------------
const PAD = join(DATA, 'crazypad', 'data', 'motor_data');
interface Cut { condition: string; drone: string; d: [number, number, number, number]; hover: HoverSample }
const cuts: Cut[] = [];
for (const condition of readdirSync(PAD).sort()) {
  const d = cutDiameters(condition);
  if (!d) continue;
  const on3 = d[0] === 47 && d[1] === 47;
  if (SIDE === 'fit' && !on3) continue;
  for (const f of readdirSync(join(PAD, condition)).sort()) {
    const ev = parseUsdLog(new Uint8Array(readFileSync(join(PAD, condition, f)))).fixedFrequency;
    const hover = ev && hoverOf(ev);
    if (hover) cuts.push({ condition, drone: f.slice(0, 2), d, hover });
  }
}
/** Thrust per squared motor command of a motor against the same drone's motor with whole propellers. */
const refs = new Map<string, number[]>();
for (const drone of new Set(cuts.map((c) => c.drone))) {
  const n = cuts.filter((c) => c.drone === drone && c.condition === 'normal_flight');
  refs.set(drone, [0, 1, 2, 3].map((m) => mean(n.map((c) => (c.hover.pwm[m]! * c.hover.volts) ** 2))));
}
const efficiency = (c: Cut, m: number): number => refs.get(c.drone)![m]! / (c.hover.pwm[m]! * c.hover.volts) ** 2;
const fitCuts = cuts.filter((c) => c.d[0] === 47 && c.d[1] === 47 && c.d[2] < 47);
const propExponent = slopeThroughZero(fitCuts.map((c) => Math.log(c.d[2] / 47)), fitCuts.map((c) => Math.log(efficiency(c, 2))));
const judgeCuts = SIDE === 'fit' ? fitCuts : cuts.filter((c) => c.d[0] < 47 || c.d[1] < 47);
const cutMotors = judgeCuts.flatMap((c) => [0, 1, 2].filter((m) => c.d[m]! < 47).map((m) => ({ c, real: efficiency(c, m), model: (c.d[m]! / 47) ** propExponent })));
/** Does the simulated drone hold a hover for 10 s with these propellers? */
function simHovers(c: Cut): boolean {
  const p = plantParams(measuredPlant);
  const dyn = new QuadrotorDynamics();
  const s = makeDroneState([0, 0, 50], 0);
  // Full command on this battery is full rotor speed: scale thrust to the flight's voltage.
  // The gain comes from this drone's own flights with whole propellers, so its weight and battery are in it.
  const whole = 1 / refs.get(c.drone)!.reduce((a, v) => a + v, 0);
  const kf = ((p.kf * whole * GAIN) / measuredPlant.thrustGain) * (c.hover.volts / 4.2) ** 2;
  dyn.reset(s, { ...p, km: kf * CRAZYFLIE.torquePerThrustM, kf });
  dyn.controller.setLimits(4, 2, 2, p.inertia[0] / defaultDynParams().inertia[0]);
  for (let m = 0; m < 4; m++) dyn.thrustScale[m] = Math.min(1, efficiency(c, m));
  const cmd = new Float32Array(4);
  for (let i = 0; i < 4000; i++) {
    cmd[0] = -2 * s.pos[0];
    cmd[1] = -2 * s.pos[1];
    cmd[2] = 2 * (50 - s.pos[2]);
    cmd[3] = -2 * s.yaw;
    dyn.step(cmd, 1 / 400);
  }
  return Math.hypot(s.pos[0], s.pos[1], s.pos[2] - 50) < 0.5 && Math.hypot(s.roll, s.pitch) < 0.5;
}
const simHolds = mean(judgeCuts.map((c) => (simHovers(c) ? 1 : 0)));
const deepest = judgeCuts.reduce((a, c) => Math.min(a, ...c.d), 47);

// ---- UAV-SEAD: position source disturbances ------------------------------------------------------------------
interface SeadEntry { annotations: { class: string; ranges: [string, [number, number][]][] }[] }
const sead = JSON.parse(readFileSync(join(DATA, 'uav-sead', 'mapping.json'), 'utf8')) as Record<string, SeadEntry>;
const seadSide = Object.entries(sead).filter(([k]) => (createHash('sha256').update(k).digest()[0]! % 2 === 0) === (SIDE === 'fit'));
const outages = seadSide.map(([, v]) => {
  // One disturbance often marks both axes: merge overlapping spans of a flight.
  const spans = v.annotations.filter((a) => a.class === 'External Position').flatMap((a) => a.ranges.filter(([c]) => c.startsWith('Position')).flatMap(([, r]) => r)).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of spans) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged.map(([a, b]) => (b - a) / 1e6);
}).filter((o) => o.length > 0);
const allOutages = outages.flat();
const gnss = FAULT_SCENARIOS.flatMap((s) => s.faults(1)).filter((f) => f.kind === 'gnss_loss').map((f) => f.durationSec);

// ---- Contact -------------------------------------------------------------------------------------------------
const a1 = eth.find((e) => e.key === 'Approach/A1');
function contact(e: EthFlight): { speed: number; fell: boolean } {
  const d = e.vicon.Drone!;
  const s = e.vicon.Surface!;
  const wall = s.x[0]!;
  // Contact: the first sample whose centre is within an arm and a propeller of the panel.
  const i = d.x.findIndex((x, k) => wall - x < 0.1 && d.z[k]! > 0.2);
  // Mean speed over the metre before it: tracking gaps make single differences useless.
  let j = i;
  while (j > 0 && d.x[i]! - d.x[j]! < 0.5) j--;
  const after = d.t.findIndex((t) => t > d.t[i]! + 1);
  return { speed: (d.x[i]! - d.x[j]!) / (d.t[i]! - d.t[j]!), fell: after > 0 && d.z[after]! < 0.1 };
}
const hit = a1 ? contact(a1) : null;

const report = {
  side: SIDE,
  fitted,
  lagFit,
  lossFit,
  propExponent,
  flights: { nb: nbJudge.length, eth: ethJudge.map((e) => e.key).join(' '), cuts: judgeCuts.length, sead: seadSide.length },
  sideMiss: { shipped: flatMedian(rShipped, (e) => e.side), measured: flatMedian(rMeasured, (e) => e.side), naive: flatMedian(rMeasured, (e) => e.sideNaive), oneDegree: 9.81 * Math.sin(Math.PI / 180) * H },
  explained: { measured: explained(rMeasured), shipped: explained(rShipped), n: rMeasured.flat().length },
  up: { measured: flatMedian(rMeasured, (e) => e.up), shipped: flatMedian(rShipped, (e) => e.up), naive: flatMedian(rMeasured, (e) => e.upNaive) },
  volts: { ...volts, perFlight: volts.perFlight.length, ci: voltsCi },
  drag: { dragJudge, dragCi },
  lag: { lagJudge, iqr: [quantile(lagEach, 0.25), quantile(lagEach, 0.75)] },
  gainError,
  gainSpread: gainsJudge.map((g) => g.volts).sort().filter((_, i, a) => i === 0 || i === a.length - 1),
  track: { real: median(track.map((t) => t.real)), sim: median(track.map((t) => t.sim)), n: track.length },
  noise: { accelNoise, gyroNoise },
  tof: { lagJudgeTof, sigma: robustStd(nearErr), bias: median(nearErr), n: nearErr.length, far: { valid: far.valid, n: far.n, flights: far.flights }, measuredValid, bins: [0.3, 0.8, 1.6, 2, 2.4, 2.8, 3.2, 4].map((lo, i, a) => (a[i + 1] ? { lo, ...(({ n, valid }) => ({ n, valid: round(valid) }))(tofFar(lo, a[i + 1]!)) } : null)) },
  drift: { real: { end: median(drifts.map((d) => d.endError)), max: median(drifts.map((d) => d.maxError)) }, shipped: { end: median(dShipped.map((d) => d.end)), max: median(dShipped.map((d) => d.max)) }, measured: { end: median(dMeasured.map((d) => d.end)), max: median(dMeasured.map((d) => d.max)) }, each: drifts.map((d, i) => `${d.name} ${d.seconds.toFixed(0)}s ${d.path.toFixed(1)}m real ${d.maxError.toFixed(2)} sim ${dShipped[i]!.max.toFixed(2)} measured ${dMeasured[i]!.max.toFixed(2)}`) },
  prop: { deepest, mae: mean(cutMotors.map((x) => Math.abs(x.real - x.model))), worst: Math.min(...cutMotors.map((x) => x.real)), simHolds },
  outages: { flights: outages.length, of: seadSide.length, n: allOutages.length, q: [0.1, 0.5, 0.9].map((q) => quantile(allOutages, q)), gnss },
  hit,
};
console.log(JSON.stringify(report, null, 1));

if (!DRY && SIDE !== 'judge') throw new Error('fidelity: only the judge side is published; add --dry');

const shippedNoise = locNoise();
const nearRange = median(tof.flat().filter(near).map((s) => s.range));
const outageP90 = quantile(allOutages, 0.9);
const boot = <T,>(units: readonly T[], f: (u: T[]) => number): [number, number] => {
  const [a, b] = bootstrap(units, f, uniform);
  return [round(a), round(b)];
};
const WITHIN = 'within 25% of the real value';
/** The stated rule: within 25% is matched. `more` says who is kinder when the simulator's number is the bigger one. */
const judged = (real: number, sim: number, more: 'sim' | 'real'): Pick<FidelityRow, 'status' | 'kinder' | 'tolerance'> => {
  if (Math.abs(sim / real - 1) <= 0.25) return { status: 'matched', tolerance: WITHIN };
  return { status: 'off', kinder: sim > real ? more : more === 'sim' ? 'real' : 'sim', tolerance: WITHIN };
};
const nbRow = { source: 'nanobench', flights: nbJudge.length, samples: usable };

const rows: FidelityRow[] = [
  {
    id: 'sideways-speed', area: 'flight', title: 'Sideways speed half a second after real motor commands',
    status: 'off', kinder: 'neither', tolerance: 'at least 75% of the change explained',
    finding: `Given the real motor commands and attitude, the simulated body predicts ${Math.round(100 * explained(rShipped))}% of how the sideways speed changes over the next half second.`,
    metric: 'share of the speed change explained', unit: 'fraction', real: 1, sim: round(explained(rShipped)), simMeasured: round(explained(rMeasured)),
    ...nbRow, samples: rMeasured.flat().length, conditions: ['calm', 'draught'],
    caveat: `The typical miss is ${flatMedian(rShipped, (e) => e.side).toFixed(2)} m/s. A one-degree misalignment between the motion-capture frame and the drone would cause ${(9.81 * Math.sin(Math.PI / 180) * H).toFixed(2)} m/s on its own, and the logs cannot rule it out.`,
  },
  {
    id: 'rotor-drag', area: 'flight', title: 'Sideways drag of a 41 g quad',
    ...judged(dragJudge, 0.02, 'sim'),
    finding: 'The rotor drag built into the simulator is slightly stronger than the whole measured drag of a 41 g quad, so a light drone should not be given body drag on top of it.',
    metric: 'drag per m/s of sideways speed', unit: 'N per m/s', real: round(dragJudge, 4), sim: 0.02, simMeasured: DRONES['crazyflie-21']!.airframe.inducedDrag!, realInterval: [round(dragCi[0], 4), round(dragCi[1], 4)],
    ...nbRow, conditions: ['calm', 'draught'], caveat: 'Up to about 1.3 m/s, in still air.',
  },
  {
    id: 'motor-lag', area: 'flight', title: 'How fast motors answer',
    ...judged(lagJudge, DRONES['micro-whoop']!.airframe.motorTauS, 'real'),
    finding: `Small brushed motors took about ${Math.round(1000 * lagJudge)} ms to answer; the simulator's example drone of the same weight assumes ${1000 * DRONES['micro-whoop']!.airframe.motorTauS} ms, and its default (a larger brushless drone) ${1000 * defaultDynParams().motorTau} ms.`,
    metric: 'first-order motor lag', unit: 's', real: round(lagJudge), sim: DRONES['micro-whoop']!.airframe.motorTauS, simMeasured: DRONES['crazyflie-21']!.airframe.motorTauS, realInterval: boot(lagEach, median),
    ...nbRow, conditions: ['calm', 'people', 'doors'], caveat: 'Includes any delay in logging, so the motors themselves may be faster. Measured on brushed motors; no log covers the default drone\'s.',
  },
  {
    id: 'tracking', area: 'control', title: 'Distance from the commanded path',
    ...judged(median(track.map((t) => t.real)), median(track.map((t) => t.sim)), 'real'),
    finding: 'Flying the same moving setpoints with the same position gain, the simulated drone trails its path about as far as the real one does.',
    metric: 'median RMS distance to the setpoint', unit: 'm', real: round(median(track.map((t) => t.real))), sim: round(median(track.map((t) => t.sim))), realInterval: boot(track, (u) => median(u.map((t) => t.real))),
    source: 'nanobench', flights: track.length, samples: track.reduce((a, t) => a + t.samples, 0), conditions: ['calm'],
    caveat: 'Smooth paths at up to about 1 m/s, where the position gain sets most of the distance. It says nothing about hard stops: there the simulator\'s controller is far stiffer than PX4\'s (docs/PHYSICS_VALIDATION.md).',
  },
  {
    id: 'battery-thrust', area: 'power', title: 'Thrust as the battery runs down',
    status: 'off', kinder: 'sim', tolerance: 'exponent within 0.5 of the real one',
    finding: `Real thrust falls with about the square of battery voltage: 10% less voltage costs roughly 20% of the thrust. The default simulated drone keeps full thrust to the end.`,
    metric: 'n in thrust ~ voltage^n at a fixed motor command', unit: 'exponent', real: round(volts.exponent, 2), sim: 0, simMeasured: 2, realInterval: [round(voltsCi[0], 2), round(voltsCi[1], 2)],
    ...nbRow, flights: volts.perFlight.length, conditions: ['calm', 'weak-motor'],
    caveat: `Voltages from ${Math.min(...gainsJudge.map((g) => g.volts)).toFixed(1)} to ${Math.max(...gainsJudge.map((g) => g.volts)).toFixed(1)} V under load. An autopilot that corrects for voltage hides the loss until the motors reach full command.`,
  },
  {
    id: 'range-noise', area: 'range', title: 'Range sensor noise up to 2.4 m',
    ...judged(robustStd(nearErr), shippedNoise.lidarSigma + shippedNoise.lidarSigmaRel * nearRange, 'real'),
    finding: 'Up to 2.4 m a real time-of-flight sensor is steadier than the simulated one, once its delay is taken out.',
    metric: 'spread of the range error', unit: 'm', real: round(robustStd(nearErr), 4), sim: round(shippedNoise.lidarSigma + shippedNoise.lidarSigmaRel * nearRange, 4), simMeasured: round(MEASURED_TOF_FLOW.lidarSigma! + MEASURED_TOF_FLOW.lidarSigmaRel! * nearRange, 4),
    source: 'eth-tof', flights: tof.length, samples: nearErr.length, conditions: ['calm', 'own-position'],
    caveat: `A wooden panel, seen by the mean of the four centre zones. Readings also ran ${Math.round(-1000 * median(nearErr))} mm short.`,
  },
  {
    id: 'range-delay', area: 'range', title: 'How old a range reading is',
    status: 'off', kinder: 'sim', tolerance: 'within 25 ms',
    finding: `Range readings describe where the drone was about ${Math.round(1000 * lagJudgeTof)} ms ago. The simulated sensors report the present, so the simulated drone sees a wall sooner than a real one: ${Math.round(100 * lagJudgeTof)} cm sooner at 1 m/s.`,
    metric: 'delay', unit: 's', real: lagJudgeTof, sim: 0, simMeasured: 0.1, source: 'eth-tof', flights: tof.length, samples: nearErr.length, conditions: ['calm', 'people', 'doors', 'own-position', 'bad-day'],
    caveat: 'One sensor (VL53L5CX, 8 x 8 zones at 15 Hz) and one logging setup, whose own delay is included. The simulator moves in 50 ms steps, so the measured setting rounds to 100 ms.',
  },
  {
    id: 'range-loss', area: 'range', title: 'Range readings that come back from 2.4 to 4 m',
    ...judged(far.valid, 1 - shippedLoss, 'sim'),
    finding: `Between 2.4 and 4 m a real time-of-flight sensor lost ${Math.round(100 * (1 - far.valid))}% of its readings of a plain wooden panel; the simulator loses ${Math.round(100 * shippedLoss)}%. A pilot that treats "no reading" as "open space" is flattered by the simulator.`,
    metric: 'share of readings returned', unit: 'fraction', real: round(far.valid), sim: 1 - shippedLoss, simMeasured: round(measuredValid), realInterval: boot(far.each, (u) => mean(u.flat().map((x) => x.valid))),
    source: 'eth-tof', flights: far.flights, samples: far.n, conditions: ['calm', 'lidar-fault', 'own-position', 'bad-day'],
    caveat: 'Loss varied a lot from flight to flight: the setting fitted on the other flights overstates it here, so the shipped and measured settings bracket the real sensor rather than match it. For a multizone time-of-flight sensor, not a spinning lidar.',
  },
  {
    id: 'flow-drift-worst', area: 'position', title: 'Worst position error on optical flow alone',
    ...judged(median(drifts.map((d) => d.maxError)), median(dShipped.map((d) => d.max)), 'real'),
    finding: `Flying on gyro and optical flow, the real drone was at worst ${(100 * median(drifts.map((d) => d.maxError))).toFixed(0)} cm out over ${Math.round(Math.min(...drifts.map((d) => d.seconds)))} to ${Math.round(Math.max(...drifts.map((d) => d.seconds)))} s; the simulated one, flown along the same paths, ${(100 * median(dShipped.map((d) => d.max))).toFixed(0)} cm.`,
    metric: 'median over flights of the largest error', unit: 'm', real: round(median(drifts.map((d) => d.maxError))), sim: round(median(dShipped.map((d) => d.max))), simMeasured: round(median(dMeasured.map((d) => d.max))), realInterval: boot(drifts, (u) => median(u.map((d) => d.maxError))),
    source: 'eth-tof', flights: drifts.length, conditions: ['own-position', 'lidar-fault', 'bad-day'],
    caveat: 'Short flights in one lit room. The shipped and measured settings bracket the real drift. Slow turning on the spot drifted most against the simulator (23 cm real, 7 cm simulated).',
  },
  {
    id: 'flow-drift-end', area: 'position', title: 'Position error at landing on optical flow alone',
    ...judged(median(drifts.map((d) => d.endError)), median(dShipped.map((d) => d.end)), 'real'),
    finding: `Real flights that flew out and back ended ${(100 * median(drifts.map((d) => d.endError))).toFixed(0)} cm out against ${(100 * median(dShipped.map((d) => d.end))).toFixed(0)} cm simulated: part of the real error cancels on the way back, and the simulated error does not.`,
    metric: 'median over flights of the final error', unit: 'm', real: round(median(drifts.map((d) => d.endError))), sim: round(median(dShipped.map((d) => d.end))), simMeasured: round(median(dMeasured.map((d) => d.end))), realInterval: boot(drifts, (u) => median(u.map((d) => d.endError))),
    source: 'eth-tof', flights: drifts.length, conditions: ['own-position'], caveat: 'On the fitting flights the real error at landing was larger than the simulated one (27 against 20 cm), so the direction of this gap is not settled.',
  },
  {
    id: 'gyro-noise', area: 'position', title: 'Gyro noise',
    ...judged(gyroNoise, shippedNoise.gyroSigma, 'real'),
    finding: 'The simulated gyro is noisier than the real one.',
    metric: 'noise per sample', unit: 'rad/s', real: round(gyroNoise, 4), sim: shippedNoise.gyroSigma, simMeasured: DRONES['crazyflie-21']!.sensors.noise!.gyroSigma!, ...nbRow, conditions: ['own-position'],
    caveat: 'The published logs are smoothed when they are resampled to 100 Hz, which lowers the real figure.',
  },
  {
    id: 'accel-noise', area: 'position', title: 'Accelerometer noise',
    ...judged(accelNoise, shippedNoise.accelSigma, 'real'),
    finding: 'The simulated accelerometer is noisier than the real one.',
    metric: 'noise per sample', unit: 'm/s²', real: round(accelNoise, 4), sim: shippedNoise.accelSigma, simMeasured: DRONES['crazyflie-21']!.sensors.noise!.accelSigma!, ...nbRow, conditions: ['own-position'],
    caveat: 'The published logs are smoothed when they are resampled to 100 Hz, which lowers the real figure.',
  },
  {
    id: 'damaged-prop', area: 'failure', title: 'Hovering with two damaged propellers',
    ...judged(1, simHolds, 'sim'),
    finding: `Every real flight with two cut propellers (down to ${deepest} of 47 mm) stayed in the air. The simulated drone, given the same thrust loss on the same motors and battery, held its hover in ${Math.round(100 * simHolds)}% of them.`,
    metric: 'share of damaged hovers that hold', unit: 'fraction', real: 1, sim: round(simHolds), source: 'crazypad', flights: judgeCuts.length, conditions: ['weak-motor'],
    caveat: `Real thrust loss reached ${Math.round(100 * (1 - Math.min(...cutMotors.map((x) => x.real))))}% on a motor, about the 25% that the crash test's weak motor loses. Only flights that flew were published, and none covers the missions' severe fault (45%).`,
  },
  {
    id: 'prop-thrust', area: 'failure', title: 'Thrust left on a shortened propeller',
    status: mean(cutMotors.map((x) => Math.abs(x.real - x.model))) <= 0.05 ? 'matched' : 'off', ...(mean(cutMotors.map((x) => Math.abs(x.real - x.model))) <= 0.05 ? {} : { kinder: 'neither' as const }), tolerance: 'mean error under 5% of a motor\'s thrust',
    finding: 'A constant loss of thrust on one motor, which is how the simulator models a damaged propeller, describes the real damage well: the loss follows the length cut off.',
    metric: 'mean thrust left on the cut propellers', unit: 'fraction of a whole one', real: round(mean(cutMotors.map((x) => x.real))), sim: round(mean(cutMotors.map((x) => x.model))), realInterval: boot(cutMotors, (u) => mean(u.map((x) => x.real))),
    source: 'crazypad', flights: judgeCuts.length, samples: cutMotors.length, conditions: ['weak-motor'],
    caveat: 'Steady hover only. Vibration from a damaged propeller, which can upset the sensors, is not simulated.',
  },
  {
    id: 'position-outage', area: 'failure', title: 'How long a position source misbehaves',
    ...judged(outageP90, Math.max(...gnss), 'real'),
    finding: `In logs where the outside position source went wrong, half of the disturbances lasted over ${quantile(allOutages, 0.5).toFixed(0)} s and one in ten over ${outageP90.toFixed(0)} s. The simulator's position-loss faults last ${gnss.join(' and ')} s.`,
    metric: 'length that one disturbance in ten exceeds', unit: 's', real: round(outageP90, 1), sim: Math.max(...gnss), realInterval: boot(outages, (u) => quantile(u.flat(), 0.9)).map((v) => round(v, 1)) as [number, number],
    source: 'uav-sead', flights: outages.length, samples: allOutages.length, conditions: ['own-position', 'bad-day'],
    caveat: `Labelled by hand by the data set's authors, on larger drones, indoors and out; ${outages.length} of ${seadSide.length} logs had one, but the logs were collected to study faults, so that is not a failure rate.`,
  },
  {
    id: 'wall-contact', area: 'contact', title: 'What a slow bump does to an open-frame drone',
    status: 'off', kinder: 'sim', tolerance: 'the same outcome',
    finding: `One real flight ran into a panel at ${hit!.speed.toFixed(2)} m/s and fell to the floor. The default crash rule forgives contacts up to ${defaultCrash()} m/s, which was set for a ducted frame.`,
    metric: 'contact speed that ended the flight, against the speed the crash rule forgives', unit: 'm/s', real: round(hit!.speed, 2), sim: defaultCrash(), simMeasured: DRONES['crazyflie-21']!.airframe.crashSpeedMps,
    source: 'eth-tof', flights: 1, conditions: ['calm', 'draught', 'people', 'doors', 'own-position', 'lidar-fault', 'flow-fault', 'weak-motor', 'bad-day'],
    caveat: 'A single flight of an unguarded 41 g drone. It says an open frame needs a lower limit; it does not say what the limit is for ducts.',
  },
  none('default-airframe', 'flight', 'The default 0.45 kg ducted drone', 'No public log with a usable licence has motor commands and true motion for a ducted drone of this size, so its own dynamics are checked only against PX4 (docs/PHYSICS_VALIDATION.md).', ['calm', 'draught', 'people', 'doors', 'own-position', 'lidar-fault', 'flow-fault', 'weak-motor', 'bad-day']),
  none('attitude-response', 'flight', 'How fast the drone tilts when the motors ask', 'The public logs record motors at 100 Hz with loose timing, too slow to test turning and tilting against motor commands.', ['calm', 'weak-motor']),
  none('hard-stops', 'control', 'Hard stops and dodges near obstacles', 'The licensed flights follow smooth paths. The simulator brakes much harder than PX4 does on the same drone, so its stopping distances are probably too short.', ['people', 'doors']),
  none('spinning-lidar', 'range', 'A spinning lidar on a small indoor drone', 'The noise and missed returns of the default 8 m lidar are datasheet figures. The Intel Lab log checks the mapping, not the sensor in flight.', ['calm', 'lidar-fault', 'own-position']),
  none('glass-mirrors', 'range', 'Glass, mirrors and dark surfaces', 'The simulator drops 35% more readings on glass by assumption.', ['calm', 'dark', 'bad-day']),
  none('flow-in-the-dark', 'position', 'Optical flow with the lights off', 'The simulator drops 60% of flow samples in the dark by assumption; every licensed flight was in a lit room.', ['dark', 'bad-day']),
  none('flow-failure', 'failure', 'A flow sensor that stops', 'No log shows an indoor drone losing its flow sensor in flight.', ['flow-fault']),
  none('lidar-sector', 'failure', 'Part of a lidar going blind', 'No log shows it.', ['lidar-fault']),
  none('indoor-draughts', 'world', 'Draughts indoors', 'No licensed log records indoor air speed with the drone\'s response.', ['draught', 'bad-day']),
  none('people-doors', 'world', 'People walking and doors shutting near a drone', 'Their speeds and timing are assumptions, and no log has a drone reacting to them.', ['people', 'doors', 'bad-day']),
  none('crash-rate', 'failure', 'How often drones crash indoors', 'No public data set counts crashes against flights for indoor autonomy. The crash rates in a report compare pilots with each other in simulation; they do not predict a real rate.', ['calm', 'dark', 'draught', 'people', 'doors', 'own-position', 'lidar-fault', 'flow-fault', 'weak-motor', 'bad-day']),
];

function none(id: string, area: FidelityRow['area'], title: string, finding: string, conditions: FidelityRow['conditions']): FidelityRow {
  return { id, area, title, status: 'no-data', finding, conditions };
}
function defaultCrash(): number {
  return DRONES['frontier-ducted']!.airframe.crashSpeedMps;
}

const table: FidelityTable = {
  schemaVersion: FIDELITY_SCHEMA_VERSION,
  date: opt('date') ?? new Date().toISOString().slice(0, 10),
  page: 'docs/FIDELITY.md',
  summary: summarize(rows),
  fitted: {
    thrustGain: round(fitted.thrustGain, 4), motorLagS: round(fitted.motorTauS), rotorDragNPerMps: round(fitted.dragNPerMps, 4),
    rangeDelayS: lagFit, rangeLossFromM: lossFit.fromM, rangeLossPerM: lossFit.perM, propThrustExponent: round(propExponent, 2),
    flowSigmaMps: MEASURED_TOF_FLOW.flowSigma!, flowBiasMps: MEASURED_TOF_FLOW.flowBias!,
  },
  sources: SOURCES,
  rows,
};
const problems = checkFidelity(table);
if (problems.length) throw new Error(`fidelity: ${problems.join('; ')}`);
if (!DRY) {
  writeFileSync('docs/fidelity.json', `${JSON.stringify(table, null, 2)}\n`);
  writeFileSync('docs/FIDELITY.md', fillPage(readFileSync('docs/FIDELITY.md', 'utf8'), table));
  console.error(`wrote docs/fidelity.json and docs/FIDELITY.md: ${table.summary.matched} matched, ${table.summary.off} off, ${table.summary.noData} without data`);
}
