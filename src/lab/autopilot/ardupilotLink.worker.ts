/**
 * ArduPilot's side of a crash-test flight: a worker thread that is ArduPilot SITL's simulator over its
 * JSON interface (UDP, lockstep) and its companion computer over MAVLink (guided velocity setpoints,
 * external vision, mode, arming and take-off). It speaks the same shared memory as PX4's worker
 * (src/px4/missionLink.ts), so the drone in the env cannot tell which of the two is flying.
 *
 * ArduPilot blocks while it waits for the simulator, so between two advances its clock stands still.
 */
import { createSocket, type Socket } from 'node:dgram';
import { workerData, type MessagePort } from 'node:worker_threads';
import { ArduPilotSimSession } from '../../autopilot/ardupilot';
import { FrontierPlant } from '../../px4/frontierPlant';
import {
  decodeCommandAck,
  decodeExtendedSysState,
  decodeHeartbeat,
  decodeLocalPositionNed,
  decodeStatusText,
  MavlinkParser,
  MavlinkWriter,
  MSG,
} from '../../px4/mavlink';
import { CMD, CTL, OP, PHASE, ST, type LinkEvent } from '../../px4/missionLink';
import type { Px4Plant } from '../../px4/session';
import type { DynParams } from '../../shared/types';
import * as fdlibm from '../../shared/fdlibm';
import { setGpsOrigin, visionPosition, visionSpeed } from './ardupilotMavlink';

export interface ArduPilotLinkInit {
  ctl: SharedArrayBuffer;
  data: SharedArrayBuffer;
  /** UDP port ArduPilot's JSON model sends servo packets to (9002 + 10 per instance). */
  simPort: number;
  /** UDP port ArduPilot's first serial port sends MAVLink to. */
  mavlinkPort: number;
  home: { latDeg: number; lonDeg: number; altM: number };
  dyn: DynParams;
  /** Down coordinate of the floor under the drone, m; shared, so the runner can take the floor away once the building's own takes over. */
  floorDown: Float32Array;
  /** Height the boot climbs to, m above the pad. */
  takeoffM: number;
  seed: number;
}

const { init, port } = workerData as { init: ArduPilotLinkInit; port: MessagePort };
const ctl = new Int32Array(init.ctl);
const data = new Float64Array(init.data);
const GUIDED = 4;
/** ArduPilot's servo outputs 1 to 4 on the "Betaflight X reversed" frame, as frontier-fly rotors (sim/dynamics/quad.ts). */
const ROTOR_OF_SERVO = [1, 0, 2, 3] as const;
const STEP_US = 1000;
const BOOT_LIMIT_S = 120;

let session: ArduPilotSimSession | null = null;

function event(kind: LinkEvent['kind'], text: string, severity?: number): void {
  const e: LinkEvent = { simSec: +(session?.simTimeSec ?? 0).toFixed(2), kind, text, ...(severity === undefined ? {} : { severity }) };
  port.postMessage({ type: 'event', event: e });
}

function setPhase(p: number): void {
  Atomics.store(ctl, CTL.PHASE, p);
  Atomics.notify(ctl, CTL.PHASE);
  // A runner blocked on an answer has to look at the phase.
  Atomics.notify(ctl, CTL.ACK);
}

for (const ev of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(ev, (err: unknown) => {
    event('link', `worker crashed: ${err instanceof Error ? err.stack : String(err)}`, 2);
    setPhase(PHASE.FAILED);
  });
}

const body = new FrontierPlant(init.dyn);
body.groundDown = () => init.floorDown[0]!;
/** The rigid body with ArduPilot's motor order. */
const plant: Px4Plant = {
  get s() {
    return body.s;
  },
  get specificForce() {
    return body.specificForce;
  },
  set specificForce(v) {
    body.specificForce = v;
  },
  get wind() {
    return body.wind;
  },
  set wind(v) {
    body.wind = v;
  },
  get groundDown() {
    return body.groundDown;
  },
  set groundDown(f) {
    body.groundDown = f;
  },
  step(u, dt) {
    const mapped = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) mapped[ROTOR_OF_SERVO[i]!] = u[i] ?? 0;
    body.step(mapped, dt);
  },
};

const sim = createSocket('udp4');
const mav = createSocket('udp4');
let simPeer: number | null = null;
let mavPeer: number | null = null;
const parser = new MavlinkParser();
const gcs = new MavlinkWriter(255, 190);
let seq = 0;
let seen = false;
let sys = 1;
let mode = -1;
let armed = false;
let landed = 0;
let setpoints = 0;
let evSent = 0;
const ekfPos = [0, 0, 0];
const ekfVel = [0, 0, 0];
let ekfAt = -1;

const send = (bytes: Uint8Array): void => {
  if (mavPeer !== null) mav.send(bytes, mavPeer, '127.0.0.1');
};

