/**
 * Frontier-fly as ArduPilot's simulator.
 *
 * ArduPilot SITL started with `--model JSON` runs its own sensor models (IMU, GNSS, compass, baro)
 * from a vehicle state that an outside physics engine sends it, and it runs in lockstep with that
 * engine. Every frame, ArduPilot sends one UDP datagram to port 9002 with its servo outputs, then
 * waits for the state after one physics step, as one line of JSON (libraries/SITL/SIM_JSON.cpp).
 * ArduPilot drives the clock: each servo packet is one physics step, and `--speedup` sets the pace.
 *
 * This class is the physics side, independent of the transport: give it each datagram from
 * ArduPilot with `receive`, and it hands the reply to `send`. Node puts it on a UDP socket
 * (scripts/autopilot/serve.ts).
 *
 * Frames are ArduPilot's and PX4's: world NED from the pad, body FRD, quaternion [w, x, y, z].
 * The vehicle is the same motor-level Iris the PX4 link flies (src/px4/quad.ts). Its rotor order is
 * ArduPilot's quad X order too (1 front right, 2 back left, 3 front left, 4 back right), so servo n
 * drives rotor n.
 */
import { Px4Quad, type Vec3 } from '../px4/quad';
import { Noise, type Px4Plant } from '../px4/session';

/** Magic numbers at the start of ArduPilot's 16- and 32-channel servo packets. */
export const SERVO_MAGIC_16 = 18458;
export const SERVO_MAGIC_32 = 29569;

export interface ServoPacket {
  /** ArduPilot's physics frame rate, Hz. */
  frameRate: number;
  /** Increments every frame; a repeat means ArduPilot resent the frame after waiting a second. */
  frameCount: number;
  /** PWM per servo channel, microseconds (16 or 32 of them). */
  pwm: Uint16Array;
}

