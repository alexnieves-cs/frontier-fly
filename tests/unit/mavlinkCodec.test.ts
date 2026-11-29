import { describe, expect, it } from 'vitest';
import {
  crcAccumulate,
  decodeAttitude,
  decodeCommandAck,
  decodeExtendedSysState,
  decodeHeartbeat,
  decodeLocalPositionNed,
  decodeParamValue,
  decodeStatusText,
  MavlinkParser,
  MavlinkWriter,
  MSG,
  type Frame,
} from '../../src/px4/mavlink';
import { CMD, CTL, DATA_LENGTH, OP, PHASE, px4Mode, ST } from '../../src/px4/missionLink';

/*
 * An independent model of the wire format, written from common.xml: each message's base fields in
 * the order pymavlink puts them on the wire (sorted by type size, stable), then its MAVLink 2
 * extension fields in declaration order. CRC_EXTRA comes from the base fields alone. The tests
 * below check the codec against this model rather than against itself.
 */
const COMMON: Record<keyof typeof MSG, { base: string; ext?: string }> = {
  HEARTBEAT: { base: 'uint32_t custom_mode, uint8_t type, uint8_t autopilot, uint8_t base_mode, uint8_t system_status, uint8_t mavlink_version' },
  PARAM_VALUE: { base: 'float param_value, uint16_t param_count, uint16_t param_index, char param_id[16], uint8_t param_type' },
  PARAM_SET: { base: 'float param_value, uint8_t target_system, uint8_t target_component, char param_id[16], uint8_t param_type' },
  ATTITUDE: { base: 'uint32_t time_boot_ms, float roll, float pitch, float yaw, float rollspeed, float pitchspeed, float yawspeed' },
  LOCAL_POSITION_NED: { base: 'uint32_t time_boot_ms, float x, float y, float z, float vx, float vy, float vz' },
  COMMAND_LONG: {
    base: 'float param1, float param2, float param3, float param4, float param5, float param6, float param7, uint16_t command, uint8_t target_system, uint8_t target_component, uint8_t confirmation',
  },
  COMMAND_ACK: { base: 'uint16_t command, uint8_t result', ext: 'uint8_t progress, int32_t result_param2, uint8_t target_system, uint8_t target_component' },
  SET_POSITION_TARGET_LOCAL_NED: {
    base: 'uint32_t time_boot_ms, float x, float y, float z, float vx, float vy, float vz, float afx, float afy, float afz, float yaw, float yaw_rate, uint16_t type_mask, uint8_t target_system, uint8_t target_component, uint8_t coordinate_frame',
  },
  HIL_ACTUATOR_CONTROLS: { base: 'uint64_t time_usec, uint64_t flags, float controls[16], uint8_t mode' },
  HIL_SENSOR: {
    base: 'uint64_t time_usec, float xacc, float yacc, float zacc, float xgyro, float ygyro, float zgyro, float xmag, float ymag, float zmag, float abs_pressure, float diff_pressure, float pressure_alt, float temperature, uint32_t fields_updated',
    ext: 'uint8_t id',
  },
  HIL_GPS: {
    base: 'uint64_t time_usec, int32_t lat, int32_t lon, int32_t alt, uint16_t eph, uint16_t epv, uint16_t vel, int16_t vn, int16_t ve, int16_t vd, uint16_t cog, uint8_t fix_type, uint8_t satellites_visible',
    ext: 'uint8_t id, uint16_t yaw',
  },
  EXTENDED_SYS_STATE: { base: 'uint8_t vtol_state, uint8_t landed_state' },
  STATUSTEXT: { base: 'uint8_t severity, char text[50]', ext: 'uint16_t id, uint8_t chunk_seq' },
  ODOMETRY: {
    base: 'uint64_t time_usec, float x, float y, float z, float q[4], float vx, float vy, float vz, float rollspeed, float pitchspeed, float yawspeed, float pose_covariance[21], float velocity_covariance[21], uint8_t frame_id, uint8_t child_frame_id',
    ext: 'uint8_t reset_counter, uint8_t estimator_type, int8_t quality',
  },
};

const SIZE: Record<string, number> = { uint64_t: 8, int32_t: 4, uint32_t: 4, float: 4, uint16_t: 2, int16_t: 2, uint8_t: 1, int8_t: 1, char: 1 };

interface Field {
  type: string;
  name: string;
  /** Array length, 0 for a scalar. */
  count: number;
  offset: number;
}

type Value = number | bigint | string | number[];

