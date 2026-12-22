/**
 * The three MAVLink messages ArduPilot needs indoors that src/px4/mavlink.ts does not write: where the
 * estimator's origin is on the globe (without GNSS nobody else can say), and external vision as
 * ArduPilot takes it, position and speed apart. Layouts and CRC_EXTRA are common.xml's.
 */
import { crcAccumulate } from '../../px4/mavlink';

export const ARDUPILOT_MSG = { SET_GPS_ORIGIN: 48, VISION_POSITION_ESTIMATE: 102, VISION_SPEED_ESTIMATE: 103 } as const;

/** One MAVLink 2 frame. */
export function mavlink2(msgid: number, crcExtra: number, payload: Uint8Array, seq: number, sysid = 255, compid = 190): Uint8Array {
  let len = payload.length;
  while (len > 1 && payload[len - 1] === 0) len--;
  const out = new Uint8Array(12 + len);
  out.set([0xfd, len, 0, 0, seq & 0xff, sysid, compid, msgid & 0xff, (msgid >> 8) & 0xff, (msgid >> 16) & 0xff]);
  out.set(payload.subarray(0, len), 10);
  let crc = 0xffff;
  for (let i = 1; i < 10 + len; i++) crc = crcAccumulate(crc, out[i]!);
  crc = crcAccumulate(crc, crcExtra);
  out[10 + len] = crc & 0xff;
  out[11 + len] = crc >> 8;
  return out;
}

export function setGpsOrigin(o: { latDeg: number; lonDeg: number; altM: number; targetSystem: number; timeUsec: number }, seq: number): Uint8Array {
  const b = new Uint8Array(21);
  const v = new DataView(b.buffer);
  v.setInt32(0, Math.round(o.latDeg * 1e7), true);
  v.setInt32(4, Math.round(o.lonDeg * 1e7), true);
  v.setInt32(8, Math.round(o.altM * 1000), true);
  b[12] = o.targetSystem;
  v.setBigUint64(13, BigInt(Math.round(o.timeUsec)), true);
  return mavlink2(ARDUPILOT_MSG.SET_GPS_ORIGIN, 41, b, seq);
}

/** Position NED from the origin, m, with one variance for all three axes; attitude roll, pitch, yaw, rad. */
export function visionPosition(o: { timeUsec: number; pos: readonly number[]; rpy: readonly number[]; posVar: number; reset: number }, seq: number): Uint8Array {
  const b = new Uint8Array(117);
  const v = new DataView(b.buffer);
  v.setBigUint64(0, BigInt(Math.round(o.timeUsec)), true);
  for (let i = 0; i < 3; i++) {
    v.setFloat32(8 + 4 * i, o.pos[i] ?? 0, true);
    v.setFloat32(20 + 4 * i, o.rpy[i] ?? 0, true);
  }
  // Upper triangle of a 6x6 covariance, row by row: the diagonal sits at 0, 6, 11, 15, 18 and 20.
  for (const i of [0, 6, 11]) v.setFloat32(32 + 4 * i, o.posVar, true);
  for (const i of [15, 18, 20]) v.setFloat32(32 + 4 * i, 0.01, true);
  b[116] = o.reset & 0xff;
  return mavlink2(ARDUPILOT_MSG.VISION_POSITION_ESTIMATE, 158, b, seq);
}

/** Velocity NED, m/s. */
export function visionSpeed(o: { timeUsec: number; vel: readonly number[]; velVar: number; reset: number }, seq: number): Uint8Array {
  const b = new Uint8Array(57);
  const v = new DataView(b.buffer);
  v.setBigUint64(0, BigInt(Math.round(o.timeUsec)), true);
  for (let i = 0; i < 3; i++) v.setFloat32(8 + 4 * i, o.vel[i] ?? 0, true);
  for (const i of [0, 4, 8]) v.setFloat32(20 + 4 * i, o.velVar, true);
  b[56] = o.reset & 0xff;
  return mavlink2(ARDUPILOT_MSG.VISION_SPEED_ESTIMATE, 208, b, seq);
}
