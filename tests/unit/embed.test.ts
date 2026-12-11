// The embed player's pure parts (src/embed): the message API's readers, the flight-log parsers, the live
// request checks and the drawing. The page and the element end to end are tests/e2e/embed.spec.ts.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BASELINES } from '../../src/bench/baselines';
import { HARD_TRACKS, trackTasks } from '../../src/bench/hard';
import { BENCH_TASKS, benchRuns } from '../../src/bench/tasks';
import { flightFromLog, flightFromMessages, isMcap, parseReplay, quatYaw, unflatten } from '../../src/embed/flight';
import { bounds, drawPlayer, fitView, frameAt, poseAt, type PlayerCanvas } from '../../src/embed/flight-view';
import { resolveLive, V3_TASKS } from '../../src/embed/live';
import { embedMessage, EMBED_PROTOCOL, readEmbedCommand, readEmbedEvent } from '../../src/embed/protocol';
import { playerUrl } from '../../src/embed/element';
import { recordBenchFlight } from '../../src/formats/flightLogs';
import { readFlightLog, writeFlightLog, yawPitchRollQuat } from '../../src/formats/mcap';
import { createEnv } from '../../src/sim/env';
import { sourceFromParams } from '../../src/ui/embed/player';

const msg = (body: Record<string, unknown>) => ({ protocol: EMBED_PROTOCOL, v: 1, ...body });

describe('message API', () => {
  it('reads every command and drops unknown fields', () => {
    expect(readEmbedCommand(msg({ type: 'play', extra: 1 }))).toEqual({ type: 'play' });
    expect(readEmbedCommand(msg({ type: 'pause' }))).toEqual({ type: 'pause' });
    expect(readEmbedCommand(msg({ type: 'hello' }))).toEqual({ type: 'hello' });
    expect(readEmbedCommand(msg({ type: 'seek', t: 12.5 }))).toEqual({ type: 'seek', t: 12.5 });
    expect(readEmbedCommand(msg({ type: 'speed', rate: 4 }))).toEqual({ type: 'speed', rate: 4 });
    expect(readEmbedCommand(msg({ type: 'load', source: { kind: 'live', track: 'hard', task: 'large', seed: 93001, pilot: 'nbvp', x: 1 } }))).toEqual({
      type: 'load',
      source: { kind: 'live', track: 'hard', task: 'large', seed: 93001, pilot: 'nbvp' },
    });
    const bytes = new ArrayBuffer(4);
    expect(readEmbedCommand(msg({ type: 'load', source: { kind: 'replay', bytes, name: 'a.mcap' } }))).toEqual({ type: 'load', source: { kind: 'replay', bytes, name: 'a.mcap' } });
  });

  it('refuses other messages and malformed values', () => {
    for (const bad of [
      null,
      'play',
      { type: 'play' },
      { protocol: 'other', v: 1, type: 'play' },
      msg({ v: 0, type: 'play' }),
      msg({ type: 'seek', t: Number.NaN }),
      msg({ type: 'seek', t: Infinity }),
      msg({ type: 'seek' }),
      msg({ type: 'speed', rate: 0 }),
      msg({ type: 'speed', rate: -1 }),
      msg({ type: 'load', source: { kind: 'live', seed: 0 } }),
      msg({ type: 'load', source: { kind: 'live', seed: 1.5 } }),
      msg({ type: 'load', source: { kind: 'live', seed: 2 ** 32 } }),
      msg({ type: 'load', source: { kind: 'live', task: 'x'.repeat(65) } }),
      msg({ type: 'load', source: { kind: 'replay', bytes: 'abc' } }),
      msg({ type: 'load', source: { kind: 'remote', url: 'https://example.com' } }),
      msg({ type: 'eval', code: '1' }),
    ]) {
      expect(readEmbedCommand(bad)).toBeNull();
    }
  });

  it('round-trips events', () => {
    const info = { source: 'live' as const, metadata: { task: 'room' }, duration: 46, complete: true };
    expect(readEmbedEvent(embedMessage({ type: 'ready', ...info }))).toEqual({ type: 'ready', ...info });
    expect(readEmbedEvent(embedMessage({ type: 'ended', ...info, episode: { coverage: 0.9 } }))).toEqual({ type: 'ended', ...info, episode: { coverage: 0.9 } });
    const time = { type: 'time' as const, t: 3, duration: 46, complete: false, playing: true, rate: 2, progress: 0.4 };
    expect(readEmbedEvent(embedMessage(time))).toEqual(time);
    expect(readEmbedEvent(embedMessage({ type: 'error', message: 'x' }))).toEqual({ type: 'error', message: 'x' });
    expect(readEmbedEvent(msg({ type: 'ready', source: 'elsewhere', metadata: {}, duration: 1, complete: true }))).toBeNull();
    expect(readEmbedEvent(msg({ type: 'time', t: 'soon' }))).toBeNull();
  });
});

