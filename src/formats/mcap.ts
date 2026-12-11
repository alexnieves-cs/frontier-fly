// Flight logs as MCAP (https://mcap.dev), the log format Foxglove opens directly (docs/FORMATS.md).
//
// Every channel is JSON with a JSON Schema, and the robot-facing ones use Foxglove's well-known schema names
// (foxglove.FrameTransform, foxglove.PoseInFrame, foxglove.LaserScan, foxglove.SceneUpdate, foxglove.Log), so
// Foxglove's 3D, plot, log and raw-message panels show a flight with no layout work. The frames are ROS-style:
// `world` is the sim frame (x east, y north, z up, metres) and `base_link` is the drone (x forward, z up).
// Times are simulated seconds from take-off (log time 0 is take-off, shown by Foxglove as 1970-01-01).
//
// The bytes are deterministic: the same flight writes the same file on every machine (the trigonometry is
// src/shared/fdlibm.ts, as in the simulator), so a log can be checked into a test.
import { McapIndexedReader, McapWriter, TempBuffer } from '@mcap/core';
import * as fdlibm from '../shared/fdlibm';

/** Version of the channel layout below. A new channel or field is not a new version. */
export const FLIGHT_LOG_VERSION = 1;

/** One sample of the flight, in the sim frame. */
export interface FlightLogFrame {
  /** Simulated seconds since take-off. */
  t: number;
  pos: readonly [number, number, number];
  vel?: readonly [number, number, number];
  /** Heading, radians, counter-clockwise from +x (east). Absent: the log holds positions only. */
  yaw?: number;
  roll?: number;
  pitch?: number;
  /** Horizontal lidar ranges, metres, at FlightLog.scan's angles. */
  scan?: readonly number[];
  /** What the drone was doing (a mission phase). */
  phase?: string;
  /** The task's running score so far (0 to 1), on bench flights. */
  progress?: number;
}

/** An axis-aligned box in the world frame: a wall run, a floor slab, a piece of furniture. */
export interface FlightLogBox {
  center: readonly [number, number, number];
  size: readonly [number, number, number];
  /** Linear RGBA, 0 to 1. */
  color: readonly [number, number, number, number];
  /** Rotation about z, radians. */
  yaw?: number;
}

export interface FlightLogEntry {
  t: number;
  level: 'debug' | 'info' | 'warning' | 'error';
  message: string;
}

/** What a flight log is written from. */
export interface FlightLog {
  frames: readonly FlightLogFrame[];
  /** The lidar's geometry, when frames carry `scan`. */
  scan?: { startAngle: number; angleStep: number; maxRange: number };
  /** The static scene (the building), published once at take-off. */
  boxes?: readonly FlightLogBox[];
  log?: readonly FlightLogEntry[];
  /** Key-value records about the flight (pilot, track, task, seed, version, score): MCAP metadata named `frontier-fly`. */
  metadata?: Readonly<Record<string, string>>;
  /** Extra metadata records, by name (MCAP metadata). */
  extraMetadata?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** The channels a flight log can hold, topic to schema name. */
export const FLIGHT_LOG_CHANNELS = {
  '/tf': 'foxglove.FrameTransform',
  '/pose': 'foxglove.PoseInFrame',
  '/path': 'foxglove.PosesInFrame',
  '/scan': 'foxglove.LaserScan',
  '/scene': 'foxglove.SceneUpdate',
  '/log': 'foxglove.Log',
  '/state': 'frontierfly.FlightState',
} as const;

const time = { type: 'object', properties: { sec: { type: 'integer', minimum: 0 }, nsec: { type: 'integer', minimum: 0, maximum: 999999999 } } };
const vec3 = { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' } } };
const quat = { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' }, w: { type: 'number' } } };
const pose = { type: 'object', properties: { position: vec3, orientation: quat } };
const color = { type: 'object', properties: { r: { type: 'number' }, g: { type: 'number' }, b: { type: 'number' }, a: { type: 'number' } } };

/** JSON Schemas for each channel: the fields of Foxglove's schemas that these logs fill, and our own state. */
const SCHEMAS: Record<string, object> = {
  'foxglove.FrameTransform': {
    title: 'foxglove.FrameTransform',
    type: 'object',
    properties: { timestamp: time, parent_frame_id: { type: 'string' }, child_frame_id: { type: 'string' }, translation: vec3, rotation: quat },
  },
  'foxglove.PoseInFrame': { title: 'foxglove.PoseInFrame', type: 'object', properties: { timestamp: time, frame_id: { type: 'string' }, pose } },
  'foxglove.PosesInFrame': { title: 'foxglove.PosesInFrame', type: 'object', properties: { timestamp: time, frame_id: { type: 'string' }, poses: { type: 'array', items: pose } } },
  'foxglove.LaserScan': {
    title: 'foxglove.LaserScan',
    type: 'object',
    properties: {
      timestamp: time,
      frame_id: { type: 'string' },
      pose,
      start_angle: { type: 'number' },
      end_angle: { type: 'number' },
      ranges: { type: 'array', items: { type: 'number' } },
      intensities: { type: 'array', items: { type: 'number' } },
    },
  },
  'foxglove.SceneUpdate': {
    title: 'foxglove.SceneUpdate',
    type: 'object',
    properties: {
      deletions: { type: 'array', items: { type: 'object' } },
      entities: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            timestamp: time,
            frame_id: { type: 'string' },
            id: { type: 'string' },
            lifetime: time,
            frame_locked: { type: 'boolean' },
            metadata: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' } } } },
            cubes: { type: 'array', items: { type: 'object', properties: { pose, size: vec3, color } } },
            arrows: { type: 'array' },
            spheres: { type: 'array' },
            cylinders: { type: 'array' },
            lines: { type: 'array' },
            triangles: { type: 'array' },
            texts: { type: 'array' },
            models: { type: 'array' },
          },
        },
      },
    },
  },
  'foxglove.Log': {
    title: 'foxglove.Log',
    type: 'object',
    properties: {
      timestamp: time,
      level: { type: 'integer', description: '1 debug, 2 info, 3 warning, 4 error, 5 fatal' },
      message: { type: 'string' },
      name: { type: 'string' },
      file: { type: 'string' },
      line: { type: 'integer' },
    },
  },
  'frontierfly.FlightState': {
    title: 'frontierfly.FlightState',
    description: 'One sample of a frontier-fly flight in the world frame (x east, y north, z up, metres).',
    type: 'object',
    properties: {
      timestamp: time,
      t: { type: 'number', description: 'simulated seconds since take-off' },
      x: { type: 'number' },
      y: { type: 'number' },
      z: { type: 'number' },
      vx: { type: 'number' },
      vy: { type: 'number' },
      vz: { type: 'number' },
      speed: { type: 'number', description: 'horizontal speed, m/s' },
      yaw: { type: 'number', description: 'radians, counter-clockwise from east' },
      phase: { type: 'string' },
      progress: { type: 'number', description: "the task's running score, 0 to 1" },
    },
  },
};