function parseFields(spec: string | undefined): Omit<Field, 'offset'>[] {
  if (!spec) return [];
  return spec.split(',').map((s) => {
    const [type, decl] = s.trim().split(' ') as [string, string];
    const m = /^(\w+)\[(\d+)\]$/.exec(decl);
    return { type, name: m ? m[1]! : decl, count: m ? Number(m[2]) : 0 };
  });
}

function layout(name: keyof typeof MSG): { fields: Field[]; length: number; crcExtra: number } {
  const base = parseFields(COMMON[name].base);
  const fields: Field[] = [];
  let offset = 0;
  for (const f of [...base, ...parseFields(COMMON[name].ext)]) {
    fields.push({ ...f, offset });
    offset += SIZE[f.type]! * Math.max(1, f.count);
  }
  // pymavlink's message_checksum: the name, then each base field's type, name and array length.
  let crc = 0xffff;
  const add = (s: string): void => {
    for (const ch of s) crc = crcAccumulate(crc, ch.charCodeAt(0));
  };
  add(`${name} `);
  for (const f of base) {
    add(`${f.type} ${f.name} `);
    if (f.count) crc = crcAccumulate(crc, f.count);
  }
  return { fields, length: offset, crcExtra: (crc & 0xff) ^ (crc >> 8) };
}

function getScalar(v: DataView, type: string, at: number): number | bigint {
  switch (type) {
    case 'uint64_t':
      return v.getBigUint64(at, true);
    case 'int32_t':
      return v.getInt32(at, true);
    case 'uint32_t':
      return v.getUint32(at, true);
    case 'float':
      return v.getFloat32(at, true);
    case 'uint16_t':
      return v.getUint16(at, true);
    case 'int16_t':
      return v.getInt16(at, true);
    case 'int8_t':
      return v.getInt8(at);
    default:
      return v.getUint8(at);
  }
}

function setScalar(v: DataView, type: string, at: number, x: number): void {
  if (type === 'uint64_t') v.setBigUint64(at, BigInt(x), true);
  else if (type === 'float') v.setFloat32(at, x, true);
  else if (SIZE[type] === 4) v.setUint32(at, x >>> 0, true);
  else if (SIZE[type] === 2) v.setUint16(at, x & 0xffff, true);
  else v.setUint8(at, x & 0xff);
}

/** Every field of a payload, by the model: arrays as arrays, char arrays as strings up to their NUL. */
function readAll(name: keyof typeof MSG, payload: DataView): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const f of layout(name).fields) {
    const size = SIZE[f.type]!;
    if (f.type === 'char') {
      let s = '';
      for (let i = 0; i < f.count && payload.getUint8(f.offset + i) !== 0; i++) s += String.fromCharCode(payload.getUint8(f.offset + i));
      out[f.name] = s;
    } else if (f.count) {
      out[f.name] = Array.from({ length: f.count }, (_, i) => Number(getScalar(payload, f.type, f.offset + i * size)));
    } else {
      out[f.name] = getScalar(payload, f.type, f.offset);
    }
  }
  return out;
}

/** A full-length payload by the model; fields not given are zero. */
function encode(name: keyof typeof MSG, values: Record<string, number | string | number[]>): Uint8Array {
  const { fields, length } = layout(name);
  const bytes = new Uint8Array(length);
  const v = new DataView(bytes.buffer);
  for (const f of fields) {
    const x = values[f.name];
    if (x === undefined) continue;
    if (typeof x === 'string') for (let i = 0; i < Math.min(f.count, x.length); i++) bytes[f.offset + i] = x.charCodeAt(i);
    else if (Array.isArray(x)) x.forEach((e, i) => setScalar(v, f.type, f.offset + i * SIZE[f.type]!, e));
    else setScalar(v, f.type, f.offset, x);
  }
  return bytes;
}

const NAMES = Object.keys(MSG) as (keyof typeof MSG)[];

/** Parse bytes that hold exactly one frame. */
function one(bytes: Uint8Array): Frame {
  const parser = new MavlinkParser();
  const frames = parser.push(bytes);
  expect(frames).toHaveLength(1);
  expect(parser.badCrc).toBe(0);
  return frames[0]!;
}

function crcOver(bytes: Uint8Array, start: number, end: number, extra: number): number {
  let crc = 0xffff;
  for (let i = start; i < end; i++) crc = crcAccumulate(crc, bytes[i]!);
  return crcAccumulate(crc, extra);
}

