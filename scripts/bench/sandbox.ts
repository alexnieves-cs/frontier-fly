// A sandbox for submitted FrontierBench pilots. A TypeScript pilot's module is loaded and run in a worker
// thread (pilot-worker.mjs) with an empty environment; the scorer and the env stay in this thread. A Python
// pilot (pilot.py) runs in a child process with an empty environment, which a worker thread drives
// (pilot-worker-py.mjs, python/frontierfly/_host.py). Both see the same context, observation and frame
// (docs/PILOTS.md).
//
// What it stops: a pilot reading the building it flies, the env's state or the scorer's objects,
// or changing the scorer's code, because none of those live in the worker's heap. The pilot gets a
// copy of the observation and the sensor frame each step and returns four numbers.
//
// What it does not stop: the test seeds are public, so a pilot can still be written around answers
// worked out offline, and a worker can still read files. A maintainer reads every entry's code.
//
// `act` is synchronous in the bench, so the two threads talk over shared memory: the scorer copies
// the step in, wakes the worker and waits (Atomics) for the action.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import { resolve } from 'node:path';
import type { BenchContext, BenchPilot } from '../../src/bench/pilot';
import type { SensorFrame } from '../../src/sim/sensorPlanner';

const META = { speedH: 0, maxSteps: 1, dynamics: 2, cells: 3, hasOccupied: 4, vw: 5, vd: 6, floors: 7, floorHeight: 8, pos: 9, yaw: 12, lidarLen: 13, alt: 14, hasVel: 15, vel: 16, obsLen: 18, hasPerson: 19, person: 20, personRange: 23, personBearing: 24, hasHealth: 25, healthOk: 26, sigmaM: 27, sigmaMapM: 28, sigmaYaw: 29, healthState: 30, home: 31, personTask: 32, stairs: 33, dynamicTask: 34, hasDrone: 35, droneRadius: 36, droneLidar: 37, droneSpeedV: 38, droneYawRate: 39, droneIdLen: 40 } as const;
const META_LEN = 48;
/** Bytes for the drone's id (UTF-8), the one piece of text in a step record. */
const TEXT_CAP = 512;
const HEALTH_STATES = ['tracking', 'degraded', 'lost'] as const;
const CMD = { reset: 1, act: 2, quit: 3 } as const;
const OBS_CAP = 1 << 14;
const LIDAR_CAP = 1 << 12;
const GRID_CAP = 1 << 21;
/** A pilot gets this long to load, and this long for any one step, before the run fails. */
const LOAD_MS = 120_000;
const STEP_MS = 30_000;

/**
 * The Python a pilot.py runs under: FRONTIER_FLY_PYTHON when set (a venv's python, say), else python3
 * (python on Windows). It needs numpy and frontierfly's dependencies; the package itself comes from python/.
 */
export function pythonCommand(): string {
  return process.env.FRONTIER_FLY_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
}

/** The pilot's own code failed (or could not be started): not a bug in the scorer. `setup` when its Python could not run it. */
export class PilotError extends Error {
  override name = 'PilotError';
  constructor(
    message: string,
    readonly setup = false,
  ) {
    super(message);
  }
}

/** Where the Python host package is: beside the CLI bundle (dist-cli/python), else this checkout's python/. */
function pythonPath(): string {
  const beside = fileURLToPath(new URL('./python', import.meta.url));
  return existsSync(beside) ? beside : resolve(fileURLToPath(new URL('../../python', import.meta.url)));
}

export interface SandboxedPilot extends BenchPilot {
  /** Stop the worker. The pilot cannot be used afterwards. */
  close(): Promise<void>;
}

export interface SandboxOptions {
  stepMs?: number;
  loadMs?: number;
  /** Seconds of thinking a pilot gets over all its steps, in ms; without it only single steps are limited. */
  budgetMs?: number;
  /**
   * The command that runs the pilot instead of this machine's Python: anything that speaks the pilot's wire format
   * (docs/PILOTS.md) on stdin and stdout, such as a container (scripts/blind/container.ts). `stop` must end it
   * whatever state it is in; what it prints is dropped unless `show` is set.
   */
  host?: { command: string; args: string[]; stop: () => void; show?: boolean };
}

