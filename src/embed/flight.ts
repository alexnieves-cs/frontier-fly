// The flight a player shows: the building as boxes, the drone's samples and the log, whatever it came from (a
// live simulation, an MCAP flight log, or a FlightLog as JSON). Pure data and parsing: no DOM, no simulator.
import type { FlightLog, FlightLogBox, FlightLogEntry, FlightLogFrame, FlightLogMessage } from '../formats/mcap';

/** A flight on show. `frames` are in time order; a live flight appends to them while it flies. */
export interface EmbedFlight {
  boxes: FlightLogBox[];
  frames: FlightLogFrame[];
  log: FlightLogEntry[];
  /** The lidar's geometry when frames carry `scan`. */
  scan: { startAngle: number; angleStep: number; maxRange: number } | null;
  metadata: Record<string, string>;
  /** The scored episode, when known (a live flight's result, or a log's `episode` metadata). */
  episode: Record<string, unknown> | null;
}

/** Most samples and boxes a player accepts from a file: a 30-minute flight at 20 Hz, a large campus. */
export const MAX_FRAMES = 40_000;
export const MAX_BOXES = 60_000;

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

function vec3(x: unknown): [number, number, number] | null {
  if (Array.isArray(x)) {
    if (x.length !== 3) return null;
    const [a, b, c] = x.map(num);
    return a !== null && b !== null && c !== null && a !== undefined && b !== undefined && c !== undefined ? [a, b, c] : null;
  }
  if (!isObject(x)) return null;
  const a = num(x.x);
  const b = num(x.y);
  const c = num(x.z);
  return a !== null && b !== null && c !== null ? [a, b, c] : null;
}

/** Heading (rotation about z) of a unit quaternion. */
export function quatYaw(q: unknown): number {
  if (!isObject(q)) return 0;
  const x = num(q.x) ?? 0;
  const y = num(q.y) ?? 0;
  const z = num(q.z) ?? 0;
  const w = num(q.w) ?? 1;
  return Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
}

/** Turn a flat key-value record of JSON values (MCAP `episode` metadata) back into an object. */
export function unflatten(flat: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, text] of Object.entries(flat)) {
    let value: unknown = text;
    try {
      value = JSON.parse(text);
    } catch {
      // A plain string value is stored as is.
    }
    const parts = key.split('.');
    // A key that names an object's prototype is skipped whole: it can only be an attempt to pollute one.
    if (parts.some((p) => p === '__proto__' || p === 'constructor' || p === 'prototype')) continue;
    let at = out;
    for (const p of parts.slice(0, -1)) {
      if (!isObject(at[p])) at[p] = {};
      at = at[p] as Record<string, unknown>;
    }
    at[parts[parts.length - 1]!] = value;
  }
  return out;
}

const LEVELS: Record<number, FlightLogEntry['level']> = { 1: 'debug', 2: 'info', 3: 'warning', 4: 'error', 5: 'error' };

/** A flight from the messages and metadata `readFlightLog` returns for an MCAP flight log. */
export function flightFromMessages(messages: readonly FlightLogMessage[], metadata: Record<string, Record<string, string>>): EmbedFlight {
  const boxes: FlightLogBox[] = [];
  const frames: FlightLogFrame[] = [];
  const log: FlightLogEntry[] = [];
  let scan: EmbedFlight['scan'] = null;
  const poses: FlightLogFrame[] = [];
  const scans = new Map<bigint, number[]>();
  for (const m of messages) {
    const d = m.data;
    if (!isObject(d)) continue;
    const t = Number(m.logTime) / 1e9;
    if (m.topic === '/scene' && Array.isArray(d.entities)) {
      for (const e of d.entities) {
        if (!isObject(e) || !Array.isArray(e.cubes)) continue;
        for (const c of e.cubes) {
          if (!isObject(c) || !isObject(c.pose) || boxes.length >= MAX_BOXES) continue;
          const center = vec3(c.pose.position);
          const size = vec3(c.size);
          if (!center || !size) continue;
          const col = isObject(c.color) ? c.color : {};
          boxes.push({ center, size, color: [num(col.r) ?? 0.6, num(col.g) ?? 0.6, num(col.b) ?? 0.6, num(col.a) ?? 1], yaw: quatYaw(c.pose.orientation) });
        }
      }
    } else if (m.topic === '/state' && frames.length < MAX_FRAMES) {
      const x = num(d.x);
      const y = num(d.y);
      const z = num(d.z);
      if (x === null || y === null || z === null) continue;
      const f: FlightLogFrame = { t: num(d.t) ?? t, pos: [x, y, z] };
      const yaw = num(d.yaw);
      if (yaw !== null) f.yaw = yaw;
      if (typeof d.phase === 'string') f.phase = d.phase.slice(0, 64);
      const progress = num(d.progress);
      if (progress !== null) f.progress = progress;
      frames.push(f);
    } else if (m.topic === '/pose' && isObject(d.pose) && poses.length < MAX_FRAMES) {
      const pos = vec3(d.pose.position);
      if (pos) poses.push({ t, pos, yaw: quatYaw(d.pose.orientation) });
    } else if (m.topic === '/scan' && Array.isArray(d.ranges)) {
      const ranges = d.ranges.map((r) => num(r) ?? 0).slice(0, 4096);
      scans.set(m.logTime, ranges);
      if (!scan) {
        const start = num(d.start_angle) ?? 0;
        const end = num(d.end_angle) ?? start;
        scan = { startAngle: start, angleStep: ranges.length > 1 ? (end - start) / (ranges.length - 1) : 0, maxRange: Math.max(0, ...ranges) };
      }
    } else if (m.topic === '/log' && typeof d.message === 'string' && log.length < 10_000) {
      log.push({ t, level: LEVELS[num(d.level) ?? 2] ?? 'info', message: d.message.slice(0, 500) });
    }
  }
  // A log without /state still has /pose (positions and heading).
  const out = frames.length ? frames : poses;
  if (scans.size && out.length) {
    for (const f of out) {
      const r = scans.get(BigInt(Math.round(f.t * 1e9)));
      if (r) f.scan = r;
    }
  }
  const meta = metadata['frontier-fly'] ?? {};
  // The lidar's real maximum range comes from the bench log's known geometry when the metadata says so.
  return { boxes, frames: out, log, scan, metadata: { ...meta }, episode: metadata.episode ? unflatten(metadata.episode) : null };
}