mav.on('message', (msg, from) => {
  if (from.address !== '127.0.0.1') return;
  mavPeer = from.port;
  for (const f of parser.push(new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength))) {
    if (f.compid !== 1) continue;
    if (f.msgid === MSG.HEARTBEAT) {
      const h = decodeHeartbeat(f);
      if (!seen) event('link', 'ArduPilot heartbeat');
      seen = true;
      sys = f.sysid;
      const now = (h.baseMode & 128) !== 0;
      if (now !== armed) event('arm', now ? 'armed' : 'disarmed');
      if (h.customMode !== mode) event('mode', `mode ${h.customMode}`);
      armed = now;
      mode = h.customMode;
    } else if (f.msgid === MSG.LOCAL_POSITION_NED) {
      const p = decodeLocalPositionNed(f);
      for (let i = 0; i < 3; i++) {
        ekfPos[i] = p.pos[i]!;
        ekfVel[i] = p.vel[i]!;
      }
      ekfAt = session?.simTimeSec ?? 0;
    } else if (f.msgid === MSG.EXTENDED_SYS_STATE) landed = decodeExtendedSysState(f).landedState;
    else if (f.msgid === MSG.STATUSTEXT) {
      const s = decodeStatusText(f);
      event('statustext', s.text, s.severity);
    } else if (f.msgid === MSG.COMMAND_ACK) {
      const a = decodeCommandAck(f);
      if (a.result !== 0 && a.result !== 5) event('link', `command ${a.command} answered ${a.result}`);
    }
  }
});

/** One physics step. Throws when ArduPilot has stopped sending. */
async function step(): Promise<void> {
  const s = session!;
  // Each miss is a 200 ms wait; ArduPilot itself resends after a second.
  for (let misses = 0; !(await s.step()); misses++) if (misses > 100) throw new Error('ArduPilot stopped answering');
}

const usec = () => 1_000_000 + session!.simTimeSec * 1e6;

function rpy(): [number, number, number] {
  const [w, x, y, z] = body.s.q as [number, number, number, number];
  return [
    fdlibm.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)),
    fdlibm.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x)))),
    fdlibm.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)),
  ];
}

function sendVision(pos: readonly number[], vel: readonly number[], posVar: number, velVar: number, reset: number): void {
  send(visionPosition({ timeUsec: usec(), pos, rpy: rpy(), posVar, reset }, seq++));
  send(visionSpeed({ timeUsec: usec(), vel, velVar, reset }, seq++));
  evSent++;
}

const command = (id: number, params: number[]): void => send(gcs.commandLong({ targetSystem: sys, command: id, params }));

function writeState(): void {
  const q = body.s;
  data[ST.SIM_TIME] = session!.simTimeSec;
  for (let i = 0; i < 3; i++) {
    data[ST.POS + i] = q.pos[i]!;
    data[ST.VEL + i] = q.vel[i]!;
    data[ST.OMEGA + i] = q.omega[i]!;
    data[ST.SPECIFIC_FORCE + i] = body.specificForce[i]!;
    data[ST.EKF_POS + i] = ekfPos[i]!;
    data[ST.EKF_VEL + i] = ekfVel[i]!;
  }
  for (let i = 0; i < 4; i++) {
    data[ST.Q + i] = q.q[i]!;
    data[ST.MOTORS + ROTOR_OF_SERVO[i]!] = session!.motors[i]!;
  }
  data[ST.ARMED] = armed ? 1 : 0;
  data[ST.CUSTOM_MODE] = mode;
  data[ST.ON_GROUND] = q.onGround ? 1 : 0;
  data[ST.LANDED_STATE] = landed;
  data[ST.TIMEOUTS] = session!.stats.timeouts;
  data[ST.SETPOINTS] = setpoints;
  data[ST.EV_SENT] = evSent;
}

/** Wait for the estimator on vision alone, arm in guided mode and take off to the flight's start height. */
async function boot(): Promise<void> {
  const s = session!;
  let nextAsk = 0;
  let asked = false;
  let took = false;
  for (let k = 0; s.simTimeSec < BOOT_LIMIT_S; k++) {
    await step();
    const t = s.simTimeSec;
    if (k % 1000 === 0) send(gcs.heartbeat({ type: 18, autopilot: 8, baseMode: 0, customMode: 0, systemStatus: 4 }));
    // The drone knows its take-off point: vision starts from the truth.
    if (seen && k % 50 === 0) sendVision(body.s.pos, body.s.vel, 0.0025, 0.0025, 0);
    if (took && -body.s.pos[2] >= init.takeoffM - 0.15 && Math.abs(body.s.vel[2]) < 0.3) {
      writeState();
      event('link', `guided and hovering at ${t.toFixed(1)} s`);
      return;
    }
    if (!seen || t < nextAsk) continue;
    nextAsk = t + 1;
    if (!asked) {
      asked = true;
      // MAV_CMD_SET_MESSAGE_INTERVAL: ArduPilot streams nothing by itself.
      command(511, [MSG.LOCAL_POSITION_NED, 50_000]);
      command(511, [MSG.EXTENDED_SYS_STATE, 500_000]);
    }
    if (ekfAt < 0) send(setGpsOrigin({ ...init.home, targetSystem: sys, timeUsec: usec() }, seq++));
    else if (mode !== GUIDED) command(176, [1, GUIDED]);
    else if (!armed) command(400, [1]);
    else {
      command(22, [0, 0, 0, 0, 0, 0, init.takeoffM]);
      took = true;
    }
  }
  throw new Error(`ArduPilot did not arm and take off within ${BOOT_LIMIT_S} s (${!seen ? 'no heartbeat' : ekfAt < 0 ? 'its estimator has no position' : mode !== GUIDED ? `mode ${mode}` : armed ? 'armed, not climbing' : 'refuses to arm'})`);
}