const LOG_LEVEL = { debug: 1, info: 2, warning: 3, error: 4 } as const;

function stamp(t: number): { sec: number; nsec: number } {
  const ns = Math.round(t * 1e9);
  return { sec: Math.floor(ns / 1e9), nsec: ns % 1e9 };
}

const toNs = (t: number) => BigInt(Math.round(t * 1e9));

/** Rotation about z, then y, then x (yaw, pitch, roll), as a quaternion. */
export function yawPitchRollQuat(yaw: number, pitch = 0, roll = 0): { x: number; y: number; z: number; w: number } {
  const cy = fdlibm.cos(yaw / 2);
  const sy = fdlibm.sin(yaw / 2);
  const cp = fdlibm.cos(pitch / 2);
  const sp = fdlibm.sin(pitch / 2);
  const cr = fdlibm.cos(roll / 2);
  const sr = fdlibm.sin(roll / 2);
  return { x: sr * cp * cy - cr * sp * sy, y: cr * sp * cy + sr * cp * sy, z: cr * cp * sy - sr * sp * cy, w: cr * cp * cy + sr * sp * sy };
}

const v3 = (p: readonly [number, number, number]) => ({ x: p[0], y: p[1], z: p[2] });

/**
 * Write a flight log as an indexed, chunked MCAP file. Messages are in time order on each channel; the
 * scene and the whole flown path are published at take-off (time 0) so a viewer shows them from the start.
 */
