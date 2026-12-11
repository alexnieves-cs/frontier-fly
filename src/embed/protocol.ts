// The embed player's message API (docs/EMBED.md): what a page that embeds a flight can send the player, and what
// the player sends back. Both directions travel by window.postMessage between the host page and the player's
// iframe. Every message is a plain object carrying `protocol` and `v`, so neither side mistakes some other
// script's messages for its own. The `<frontier-fly-player>` element (element.ts) speaks it for you; a page that
// embeds the iframe directly can speak it by hand.
//
// A newer player keeps answering version 1 messages: new commands, events and fields can be added, but a field
// is never removed or retyped within a version.

/** The `protocol` value every message carries. */
export const EMBED_PROTOCOL = 'frontier-fly-embed';
/** The `v` value of messages this module writes. */
export const EMBED_PROTOCOL_VERSION = 1;

/** What to fly: a live FrontierBench flight, simulated in the player while you watch. */
export interface EmbedLiveSource {
  kind: 'live';
  /**
   * A scoreboard track (hard, return, drift, sensor, drift-hard, overwatch, integrity, dynamic). Leave out for
   * the original v3 tasks.
   */
  track?: string;
  /**
   * A task of the track: on v3 room, hard, dark, fast, floors or quad (default room; the real-plan task is not
   * offered), on a track one of its tasks (default its first).
   */
  task?: string;
  /** The seed of the flight, 1 to 2^32 - 1. Default: the task's first test seed (the scoreboard's flight). */
  seed?: number;
  /** A built-in pilot (`BASELINES` in frontier-fly/experimental). Default planner. */
  pilot?: string;
}

/** What to play: a recorded flight, as MCAP flight-log bytes (docs/FORMATS.md) or a FlightLog as JSON text. */
export interface EmbedReplaySource {
  kind: 'replay';
  bytes: ArrayBuffer;
  /** A name to show for it, such as the file name. */
  name?: string;
}

export type EmbedSource = EmbedLiveSource | EmbedReplaySource;

/** Messages a host page sends the player. */
export type EmbedCommand =
  /** Start or resume playback. */
  | { type: 'play' }
  | { type: 'pause' }
  /** Jump to this many simulated seconds from take-off (clamped to what has been flown so far). */
  | { type: 'seek'; t: number }
  /** Playback rate, 0.25 to 16 times real time. */
  | { type: 'speed'; rate: number }
  /** Replace the flight on show. */
  | { type: 'load'; source: EmbedSource }
  /** Ask the player to send `ready` again (if it has loaded) and a `time` event: a late host can catch up. */
  | { type: 'hello' };

/** What the player has on show, in `ready` and `ended` events. */
export interface EmbedFlightInfo {
  source: 'live' | 'replay';
  /** The flight log's key-value metadata: pilot, task, seed, kind (bench-flight or mission) and the rest. */
  metadata: Record<string, string>;
  /** Simulated seconds flown so far (a live flight grows until `complete`). */
  duration: number;
  /** True once the whole flight is known: a replay at once, a live flight when its simulation ends. */
  complete: boolean;
}

/** Messages the player sends its host page. */
export type EmbedEvent =
  /** The player has loaded and answers commands. Sent once per flight, and again on `hello`. */
  | ({ type: 'ready' } & EmbedFlightInfo)
  /** Playback position, a few times a second while it changes, and on every play, pause and seek. */
  | { type: 'time'; t: number; duration: number; complete: boolean; playing: boolean; rate: number; progress: number | null }
  /**
   * Playback reached the end of a complete flight. `episode` is the scored FrontierBench episode, field for
   * field as the scoreboard stores it: from the simulation on a live flight, from the log's `episode` metadata
   * on a replay that has it, else null.
   */
  | ({ type: 'ended'; episode: Record<string, unknown> | null } & EmbedFlightInfo)
  /** The flight could not be loaded or flown. The player shows the same message. */
  | { type: 'error'; message: string };