describe('live requests', () => {
  const sets = { [V3_TASKS]: BENCH_TASKS, ...Object.fromEntries(HARD_TRACKS.map((t) => [t, trackTasks(t)])) };
  const pilots = Object.keys(BASELINES);
  it('fill in the scoreboard defaults', () => {
    expect(resolveLive({ kind: 'live' }, sets, pilots)).toEqual({ track: null, task: 'room', pilot: 'planner', seed: null });
    expect(resolveLive({ kind: 'live', track: 'hard' }, sets, pilots)).toEqual({ track: 'hard', task: 'large', pilot: 'planner', seed: null });
  });
  it('say what would work', () => {
    expect(() => resolveLive({ kind: 'live', task: 'apartments' }, sets, pilots)).toThrow(/room, hard, dark, fast, floors, quad\./);
    expect(() => resolveLive({ kind: 'live', track: 'nope' }, sets, pilots)).toThrow(/Unknown track "nope"\. Tracks: hard, return/);
    expect(() => resolveLive({ kind: 'live', pilot: 'mine' }, sets, pilots)).toThrow(/Unknown pilot "mine"\. Built-in pilots: planner,/);
  });
});

describe('player links', () => {
  const here = 'https://example.org/frontier-fly/embed.html';
  it('fly live by default', () => {
    expect(sourceFromParams(new URLSearchParams(''), here)).toEqual({ kind: 'live' });
    expect(sourceFromParams(new URLSearchParams('track=hard&task=large&seed=93001&pilot=planner-view'), here)).toEqual({ kind: 'live', track: 'hard', task: 'large', seed: 93001, pilot: 'planner-view' });
  });
  it('ignore unreadable values', () => {
    expect(sourceFromParams(new URLSearchParams('seed=-3&task=<b>&pilot=a%20b'), here)).toEqual({ kind: 'live' });
  });
  it('play same-site replays only', () => {
    expect(sourceFromParams(new URLSearchParams('replay=logs/a.mcap'), here)).toEqual({ kind: 'url', url: 'https://example.org/frontier-fly/logs/a.mcap' });
    expect(() => sourceFromParams(new URLSearchParams('replay=https://evil.example/a.mcap'), here)).toThrow(/on this site/);
    expect(() => sourceFromParams(new URLSearchParams('replay=//evil.example/a.mcap'), here)).toThrow(/on this site/);
  });
  it('wait for the host', () => {
    expect(sourceFromParams(new URLSearchParams('wait=1'), here)).toBeNull();
  });
  it('are built from element attributes', () => {
    const js = 'https://alexnieves-cs.github.io/frontier-fly/embed.js';
    expect(playerUrl(js, {})).toBe('https://alexnieves-cs.github.io/frontier-fly/embed.html');
    expect(playerUrl(js, { track: 'hard', task: 'large', seed: '93001', speed: '4', paused: '', controls: 'none' })).toBe(
      'https://alexnieves-cs.github.io/frontier-fly/embed.html?track=hard&task=large&seed=93001&speed=4&paused=1&controls=0',
    );
    expect(playerUrl(js, { src: 'x.mcap', task: 'room' })).toBe('https://alexnieves-cs.github.io/frontier-fly/embed.html?wait=1');
    expect(playerUrl(js, { paused: 'false' })).toBe('https://alexnieves-cs.github.io/frontier-fly/embed.html');
  });
});