/** Parse one servo datagram. Null for anything that is not a whole 16- or 32-channel packet. */
export function decodeServoPacket(bytes: Uint8Array): ServoPacket | null {
  if (bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint16(0, true);
  const channels = magic === SERVO_MAGIC_16 ? 16 : magic === SERVO_MAGIC_32 ? 32 : 0;
  if (!channels || bytes.length < 8 + 2 * channels) return null;
  const pwm = new Uint16Array(channels);
  for (let i = 0; i < channels; i++) pwm[i] = view.getUint16(8 + 2 * i, true);
  return { frameRate: view.getUint16(2, true), frameCount: view.getUint32(4, true), pwm };
}

/** The datagram ArduPilot would send, for tests and replay. */
export function encodeServoPacket(packet: ServoPacket): Uint8Array {
  const channels = packet.pwm.length > 16 ? 32 : 16;
  const out = new Uint8Array(8 + 2 * channels);
  const view = new DataView(out.buffer);
  view.setUint16(0, channels === 16 ? SERVO_MAGIC_16 : SERVO_MAGIC_32, true);
  view.setUint16(2, packet.frameRate, true);
  view.setUint32(4, packet.frameCount >>> 0, true);
  for (let i = 0; i < channels; i++) view.setUint16(8 + 2 * i, packet.pwm[i] ?? 0, true);
  return out;
}

/** The state ArduPilot reads each frame. */
export interface JsonState {
  /** Physics time, seconds. */
  timestamp: number;
  /** Body rates, rad/s, FRD. */
  gyro: Vec3;
  /** Specific force, m/s², FRD (about [0, 0, -9.81] at rest). */
  accelBody: Vec3;
  /** Position from the pad, meters, NED. */
  position: Vec3;
  /** Attitude, body to NED, [w, x, y, z]. */
  quaternion: [number, number, number, number];
  /** Velocity, m/s, NED. */
  velocity: Vec3;
}

/** A number as ArduPilot's parser reads it (atof or sscanf %f): never NaN or Infinity. */
function num(v: number): string {
  return Number.isFinite(v) ? String(v) : '0';
}

/**
 * One line of JSON, framed by newlines. ArduPilot's parser is not a JSON parser: it finds each key with
 * strstr, skips exactly `":` and reads vectors with `sscanf("[%f, %f, %f]")`, so the separators here
 * (no space after a colon, comma and space inside an array) are part of the protocol.
 */
export function encodeJsonState(s: JsonState): string {
  const v = (a: readonly number[]) => `[${a.map(num).join(', ')}]`;
  return (
    `\n{"timestamp":${num(s.timestamp)},"imu":{"gyro":${v(s.gyro)},"accel_body":${v(s.accelBody)}},` +
    `"position":${v(s.position)},"quaternion":${v(s.quaternion)},"velocity":${v(s.velocity)}}\n`
  );
}

/** PWM to a 0..1 motor output, over ArduPilot's MOT_PWM_MIN..MOT_PWM_MAX. */
export function pwmToOutput(pwm: number, min = 1000, max = 2000): number {
  return Math.max(0, Math.min(1, (pwm - min) / (max - min)));
}

export interface ArduPilotSessionOptions {
  quad?: Px4Plant;
  /** Physics step, microseconds. ArduPilot follows the simulator's rate; 1 kHz is what its Gazebo plugin uses. */
  stepUs?: number;
  /** Seed for IMU noise. */
  seed?: number;
  /** Wall-clock wait for a servo packet before `step` gives up for now, ms. */
  lockstepTimeoutMs?: number;
  /** The PWM range ArduPilot's motor outputs span (MOT_PWM_MIN, MOT_PWM_MAX). */
  pwmMin?: number;
  pwmMax?: number;
}

export interface ArduPilotStats {
  steps: number;
  simTimeSec: number;
  /** `step` calls that found no servo packet in time (ArduPilot still starting, or paused). */
  timeouts: number;
  /** Frames ArduPilot sent again because a reply was late; answered with the same state, no step. */
  resent: number;
  /** Datagrams that were not servo packets. */
  badPackets: number;
  controlsReceived: number;
}

export class ArduPilotSimSession {
  readonly quad: Px4Plant;
  readonly stepUs: number;
  readonly motors = new Float32Array(4);
  readonly stats: ArduPilotStats = { steps: 0, simTimeSec: 0, timeouts: 0, resent: 0, badPackets: 0, controlsReceived: 0 };
  lastPacket: ServoPacket | null = null;
  armed = false;
  private readonly noise: Noise;
  private readonly timeoutMs: number;
  private readonly pwmMin: number;
  private readonly pwmMax: number;
  private pending: ServoPacket[] = [];
  private waiter: (() => void) | null = null;
  private lastFrame = -1;
  private lastReply = '';

  constructor(
    private readonly send: (text: string) => void,
    options: ArduPilotSessionOptions = {},
  ) {
    this.quad = options.quad ?? new Px4Quad();
    this.stepUs = options.stepUs ?? 1000;
    this.noise = new Noise(options.seed ?? 1);
    this.timeoutMs = options.lockstepTimeoutMs ?? 100;
    this.pwmMin = options.pwmMin ?? 1000;
    this.pwmMax = options.pwmMax ?? 2000;
  }

  /** One datagram from ArduPilot. */
  receive(datagram: Uint8Array): void {
    const packet = decodeServoPacket(datagram);
    if (!packet) {
      this.stats.badPackets++;
      return;
    }
    this.stats.controlsReceived++;
    if (packet.frameCount === this.lastFrame && this.lastReply) {
      // ArduPilot waited a second for our answer and asked again: answer again, but do not step twice.
      this.stats.resent++;
      this.send(this.lastReply);
      return;
    }
    this.pending.push(packet);
    const w = this.waiter;
    this.waiter = null;
    w?.();
  }

  /** Release a pending step, for when the transport closes. */
  abort(): void {
    const w = this.waiter;
    this.waiter = null;
    w?.();
  }

  private nextPacket(): Promise<ServoPacket | null> {
    const ready = this.pending.shift();
    if (ready) return Promise.resolve(ready);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        resolve(null);
      }, this.timeoutMs);
      this.waiter = () => {
        clearTimeout(timer);
        resolve(this.pending.shift() ?? null);
      };
    });
  }

  /** The state ArduPilot reads, with a little IMU noise (deterministic from the seed). */
  jsonState(): JsonState {
    const s = this.quad.s;
    const n = this.noise;
    const sf = this.quad.specificForce;
    return {
      timestamp: this.stats.simTimeSec,
      gyro: [s.omega[0] + n.gauss(0.0005), s.omega[1] + n.gauss(0.0005), s.omega[2] + n.gauss(0.0005)],
      accelBody: [sf[0] + n.gauss(0.01), sf[1] + n.gauss(0.01), sf[2] + n.gauss(0.01)],
      position: [s.pos[0], s.pos[1], s.pos[2]],
      quaternion: [s.q[0], s.q[1], s.q[2], s.q[3]],
      velocity: [s.vel[0], s.vel[1], s.vel[2]],
    };
  }

  /**
   * One lockstep cycle: wait for ArduPilot's next frame, advance the physics one step under its motor
   * outputs, and send the new state. False when no frame came within the timeout (nothing advanced).
   */
  async step(): Promise<boolean> {
    const packet = await this.nextPacket();
    if (!packet) {
      this.stats.timeouts++;
      return false;
    }
    this.lastPacket = packet;
    this.lastFrame = packet.frameCount;
    let any = false;
    for (let i = 0; i < 4; i++) {
      const u = pwmToOutput(packet.pwm[i] ?? 0, this.pwmMin, this.pwmMax);
      this.motors[i] = u;
      any ||= u > 0;
    }
    // ArduPilot holds its motor outputs at MOT_PWM_MIN while disarmed and spins them at MOT_SPIN_ARM once armed.
    this.armed = any;
    this.quad.step(this.motors, this.stepUs * 1e-6);
    this.stats.steps++;
    this.stats.simTimeSec = this.stats.steps * this.stepUs * 1e-6;
    this.lastReply = encodeJsonState(this.jsonState());
    this.send(this.lastReply);
    return true;
  }

  /** Simulated seconds since the session started. */
  get simTimeSec(): number {
    return this.stats.simTimeSec;
  }
}