/** A MAVLink 1 frame, built by hand: STX 0xfe and a 6-byte header with a one-byte message id. */
function v1Frame(msgid: number, payload: Uint8Array, seq: number, sysid: number, compid: number, extra: number): Uint8Array {
  const out = new Uint8Array(6 + payload.length + 2);
  out.set([0xfe, payload.length, seq, sysid, compid, msgid], 0);
  out.set(payload, 6);
  const crc = crcOver(out, 1, 6 + payload.length, extra);
  out[6 + payload.length] = crc & 0xff;
  out[7 + payload.length] = crc >> 8;
  return out;
}

/** Re-seal a MAVLink 2 frame after editing its header. */
function reseal(bytes: Uint8Array, extra: number): void {
  const len = bytes[1]!;
  const crc = crcOver(bytes, 1, 10 + len, extra);
  bytes[10 + len] = crc & 0xff;
  bytes[11 + len] = crc >> 8;
}

const heartbeat = (w: MavlinkWriter, customMode = 0): Uint8Array => w.heartbeat({ type: 2, autopilot: 12, baseMode: 157, customMode, systemStatus: 4 });

describe('MAVLink 2 framing', () => {
  it('checksums with CRC-16/MCRF4XX: "123456789" gives the standard check value 0x6F91', () => {
    let crc = 0xffff;
    for (const ch of '123456789') crc = crcAccumulate(crc, ch.charCodeAt(0));
    expect(crc).toBe(0x6f91);
  });

  it('seals every message with the CRC_EXTRA its common.xml fields give, and pads it back to its full length', () => {
    for (const name of NAMES) {
      const { length, crcExtra } = layout(name);
      const payload = new Uint8Array(length);
      payload[0] = 0x5a;
      const bytes = new MavlinkWriter().frame(MSG[name], payload);
      expect(bytes[1], name).toBe(1);
      const got = bytes[11]! | (bytes[12]! << 8);
      expect(got, name).toBe(crcOver(bytes, 1, 11, crcExtra));
      const f = one(bytes);
      expect(f.msgid, name).toBe(MSG[name]);
      expect(f.payload.byteLength, name).toBe(length);
      expect(f.payload.getUint8(0)).toBe(0x5a);
      expect(new Uint8Array(f.payload.buffer).slice(1).every((b) => b === 0), name).toBe(true);
    }
  });

  it('writes the header: magic, length, flags, sequence, sender and a 24-bit message id', () => {
    const w = new MavlinkWriter(7, 200);
    const bytes = w.odometry({ timeUsec: 1, pos: [1, 2, 3], vel: [0, 0, 0], posVar: 0.01, velVar: 0.04 });
    expect(Array.from(bytes.subarray(0, 10))).toEqual([0xfd, 233, 0, 0, 0, 7, 200, 0x4b, 0x01, 0x00]);
    expect(bytes).toHaveLength(10 + 233 + 2);
    const f = one(bytes);
    expect([f.msgid, f.sysid, f.compid]).toEqual([MSG.ODOMETRY, 7, 200]);
    expect(new MavlinkWriter().sysid).toBe(1);
    expect(new MavlinkWriter().compid).toBe(51);
  });

  it('trims trailing zeros but keeps interior zeros and always the first byte', () => {
    const w = new MavlinkWriter();
    expect(w.frame(MSG.HEARTBEAT, new Uint8Array(9))[1]).toBe(1);
    const bytes = w.frame(MSG.HEARTBEAT, new Uint8Array([1, 0, 2, 0, 0, 0, 0, 0, 0]));
    expect(bytes[1]).toBe(3);
    expect(Array.from(bytes.subarray(10, 13))).toEqual([1, 0, 2]);
    expect(Array.from(new Uint8Array(one(bytes).payload.buffer))).toEqual([1, 0, 2, 0, 0, 0, 0, 0, 0]);
  });

  it('counts the sequence from 0 to 255 and wraps', () => {
    const w = new MavlinkWriter();
    const seqs = Array.from({ length: 258 }, () => heartbeat(w)[4]);
    expect(seqs.slice(0, 3)).toEqual([0, 1, 2]);
    expect(seqs.slice(254)).toEqual([254, 255, 0, 1]);
  });

  it('refuses a message it has no CRC_EXTRA for, without using up a sequence number', () => {
    const w = new MavlinkWriter();
    expect(() => w.frame(9999, new Uint8Array([1]))).toThrow(RangeError);
    expect(() => w.frame(9999, new Uint8Array([1]))).toThrow('no CRC_EXTRA for message 9999');
    expect(heartbeat(w)[4]).toBe(0);
  });
});

