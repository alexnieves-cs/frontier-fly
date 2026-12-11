// The live-flight request the player hands its worker, and the worker's replies. Checking happens here, on
// plain data, so the unit tests cover it without a worker.
import type { FlightLogBox, FlightLogEntry, FlightLogFrame } from '../formats/mcap';
import type { EmbedLiveSource } from './protocol';

export type LiveRequest = EmbedLiveSource;

export type LiveWorkerMessage =
  | { type: 'start'; boxes: FlightLogBox[]; scan: { startAngle: number; angleStep: number; maxRange: number }; metadata: Record<string, string> }
  | { type: 'frames'; frames: FlightLogFrame[] }
  | { type: 'done'; episode: Record<string, unknown>; log: FlightLogEntry[] }
  | { type: 'error'; message: string };

/** The pilot a live flight uses when none is named. */
export const DEFAULT_LIVE_PILOT = 'planner';
/** The task a live flight uses when none is named. */
export const DEFAULT_LIVE_TASK = 'room';

/** The key of the original v3 tasks in resolveLive's task sets. */
export const V3_TASKS = 'v3';

/**
 * A live request with its defaults filled in, or an error naming what is wrong and what would work. `taskSets`
 * maps each track (and V3_TASKS) to its tasks. Tasks flown on real floor plans need the plan set, which the
 * player does not download, so they are refused.
 */
export function resolveLive(
  req: LiveRequest,
  taskSets: Readonly<Record<string, readonly { id: string; plans?: boolean }[]>>,
  pilots: readonly string[],
): { track: string | null; task: string; pilot: string; seed: number | null } {
  const track = req.track ?? null;
  const tasks = taskSets[track ?? V3_TASKS];
  if (!tasks) throw new Error(`Unknown track "${track}". Tracks: ${Object.keys(taskSets).filter((k) => k !== V3_TASKS).join(', ')}, or none for the v3 tasks.`);
  const flyable = tasks.filter((t) => !t.plans).map((t) => t.id);
  const task = req.task ?? (track ? flyable[0]! : DEFAULT_LIVE_TASK);
  if (!flyable.includes(task)) throw new Error(`Unknown task "${task}"${track ? ` on the ${track} track` : ''}. The player flies: ${flyable.join(', ')}.`);
  const pilot = req.pilot ?? DEFAULT_LIVE_PILOT;
  if (!pilots.includes(pilot)) throw new Error(`Unknown pilot "${pilot}". Built-in pilots: ${pilots.join(', ')}.`);
  const seed = req.seed ?? null;
  if (seed !== null && (!Number.isInteger(seed) || seed < 1 || seed > 0xffff_ffff)) throw new Error(`Seed ${seed} is not a whole number from 1 to 4294967295.`);
  return { track, task, pilot, seed };
}