/** A flight from a FlightLog object (the shape `writeFlightLog` takes), checked field by field. */
export function flightFromLog(value: unknown): EmbedFlight {
  if (!isObject(value) || !Array.isArray(value.frames)) throw new Error('This file is not a flight log: it has no frames.');
  const frames: FlightLogFrame[] = [];
  for (const f of value.frames.slice(0, MAX_FRAMES)) {
    if (!isObject(f)) continue;
    const t = num(f.t);
    const pos = vec3(f.pos);
    if (t === null || !pos) continue;
    const out: FlightLogFrame = { t, pos };
    const yaw = num(f.yaw);
    if (yaw !== null) out.yaw = yaw;
    const progress = num(f.progress);
    if (progress !== null) out.progress = progress;
    if (typeof f.phase === 'string') out.phase = f.phase.slice(0, 64);
    if (Array.isArray(f.scan)) out.scan = f.scan.slice(0, 4096).map((r) => num(r) ?? 0);
    frames.push(out);
  }
  const boxes: FlightLogBox[] = [];
  for (const b of Array.isArray(value.boxes) ? value.boxes.slice(0, MAX_BOXES) : []) {
    if (!isObject(b)) continue;
    const center = vec3(b.center);
    const size = vec3(b.size);
    const c = Array.isArray(b.color) ? b.color.map((v) => num(v) ?? 1) : [0.6, 0.6, 0.6, 1];
    if (center && size) boxes.push({ center, size, color: [c[0] ?? 0.6, c[1] ?? 0.6, c[2] ?? 0.6, c[3] ?? 1], yaw: num(b.yaw) ?? 0 });
  }
  const log: FlightLogEntry[] = [];
  for (const e of Array.isArray(value.log) ? value.log.slice(0, 10_000) : []) {
    if (isObject(e) && num(e.t) !== null && typeof e.message === 'string') {
      const level = e.level === 'debug' || e.level === 'warning' || e.level === 'error' ? e.level : 'info';
      log.push({ t: e.t as number, level, message: e.message.slice(0, 500) });
    }
  }
  const metadata: Record<string, string> = {};
  if (isObject(value.metadata)) for (const [k, v] of Object.entries(value.metadata)) if (typeof v === 'string') metadata[k] = v.slice(0, 200);
  let scan: EmbedFlight['scan'] = null;
  if (isObject(value.scan)) {
    const s = value.scan;
    if (num(s.startAngle) !== null && num(s.angleStep) !== null && num(s.maxRange) !== null) scan = { startAngle: s.startAngle as number, angleStep: s.angleStep as number, maxRange: s.maxRange as number };
  }
  const extra = isObject(value.extraMetadata) && isObject(value.extraMetadata.episode) ? (value.extraMetadata.episode as Record<string, string>) : null;
  frames.sort((a, b) => a.t - b.t);
  return { boxes, frames, log, scan, metadata, episode: extra ? unflatten(Object.fromEntries(Object.entries(extra).filter(([, v]) => typeof v === 'string'))) : null };
}

/** True when the bytes start with MCAP's magic (0x89 "MCAP"). */
export function isMcap(bytes: Uint8Array): boolean {
  return bytes.length >= 5 && bytes[0] === 0x89 && bytes[1] === 0x4d && bytes[2] === 0x43 && bytes[3] === 0x41 && bytes[4] === 0x50;
}

/** Most bytes a player reads from a replay file. */
export const MAX_REPLAY_BYTES = 64 * 1024 * 1024;

/** Parse replay bytes: an MCAP flight log, or a FlightLog as JSON. Loads the MCAP reader only when needed. */
export async function parseReplay(bytes: Uint8Array): Promise<EmbedFlight> {
  if (bytes.byteLength > MAX_REPLAY_BYTES) throw new Error(`This file is ${(bytes.byteLength / 1048576).toFixed(0)} MB; the player reads flight logs up to 64 MB.`);
  if (isMcap(bytes)) {
    const { readFlightLog } = await import('../formats/mcap');
    let read;
    try {
      read = await readFlightLog(bytes);
    } catch (error) {
      throw new Error(`This MCAP file could not be read: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    const flight = flightFromMessages(read.messages, read.metadata);
    if (!flight.frames.length) throw new Error('This MCAP file has no /state or /pose messages to play.');
    return flight;
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('This file is neither an MCAP flight log nor a flight log as JSON.');
  }
  const flight = flightFromLog(value);
  if (!flight.frames.length) throw new Error('This flight log has no frames to play.');
  return flight;
}

/** A FlightLog's parts as an EmbedFlight, for a log made in this process (no checking needed). */
export function flightOf(log: FlightLog, episode: Record<string, unknown> | null = null): EmbedFlight {
  return { boxes: [...(log.boxes ?? [])], frames: [...log.frames], log: [...(log.log ?? [])], scan: log.scan ?? null, metadata: { ...log.metadata }, episode };
}
