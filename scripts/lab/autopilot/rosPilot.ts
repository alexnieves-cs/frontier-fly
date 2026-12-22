/** A ROS 2 node as a crash-test pilot: the engine's thread (src/lab/autopilot/rosProtocol.ts explains the split). */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import { buildSync } from 'esbuild';
import type { BenchContext, BenchPilot } from '../../../src/bench/pilot';
import { DRONE_RADIUS, LIDAR_MAX, POLICY_DT } from '../../../src/shared/constants';
import { flightNotice, labTopics, limitsOf, MAP_EVERY, RANS, RCTL, ROS_DEFAULTS, RPHASE, staticMessages, stepMessages, type RosPilotSettings, type RosStep } from '../../../src/lab/autopilot/rosProtocol';
import { SensedMap } from '../../../src/lab/autopilot/sensedMap';
import { twistToAction } from '../../../src/ros/messages';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export class RosPilotError extends Error {}

export interface RosPilot extends BenchPilot {
  /** Tell the node the flight is over. Call it after each flight. */
  endFlight(): void;
  /** This flight: commands received, and the steps the drone hovered because the node was silent. */
  stats(): { commands: number; silentSteps: number };
  close(): Promise<void>;
}

/** Connect to rosbridge at `url` and return the node behind it as a pilot. */
export async function rosPilot(url: string, name: string, options: Partial<RosPilotSettings> = {}): Promise<RosPilot> {
  const settings: RosPilotSettings = { ...ROS_DEFAULTS, ...options };
  const topics = labTopics(settings.namespace);
  const dir = mkdtempSync(join(tmpdir(), 'ff-lab-ros-'));
  const file = join(dir, 'rosPilot.mjs');
  buildSync({ entryPoints: [join(ROOT, 'src/lab/autopilot/rosPilot.worker.ts')], bundle: true, platform: 'node', format: 'esm', outfile: file, logLevel: 'error' });
  const ctl = new Int32Array(new SharedArrayBuffer(RCTL.LENGTH * 4));
  const answer = new Float64Array(new SharedArrayBuffer(RANS.LENGTH * 8));
  const channel = new MessageChannel();
  const worker = new Worker(file, { workerData: { ctl: ctl.buffer, answer: answer.buffer, port: channel.port2, url, settings }, transferList: [channel.port2], execArgv: [] });
  let crashed: string | null = null;
  worker.on('error', (e: unknown) => {
    crashed = e instanceof Error ? e.message : String(e);
    Atomics.store(ctl, RCTL.PHASE, RPHASE.FAILED);
  });
  const fail = (): never => {
    let why = crashed ?? 'the ROS link stopped';
    for (let m = receiveMessageOnPort(channel.port1); m; m = receiveMessageOnPort(channel.port1)) why = (m.message as { text?: string }).text ?? why;
    throw new RosPilotError(why);
  };
  const close = async () => {
    await worker.terminate();
    channel.port1.close();
    rmSync(dir, { recursive: true, force: true });
  };
  while (Atomics.load(ctl, RCTL.PHASE) === RPHASE.CONNECTING) await new Promise((r) => setTimeout(r, 20));
  if (Atomics.load(ctl, RCTL.PHASE) !== RPHASE.READY) {
    await close();
    let why = `could not reach rosbridge at ${url}`;
    if (crashed) why += `: ${crashed}`;
    throw new RosPilotError(`${why}. Start it with: ros2 launch rosbridge_server rosbridge_websocket_launch.xml`);
  }

  /** Hand the worker one step and block until the node's command is in. */
  const exchange = (step: RosStep): void => {
    const seen = Atomics.load(ctl, RCTL.ACK);
    if (Atomics.load(ctl, RCTL.PHASE) !== RPHASE.READY) fail();
    channel.port1.postMessage(step);
    while (Atomics.load(ctl, RCTL.ACK) === seen) {
      Atomics.wait(ctl, RCTL.ACK, seen, 1000);
      if (Atomics.load(ctl, RCTL.PHASE) !== RPHASE.READY) fail();
    }
  };

  let ctx: BenchContext | null = null;
  let flight = 0;
  let steps = 0;
  /** ROS time never goes back: each flight starts where the last one stopped. */
  let clock = 1;
  let last: { z: number; yaw: number } | null = null;
  let silent = 0;
  let map: SensedMap | null = null;
  let commands0 = 0;
  const action = new Float32Array(4);
  const notice = (state: 'start' | 'end') => ({ topic: topics.flight, msg: { data: JSON.stringify(flightNotice(ctx!, flight, state, DRONE_RADIUS)) } });
  return {
    name,
    reset(c) {
      ctx = c;
      flight++;
      steps = 0;
      silent = 0;
      last = null;
      map = null;
      commands0 = answer[RANS.COMMANDS]!;
    },
    act(_obs, frame) {
      if (!ctx) throw new Error('rosPilot.act before reset');
      const t = clock + steps * POLICY_DT;
      const range = Math.min(LIDAR_MAX, ctx.drone?.lidarRangeM ?? LIDAR_MAX);
      if (settings.map === 'built') {
        map ??= new SensedMap(frame.floorHeight);
        map.integrate(frame.pos, frame.yaw, frame.lidar, range);
      }
      const publish = stepMessages(topics, t, frame, last, range, steps % MAP_EVERY === 0 ? map?.grid(frame.pos[2]) : undefined, settings.scanBeams);
      if (steps === 0) exchange({ kind: 'start', t, publish: [notice('start'), ...staticMessages(topics, t, map !== null), ...publish] });
      else exchange({ kind: 'step', t, publish });
      last = { z: frame.pos[2], yaw: frame.yaw };
      steps++;
      if (answer[RANS.SILENT]) silent++;
      return twistToAction({ linear: { x: answer[RANS.VX], y: answer[RANS.VY], z: answer[RANS.VZ] }, angular: { z: answer[RANS.YAW] } }, limitsOf(ctx), action);
    },
    endFlight() {
      if (!ctx || steps === 0) return;
      const t = clock + steps * POLICY_DT;
      exchange({ kind: 'end', t, publish: [{ topic: topics.clock, msg: { clock: { sec: Math.floor(t), nanosec: Math.round((t % 1) * 1e9) } } }, notice('end')] });
      clock = Math.ceil(t) + 1;
      steps = 0;
    },
    stats: () => ({ commands: answer[RANS.COMMANDS]! - commands0, silentSteps: silent }),
    close,
  };
}
