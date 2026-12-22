/**
 * One process of an autopilot crash test (run.ts starts one per --jobs): it is sent flights over IPC, starts
 * a fresh autopilot for each, and answers with the engine's own flight record.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import type { BenchPilot } from '../../../src/bench/pilot';
import { benchEpisodeSetup } from '../../../src/bench/run';
import { DRONE_RADIUS } from '../../../src/shared/constants';
import { droneDynParams, type DroneConfig } from '../../../src/drone';
import { conditionById, conditionRun, conditionTask, flyLabFlight, type FlownFlight, type LabUnit } from '../../../src/lab';
import { AutopilotEnv, PilotVision, steeredPilot } from '../../../src/lab/autopilot/airframe';
import type { TeamParams } from '../../../src/lab/autopilot/params';
import type { RosPilotSettings } from '../../../src/lab/autopilot/rosProtocol';
import type { PlanRecord } from '../../../src/plans/types';
import { createEnv, type ExplorerEnv } from '../../../src/sim/env';
import { initPhysics } from '../../../src/sim/world';
import { loadPilot } from '../../bench/lib';
import { rosPilot, type RosPilot } from './rosPilot';
import { FIRMWARE_NAME, type Firmware } from './build';
import { bootSitl } from './sitl';

/** Everything a flight needs but its condition and seed. Plain data: it crosses a process boundary. */
export interface AutopilotTest {
  system: Firmware | 'ros2';
  drone: DroneConfig;
  plan?: PlanRecord;
  seconds: number;
  /** PX4 and ArduPilot: the build, the tuning and the pilot that picks the way. */
  build?: string;
  speed?: number;
  team?: TeamParams;
  pilot?: string;
  /** ROS 2: where rosbridge listens, the topics, and a command that starts the node for each flight. */
  url?: string;
  ros?: Partial<RosPilotSettings>;
  node?: string;
}

export interface LandedFlight {
  flown: FlownFlight;
  /** Times this flight was flown before the simulator link kept up. 1: the first flight counted. */
  tries: number;
  /** The link still fell behind on the last try. */
  late: boolean;
  /** Version the autopilot reported. */
  version?: string;
  /** Times the autopilot left offboard or guided mode, or disarmed. */
  drops?: number;
  /** ROS 2: commands received, and steps hovered because the node was silent. */
  commands?: number;
  silentSteps?: number;
}

/** Flights flown again when the computer could not keep the autopilot in step, whatever their result was. */
const TRIES = 3;

const VERSION: Readonly<Record<Firmware, RegExp>> = { px4: /PX4 version: (?:Release )?v?(\d+\.\d+\.\d+)/iu, ardupilot: /ArduCopter V?(\d+\.\d+\.\d+)/u };

/** The version in what an autopilot printed or sent, or undefined. */
export function autopilotVersion(firmware: Firmware, said: readonly string[]): string | undefined {
  return VERSION[firmware].exec(said.join('\n'))?.[1];
}