describe('MavlinkParser', () => {
  it('reads MAVLink 1 frames too', () => {
    const payload = encode('HEARTBEAT', { custom_mode: 0x06040000, type: 2, autopilot: 12, base_mode: 157, system_status: 4, mavlink_version: 3 });
    const bytes = v1Frame(MSG.HEARTBEAT, payload, 9, 42, 1, layout('HEARTBEAT').crcExtra);
    for (const chunk of [1, 5, bytes.length]) {
      const parser = new MavlinkParser();
      const frames: Frame[] = [];
      for (let i = 0; i < bytes.length; i += chunk) frames.push(...parser.push(bytes.subarray(i, i + chunk)));
      expect(frames).toHaveLength(1);
      expect([frames[0]!.msgid, frames[0]!.sysid, frames[0]!.compid]).toEqual([MSG.HEARTBEAT, 42, 1]);
      expect(decodeHeartbeat(frames[0]!)).toEqual({ customMode: 0x06040000, type: 2, autopilot: 12, baseMode: 157, systemStatus: 4 });
    }
  });

  it("skips a signed frame's 13-byte signature, even one full of magic bytes", () => {
    const w = new MavlinkWriter(1, 1);
    const signed = heartbeat(w, 11);
    signed[2] = 0x01; // MAVLINK_IFLAG_SIGNED, which the checksum covers
    reseal(signed, layout('HEARTBEAT').crcExtra);
    const stream = new Uint8Array([...signed, ...new Uint8Array(13).fill(0xfd), ...heartbeat(w, 12)]);
    for (const chunk of [1, 2, 13, stream.length]) {
      const parser = new MavlinkParser();
      const frames: Frame[] = [];
      for (let i = 0; i < stream.length; i += chunk) frames.push(...parser.push(stream.subarray(i, i + chunk)));
      expect(frames.map((f) => decodeHeartbeat(f).customMode)).toEqual([11, 12]);
      expect(parser.badCrc).toBe(0);
    }
  });

  it('steps over a message it does not know by its length, whatever its payload holds', () => {
    const w = new MavlinkWriter(1, 1);
    const inner = heartbeat(w, 1);
    // A message id outside the table, carrying bytes that would parse as a heartbeat on their own.
    const unknown = new Uint8Array(10 + inner.length + 2);
    unknown.set([0xfd, inner.length, 0, 0, 0, 1, 1, 0x0c, 0x0b, 0x0a], 0);
    unknown.set(inner, 10);
    const parser = new MavlinkParser();
    const frames = parser.push(new Uint8Array([...unknown, ...heartbeat(w, 2)]));
    expect(frames.map((f) => decodeHeartbeat(f).customMode)).toEqual([2]);
    expect(parser.badCrc).toBe(0);
  });

  it('holds a truncated frame until the rest arrives, wherever the split falls', () => {
    const w = new MavlinkWriter(3, 4);
    const v2 = w.commandLong({ command: 400, params: [1] });
    const v1 = v1Frame(MSG.HEARTBEAT, encode('HEARTBEAT', { type: 6 }), 0, 3, 4, layout('HEARTBEAT').crcExtra);
    for (const bytes of [v2, v1]) {
      for (let k = 0; k < bytes.length; k++) {
        const parser = new MavlinkParser();
        expect(parser.push(bytes.subarray(0, k))).toEqual([]);
        const rest = parser.push(bytes.subarray(k));
        expect(rest, `split at ${k}`).toHaveLength(1);
        expect(rest[0]!.sysid).toBe(3);
        expect(parser.badCrc).toBe(0);
      }
    }
  });

  it('waits out a stray magic byte that claims a long frame, then recovers every frame behind it', () => {
    const w = new MavlinkWriter(1, 1);
    // 0xfd, length 255, then a header naming HEARTBEAT: the parser must see 267 bytes to reject it.
    const stray = new Uint8Array([0xfd, 0xff, 0, 0, 0, 1, 1, 0, 0, 0]);
    const parser = new MavlinkParser();
    expect(parser.push(new Uint8Array([...stray, ...heartbeat(w, 0)]))).toEqual([]);
    const more = Array.from({ length: 15 }, (_, k) => heartbeat(w, k + 1));
    const frames = parser.push(new Uint8Array(more.flatMap((b) => [...b])));
    expect(parser.badCrc).toBe(1);
    expect(frames.map((f) => decodeHeartbeat(f).customMode)).toEqual(Array.from({ length: 16 }, (_, k) => k));
  });

  it('keeps payload bytes past the length it knows, as from a newer dialect', () => {
    const bytes = new MavlinkWriter().frame(MSG.HEARTBEAT, new Uint8Array([5, 0, 0, 0, 2, 12, 81, 3, 3, 0xaa, 0xbb, 0xcc]));
    const f = one(bytes);
    expect(f.payload.byteLength).toBe(12);
    expect(f.payload.getUint8(11)).toBe(0xcc);
    expect(decodeHeartbeat(f)).toEqual({ customMode: 5, type: 2, autopilot: 12, baseMode: 81, systemStatus: 3 });
  });
});

