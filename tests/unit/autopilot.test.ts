// The autopilot link (src/autopilot): ArduPilot's JSON SITL protocol, the shared interface over PX4 and
// ArduPilot, and the Node transports behind `frontier-fly autopilot` (scripts/autopilot/serve.ts).
import { createSocket } from 'node:dgram';
import { connect } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../../scripts/cli/frontier-fly';
import { resolveWorld, serveAutopilot } from '../../scripts/autopilot/serve';
import {
  ArduPilotSimSession,
  decodeServoPacket,
  encodeJsonState,
  encodeServoPacket,
  pwmToOutput,
  SERVO_MAGIC_16,
  SERVO_MAGIC_32,
} from '../../src/autopilot/ardupilot';
import { AUTOPILOT_PORTS, AUTOPILOTS, createAutopilotSim } from '../../src/autopilot';
import { GEO_ORIGINS } from '../../src/mission/export/geo';
import { GRAVITY, IRIS } from '../../src/px4/quad';

/** PWM that makes the Iris hover: rotor speed for weight / 4 per rotor, through the output map. */
const HOVER_PWM = Math.round(1000 + 1000 * ((Math.sqrt((IRIS.massKg * GRAVITY) / (4 * IRIS.kf)) - IRIS.omegaIdle) / IRIS.omegaScale));

const servo = (frameCount: number, pwm: number) => encodeServoPacket({ frameRate: 1000, frameCount, pwm: new Uint16Array(16).fill(1000).fill(pwm, 0, 4) });

/**
 * ArduPilot's own reader, as libraries/SITL/SIM_JSON.cpp does it: find the section, then the key inside
 * it with strstr, skip the key and two characters, then sscanf "[%f, %f, %f]". Returns what it read, or
 * null where ArduPilot would have failed.
 */
function arduPilotRead(line: string, section: string, key: string, count: number): number[] | null {
  let p = section ? line.indexOf(section) : 0;
  if (p < 0) return null;
  if (section) p += section.length + 1;
  const k = line.indexOf(key, p);
  if (k < 0) return null;
  const rest = line.slice(k + key.length + 2);
  if (count === 1) return [Number.parseFloat(rest)];
  const pattern = new RegExp(`^\\[${Array.from({ length: count }, () => '(-?[0-9.eE+-]+)').join(', ')}\\]`);
  const m = pattern.exec(rest);
  return m ? m.slice(1).map(Number) : null;
}