export async function flyWithAutopilot(t: AutopilotTest, unit: LabUnit, instance: number, log: (line: string) => void): Promise<LandedFlight> {
  const firmware = t.system as Firmware;
  const c = conditionById(unit.condition)!;
  const { spec, cfg } = benchEpisodeSetup(conditionTask(c, t.seconds), conditionRun(c, t.drone, unit.seed, t.plan));
  const airframe = { spec, dyn: cfg.dyn, nominal: droneDynParams(t.drone), radiusM: t.drone.airframe.collisionRadiusM ?? DRONE_RADIUS, speedH: cfg.speedH ?? 2, seed: unit.seed };
  for (let tries = 1; ; tries++) {
    const { flight, vision } = await bootSitl({ firmware, build: t.build!, instance, log, ...(t.speed ? { speed: t.speed } : {}), ...(t.team ? { team: t.team } : {}) }, airframe, () => new PilotVision(unit.seed));
    const pilot: BenchPilot & { close?: () => Promise<void> } = await (await loadPilot(t.pilot!)).make();
    try {
      const env = new AutopilotEnv();
      env.board(flight, vision);
      let flown: FlownFlight;
      try {
        flown = flyLabFlight(env, c, unit.seed, steeredPilot(pilot, vision), { drone: t.drone, seconds: t.seconds, ...(t.plan ? { plan: t.plan } : {}) });
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        if (!/link/iu.test(why)) throw e;
        if (tries < TRIES) {
          log(`${c.id} ${unit.seed}: ${FIRMWARE_NAME[firmware]} stopped answering, flying it again`);
          continue;
        }
        throw new Error(`${FIRMWARE_NAME[firmware]} stopped answering ${tries} times on ${c.id}, seed ${unit.seed}.\n  ${flight.console.join('').trim().split('\n').slice(-5).join('\n  ')}`, { cause: e });
      }
      const late = flight.lateAnswers() > 0;
      if (late && tries < TRIES) {
        log(`${c.id} ${unit.seed}: this computer fell behind the autopilot, flying it again`);
        continue;
      }
      const version = autopilotVersion(firmware, [...flight.console, ...flight.events.map((e) => e.text)]);
      return { flown, tries, late, drops: flight.drops(), ...(version ? { version } : {}) };
    } finally {
      await flight.close();
      await pilot.close?.();
    }
  }
}

/** Start `command` in its own process group; the returned function stops all of it. */
function startNode(command: string, log: (line: string) => void): () => Promise<void> {
  const child: ChildProcess = spawn(command, { shell: true, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let gone = false;
  let said = '';
  child.stderr!.on('data', (b: Buffer) => (said = (said + b.toString()).slice(-2000)));
  child.on('exit', (code) => {
    gone = true;
    if (code) log(`the node exited with code ${code}: ${said.trim().split('\n').slice(-3).join(' | ')}`);
  });
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, signal);
    } catch {
      /* already gone */
    }
  };
  const onExit = () => kill('SIGKILL');
  process.on('exit', onExit);
  return async () => {
    kill('SIGINT');
    for (let i = 0; i < 40 && !gone; i++) await new Promise((r) => setTimeout(r, 50));
    kill('SIGKILL');
    process.off('exit', onExit);
  };
}

export async function flyWithNode(t: AutopilotTest, unit: LabUnit, env: ExplorerEnv, pilot: RosPilot, log: (line: string) => void): Promise<LandedFlight> {
  const stop = t.node ? startNode(t.node, log) : null;
  try {
    const flown = flyLabFlight(env, conditionById(unit.condition)!, unit.seed, pilot, { drone: t.drone, seconds: t.seconds, ...(t.plan ? { plan: t.plan } : {}) });
    const stats = pilot.stats();
    pilot.endFlight();
    return { flown, tries: 1, late: false, ...stats };
  } finally {
    await stop?.();
  }
}

type FromRunner = { type: 'test'; test: AutopilotTest; instance: number } | { type: 'fly'; unit: LabUnit };
export type FromFlyer = { type: 'ready' } | { type: 'landed'; landed: LandedFlight } | { type: 'log'; line: string } | { type: 'error'; message: string };

/** The process's loop. */
function serve(): void {
  const say = (m: FromFlyer) => process.send!(m);
  const log = (line: string) => say({ type: 'log', line });
  let test: AutopilotTest;
  let instance = 0;
  let env: ExplorerEnv | null = null;
  let node: RosPilot | null = null;
  process.on('disconnect', () => process.exit(0));
  process.on('message', (m: FromRunner) => {
    void (async () => {
      if (m.type === 'test') {
        ({ test, instance } = m);
        await initPhysics();
        if (test.system === 'ros2') {
          env = await createEnv();
          node = await rosPilot(test.url!, 'ROS 2 node', test.ros);
        }
        say({ type: 'ready' });
      } else {
        const landed = test.system === 'ros2' ? await flyWithNode(test, m.unit, env!, node!, log) : await flyWithAutopilot(test, m.unit, instance, log);
        say({ type: 'landed', landed });
      }
    })().catch((e: unknown) => say({ type: 'error', message: e instanceof Error ? e.message : String(e) }));
  });
}

if (process.env.FF_LAB_FLYER === '1' && process.send) serve();