describe('MAVLink encoders, read back by the common.xml layout', () => {
  it('HEARTBEAT round-trips, a custom mode with the top bit set included, and says MAVLink version 3', () => {
    const w = new MavlinkWriter();
    const customMode = (4 << 16) | (255 << 24); // negative as a JS int32
    const f = one(w.heartbeat({ type: 13, autopilot: 12, baseMode: 209, customMode, systemStatus: 4 }));
    expect(decodeHeartbeat(f)).toEqual({ customMode: customMode >>> 0, type: 13, autopilot: 12, baseMode: 209, systemStatus: 4 });
    expect(readAll('HEARTBEAT', f.payload).mavlink_version).toBe(3);
  });

  it('COMMAND_LONG fills missing params with zero and targets system 1, component 1 by default', () => {
    const w = new MavlinkWriter(255, 190);
    expect(readAll('COMMAND_LONG', one(w.commandLong({ command: 176, params: [1, 6] })).payload)).toEqual({
      param1: 1,
      param2: 6,
      param3: 0,
      param4: 0,
      param5: 0,
      param6: 0,
      param7: 0,
      command: 176,
      target_system: 1,
      target_component: 1,
      confirmation: 0,
    });
    const f = one(w.commandLong({ command: 400, params: [0, 21196, 0, 0, 0, 0, 0.5], targetSystem: 2, targetComponent: 0, confirmation: 3 }));
    expect(readAll('COMMAND_LONG', f.payload)).toMatchObject({ param2: 21196, param7: 0.5, command: 400, target_system: 2, target_component: 0, confirmation: 3 });
  });

  it("PARAM_SET sends an int32's bit pattern in the float field, a real32 as a float, and at most 16 id characters", () => {
    const w = new MavlinkWriter();
    const int = one(w.paramSet({ id: 'COM_RCL_EXCEPT', value: 4.4, type: 'int32' }));
    expect(readAll('PARAM_SET', int.payload)).toMatchObject({ param_id: 'COM_RCL_EXCEPT', param_type: 6, target_system: 1, target_component: 1 });
    expect(int.payload.getInt32(0, true)).toBe(4);
    expect(int.payload.getFloat32(0, true)).not.toBe(4);

    const real = one(w.paramSet({ id: 'MPC_THR_HOVER', value: 0.405, type: 'real32', targetSystem: 2, targetComponent: 7 }));
    expect(readAll('PARAM_SET', real.payload)).toMatchObject({ param_id: 'MPC_THR_HOVER', param_type: 9, target_system: 2, target_component: 7 });
    expect(real.payload.getFloat32(0, true)).toBeCloseTo(0.405, 6);

    // Sixteen characters fill the field with no terminator; the type byte after it is untouched.
    const full = readAll('PARAM_SET', one(w.paramSet({ id: 'MPC_XY_VEL_P_ACC', value: 4, type: 'real32' })).payload);
    expect(full).toMatchObject({ param_id: 'MPC_XY_VEL_P_ACC', param_type: 9 });
    expect(readAll('PARAM_SET', one(w.paramSet({ id: 'ABCDEFGHIJKLMNOPQRST', value: 1, type: 'real32' })).payload).param_id).toBe('ABCDEFGHIJKLMNOP');
  });

  it('SET_POSITION_TARGET_LOCAL_NED asks for velocity plus a yaw or a yaw rate, in MAV_FRAME_LOCAL_NED', () => {
    // POSITION_TARGET_TYPEMASK: x, y, z ignore (bits 0-2), vx, vy, vz (3-5), accelerations (6-8), yaw (10), yaw rate (11).
    const POS = 0b111;
    const VEL = 0b111000;
    const ACC = 0b111000000;
    const YAW = 1 << 10;
    const YAW_RATE = 1 << 11;
    const w = new MavlinkWriter();
    const read = (t: Parameters<MavlinkWriter['velocityTarget']>[0]): Record<string, Value> => readAll('SET_POSITION_TARGET_LOCAL_NED', one(w.velocityTarget(t)).payload);

    const yaw = read({ timeBootMs: 1234.4, vn: 1.5, ve: -0.5, vd: -1, yaw: 0.25 });
    expect(yaw).toMatchObject({ time_boot_ms: 1234, vx: 1.5, vy: -0.5, vz: -1, yaw: 0.25, yaw_rate: 0, coordinate_frame: 1, target_system: 1, target_component: 1 });
    expect(yaw.type_mask).toBe(POS | ACC | YAW_RATE);
    expect((yaw.type_mask as number) & VEL).toBe(0);
    for (const k of ['x', 'y', 'z', 'afx', 'afy', 'afz']) expect(yaw[k], k).toBe(0);

    const rate = read({ timeBootMs: 5, vn: 0, ve: 2, vd: 0, yawRate: -0.25, targetSystem: 2, targetComponent: 1 });
    expect(rate).toMatchObject({ yaw_rate: -0.25, type_mask: POS | ACC | YAW, target_system: 2 });
    // With neither, PX4 holds heading at zero yaw rate; with both, the yaw wins.
    expect(read({ timeBootMs: 0, vn: 1, ve: 0, vd: 0 })).toMatchObject({ type_mask: POS | ACC | YAW, yaw_rate: 0 });
    expect(read({ timeBootMs: 0, vn: 1, ve: 0, vd: 0, yaw: 1, yawRate: 2 }).type_mask).toBe(POS | ACC | YAW_RATE);
  });

  it('ODOMETRY puts the variances on the position and velocity diagonals and leaves attitude, rates and the rest unknown', () => {
    const w = new MavlinkWriter();
    const o = readAll('ODOMETRY', one(w.odometry({ timeUsec: 99_000_000, pos: [1, 2, -3], vel: [0.5, -0.25, 0.125], posVar: 0.0625, velVar: 0.25 })).payload);
    expect(o).toMatchObject({ time_usec: 99_000_000n, x: 1, y: 2, z: -3, vx: 0.5, vy: -0.25, vz: 0.125 });
    expect(o).toMatchObject({ frame_id: 1, child_frame_id: 1, reset_counter: 0, estimator_type: 3, quality: 100 });
    for (const k of ['rollspeed', 'pitchspeed', 'yawspeed']) expect(o[k], k).toBeNaN();
    expect((o.q as number[]).every(Number.isNaN)).toBe(true);
    // Row-major upper triangle of a 6 x 6 matrix (x, y, z, roll, pitch, yaw).
    const tri = (r: number, c: number): number => r * 6 - (r * (r - 1)) / 2 + (c - r);
    const pose = o.pose_covariance as number[];
    const vel = o.velocity_covariance as number[];
    for (let r = 0; r < 6; r++) {
      for (let c = r; c < 6; c++) {
        const i = tri(r, c);
        if (r === c && r < 3) {
          expect(pose[i]).toBe(0.0625);
          expect(vel[i]).toBe(0.25);
        } else {
          expect(pose[i], `pose ${r},${c}`).toBeNaN();
          expect(vel[i], `vel ${r},${c}`).toBeNaN();
        }
      }
    }
    // A quality of 0 is the last byte, so it is trimmed on the wire and padded back as 0; quality is signed.
    const zero = w.odometry({ timeUsec: 1, pos: [0, 0, 0], vel: [0, 0, 0], posVar: 1, velVar: 1, resetCounter: 7, quality: 0 });
    expect(zero[1]).toBe(232);
    expect(readAll('ODOMETRY', one(zero).payload)).toMatchObject({ reset_counter: 7, quality: 0 });
    expect(readAll('ODOMETRY', one(w.odometry({ timeUsec: 1, pos: [], vel: [], posVar: 1, velVar: 1, quality: -1 })).payload)).toMatchObject({ x: 0, vz: 0, quality: -1 });
  });

  it('HIL_GPS reports no course when nearly still, and never a course of 360.00°', () => {
    const w = new MavlinkWriter();
    const gps = (vn: number, ve: number, id?: number): Record<string, Value> =>
      readAll('HIL_GPS', one(w.hilGps({ timeUsec: 5, latDeg: 47.397742, lonDeg: 8.545594, altM: 488.25, ephCm: 30.4, epvCm: 39.6, vn, ve, vd: -1.5, fixType: 3, satellites: 10, id })).payload);
    const still = gps(0.1, 0.1);
    expect(still).toMatchObject({ lat: 473977420, lon: 85455940, alt: 488250, eph: 30, epv: 40, vel: 14, vd: -150, cog: 65535, fix_type: 3, satellites_visible: 10, id: 0, yaw: 0 });
    expect(gps(0, -2).cog).toBe(27000); // west
    expect(gps(-2, 0).cog).toBe(18000); // south
    expect(gps(1, 1, 2)).toMatchObject({ cog: 4500, vel: 141, vn: 100, ve: 100, id: 2 });
    // A hair west of north rounds to 36000 hundredths, which wraps to 0.
    expect(gps(1, -1e-9).cog).toBe(0);
  });
});