export async function sandboxedPilot(file: string, opts: SandboxOptions = {}): Promise<SandboxedPilot> {
  const stepMs = opts.stepMs ?? STEP_MS;
  const loadMs = opts.loadMs ?? LOAD_MS;
  let budget = opts.budgetMs ?? Infinity;
  const ctrlBuf = new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT);
  const metaBuf = new SharedArrayBuffer(META_LEN * Float64Array.BYTES_PER_ELEMENT);
  const textBuf = new SharedArrayBuffer(TEXT_CAP);
  const text = new Uint8Array(textBuf);
  const obsBuf = new SharedArrayBuffer(OBS_CAP * Float32Array.BYTES_PER_ELEMENT);
  const lidarBuf = new SharedArrayBuffer(LIDAR_CAP * Float64Array.BYTES_PER_ELEMENT);
  const gridBuf = new SharedArrayBuffer(3 * GRID_CAP);
  // Four action numbers, then the pilot's protection level (NaN when it reports none).
  const actionBuf = new SharedArrayBuffer(5 * Float32Array.BYTES_PER_ELEMENT);
  const ctrl = new Int32Array(ctrlBuf);
  const meta = new Float64Array(metaBuf);
  const obsShared = new Float32Array(obsBuf);
  const lidarShared = new Float64Array(lidarBuf);
  const grids = new Uint8Array(gridBuf);
  const action = new Float32Array(actionBuf);
  const { port1, port2 } = new MessageChannel();
  // A Python pilot (pilot.py) runs in a child process the worker drives (pilot-worker-py.mjs); a TypeScript one in the worker itself.
  const python = file.endsWith('.py') || opts.host !== undefined;
  const workerFile = python ? './pilot-worker-py.mjs' : './pilot-worker.mjs';
  const worker = new Worker(fileURLToPath(new URL(workerFile, import.meta.url)), {
    workerData: {
      port: port2,
      file: resolve(file),
      ctrl: ctrlBuf,
      meta: metaBuf,
      obs: obsBuf,
      lidar: lidarBuf,
      grids: gridBuf,
      action: actionBuf,
      text: textBuf,
      layout: { meta: META, metaLen: META_LEN, cmd: CMD, gridCap: GRID_CAP, healthStates: HEALTH_STATES },
      ...(opts.host ? { host: { command: opts.host.command, args: opts.host.args, show: opts.host.show === true } } : python ? { python: pythonCommand(), pythonPath: pythonPath() } : {}),
    },
    transferList: [port2],
    // No secrets, tokens or CI variables reach the pilot.
    env: { PATH: process.env.PATH ?? '', NODE_ENV: process.env.NODE_ENV ?? 'production' },
    resourceLimits: { maxOldGenerationSizeMb: 4096 },
  });
  let dead: Error | null = null;
  worker.on('error', (e) => (dead = e instanceof Error ? e : new Error(String(e))));

  const first = await new Promise<{ ready?: boolean; name?: string; error?: string; pid?: number }>((done) => {
    const timer = setTimeout(() => done({ error: `the pilot did not load within ${loadMs / 1000} s` }), loadMs);
    const settle = (m: { ready?: boolean; name?: string; error?: string; pid?: number }) => {
      clearTimeout(timer);
      done(m);
    };
    port1.once('message', settle);
    worker.once('error', (e) => settle({ error: String(e) }));
    // The worker's last message says why it stopped, and can still be waiting here when the exit is announced.
    worker.once('exit', (code) => settle(receiveMessageOnPort(port1)?.message ?? { error: `the pilot's worker exited with code ${code} while loading` }));
  });
  // A Python pilot's process: stopping the worker does not stop it, so a hang or a close kills it too.
  const childPid = first.pid;
  const killChild = (): void => {
    opts.host?.stop();
    if (childPid === undefined) return;
    try {
      process.kill(childPid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  };
  if (!first.ready) {
    opts.host?.stop();
    await worker.terminate();
    const why = first.error ?? 'the pilot failed to load';
    throw new PilotError(`${file}: ${why}`, /^could not start |^the Python pilot exited|ModuleNotFoundError|^a TypeScript pilot/.test(why));
  }
  // From here the port is read synchronously (receiveMessageOnPort), so it must not keep the loop alive.
  port1.unref();
  worker.unref();

  const call = (cmd: number): void => {
    if (dead) throw dead;
    const before = Atomics.load(ctrl, 1);
    Atomics.store(ctrl, 3, cmd);
    Atomics.add(ctrl, 0, 1);
    Atomics.notify(ctrl, 0);
    // A wake alone does not mean an answer: the worker adds, then notifies, so the notify of its last answer can
    // land in this wait. Only the count moving on does.
    const asked = performance.now();
    const deadline = asked + Math.min(stepMs, budget);
    while (Atomics.load(ctrl, 1) === before) {
      const left = deadline - performance.now();
      if (left > 0) {
        Atomics.wait(ctrl, 1, before, left);
        continue;
      }
      killChild();
      void worker.terminate();
      dead = new PilotError(`${file}: the pilot took longer than ${budget < stepMs ? `the ${opts.budgetMs! / 1000} s it has for a whole flight` : `${stepMs / 1000} s on one step`}`);
      throw dead;
    }
    budget -= performance.now() - asked;
    if (Atomics.load(ctrl, 2) !== 0) {
      const m = receiveMessageOnPort(port1)?.message as { error?: string } | undefined;
      void worker.terminate();
      dead = new PilotError(`${file}: the pilot threw: ${m?.error ?? 'unknown error'}`);
      throw dead;
    }
  };

  const grid = (src: Uint8Array, slot: number): void => {
    if (src.length > GRID_CAP) throw new Error(`building too large for the pilot sandbox (${src.length} voxels)`);
    grids.set(src, slot * GRID_CAP);
  };

  return {
    name: first.name ?? 'unnamed',
    reset(ctx: BenchContext): void {
      meta[META.speedH] = ctx.speedH;
      meta[META.maxSteps] = ctx.maxSteps;
      meta[META.dynamics] = ctx.dynamics === 'quad' ? 1 : 0;
      meta[META.home] = ctx.home ? 1 : 0;
      meta[META.personTask] = ctx.person ? 1 : 0;
      meta[META.stairs] = ctx.stairs ? 1 : 0;
      meta[META.dynamicTask] = ctx.dynamic ? 1 : 0;
      meta[META.hasDrone] = ctx.drone ? 1 : 0;
      if (ctx.drone) {
        meta[META.droneRadius] = ctx.drone.radiusM;
        meta[META.droneLidar] = ctx.drone.lidarRangeM;
        meta[META.droneSpeedV] = ctx.drone.speedV;
        meta[META.droneYawRate] = ctx.drone.yawRate;
        const id = new TextEncoder().encode(ctx.drone.id);
        if (id.length > TEXT_CAP) throw new Error('drone id too long for the pilot sandbox');
        text.set(id);
        meta[META.droneIdLen] = id.length;
      }
      call(CMD.reset);
    },
    act(obs: Float32Array, frame: SensorFrame): Float32Array {
      if (obs.length > OBS_CAP || frame.lidar.length > LIDAR_CAP) throw new Error('observation too large for the pilot sandbox');
      obsShared.set(obs);
      meta[META.obsLen] = obs.length;
      grid(frame.seen, 0);
      grid(frame.visited, 1);
      meta[META.hasOccupied] = frame.occupied ? 1 : 0;
      if (frame.occupied) grid(frame.occupied, 2);
      meta[META.cells] = frame.seen.length;
      meta[META.vw] = frame.vw;
      meta[META.vd] = frame.vd;
      meta[META.floors] = frame.floors;
      meta[META.floorHeight] = frame.floorHeight;
      meta[META.pos] = frame.pos[0];
      meta[META.pos + 1] = frame.pos[1];
      meta[META.pos + 2] = frame.pos[2];
      meta[META.yaw] = frame.yaw;
      for (let i = 0; i < frame.lidar.length; i++) lidarShared[i] = frame.lidar[i]!;
      meta[META.lidarLen] = frame.lidar.length;
      meta[META.alt] = frame.alt;
      meta[META.hasVel] = frame.vel ? 1 : 0;
      if (frame.vel) {
        meta[META.vel] = frame.vel[0];
        meta[META.vel + 1] = frame.vel[1];
      }
      meta[META.hasPerson] = frame.person === undefined ? 0 : frame.person ? 2 : 1;
      if (frame.person) {
        meta[META.person] = frame.person.pos[0];
        meta[META.person + 1] = frame.person.pos[1];
        meta[META.person + 2] = frame.person.pos[2];
        meta[META.personRange] = frame.person.range;
        meta[META.personBearing] = frame.person.bearing;
      }
      meta[META.hasHealth] = frame.health ? 1 : 0;
      if (frame.health) {
        meta[META.healthOk] = frame.health.ok ? 1 : 0;
        meta[META.sigmaM] = frame.health.sigmaM;
        meta[META.sigmaMapM] = frame.health.sigmaMapM;
        meta[META.sigmaYaw] = frame.health.sigmaYawRad;
        meta[META.healthState] = HEALTH_STATES.indexOf(frame.health.state);
      }
      call(CMD.act);
      return Float32Array.from(action.subarray(0, 4));
    },
    protectionLevel(): number {
      const pl = action[4]!;
      return Number.isNaN(pl) ? 0 : pl;
    },
    async close(): Promise<void> {
      if (!dead) {
        Atomics.store(ctrl, 3, CMD.quit);
        Atomics.add(ctrl, 0, 1);
        Atomics.notify(ctrl, 0);
      }
      await worker.terminate();
      opts.host?.stop();
      // The child exits by itself on quit; this only stops one that did not.
      setTimeout(killChild, 2000).unref();
    },
  };
}
