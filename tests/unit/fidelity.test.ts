import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { blocks, fillPage } from '../../scripts/fidelity/page';
import { SOURCES } from '../../scripts/fidelity/sources';
import { DRONES } from '../../src/drone';
import { checkFidelity, FIDELITY, FIDELITY_CONDITIONS, rowsFor, summarize, type FidelityTable } from '../../src/fidelity';
import { cutDiameters, hoverOf, parseUsdLog } from '../../src/fidelity/cfusdlog';
import { parseTof, parseVicon, tofSamples } from '../../src/fidelity/ethTof';
import { motorLag, parseCsv, parseNanoBench, voltageExponent } from '../../src/fidelity/nanobench';
import { bootstrap, interp, median, quantile, robustStd, slopeThroughZero, unwrap } from '../../src/fidelity/stats';
import { CONDITIONS } from '../../src/lab';
import { MEASURED_TOF_FLOW } from '../../src/loc';
import { RNG } from '../../src/shared/rng';

describe('the published fidelity table', () => {
  it('is sound', () => {
    expect(checkFidelity(FIDELITY)).toEqual([]);
    expect(FIDELITY.sources).toEqual(SOURCES);
  });

  it('matches the page', () => {
    const page = readFileSync('docs/FIDELITY.md', 'utf8');
    expect(fillPage(page, FIDELITY)).toBe(page);
    for (const text of Object.values(blocks(FIDELITY))) expect(text).not.toMatch(/undefined|NaN/);
  });

  it("uses the crash test's own condition ids, and has something to say about each", () => {
    expect([...FIDELITY_CONDITIONS]).toEqual(CONDITIONS.map((c) => c.id));
    for (const c of FIDELITY_CONDITIONS) expect(rowsFor(FIDELITY, [c]).length, c).toBeGreaterThan(0);
  });

  it('puts the worst news first', () => {
    const order = rowsFor(FIDELITY, ['calm']).map((r) => ['off', 'no-data', 'matched'].indexOf(r.status));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('backs the measured drone file and sensor profile with its fitted values', () => {
    const { airframe, sensors } = DRONES['crazyflie-21']!;
    const f = FIDELITY.fitted;
    expect(airframe.motorTauS).toBeCloseTo(f.motorLagS!, 2);
    expect(airframe.inducedDrag).toBeCloseTo(f.rotorDragNPerMps!, 3);
    for (const fall of [sensors.noise!.lidarFalloff!, MEASURED_TOF_FLOW.lidarFalloff!]) expect(fall).toEqual({ fromM: f.rangeLossFromM, perM: f.rangeLossPerM });
    // The simulator steps every 50 ms, so the delay is the nearest whole number of steps.
    for (const ticks of [sensors.noise!.lidarLagTicks, MEASURED_TOF_FLOW.scanLagTicks]) expect(ticks).toBe(Math.round(f.rangeDelayS! / 0.05));
  });

  it('says what is wrong with a broken table', () => {
    const t = structuredClone(FIDELITY) as FidelityTable;
    const off = t.rows.find((r) => r.status === 'off')!;
    delete off.kinder;
    t.rows.push({ ...t.rows[0]! });
    t.rows.at(-1)!.source = 'nowhere';
    t.summary = { ...summarize(t.rows), matched: 99 };
    const p = checkFidelity(t).join('\n');
    expect(p).toMatch(/kinder/);
    expect(p).toMatch(/listed twice/);
    expect(p).toMatch(/unknown source nowhere/);
    expect(p).toMatch(/does not add up/);
  });

  it('refuses a page without its markers', () => {
    expect(() => fillPage('# nothing', FIDELITY)).toThrow(/no summary block/);
  });
});

describe('statistics', () => {
  it('computes medians, quantiles and slopes', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(quantile([0, 10], 0.9)).toBeCloseTo(9);
    expect(robustStd([1, 1, 1, 1, 100])).toBe(0);
    expect(slopeThroughZero([1, 2, 3], [2, 4, 6])).toBeCloseTo(2);
    expect(interp([0, 1], [0, 10], 0.25)).toBeCloseTo(2.5);
    const u = unwrap([3, -3]);
    expect(u[1]! - u[0]!).toBeCloseTo(2 * Math.PI - 6);
  });

  it('gives an interval that holds the statistic', () => {
    const rng = new RNG(1);
    const [lo, hi] = bootstrap([1, 2, 3, 4, 5], median, () => rng.range(0, 1));
    expect(lo).toBeLessThanOrEqual(3);
    expect(hi).toBeGreaterThanOrEqual(3);
  });
});

/** A hover log whose thrust follows (command x voltage)^2 through a motor lag. */
function hoverLog(tau: number): string {
  const names = ['t', 'px', 'py', 'pz', 'vx', 'vy', 'vz', 'qx', 'qy', 'qz', 'qw', 'imu_acc_x', 'imu_acc_y', 'imu_acc_z', 'imu_gyro_x', 'imu_gyro_y', 'imu_gyro_z', 'motor_motor_m1', 'motor_motor_m2', 'motor_motor_m3', 'motor_motor_m4', 'pwr_pm_vbat'];
  const lines = [names.join(',')];
  let w = NaN;
  for (let i = 0; i < 6000; i++) {
    const volts = 3.9 - (0.6 * i) / 6000;
    const pwm = 0.6 + 0.1 * Math.sin(i / 7) + 0.05 * Math.sin(i / 3);
    const u = pwm * volts;
    w = Number.isFinite(w) ? w + (u - w) * (1 - Math.exp(-0.01 / tau)) : u;
    const p = Math.round(pwm * 65535);
    lines.push([i / 100, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, (w * w) / 5, 0, 0, 0, p, p, p, p, volts].join(','));
  }
  return lines.join('\n');
}

describe('NanoBench logs', () => {
  it('finds the motor lag and the voltage law that made the log', () => {
    const log = parseNanoBench('made-up', hoverLog(0.05));
    expect(motorLag([log], [0.02, 0.035, 0.05, 0.065, 0.08])).toBe(0.05);
    expect(voltageExponent([log]).exponent).toBeGreaterThan(1.7);
    expect(voltageExponent([log]).exponent).toBeLessThan(2.3);
  });

  it('leaves out samples the hardware could not have reported, and names a missing column', () => {
    const lines = hoverLog(0.05).split('\n').slice(0, 201);
    const cells = lines[101]!.split(',');
    cells[17] = '90000';
    lines[101] = cells.join(',');
    const log = parseNanoBench('spike', lines.join('\n'));
    expect([log.ok[79], log.ok[80], log.ok[100], log.ok[120], log.ok[121]]).toEqual([1, 0, 0, 0, 1]);
    expect(() => parseNanoBench('empty', 't,px\n0,0')).toThrow(/column py is missing/);
    expect(parseCsv('a,b\n1,').cols[1]![0]).toBeNaN();
  });
});

describe('time-of-flight logs', () => {
  it('compares a reading with where the drone was when it was taken', () => {
    // A drone closing on a panel at x = 3 m at 1 m/s, with readings 100 ms old.
    const vicon = ['name,t,x,y,z,qw,qx,qy,qz'];
    for (let i = 0; i <= 200; i++) {
      vicon.push(`Drone,${i * 10},${i / 100},0,1,1,0,0,0`);
      vicon.push(`Surface,${i * 10},3,0,1,1,0,0,0`);
    }
    const tof: string[] = [];
    for (let ms = 400; ms <= 1500; ms += 100) {
      tof.push(`${ms},0,0`);
      for (let z = 0; z < 64; z++) tof.push(`${3000 - (ms - 100)},1,${z === 27 ? 255 : 5}`);
    }
    const v = parseVicon(vicon.join('\n'));
    const s = tofSamples(v.Drone!, v.Surface!, parseTof(tof.join('\n')), 0.1);
    expect(s.length).toBeGreaterThan(8);
    for (const x of s) {
      expect(x.measured).toBeCloseTo(x.range, 3);
      expect(x.closing).toBeCloseTo(1, 3);
      expect(x.valid).toBe(0.75);
    }
    expect(tofSamples(v.Drone!, v.Surface!, parseTof(tof.join('\n')), 0)[0]!.range).toBeCloseTo(s[0]!.range - 0.1, 3);
  });
});

describe('Crazyflie SD-card logs', () => {
  const columns = ['stateEstimate.z(f)', 'pm.vbatMV(H)', 'pwm.m1_pwm(H)', 'pwm.m2_pwm(H)', 'pwm.m3_pwm(H)', 'pwm.m4_pwm(H)'];
  const make = (rows: number): Uint8Array => {
    const b: number[] = [0xbc, 2, 0, 1, 0, 7, 0];
    const text = (s: string): void => void b.push(...[...s].map((c) => c.charCodeAt(0)), 0);
    text('fixedFrequency');
    b.push(columns.length, 0);
    columns.forEach(text);
    const row = new DataView(new ArrayBuffer(24));
    for (let i = 0; i < rows; i++) {
      row.setUint16(0, 7, true);
      row.setBigUint64(2, BigInt(i * 10000), true);
      row.setFloat32(10, 0.5, true);
      row.setUint16(14, 3700, true);
      for (let m = 0; m < 4; m++) row.setUint16(16 + 2 * m, 30000 + 1000 * m, true);
      b.push(...new Uint8Array(row.buffer));
    }
    return Uint8Array.from([...b, 0, 0, 0, 0]);
  };

  it('reads a hover', () => {
    const ev = parseUsdLog(make(200)).fixedFrequency!;
    expect(ev.rows).toHaveLength(200);
    const h = hoverOf(ev)!;
    expect(h.volts).toBeCloseTo(3.7);
    expect(h.pwm[1]).toBeCloseTo(31000 / 65535);
  });

  it('stops at a cut-off record and refuses other files', () => {
    const whole = make(20);
    expect(parseUsdLog(whole.slice(0, whole.length - 10)).fixedFrequency!.rows).toHaveLength(19);
    expect(() => parseUsdLog(Uint8Array.from([1, 2, 3, 4, 5, 6]))).toThrow(/not a Crazyflie/);
    expect(() => parseUsdLog(whole.slice(0, 30))).toThrow();
  });

  it('reads the blade cuts from a condition name', () => {
    expect(cutDiameters('normal_flight')).toEqual([47, 47, 47, 47]);
    expect(cutDiameters('something_else')).toBeNull();
  });
});