/** A message as it travels: the command or event with the protocol fields on it. */
export type EmbedMessage<T> = T & { protocol: typeof EMBED_PROTOCOL; v: number };

export function embedMessage<T extends EmbedCommand | EmbedEvent>(body: T): EmbedMessage<T> {
  return { protocol: EMBED_PROTOCOL, v: EMBED_PROTOCOL_VERSION, ...body };
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const shortText = (x: unknown, max = 64): x is string => typeof x === 'string' && x.length <= max;

function isProtocol(x: unknown): x is Record<string, unknown> & { protocol: string; v: number } {
  return isObject(x) && x.protocol === EMBED_PROTOCOL && typeof x.v === 'number' && Number.isInteger(x.v) && x.v >= 1;
}

/**
 * The command in a received message, checked field by field, or null for anything else (another script's
 * message, a malformed one, a number that is not finite). Unknown fields are dropped, so the result is safe to
 * act on as typed.
 */
export function readEmbedCommand(data: unknown): EmbedCommand | null {
  if (!isProtocol(data)) return null;
  switch (data.type) {
    case 'play':
    case 'pause':
    case 'hello':
      return { type: data.type };
    case 'seek':
      return finite(data.t) ? { type: 'seek', t: data.t } : null;
    case 'speed':
      return finite(data.rate) && data.rate > 0 ? { type: 'speed', rate: data.rate } : null;
    case 'load': {
      const s = data.source;
      if (!isObject(s)) return null;
      if (s.kind === 'replay') {
        if (!(s.bytes instanceof ArrayBuffer)) return null;
        return { type: 'load', source: { kind: 'replay', bytes: s.bytes, ...(shortText(s.name, 200) ? { name: s.name } : {}) } };
      }
      if (s.kind === 'live') {
        const source: EmbedLiveSource = { kind: 'live' };
        if (s.track !== undefined) {
          if (!shortText(s.track)) return null;
          source.track = s.track;
        }
        if (s.task !== undefined) {
          if (!shortText(s.task)) return null;
          source.task = s.task;
        }
        if (s.pilot !== undefined) {
          if (!shortText(s.pilot)) return null;
          source.pilot = s.pilot;
        }
        if (s.seed !== undefined) {
          if (!finite(s.seed) || !Number.isInteger(s.seed) || s.seed < 1 || s.seed > 0xffff_ffff) return null;
          source.seed = s.seed;
        }
        return { type: 'load', source };
      }
      return null;
    }
    default:
      return null;
  }
}

/** The event in a received message, or null for anything that is not one of the player's events. */
export function readEmbedEvent(data: unknown): EmbedEvent | null {
  if (!isProtocol(data)) return null;
  const info = (): EmbedFlightInfo | null => {
    if ((data.source !== 'live' && data.source !== 'replay') || !isObject(data.metadata) || !finite(data.duration) || typeof data.complete !== 'boolean') return null;
    const metadata: Record<string, string> = {};
    for (const [k, v] of Object.entries(data.metadata)) if (typeof v === 'string') metadata[k] = v;
    return { source: data.source, metadata, duration: data.duration, complete: data.complete };
  };
  switch (data.type) {
    case 'ready': {
      const i = info();
      return i ? { type: 'ready', ...i } : null;
    }
    case 'ended': {
      const i = info();
      if (!i) return null;
      return { type: 'ended', ...i, episode: isObject(data.episode) ? data.episode : null };
    }
    case 'time':
      if (!finite(data.t) || !finite(data.duration) || typeof data.complete !== 'boolean' || typeof data.playing !== 'boolean' || !finite(data.rate)) return null;
      return { type: 'time', t: data.t, duration: data.duration, complete: data.complete, playing: data.playing, rate: data.rate, progress: finite(data.progress) ? data.progress : null };
    case 'error':
      return typeof data.message === 'string' ? { type: 'error', message: data.message.slice(0, 500) } : null;
    default:
      return null;
  }
}
