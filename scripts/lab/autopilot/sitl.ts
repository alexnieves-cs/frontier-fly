/**
 * Start a team's PX4 or ArduPilot in SITL for one crash-test flight, hover it at the flight's take-off
 * point, and hand it to the lab's simulator (src/lab/autopilot/airframe.ts). A fresh autopilot flies
 * every flight, the way a drone is power-cycled between tests, so no flight inherits another's estimator.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import { buildSync } from 'esbuild';
import type { ArduPilotLinkInit } from '../../../src/lab/autopilot/ardupilotLink.worker';
import type { HoveringAutopilot, PilotVision } from '../../../src/lab/autopilot/airframe';
import { arduPilotParamFile, px4LabParams, withPx4Tuning, type TeamParams } from '../../../src/lab/autopilot/params';
import type { V3 } from '../../../src/mission/autonomy/contracts';
import { GEO_ORIGINS } from '../../../src/mission/export/geo';
import { PHASE, type LinkEvent, type MissionLinkInit } from '../../../src/px4/missionLink';
import type { BuildingSpec, DynParams } from '../../../src/shared/types';
import { LinkClient } from '../../px4/link';
import { FIRMWARE_NAME, SitlError, type Firmware } from './build';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const STEP_S = 0.05;
/** Far below any floor: where the rigid body's own ground goes once the building's floors take over, m down. */
const NO_GROUND = 1000;

export interface FlightAirframe {
  spec: BuildingSpec;
  /** The airframe flown this time (a study may draw it around the drone file's). */
  dyn: DynParams;
  /** The airframe the autopilot was set up for: the drone file's. */
  nominal: DynParams;
  /** Collision radius, m. */
  radiusM: number;
  speedH: number;
  seed: number;
}

export interface SitlOptions {
  firmware: Firmware;
  build: string;
  /** Instance number: each one has its own ports, so several fly side by side. */
  instance?: number;
  /** Times real time PX4 is told to run at (its own timeouts scale with it). ArduPilot follows the simulator. */
  speed?: number;
  team?: TeamParams | null;
  /** Start attempts before giving up on a flight. Default 3. */
  attempts?: number;
  log?: (line: string) => void;
}

export interface SitlFlight extends HoveringAutopilot {
  events: LinkEvent[];
  /** The autopilot's own console output. */
  console: string[];
  /** Lockstep answers that came late since the drone was handed over. */
  lateAnswers(): number;
  /** Times the autopilot left offboard or guided mode, or disarmed, in flight. */
  drops(): number;
  close(): Promise<void>;
}