describe('flight logs', () => {
  it('play back exactly what a bench flight recorded, episode included', async () => {
    const env = await createEnv();
    const taskIndex = BENCH_TASKS.findIndex((t) => t.id === 'room');
    const run = benchRuns('test', taskIndex)[0]!;
    const streamed: number[] = [];
    const rec = recordBenchFlight(env, BENCH_TASKS[taskIndex]!, run, BASELINES.planner!(), { onFrame: (f) => streamed.push(f.t) });
    env.dispose();
    expect(streamed).toEqual(rec.log.frames.map((f) => f.t));

    // The committed scoreboard flight.
    const committed = JSON.parse(readFileSync('bench/results/planner.json', 'utf8')) as { episodes: Record<string, unknown>[] };
    const expected = committed.episodes.find((e) => e.task === 'room' && e.seed === run.seed)!;
    expect(JSON.parse(JSON.stringify(rec.episode))).toEqual(expected);

    const bytes = await writeFlightLog(rec.log);
    expect(isMcap(bytes)).toBe(true);
    const read = await readFlightLog(bytes);
    const fromMcap = flightFromMessages(read.messages, read.metadata);
    expect(fromMcap.frames.map((f) => f.pos)).toEqual(rec.log.frames.map((f) => f.pos));
    expect(fromMcap.frames.map((f) => f.t)).toEqual(rec.log.frames.map((f) => f.t));
    expect(fromMcap.frames[3]!.yaw).toBeCloseTo(rec.log.frames[3]!.yaw!, 12);
    expect(fromMcap.frames[3]!.scan).toEqual(rec.log.frames[3]!.scan);
    expect(fromMcap.boxes.length).toBe(rec.log.boxes!.length);
    expect(fromMcap.metadata.seed).toBe(String(run.seed));
    expect(fromMcap.episode).toEqual(expected);
    expect(fromMcap.log.map((e) => e.message)).toEqual(rec.log.log!.map((e) => e.message));

    const fromJson = flightFromLog(JSON.parse(JSON.stringify(rec.log)));
    const kept = (f: { t: number; pos: readonly number[]; yaw?: number; scan?: readonly number[]; progress?: number }) => ({ t: f.t, pos: [...f.pos], yaw: f.yaw, scan: f.scan && [...f.scan], progress: f.progress });
    expect(fromJson.frames.map(kept)).toEqual(rec.log.frames.map(kept));
    expect(fromJson.episode).toEqual(expected);
    expect((await parseReplay(bytes)).frames.length).toBe(rec.log.frames.length);
    expect((await parseReplay(new TextEncoder().encode(JSON.stringify(rec.log)))).frames.length).toBe(rec.log.frames.length);
  }, 60_000);

  it('refuse what is not a flight log, saying so', async () => {
    await expect(parseReplay(new TextEncoder().encode('hello'))).rejects.toThrow(/neither an MCAP flight log nor/);
    await expect(parseReplay(new TextEncoder().encode('{"frames":[]}'))).rejects.toThrow(/no frames/);
    await expect(parseReplay(new TextEncoder().encode('[1,2]'))).rejects.toThrow(/not a flight log/);
    await expect(parseReplay(new Uint8Array([0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 1, 2, 3]))).rejects.toThrow(/could not be read/);
  });

  it('skip malformed samples and boxes', () => {
    const f = flightFromLog({
      frames: [{ t: 1, pos: [1, 2, 3] }, { t: 'x', pos: [0, 0, 0] }, { t: 0, pos: [0, 0, Infinity] }, { t: 0, pos: [0, 0, 1] }],
      boxes: [{ center: [0, 0, 1], size: [1, 1, 2], color: [1, 0, 0, 1] }, { center: [0, 0], size: [1, 1, 1] }],
      metadata: { pilot: 'p', n: 3 },
    });
    expect(f.frames.map((x) => x.t)).toEqual([0, 1]);
    expect(f.boxes).toHaveLength(1);
    expect(f.metadata).toEqual({ pilot: 'p' });
  });

  it('unflatten dotted metadata without touching prototypes', () => {
    expect(unflatten({ a: '1', 'b.c': '"x"', 'b.d': 'null', e: 'plain' })).toEqual({ a: 1, b: { c: 'x', d: null }, e: 'plain' });
    const polluted = unflatten({ '__proto__.bad': '1', 'x.constructor': '2' });
    expect(({} as Record<string, unknown>).bad).toBeUndefined();
    expect(polluted).toEqual({});
  });

  it('read headings back from quaternions', () => {
    for (const yaw of [0, 0.5, -2, 3]) expect(quatYaw(yawPitchRollQuat(yaw))).toBeCloseTo(yaw, 12);
  });
});

describe('drawing', () => {
  const frames = [
    { t: 0, pos: [0, 0, 1] as [number, number, number], yaw: 0 },
    { t: 1, pos: [2, 0, 1] as [number, number, number], yaw: Math.PI / 2, scan: [1, 1] },
    { t: 2, pos: [2, 2, 1] as [number, number, number], yaw: Math.PI / 2 },
  ];
  it('finds and interpolates the pose', () => {
    expect(frameAt(frames, -1)).toBe(-1);
    expect(frameAt(frames, 1.5)).toBe(1);
    expect(frameAt(frames, 9)).toBe(2);
    const p = poseAt(frames, 0.5)!;
    expect(p.pos).toEqual([1, 0, 1]);
    expect(p.yaw).toBeCloseTo(Math.PI / 4);
  });
  it('fits the flight into the canvas and draws it', () => {
    const flight = { boxes: [{ center: [1, 1, 1.5] as const, size: [4, 0.2, 3] as const, color: [0.6, 0.6, 0.6, 1] as const }], frames, log: [], scan: { startAngle: 0, angleStep: Math.PI, maxRange: 5 }, metadata: {}, episode: null };
    const b = bounds(flight);
    expect(b).toEqual({ x0: -1, y0: 0, x1: 3, y1: 2 });
    const view = fitView(b, 200, 100, 10);
    expect(view.ox + b.x0 * view.scale).toBeGreaterThanOrEqual(10);
    expect(view.ox + b.x1 * view.scale).toBeLessThanOrEqual(190);
    const calls: string[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (target, key) => (key in target ? target[key as string] : (...args: unknown[]) => calls.push(`${String(key)}(${args.length})`)),
      set: (target, key, value) => ((target[key as string] = value), true),
    }) as unknown as PlayerCanvas;
    drawPlayer(ctx, flight, 1.5, view, 200, 100, 2);
    expect(calls[0]).toBe('setTransform(6)');
    expect(calls.filter((c) => c.startsWith('fillRect')).length).toBeGreaterThan(2);
    expect(calls).toContain('closePath(0)');
  });
});