describe('ArduPilot JSON SITL protocol', () => {
  it('decodes 16- and 32-channel servo packets and refuses anything else', () => {
    const pwm = new Uint16Array(16).map((_, i) => 1000 + i * 10);
    const p = decodeServoPacket(encodeServoPacket({ frameRate: 400, frameCount: 70000, pwm }))!;
    expect(p.frameRate).toBe(400);
    expect(p.frameCount).toBe(70000);
    expect(Array.from(p.pwm)).toEqual(Array.from(pwm));
    const bytes = encodeServoPacket({ frameRate: 1200, frameCount: 3, pwm: new Uint16Array(32).fill(1500) });
    expect(bytes.length).toBe(8 + 64);
    expect(new DataView(bytes.buffer).getUint16(0, true)).toBe(SERVO_MAGIC_32);
    expect(decodeServoPacket(bytes)!.pwm).toHaveLength(32);
    const short = encodeServoPacket({ frameRate: 1, frameCount: 1, pwm }).subarray(0, 20);
    expect(decodeServoPacket(short)).toBeNull();
    const wrong = encodeServoPacket({ frameRate: 1, frameCount: 1, pwm });
    new DataView(wrong.buffer).setUint16(0, SERVO_MAGIC_16 + 1, true);
    expect(decodeServoPacket(wrong)).toBeNull();
  });

  it('writes the state so that ArduPilot\'s strstr and sscanf reader finds every field', () => {
    const line = encodeJsonState({
      timestamp: 12.345,
      gyro: [0.01, -0.02, 3e-7],
      accelBody: [0.1, -0.2, -9.80665],
      position: [1.5, -2.25, -10],
      quaternion: [1, 0, 0, 0],
      velocity: [0.5, 0, -1],
    });
    expect(line.startsWith('\n{') && line.endsWith('}\n')).toBe(true);
    expect(JSON.parse(line)).toBeTruthy();
    const body = line.trim();
    expect(arduPilotRead(body, '', 'timestamp', 1)).toEqual([12.345]);
    expect(arduPilotRead(body, 'imu', 'gyro', 3)).toEqual([0.01, -0.02, 3e-7]);
    expect(arduPilotRead(body, 'imu', 'accel_body', 3)).toEqual([0.1, -0.2, -9.80665]);
    expect(arduPilotRead(body, '', 'position', 3)).toEqual([1.5, -2.25, -10]);
    expect(arduPilotRead(body, '', 'quaternion', 4)).toEqual([1, 0, 0, 0]);
    expect(arduPilotRead(body, '', 'velocity', 3)).toEqual([0.5, 0, -1]);
    // A NaN would stop ArduPilot's parser mid-line; it never goes out.
    expect(encodeJsonState({ timestamp: Number.NaN, gyro: [0, 0, 0], accelBody: [0, 0, 0], position: [0, 0, 0], quaternion: [1, 0, 0, 0], velocity: [0, 0, 0] })).not.toMatch(/NaN|Infinity/);
  });

  it('maps PWM onto 0..1 over MOT_PWM_MIN..MOT_PWM_MAX, clamped', () => {
    expect(pwmToOutput(1000)).toBe(0);
    expect(pwmToOutput(1500)).toBe(0.5);
    expect(pwmToOutput(2100)).toBe(1);
    expect(pwmToOutput(0)).toBe(0);
    expect(pwmToOutput(1550, 1100, 1900)).toBeCloseTo(0.5625, 10);
  });

  it('steps once per frame in lockstep, answers a resent frame without stepping, and reads arming from the outputs', async () => {
    const replies: string[] = [];
    const s = new ArduPilotSimSession((t) => replies.push(t), { lockstepTimeoutMs: 1000 });
    s.receive(servo(1, 1000));
    expect(await s.step()).toBe(true);
    expect(s.armed).toBe(false);
    expect(replies).toHaveLength(1);
    // Disarmed on the pad: one g up in the body frame, at rest.
    const first = JSON.parse(replies[0]!) as { timestamp: number; imu: { accel_body: number[] }; position: number[] };
    expect(first.timestamp).toBeCloseTo(0.001, 9);
    expect(first.imu.accel_body[2]).toBeCloseTo(-GRAVITY, 1);
    expect(first.position).toEqual([0, 0, 0]);
    s.receive(servo(1, 1000));
    expect(replies).toHaveLength(2);
    expect(replies[1]).toBe(replies[0]);
    expect(s.stats.resent).toBe(1);
    expect(s.stats.steps).toBe(1);
    s.receive(new Uint8Array([1, 2, 3]));
    expect(s.stats.badPackets).toBe(1);
    s.receive(servo(2, HOVER_PWM));
    await s.step();
    expect(s.armed).toBe(true);
    expect(s.motors[0]).toBeCloseTo((HOVER_PWM - 1000) / 1000, 6);
  });

  it('gives up on a step after the timeout without advancing time', async () => {
    const s = new ArduPilotSimSession(() => {}, { lockstepTimeoutMs: 1 });
    expect(await s.step()).toBe(false);
    expect(s.stats.timeouts).toBe(1);
    expect(s.simTimeSec).toBe(0);
  });

  it('lifts off above hover PWM and holds height near it', async () => {
    const s = new ArduPilotSimSession(() => {}, { lockstepTimeoutMs: 1000 });
    let frame = 0;
    const fly = async (pwm: number, seconds: number) => {
      for (let i = 0; i < seconds * 1000; i++) {
        s.receive(servo(++frame, pwm));
        await s.step();
      }
    };
    await fly(HOVER_PWM + 80, 1.5);
    expect(s.quad.s.onGround).toBe(false);
    const climbing = s.quad.s.vel[2];
    expect(climbing).toBeLessThan(-0.3);
    // At hover output thrust matches weight, so only air drag acts: the climb slows and never reverses.
    await fly(HOVER_PWM, 1);
    const v1 = s.quad.s.vel[2];
    expect(v1).toBeGreaterThan(climbing);
    expect(v1).toBeLessThan(0);
    await fly(HOVER_PWM, 0.5);
    expect(s.quad.s.vel[2]).toBeGreaterThan(v1);
    expect(s.quad.s.vel[2]).toBeLessThan(0);
    expect(s.simTimeSec).toBeCloseTo(3, 6);
  });
});

describe('createAutopilotSim', () => {
  it('names both autopilots and the ports their SITL expects', () => {
    expect(AUTOPILOTS).toEqual(['px4', 'ardupilot']);
    expect(AUTOPILOT_PORTS).toEqual({ px4: 4560, ardupilot: 9002 });
    expect(() => createAutopilotSim('betaflight' as never, () => {}, { home: GEO_ORIGINS['px4-sitl'] })).toThrow(/unknown autopilot/);
  });

  for (const autopilot of AUTOPILOTS) {
    it(`${autopilot}: starts on the pad at home, and reports a step the autopilot did not answer`, async () => {
      const home = GEO_ORIGINS[autopilot === 'px4' ? 'px4-sitl' : 'ardupilot-sitl'];
      const sim = createAutopilotSim(autopilot, () => {}, { home, lockstepTimeoutMs: 1, groundDown: () => 0 });
      expect(sim.autopilot).toBe(autopilot);
      expect(await sim.step()).toBe(false);
      expect(sim.stats.timeouts).toBe(1);
      expect(sim.armed).toBe(false);
      expect(sim.state.onGround).toBe(true);
      const g = sim.geodetic();
      expect(g.latDeg).toBeCloseTo(home.latDeg, 7);
      expect(g.lonDeg).toBeCloseTo(home.lonDeg, 7);
      expect(g.altM).toBeCloseTo(home.altM, 6);
    });
  }

  it('ardupilot: answers each servo packet with one JSON line as UTF-8 bytes', async () => {
    const out: Uint8Array[] = [];
    const sim = createAutopilotSim('ardupilot', (b) => out.push(b), { home: GEO_ORIGINS['ardupilot-sitl'], lockstepTimeoutMs: 1000 });
    sim.receive(servo(1, 1000));
    expect(await sim.step()).toBe(true);
    const text = new TextDecoder().decode(out[0]);
    expect(JSON.parse(text).quaternion).toEqual([1, 0, 0, 0]);
    expect(sim.stats.controlsReceived).toBe(1);
  });
});