export async function writeFlightLog(log: FlightLog, library = 'frontier-fly'): Promise<Uint8Array> {
  const buffer = new TempBuffer();
  const writer = new McapWriter({ writable: buffer, useChunks: true, useStatistics: true, useSummaryOffsets: true, useMessageIndex: true, useChunkIndex: true, useMetadataIndex: true });
  await writer.start({ profile: '', library });
  const encoder = new TextEncoder();
  const ids = new Map<string, number>();
  const sequence = new Map<number, number>();
  const channel = async (topic: keyof typeof FLIGHT_LOG_CHANNELS): Promise<number> => {
    const known = ids.get(topic);
    if (known !== undefined) return known;
    const schemaName = FLIGHT_LOG_CHANNELS[topic];
    const schemaId = await writer.registerSchema({ name: schemaName, encoding: 'jsonschema', data: encoder.encode(JSON.stringify(SCHEMAS[schemaName])) });
    const id = await writer.registerChannel({ topic, schemaId, messageEncoding: 'json', metadata: new Map() });
    ids.set(topic, id);
    return id;
  };
  const messages: { t: number; topic: keyof typeof FLIGHT_LOG_CHANNELS; body: unknown; order: number }[] = [];
  const push = (t: number, topic: keyof typeof FLIGHT_LOG_CHANNELS, body: unknown) => messages.push({ t, topic, body, order: messages.length });

  const t0 = log.frames.length ? log.frames[0]!.t : 0;
  if (log.boxes?.length) {
    push(t0, '/scene', {
      deletions: [],
      entities: [
        {
          timestamp: stamp(t0),
          frame_id: 'world',
          id: 'building',
          lifetime: { sec: 0, nsec: 0 },
          frame_locked: false,
          metadata: [],
          cubes: log.boxes.map((b) => ({ pose: { position: v3(b.center), orientation: yawPitchRollQuat(b.yaw ?? 0) }, size: v3(b.size), color: { r: b.color[0], g: b.color[1], b: b.color[2], a: b.color[3] } })),
          arrows: [],
          spheres: [],
          cylinders: [],
          lines: [],
          triangles: [],
          texts: [],
          models: [],
        },
      ],
    });
  }
  const orientation = (f: FlightLogFrame) => yawPitchRollQuat(f.yaw ?? 0, f.pitch ?? 0, f.roll ?? 0);
  if (log.frames.length) push(t0, '/path', { timestamp: stamp(t0), frame_id: 'world', poses: log.frames.map((f) => ({ position: v3(f.pos), orientation: orientation(f) })) });
  for (const f of log.frames) {
    const ts = stamp(f.t);
    const q = orientation(f);
    push(f.t, '/tf', { timestamp: ts, parent_frame_id: 'world', child_frame_id: 'base_link', translation: v3(f.pos), rotation: q });
    push(f.t, '/pose', { timestamp: ts, frame_id: 'world', pose: { position: v3(f.pos), orientation: q } });
    const state: Record<string, unknown> = { timestamp: ts, t: f.t, x: f.pos[0], y: f.pos[1], z: f.pos[2] };
    if (f.vel) Object.assign(state, { vx: f.vel[0], vy: f.vel[1], vz: f.vel[2], speed: Math.sqrt(f.vel[0] * f.vel[0] + f.vel[1] * f.vel[1]) });
    if (f.yaw !== undefined) state.yaw = f.yaw;
    if (f.phase !== undefined) state.phase = f.phase;
    if (f.progress !== undefined) state.progress = f.progress;
    push(f.t, '/state', state);
    if (f.scan && log.scan) {
      const { startAngle, angleStep } = log.scan;
      push(f.t, '/scan', {
        timestamp: ts,
        frame_id: 'base_link',
        pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
        start_angle: startAngle,
        end_angle: startAngle + angleStep * (f.scan.length - 1),
        ranges: [...f.scan],
        intensities: [],
      });
    }
  }
  for (const e of log.log ?? []) push(e.t, '/log', { timestamp: stamp(e.t), level: LOG_LEVEL[e.level], message: e.message, name: 'frontier-fly', file: '', line: 0 });

  messages.sort((a, b) => a.t - b.t || a.order - b.order);
  for (const m of messages) {
    const channelId = await channel(m.topic);
    const seq = sequence.get(channelId) ?? 0;
    sequence.set(channelId, seq + 1);
    await writer.addMessage({ channelId, sequence: seq, logTime: toNs(m.t), publishTime: toNs(m.t), data: encoder.encode(JSON.stringify(m.body)) });
  }
  if (log.metadata) await writer.addMetadata({ name: 'frontier-fly', metadata: new Map(Object.entries(log.metadata)) });
  for (const [name, md] of Object.entries(log.extraMetadata ?? {})) await writer.addMetadata({ name, metadata: new Map(Object.entries(md)) });
  await writer.end();
  return buffer.get();
}

/** One message read back from a flight log. */
export interface FlightLogMessage {
  topic: string;
  schema: string;
  logTime: bigint;
  data: unknown;
}

/**
 * Read a flight log back: every message (JSON decoded) in log-time order, the metadata records and the
 * library string. Checks the file's indexes and checksums on the way (McapIndexedReader).
 */
export async function readFlightLog(bytes: Uint8Array): Promise<{ library: string; messages: FlightLogMessage[]; metadata: Record<string, Record<string, string>> }> {
  const reader = await McapIndexedReader.Initialize({ readable: new TempBuffer(bytes) });
  const decoder = new TextDecoder();
  const messages: FlightLogMessage[] = [];
  for await (const m of reader.readMessages()) {
    const ch = reader.channelsById.get(m.channelId)!;
    const schema = reader.schemasById.get(ch.schemaId);
    messages.push({ topic: ch.topic, schema: schema?.name ?? '', logTime: m.logTime, data: JSON.parse(decoder.decode(m.data)) });
  }
  const metadata: Record<string, Record<string, string>> = {};
  for await (const md of reader.readMetadata()) metadata[md.name] = Object.fromEntries(md.metadata);
  return { library: reader.header.library, messages, metadata };
}