let droppedAt: number | null = null;
let nextRetry = 0;
/** The flight belongs to the pilot from take-off to the end: if ArduPilot leaves guided mode, log it and ask again. */
function keepGuided(): void {
  const t = session!.simTimeSec;
  if (mode === GUIDED && armed) {
    if (droppedAt !== null) event('link', `back in guided and armed after ${(t - droppedAt).toFixed(1)} s`);
    droppedAt = null;
    return;
  }
  if (droppedAt === null) {
    droppedAt = t;
    event('link', `ArduPilot left guided mode or disarmed (mode ${mode}, ${armed ? 'armed' : 'disarmed'}); asking again`, 4);
  }
  if (t < nextRetry) return;
  nextRetry = t + 1;
  if (mode !== GUIDED) command(176, [1, GUIDED]);
}

const waitAsync = (Atomics as unknown as { waitAsync: (a: Int32Array, i: number, v: number) => { async: boolean; value: Promise<string> | string } }).waitAsync;

async function serve(): Promise<void> {
  let last = Atomics.load(ctl, CTL.REQ);
  let owed = 0;
  let nextHeartbeat = 0;
  for (;;) {
    const w = waitAsync(ctl, CTL.REQ, last);
    if (w.async) await w.value;
    const req = Atomics.load(ctl, CTL.REQ);
    if (req === last) continue;
    last = req;
    const stop = Atomics.load(ctl, CTL.OP) === OP.STOP;
    if (!stop) {
      if (data[CMD.TELEPORT] === 1) {
        body.teleport([data[CMD.TP_POS]!, data[CMD.TP_POS + 1]!, data[CMD.TP_POS + 2]!], [data[CMD.TP_VEL]!, data[CMD.TP_VEL + 1]!, data[CMD.TP_VEL + 2]!]);
        data[CMD.TELEPORT] = 0;
      }
      body.wind = [data[CMD.WIND]!, data[CMD.WIND + 1]!, data[CMD.WIND + 2]!];
      for (let i = 0; i < 4; i++) body.dyn.thrustScale[i] = data[CMD.THRUST + i]!;
      const t = session!.simTimeSec;
      if (t >= nextHeartbeat) {
        nextHeartbeat = t + 1;
        send(gcs.heartbeat({ type: 18, autopilot: 8, baseMode: 0, customMode: 0, systemStatus: 4 }));
      }
      if (data[CMD.EV_ON] === 1) {
        const v = (i: number) => [data[i]!, data[i + 1]!, data[i + 2]!];
        sendVision(v(CMD.EV_POS), v(CMD.EV_VEL), data[CMD.EV_POS_VAR]!, data[CMD.EV_VEL_VAR]!, data[CMD.EV_RESET]!);
      }
      send(gcs.velocityTarget({ targetSystem: sys, timeBootMs: t * 1000, vn: data[CMD.VEL]!, ve: data[CMD.VEL + 1]!, vd: data[CMD.VEL + 2]!, yawRate: data[CMD.YAW_RATE]! }));
      setpoints++;
      owed += data[CMD.DT]! * 1e6;
      const n = Math.max(1, Math.round(owed / STEP_US));
      owed -= n * STEP_US;
      for (let i = 0; i < n; i++) await step();
      keepGuided();
      writeState();
    }
    Atomics.store(ctl, CTL.ACK, last);
    Atomics.notify(ctl, CTL.ACK);
    if (stop) break;
  }
}

const bind = (s: Socket, p: number) =>
  new Promise<void>((resolve, reject) => {
    s.once('error', reject);
    s.bind(p, '127.0.0.1', () => {
      s.off('error', reject);
      resolve();
    });
  });

async function main(): Promise<void> {
  const encoder = new TextEncoder();
  session = new ArduPilotSimSession(
    (text) => {
      if (simPeer !== null) sim.send(encoder.encode(text), simPeer, '127.0.0.1');
    },
    { quad: plant, stepUs: STEP_US, seed: init.seed, lockstepTimeoutMs: 200 },
  );
  sim.on('message', (msg, from) => {
    if (from.address !== '127.0.0.1') return;
    simPeer = from.port;
    session!.receive(msg);
  });
  await bind(sim, init.simPort);
  await bind(mav, init.mavlinkPort);
  setPhase(PHASE.LISTENING);
  while (simPeer === null) await new Promise((r) => setTimeout(r, 20));
  event('link', 'ArduPilot connected to the simulator port');
  await boot();
  setPhase(PHASE.READY);
  await serve();
  setPhase(PHASE.CLOSED);
}

main().catch((err: unknown) => {
  event('link', err instanceof Error ? err.message : String(err), 2);
  setPhase(PHASE.FAILED);
});