describe('serveAutopilot (frontier-fly autopilot)', () => {
  const flat = { home: GEO_ORIGINS['ardupilot-sitl'], label: 'test', pad: { x: 0, y: 0, groundZ: 0 }, seed: null, groundDown: () => 0, trees: [] };

  it('serves ArduPilot over UDP in lockstep and stops at the duration', async () => {
    let port = 0;
    let handle!: ReturnType<typeof serveAutopilot>;
    await new Promise<void>((resolve) => {
      handle = serveAutopilot({ autopilot: 'ardupilot', world: flat, port: 0, durationSec: 0.05, log: () => {}, onListening: (p) => ((port = p), resolve()) });
    });
    const client = createSocket('udp4');
    let frame = 0;
    let lines = 0;
    client.on('message', (msg) => {
      lines++;
      expect(JSON.parse(msg.toString()).timestamp).toBeCloseTo(frame / 1000, 9);
      client.send(servo(++frame, 1000), port, '127.0.0.1');
    });
    await new Promise<void>((r) => client.bind(0, '127.0.0.1', r));
    client.send(servo(++frame, 1000), port, '127.0.0.1');
    const summary = await handle.done;
    client.close();
    expect(summary.ended).toBe('duration');
    expect(summary.steps).toBe(50);
    expect(summary.simTimeSec).toBeCloseTo(0.05, 6);
    expect(summary.everArmed).toBe(false);
    expect(lines).toBeGreaterThanOrEqual(49);
  });

  it('serves PX4 over TCP, one autopilot at a time, and ends when it disconnects', async () => {
    let port = 0;
    let handle!: ReturnType<typeof serveAutopilot>;
    await new Promise<void>((resolve) => {
      handle = serveAutopilot({ autopilot: 'px4', world: { ...flat, home: GEO_ORIGINS['px4-sitl'] }, port: 0, speed: 0, log: () => {}, onListening: (p) => ((port = p), resolve()) });
    });
    const sock = connect(port, '127.0.0.1');
    let bytes = 0;
    sock.on('data', (d: Buffer) => (bytes += d.length));
    await new Promise((r) => setTimeout(r, 300));
    sock.destroy();
    const summary = await handle.done;
    expect(summary.ended).toBe('disconnected');
    expect(summary.autopilot).toBe('px4');
    // PX4 never answered, so each step waited out the lockstep timeout and still sent sensors.
    expect(summary.timeouts).toBeGreaterThan(0);
    expect(bytes).toBeGreaterThan(0);
  });

  it('finds the woods and the pad from a seed, as `frontier-fly plan --seed` does', () => {
    const w = resolveWorld({ autopilot: 'ardupilot', seed: 4242 });
    expect(w.home).toEqual(GEO_ORIGINS['ardupilot-sitl']);
    expect(w.seed).toBe(4242);
    expect(w.trees.length).toBeGreaterThan(10);
    expect(w.groundDown(0, 0)).toBeCloseTo(0, 6);
    expect(resolveWorld({ autopilot: 'px4' }).home).toEqual(GEO_ORIGINS['px4-sitl']);
  });
});

describe('frontier-fly autopilot', () => {
  let stderr: string[];
  beforeEach(() => {
    stderr = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => (stderr.push(String(s)), true));
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });
  afterEach(() => vi.restoreAllMocks());

  it('refuses an unknown firmware, a bad port and a plan mixed with --seed before listening', async () => {
    expect(await main(['autopilot', '--firmware', 'betaflight'])).toBe(2);
    expect(stderr.join('')).toMatch(/unknown firmware "betaflight"; known: px4, ardupilot/);
    expect(await main(['autopilot', '--port', '70000'])).toBe(2);
    expect(await main(['autopilot', '--plan', 'nope.plan'])).toBe(2);
    expect(await main(['autopilot', '--speed', '-1'])).toBe(2);
  });
});