describe('MAVLink decoders, against frames built by the common.xml layout', () => {
  const w = new MavlinkWriter(1, 1);
  const frameOf = (name: keyof typeof MSG, values: Record<string, number | string | number[]>): Frame => one(w.frame(MSG[name], encode(name, values)));

  it('LOCAL_POSITION_NED and ATTITUDE', () => {
    expect(decodeLocalPositionNed(frameOf('LOCAL_POSITION_NED', { time_boot_ms: 123456, x: 1.5, y: -2.25, z: -10, vx: 0.5, vy: 0, vz: -0.125 }))).toEqual({
      timeBootMs: 123456,
      pos: [1.5, -2.25, -10],
      vel: [0.5, 0, -0.125],
    });
    expect(decodeAttitude(frameOf('ATTITUDE', { time_boot_ms: 99, roll: 0.25, pitch: -0.5, yaw: 3, yawspeed: 1 }))).toEqual({ timeBootMs: 99, roll: 0.25, pitch: -0.5, yaw: 3 });
  });

  it('COMMAND_ACK, with and without its extension fields', () => {
    expect(decodeCommandAck(frameOf('COMMAND_ACK', { command: 176, result: 4 }))).toEqual({ command: 176, result: 4 });
    expect(decodeCommandAck(frameOf('COMMAND_ACK', { command: 400, result: 0, progress: 100, result_param2: -7, target_system: 255, target_component: 190 }))).toEqual({
      command: 400,
      result: 0,
    });
  });

  it('STATUSTEXT up to its NUL, or all 50 characters with none, never into the fields after', () => {
    expect(decodeStatusText(frameOf('STATUSTEXT', { severity: 6, text: 'Takeoff detected' }))).toEqual({ severity: 6, text: 'Takeoff detected' });
    const long = 'Preflight Fail: ekf2 missing data, check sensors!!';
    expect(long).toHaveLength(50);
    expect(decodeStatusText(frameOf('STATUSTEXT', { severity: 3, text: long, id: 0x4141, chunk_seq: 0x42 }))).toEqual({ severity: 3, text: long });
    expect(decodeStatusText(frameOf('STATUSTEXT', { severity: 0 }))).toEqual({ severity: 0, text: '' });
  });

  it('EXTENDED_SYS_STATE', () => {
    expect(decodeExtendedSysState(frameOf('EXTENDED_SYS_STATE', { vtol_state: 0, landed_state: 2 }))).toEqual({ landedState: 2 });
    expect(decodeExtendedSysState(frameOf('EXTENDED_SYS_STATE', { vtol_state: 1 }))).toEqual({ landedState: 0 });
  });

  it('PARAM_VALUE: a 16-character id, the type, and the value bits to read as the type says', () => {
    const int = decodeParamValue(frameOf('PARAM_VALUE', { param_id: 'MPC_XY_VEL_P_ACC', param_count: 900, param_index: 12, param_type: 6 }));
    expect(int.id).toBe('MPC_XY_VEL_P_ACC');
    expect(int.type).toBe(6);
    const bits = new Uint8Array(25);
    new DataView(bits.buffer).setInt32(0, 4, true);
    bits.set(encode('PARAM_VALUE', { param_id: 'COM_RCL_EXCEPT', param_count: 900, param_index: 3, param_type: 6 }).subarray(4), 4);
    const rcl = decodeParamValue(one(w.frame(MSG.PARAM_VALUE, bits)));
    expect(rcl).toMatchObject({ id: 'COM_RCL_EXCEPT', type: 6 });
    expect(rcl.raw.byteLength).toBe(4);
    expect(rcl.raw.getInt32(0, true)).toBe(4);
    const hover = decodeParamValue(frameOf('PARAM_VALUE', { param_id: 'MPC_THR_HOVER', param_value: 0.405, param_type: 9 }));
    expect(hover.raw.getFloat32(0, true)).toBeCloseTo(0.405, 6);
  });
});