const bundles = new Map<string, string>();
let bundleDir: string | null = null;
function bundle(entry: string): string {
  const known = bundles.get(entry);
  if (known) return known;
  if (!bundleDir) {
    const dir = mkdtempSync(join(tmpdir(), 'ff-lab-link-'));
    bundleDir = dir;
    process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  }
  const out = join(bundleDir, `${bundles.size}.mjs`);
  buildSync({ entryPoints: [join(ROOT, entry)], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error' });
  bundles.set(entry, out);
  return out;
}

const enu = (n: readonly number[]): V3 => [n[1]!, n[0]!, -n[2]!];
const ned = (e: readonly number[]): V3 => [e[1]!, e[0]!, -e[2]!];
const wrap = (a: number) => a - Math.round(a / (Math.PI * 2)) * Math.PI * 2;

/** Steer the hovering autopilot onto the take-off pose the built-in pilots start from: over the pad, at the spawn height, facing +x. */
function settle(link: LinkClient, origin: V3, targetZ: number, vision: PilotVision, firmware: Firmware, drain: () => void): void {
  let calm = 0;
  let from = 0;
  let last = '';
  for (let i = 0; i < 1200; i++) {
    const s = link.state();
    const pos = enu(s.posNed);
    const vel = enu(s.velNed);
    const [w, x, y, z] = s.q;
    const yaw = Math.PI / 2 - Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
    const dz = targetZ - (origin[2] + pos[2]);
    const off = Math.hypot(pos[0], pos[1]);
    if (Math.abs(dz) < 0.08 && off < 0.1 && Math.hypot(...vel) < 0.12 && Math.abs(wrap(yaw)) < 0.05) calm++;
    else calm = 0;
    if (calm >= 20) return;
    if (i % 20 === 0) last = `${off.toFixed(2)} m to the side, ${Math.abs(dz).toFixed(2)} m too ${dz > 0 ? 'low' : 'high'}, ${Math.hypot(...vel).toFixed(2)} m/s, ${Math.round(Math.abs(wrap(yaw)) * (180 / Math.PI))}° off its heading`;
    const cap = (v: number, m: number) => Math.max(-m, Math.min(m, v));
    const world: V3 = [origin[0] + pos[0], origin[1] + pos[1], origin[2] + pos[2]];
    const v = vision.source({ pos: world, vel, tSec: i * STEP_S })!;
    // 50 ms is 12.5 of PX4's 4 ms steps: keep the clocks together, as Px4Dynamics does.
    const n = Math.round(((i + 1) * STEP_S) / 0.004) - from;
    from += n;
    link.advance({
      dt: firmware === 'px4' ? n * 0.004 : STEP_S,
      velNed: ned([cap(-pos[0], 0.4), cap(-pos[1], 0.4), cap(1.5 * dz, 0.8)]),
      yawRateDown: -cap(1.5 * wrap(-yaw), 1),
      windNed: [0, 0, 0],
      teleport: null,
      thrust: [1, 1, 1, 1],
      // PX4 takes off with a fix, as at a building's entry, and loses it when the test starts.
      gpsFix: firmware === 'px4',
      ev: { posNed: ned([v.pos[0] - origin[0], v.pos[1] - origin[1], v.pos[2] - origin[2]]), velNed: ned(v.vel), posVar: v.posVar, velVar: v.velVar, reset: v.reset },
    });
    drain();
  }
  throw new SitlError(`${FIRMWARE_NAME[firmware]} did not settle at the take-off point within 60 s (last seen ${last})`);
}

async function bootOnce(o: SitlOptions, a: FlightAirframe, vision: PilotVision): Promise<SitlFlight> {
  const { firmware } = o;
  const instance = o.instance ?? 0;
  const link = new LinkClient();
  const channel = new MessageChannel();
  const events: LinkEvent[] = [];
  const drain = () => {
    for (let m = receiveMessageOnPort(channel.port1); m; m = receiveMessageOnPort(channel.port1)) {
      const msg = m.message as { type: string; event?: LinkEvent };
      if (msg.type === 'event' && msg.event) events.push(msg.event);
    }
  };
  const [x, y, z] = a.spec.spawn;
  const rest = a.radiusM + 0.05;
  const floor = Math.floor(z / a.spec.floorHeight) * a.spec.floorHeight;
  const origin: V3 = [x, y, floor + rest];
  // One flat floor under the pad, in shared memory so it can be taken away after take-off.
  const ground = new Float32Array(new SharedArrayBuffer(4 * 4));
  const shared = { ctl: link.ctl.buffer as SharedArrayBuffer, data: link.data.buffer as SharedArrayBuffer };
  const init: MissionLinkInit | ArduPilotLinkInit =
    firmware === 'px4'
      ? {
          ...shared,
          hilPort: 4560 + instance,
          offboardLocalPort: 14540 + instance,
          offboardRemotePort: 14580 + instance,
          home: GEO_ORIGINS['px4-sitl'],
          params: withPx4Tuning(px4LabParams(a.nominal, a.speedH), o.team ?? null),
          dyn: a.dyn,
          ground: { originEast: -500, originNorth: -500, step: 1000, nx: 2, ny: 2, down: ground },
          seed: a.seed,
          sysId: instance + 1,
        }
      : {
          ...shared,
          simPort: 9002 + 10 * instance,
          mavlinkPort: 14651 + instance,
          home: GEO_ORIGINS['ardupilot-sitl'],
          dyn: a.dyn,
          floorDown: ground,
          takeoffM: Math.max(0.6, z - origin[2]),
          seed: a.seed,
        };
  const entry = firmware === 'px4' ? 'src/px4/missionLink.worker.ts' : 'src/lab/autopilot/ardupilotLink.worker.ts';
  const worker = new Worker(bundle(entry), { workerData: { init, port: channel.port2 }, transferList: [channel.port2], execArgv: [] });
  let workerError: string | null = null;
  worker.on('error', (e: unknown) => (workerError = e instanceof Error ? e.message : String(e)));
  const work = mkdtempSync(join(tmpdir(), `ff-lab-${firmware}-${instance}-`));
  const out: string[] = [];
  let ap: ChildProcess | null = null;
  let gone = false;
  const kill = () => {
    if (ap && !gone) ap.kill('SIGKILL');
  };
  const close = async () => {
    // Stop the autopilot first: a worker waiting for its next frame then has nothing left to do.
    if (ap && !gone) {
      ap.kill('SIGTERM');
      for (let i = 0; i < 10 && !gone; i++) await new Promise((r) => setTimeout(r, 30));
      kill();
    }
    process.off('exit', kill);
    await worker.terminate();
    drain();
    channel.port1.close();
    rmSync(work, { recursive: true, force: true });
  };
  try {
    await link.waitPhase(PHASE.LISTENING, 30, drain);
    if (firmware === 'px4') {
      copyFileSync(join(ROOT, 'scripts/px4/startup.sh'), join(work, 'startup.sh'));
      ap = spawn(join(o.build, 'bin/px4'), ['-i', String(instance), '-d', join(o.build, 'etc'), '-s', 'startup.sh'], {
        cwd: work,
        env: { ...process.env, PX4_SYS_AUTOSTART: '10016', PX4_SIM_SPEED_FACTOR: String(o.speed ?? 1), PX4_HOME_LAT: '473977420', PX4_HOME_LON: '85455940' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } else {
      const home = GEO_ORIGINS['ardupilot-sitl'];
      const params = join(work, 'lab.parm');
      writeFileSync(params, arduPilotParamFile(a.nominal, o.team ?? null));
      const defaults = [join(ROOT, 'scripts/lab/autopilot/copter-sitl.parm'), params].join(',');
      ap = spawn(
        join(o.build, 'bin/arducopter'),
        ['--model', 'JSON:127.0.0.1', '--speedup', '100', '--defaults', defaults, '--home', `${home.latDeg},${home.lonDeg},${home.altM},0`, '-I', String(instance), '--serial0', `udpclient:127.0.0.1:${14651 + instance}`],
        { cwd: work, stdio: ['ignore', 'pipe', 'pipe'] },
      );
    }
    ap.on('exit', () => (gone = true));
    ap.on('error', (e) => {
      gone = true;
      out.push(`${e.message}\n`);
    });
    process.on('exit', kill);
    const keep = (b: Buffer) => {
      out.push(b.toString());
      if (out.length > 2000) out.splice(0, 1000);
    };
    ap.stdout!.on('data', keep);
    ap.stderr!.on('data', keep);
    await link.waitPhase(PHASE.READY, 180, drain);
    settle(link, origin, z, vision, firmware, drain);
    ground.fill(NO_GROUND);
    drain();
    const late0 = link.state().timeouts;
    const handedOver = events.length;
    return {
      link,
      state: link.state(),
      origin,
      events,
      console: out,
      lateAnswers: () => link.state().timeouts - late0,
      drops: () => {
        drain();
        return events.slice(handedOver).filter((e) => /^(PX4|ArduPilot) left /u.test(e.text)).length;
      },
      close,
    };
  } catch (e) {
    await close();
    const said = events.filter((v) => v.kind === 'link' || (v.severity ?? 6) <= 4).slice(-6).map((v) => `${v.simSec} s: ${v.text}`);
    const why = workerError ?? (e instanceof Error ? e.message : String(e));
    throw new SitlError([`${FIRMWARE_NAME[firmware]} did not get off the ground: ${why.replace(/^PX4 link:? ?/u, '')}`, ...said, ...(said.length ? [] : out.join('').trim().split('\n').slice(-5))].join('\n  '));
  }
}

/** Boot, arm and hover, trying again on a fresh autopilot when one does not start. */
export async function bootSitl(o: SitlOptions, a: FlightAirframe, makeVision: () => PilotVision): Promise<{ flight: SitlFlight; vision: PilotVision; attempts: number }> {
  const tries = o.attempts ?? 3;
  for (let n = 1; ; n++) {
    const vision = makeVision();
    try {
      return { flight: await bootOnce(o, a, vision), vision, attempts: n };
    } catch (e) {
      if (n >= tries) throw e;
      o.log?.(`start ${n} of ${tries} failed, trying again: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
