/**
 * Bitcraze Crazyflie micro-SD log files (cfusdlog), as the CrazyPAD set publishes them: a header that
 * names each event's variables, then packed little-endian records. Every read is bounds-checked, so a
 * truncated or foreign file ends the log or throws and never reads past it.
 */
export interface UsdEvent {
  name: string;
  /** Column names; column 0 is `t`, seconds. */
  names: string[];
  rows: number[][];
}

const SIZES: Record<string, number> = { B: 1, b: 1, H: 2, h: 2, I: 4, i: 4, f: 4, d: 8, Q: 8, q: 8 };

function read(v: DataView, type: string, at: number): number {
  switch (type) {
    case 'B': return v.getUint8(at);
    case 'b': return v.getInt8(at);
    case 'H': return v.getUint16(at, true);
    case 'h': return v.getInt16(at, true);
    case 'I': return v.getUint32(at, true);
    case 'i': return v.getInt32(at, true);
    case 'f': return v.getFloat32(at, true);
    case 'd': return v.getFloat64(at, true);
    case 'Q': return Number(v.getBigUint64(at, true));
    default: return Number(v.getBigInt64(at, true));
  }
}

export function parseUsdLog(bytes: Uint8Array): Record<string, UsdEvent> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 5 || v.getUint8(0) !== 0xbc) throw new Error('not a Crazyflie SD-card log');
  const version = v.getUint16(1, true);
  const events = v.getUint16(3, true);
  let at = 5;
  const text = (): string => {
    const end = bytes.indexOf(0, at);
    if (end < 0 || end - at > 200) throw new Error('bad name in the log header');
    const s = String.fromCharCode(...bytes.subarray(at, end));
    at = end + 1;
    return s;
  };
  const defs = new Map<number, { ev: UsdEvent; types: string; size: number }>();
  const out: Record<string, UsdEvent> = {};
  for (let e = 0; e < events; e++) {
    const id = v.getUint16(at, true);
    at += 2;
    const ev: UsdEvent = { name: text(), names: ['t'], rows: [] };
    const n = v.getUint16(at, true);
    at += 2;
    let types = '';
    let size = 0;
    for (let k = 0; k < n; k++) {
      const s = text();
      const type = s.slice(-2, -1);
      if (!(type in SIZES)) throw new Error(`unknown type "${type}" in the log header`);
      ev.names.push(s.slice(0, -3));
      types += type;
      size += SIZES[type]!;
    }
    defs.set(id, { ev, types, size });
    out[ev.name] = ev;
  }
  const end = bytes.length - 4; // CRC
  const stamp = version === 1 ? 4 : 8;
  while (at + 2 + stamp <= end) {
    const def = defs.get(v.getUint16(at, true));
    if (!def || at + 2 + stamp + def.size > end) break;
    const row = [version === 1 ? v.getUint32(at + 2, true) / 1000 : Number(v.getBigUint64(at + 2, true)) / 1e6];
    at += 2 + stamp;
    for (const type of def.types) {
      row.push(read(v, type, at));
      at += SIZES[type]!;
    }
    def.ev.rows.push(row);
  }
  return out;
}

/** Mean hover state of one CrazyPAD flight. */
export interface HoverSample {
  volts: number;
  /** PWM of motors 1 to 4, 0..1. */
  pwm: [number, number, number, number];
  samples: number;
}

/** Average the steady part of a hover: above 80% of the flight's height and not climbing or sinking. */
export function hoverOf(ev: UsdEvent): HoverSample | null {
  const i = (n: string): number => ev.names.indexOf(n);
  const z = i('stateEstimate.z');
  const vb = i('pm.vbatMV');
  const m = [1, 2, 3, 4].map((k) => i(`pwm.m${k}_pwm`));
  if (z < 0 || vb < 0 || m.some((k) => k < 0)) return null;
  const top = ev.rows.reduce((a, r) => Math.max(a, r[z]!), 0);
  if (top < 0.2) return null;
  const sum = [0, 0, 0, 0, 0];
  let n = 0;
  for (let k = 25; k < ev.rows.length - 25; k++) {
    const r = ev.rows[k]!;
    const climb = Math.abs(ev.rows[k + 25]![z]! - ev.rows[k - 25]![z]!) / Math.max(ev.rows[k + 25]![0]! - ev.rows[k - 25]![0]!, 1e-3);
    if (r[z]! < 0.8 * top || climb > 0.1) continue;
    sum[4]! += r[vb]! / 1000;
    m.forEach((c, j) => (sum[j]! += r[c]! / 65535));
    n++;
  }
  if (n < 100) return null;
  return { volts: sum[4]! / n, pwm: [sum[0]! / n, sum[1]! / n, sum[2]! / n, sum[3]! / n], samples: n };
}

/** Remaining blade-to-blade diameter in millimetres for a CrazyPAD condition name, per motor (47 mm is whole). */
export function cutDiameters(condition: string): [number, number, number, number] | null {
  const out: [number, number, number, number] = [47, 47, 47, 47];
  if (condition === 'normal_flight') return out;
  const s = condition.toLowerCase().replace(/мм/g, 'mm').replace('propeller_', '');
  if (!s.startsWith('cut_')) return null;
  const parts = s.slice(4).split(/_(?=m\d)/);
  for (const p of parts) {
    const motor = Number(p[1]) - 1;
    const mm = [...p.slice(2).matchAll(/([\d.]+)mm/g)].map((x) => Number(x[1]));
    if (!(motor >= 0 && motor < 4) || mm.length === 0) return null;
    // Names list the cut per blade and usually the diameter left; the cuts alone give it when they do not.
    const last = mm[mm.length - 1]!;
    out[motor] = last > 20 ? last : 47 - mm.reduce((a, b) => a + b, 0);
  }
  return out;
}
