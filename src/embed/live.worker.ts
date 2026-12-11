/// <reference lib="webworker" />
// Flies one FrontierBench flight for the embed player, off the page's thread, and streams its samples back as
// they are recorded: the building first, then a batch of frames about every simulated second, then the scored
// episode. The flight is recordBenchFlight's, which is runBenchEpisode's untouched, so it is the scoreboard's.
import { BASELINES } from '../bench/baselines';
import { benchEpisodeSetup } from '../bench/run';
import { HARD_TRACKS, trackRuns, trackTasks } from '../bench/hard';
import { BENCH_TASKS, benchRuns } from '../bench/tasks';
import { buildingBoxes, LIDAR_SCAN, recordBenchFlight } from '../formats/flightLogs';
import type { FlightLogFrame } from '../formats/mcap';
import { createEnv } from '../sim/env';
import { resolveLive, V3_TASKS, type LiveRequest, type LiveWorkerMessage } from './live';

const TASK_SETS = { [V3_TASKS]: BENCH_TASKS, ...Object.fromEntries(HARD_TRACKS.map((t) => [t, trackTasks(t)])) };

const post = (m: LiveWorkerMessage) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = async (event: MessageEvent<LiveRequest>) => {
  try {
    const live = resolveLive(event.data, TASK_SETS, Object.keys(BASELINES));
    const hard = live.track ? (live.track as (typeof HARD_TRACKS)[number]) : null;
    const tasks = hard ? trackTasks(hard) : BENCH_TASKS;
    const taskIndex = tasks.findIndex((t) => t.id === live.task);
    const task = tasks[taskIndex]!;
    const seed = live.seed ?? (hard ? trackRuns(hard, 'test', taskIndex) : benchRuns('test', taskIndex))[0]!.seed;
    const run = { seed };
    const pilot = BASELINES[live.pilot]!();
    const metadata: Record<string, string> = { kind: 'bench-flight', ...(hard ? { track: hard } : {}), task: task.id, taskLabel: task.label, seed: String(seed), pilot: pilot.name, pilotId: live.pilot };
    post({ type: 'start', boxes: buildingBoxes(benchEpisodeSetup(task, run).spec), scan: LIDAR_SCAN, metadata });
    const env = await createEnv();
    let batch: FlightLogFrame[] = [];
    const recorded = recordBenchFlight(env, task, run, pilot, {
      onFrame: (f) => {
        batch.push(f);
        if (batch.length >= 10) {
          post({ type: 'frames', frames: batch });
          batch = [];
        }
      },
    });
    if (batch.length) post({ type: 'frames', frames: batch });
    env.dispose();
    post({ type: 'done', episode: JSON.parse(JSON.stringify(recorded.episode)) as Record<string, unknown>, log: [...(recorded.log.log ?? [])] });
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