describe('PX4 mission link', () => {
  const mode = (main: number, sub = 0): number => ((main << 16) | (sub << 24)) >>> 0;

  it("names PX4's main modes and its auto sub modes from the custom mode word", () => {
    const mains: [number, string][] = [
      [1, 'manual'],
      [2, 'altctl'],
      [3, 'posctl'],
      [5, 'acro'],
      [6, 'offboard'],
      [7, 'stabilized'],
      [8, 'rattitude'],
    ];
    for (const [main, name] of mains) expect(px4Mode(mode(main, 3))).toBe(name);
    const autos: [number, string][] = [
      [1, 'auto.ready'],
      [2, 'auto.takeoff'],
      [3, 'auto.loiter'],
      [4, 'auto.mission'],
      [5, 'auto.rtl'],
      [6, 'auto.land'],
      [8, 'auto.follow'],
      [9, 'auto.precland'],
    ];
    for (const [sub, name] of autos) expect(px4Mode(mode(4, sub))).toBe(name);
    expect(px4Mode(mode(4, 7))).toBe('auto.7');
    expect(px4Mode(mode(9))).toBe('mode 9');
    expect(px4Mode(0)).toBe('mode 0');
    // The low 16 bits carry nothing here.
    expect(px4Mode(mode(6) | 0xffff)).toBe('offboard');
  });

  it('reads the mode out of a heartbeat, top bit set or not', () => {
    const w = new MavlinkWriter(1, 1);
    const read = (customMode: number): string => px4Mode(decodeHeartbeat(one(heartbeat(w, customMode))).customMode);
    expect(read(mode(4, 6))).toBe('auto.land');
    expect(read((4 << 16) | (255 << 24))).toBe('auto.255');
    expect(read(mode(6))).toBe('offboard');
  });

  it('lays the shared-memory slots out without overlap, inside the buffers', () => {
    const cmdWidth: Record<keyof typeof CMD, number> = {
      DT: 1,
      VEL: 3,
      YAW_RATE: 1,
      WIND: 3,
      TELEPORT: 1,
      TP_POS: 3,
      TP_VEL: 3,
      THRUST: 4,
      GPS_FIX: 1,
      EV_ON: 1,
      EV_POS: 3,
      EV_VEL: 3,
      EV_POS_VAR: 1,
      EV_VEL_VAR: 1,
      EV_RESET: 1,
    };
    const stWidth: Record<Exclude<keyof typeof ST, 'BASE'>, number> = {
      SIM_TIME: 1,
      POS: 3,
      VEL: 3,
      Q: 4,
      OMEGA: 3,
      SPECIFIC_FORCE: 3,
      ARMED: 1,
      CUSTOM_MODE: 1,
      ON_GROUND: 1,
      MOTORS: 4,
      EKF_POS: 3,
      EKF_VEL: 3,
      LANDED_STATE: 1,
      TIMEOUTS: 1,
      SETPOINTS: 1,
      EV_SENT: 1,
    };
    const owner = new Array<string | undefined>(DATA_LENGTH);
    const claim = (name: string, at: number, width: number, lo: number, hi: number): void => {
      for (let i = at; i < at + width; i++) {
        expect(i, name).toBeGreaterThanOrEqual(lo);
        expect(i, name).toBeLessThan(hi);
        expect(owner[i], `${name} overlaps ${owner[i]}`).toBeUndefined();
        owner[i] = name;
      }
    };
    for (const [name, width] of Object.entries(cmdWidth)) claim(`CMD.${name}`, CMD[name as keyof typeof CMD], width, 0, ST.BASE);
    for (const [name, width] of Object.entries(stWidth)) claim(`ST.${name}`, ST[name as keyof typeof stWidth], width, ST.BASE, DATA_LENGTH);
    expect(ST.SIM_TIME).toBe(ST.BASE);

    const words = [CTL.REQ, CTL.ACK, CTL.PHASE, CTL.OP];
    expect(new Set(words).size).toBe(words.length);
    expect(Math.max(...words)).toBeLessThan(CTL.LENGTH);
    expect(new Set(Object.values(PHASE)).size).toBe(Object.keys(PHASE).length);
    expect(new Set(Object.values(OP)).size).toBe(Object.keys(OP).length);
  });
});
