/**
 * The autopilot link: frontier-fly as the simulator for a real autopilot running in software (SITL).
 *
 * Two autopilots, one interface. PX4 SITL connects its simulator_mavlink module to TCP 4560 and runs
 * in lockstep on MAVLink HIL messages (src/px4/session.ts); ArduPilot SITL started with `--model JSON`
 * sends servo packets to UDP 9002 and reads the vehicle state back as JSON (./ardupilot.ts). Either
 * way the autopilot's own estimator and controllers fly frontier-fly's motor-level physics.
 *
 * `createAutopilotSim` is transport-free: feed it the autopilot's bytes with `receive`, call `step` in a
 * loop, and it hands bytes for the autopilot to the `send` you give it. `frontier-fly autopilot`
 * (scripts/autopilot/serve.ts) puts it on the socket each autopilot expects. Simulation only: nothing
 * here talks to a real aircraft. docs/AUTOPILOTS.md is the guide.
 */
import type { GeoPoint } from '../mission/export/geo';
import { localFrame } from '../mission/export/geo';
import { Px4SimSession } from '../px4/session';
import { ArduPilotSimSession } from './ardupilot';

/** The autopilots frontier-fly can be the simulator for. */
export type Autopilot = 'px4' | 'ardupilot';
export const AUTOPILOTS: readonly Autopilot[] = ['px4', 'ardupilot'];

/** Where each autopilot's SITL expects its simulator: PX4 connects to TCP 4560, ArduPilot sends to UDP 9002. */
export const AUTOPILOT_PORTS: Readonly<Record<Autopilot, number>> = { px4: 4560, ardupilot: 9002 };

/** The transport each autopilot uses to reach its simulator. */
export const AUTOPILOT_TRANSPORTS: Readonly<Record<Autopilot, 'tcp' | 'udp'>> = { px4: 'tcp', ardupilot: 'udp' };

export interface AutopilotSimOptions {
  /** Where the pad is on the globe. PX4's GNSS and compass come from it; ArduPilot takes its own from `--home`. */
  home: GeoPoint;
  /** Seed for sensor noise. Default 1. */
  seed?: number;
  /** Wall-clock wait for the autopilot's answer each step, ms. */
  lockstepTimeoutMs?: number;
  /** Height of the ground below a point, as meters down from the pad (positive below). Default: flat. */
  groundDown?: (north: number, east: number) => number;
}

/** The true vehicle state, in the autopilot's frames: NED from the pad, body FRD. */
export interface AutopilotVehicleState {
  /** Position, meters, NED. */
  readonly pos: readonly [number, number, number];
  /** Velocity, m/s, NED. */
  readonly vel: readonly [number, number, number];
  /** Attitude, body to NED, [w, x, y, z]. */
  readonly q: readonly [number, number, number, number];
  /** Body rates, rad/s, FRD. */
  readonly omega: readonly [number, number, number];
  readonly onGround: boolean;
}

export interface AutopilotSimStats {
  /** Physics steps taken. */
  steps: number;
  simTimeSec: number;
  /** Steps that found no answer from the autopilot in time (it is starting up, paused or gone). */
  timeouts: number;
  /** Motor commands received from the autopilot. */
  controlsReceived: number;
}

/** frontier-fly as one autopilot's simulator. */
export interface AutopilotSim {
  readonly autopilot: Autopilot;
  /** Bytes from the autopilot: a chunk of the PX4 TCP stream, or one ArduPilot datagram. */
  receive(bytes: Uint8Array): void;
  /**
   * One lockstep cycle. PX4: send sensors, wait for its motor outputs, step. ArduPilot: wait for its next
   * servo packet, step, send the state. True when the autopilot answered in time.
   */
  step(): Promise<boolean>;
  /** Release a pending `step`, for when the transport closes. */
  abort(): void;
  /** Simulated seconds since the session started. */
  readonly simTimeSec: number;
  /** Whether the autopilot is driving the motors. */
  readonly armed: boolean;
  /** The latest motor outputs, 0..1, in the autopilot's rotor order. */
  readonly motors: Float32Array;
  readonly state: AutopilotVehicleState;
  /** The true position as a point on the globe. */
  geodetic(): GeoPoint;
  readonly stats: AutopilotSimStats;
}

/** The physics step each link uses, microseconds: PX4 expects 250 Hz sensors; ArduPilot copter runs best at 1 kHz. */
export const AUTOPILOT_STEP_US: Readonly<Record<Autopilot, number>> = { px4: 4000, ardupilot: 1000 };

/**
 * Make frontier-fly the simulator for `autopilot`. `send` gets bytes for the autopilot: binary MAVLink for
 * PX4, a line of JSON (as UTF-8) for ArduPilot.
 */
export function createAutopilotSim(autopilot: Autopilot, send: (bytes: Uint8Array) => void, options: AutopilotSimOptions): AutopilotSim {
  const ground = options.groundDown ?? (() => 0);
  if (autopilot === 'px4') {
    const session = new Px4SimSession(send, { home: options.home, seed: options.seed, lockstepTimeoutMs: options.lockstepTimeoutMs });
    session.quad.groundDown = ground;
    return {
      autopilot,
      receive: (bytes) => session.receive(bytes),
      async step() {
        const before = session.stats.timeouts;
        await session.step();
        return session.stats.timeouts === before;
      },
      abort: () => session.abort(),
      get simTimeSec() {
        return session.simTimeSec;
      },
      get armed() {
        return session.armed;
      },
      motors: session.motors,
      get state() {
        return session.quad.s;
      },
      geodetic: () => session.geodetic(),
      get stats() {
        const s = session.stats;
        return { steps: s.steps, simTimeSec: s.simTimeSec, timeouts: s.timeouts, controlsReceived: s.controlsReceived };
      },
    };
  }
  if (autopilot === 'ardupilot') {
    const encoder = new TextEncoder();
    const session = new ArduPilotSimSession((text) => send(encoder.encode(text)), {
      seed: options.seed,
      lockstepTimeoutMs: options.lockstepTimeoutMs,
      stepUs: AUTOPILOT_STEP_US.ardupilot,
    });
    session.quad.groundDown = ground;
    const frame = localFrame(options.home);
    return {
      autopilot,
      receive: (bytes) => session.receive(bytes),
      step: () => session.step(),
      abort: () => session.abort(),
      get simTimeSec() {
        return session.simTimeSec;
      },
      get armed() {
        return session.armed;
      },
      motors: session.motors,
      get state() {
        return session.quad.s;
      },
      geodetic() {
        const [n, e, d] = session.quad.s.pos;
        const g = frame.toGeo(e, n, 0);
        return { latDeg: g.latDeg, lonDeg: g.lonDeg, altM: options.home.altM - d };
      },
      get stats() {
        const s = session.stats;
        return { steps: s.steps, simTimeSec: s.simTimeSec, timeouts: s.timeouts, controlsReceived: s.controlsReceived };
      },
    };
  }
  throw new Error(`unknown autopilot ${String(autopilot)}: expected ${AUTOPILOTS.join(' or ')}`);
}
