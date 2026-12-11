/**
 * Serve frontier-fly's physics to a PX4 or ArduPilot SITL over the socket each one expects, and record
 * the true track. Behind `frontier-fly autopilot` and the flight checks (scripts/px4/run-check.sh).
 *
 *   PX4:       frontier-fly listens on TCP 4560; PX4 SITL (airframe 10016, generic quad) connects.
 *   ArduPilot: frontier-fly listens on UDP 9002; ArduPilot SITL started with --model JSON sends to it.
 *
 * Loopback only: an autopilot in SITL runs on this machine, and nothing on the network should reach
 * the port. Simulation only.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createSocket } from 'node:dgram';
import { createServer, type Socket } from 'node:net';
import { AUTOPILOT_PORTS, createAutopilotSim, type Autopilot, type AutopilotSim } from '../../src/autopilot';
import { buildMissionWorld } from '../../src/mission/autonomy/world';
import { GEO_ORIGINS, type GeoOriginId, type GeoPoint } from '../../src/mission/export/geo';
import { routeFromCoverage } from '../../src/mission/export/route';
import { woodsSampleMission } from '../../src/mission/outdoorWorld';
import { sampleHeight } from '../../src/world/outdoor/terrain';
import type { TreeInstance } from '../../src/world/outdoor/types';

/** Where the autopilot flies: the pad on the globe, and the woods (terrain and trees) around it, if any. */
export interface AutopilotWorld {
  home: GeoPoint;
  /** Human-readable, for the log. */
  label: string;
  /** The pad in the sim frame (x east, y north, meters) and the ground height there. */
  pad: { x: number; y: number; groundZ: number };
  seed: number | null;
  groundDown: (north: number, east: number) => number;
  trees: TreeInstance[];
}

/** The default SITL home of each autopilot, where their own simulators start. */
export const DEFAULT_HOME: Readonly<Record<Autopilot, GeoOriginId>> = { px4: 'px4-sitl', ardupilot: 'ardupilot-sitl' };

function woodsAt(seed: number, home: GeoPoint, pad?: AutopilotWorld['pad']): AutopilotWorld {
  const world = buildMissionWorld({ seed });
  const p = pad ?? routeFromCoverage(woodsSampleMission(seed), world).home;
  const terrain = world.outdoor.terrain;
  return {
    home,
    label: `woods seed ${seed}`,
    pad: { x: p.x, y: p.y, groundZ: p.groundZ },
    seed,
    groundDown: (north, east) => -(sampleHeight(terrain, p.x + east, p.y + north) - p.groundZ),
    trees: world.outdoor.trees.filter((t) => t.kind !== 'undergrowth'),
  };
}

function flatAt(home: GeoPoint, label: string): AutopilotWorld {
  return { home, label, pad: { x: 0, y: 0, groundZ: 0 }, seed: null, groundDown: () => 0, trees: [] };
}

/**
 * The world for a flight. A plan written by `frontier-fly plan` or scripts/px4/export-plans.ts brings its
 * home; its `.meta.json`, when there is one beside it, brings the woods it was planned over. Without a
 * plan, `seed` picks the woods (the same pad `frontier-fly plan --seed` uses) at `home`.
 */
export function resolveWorld(opts: { autopilot: Autopilot; plan?: string; seed?: number; home?: GeoOriginId }): AutopilotWorld {
  const home = GEO_ORIGINS[opts.home ?? DEFAULT_HOME[opts.autopilot]];
  if (opts.plan) {
    const metaPath = opts.plan.replace(/\.plan$/u, '.meta.json');
    if (existsSync(metaPath)) {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as {
        site: { kind: 'woods'; seed: number } | { kind: 'practice' };
        pad: AutopilotWorld['pad'];
        home: GeoPoint;
      };
      return meta.site.kind === 'woods' ? woodsAt(meta.site.seed, meta.home, meta.pad) : { ...flatAt(meta.home, 'practice site'), pad: meta.pad };
    }
    const plan = JSON.parse(readFileSync(opts.plan, 'utf8')) as { mission?: { plannedHomePosition?: number[] } };
    const [latDeg, lonDeg, altM] = plan.mission?.plannedHomePosition ?? [];
    if (typeof latDeg !== 'number' || typeof lonDeg !== 'number') throw new Error(`${opts.plan} has no mission.plannedHomePosition`);
    return flatAt({ latDeg, lonDeg, altM: typeof altM === 'number' ? altM : 0 }, 'flat ground at the plan home');
  }
  return woodsAt(opts.seed ?? 4242, home);
}

/** Distance from a sim-frame point to a tree's trunk cylinder or canopy sphere, whichever is closer. */
function treeClearance(trees: TreeInstance[], x: number, y: number, z: number): number {
  let best = Infinity;
  for (const t of trees) {
    const dxy = Math.hypot(x - t.x, y - t.y);
    if (dxy > 20) continue;
    const top = t.z + t.trunkHeight;
    const trunkDz = z > top ? z - top : z < t.z ? t.z - z : 0;
    const trunk = Math.hypot(Math.max(0, dxy - t.trunkRadius), trunkDz);
    const canopy = Math.hypot(dxy, z - (t.z + t.canopyZ)) - t.canopyRadius;
    best = Math.min(best, trunk, canopy);
  }
  return best;
}

export interface ServeOptions {
  autopilot: Autopilot;
  world: AutopilotWorld;
  port?: number;
  /** PX4 only: times real time (0 = as fast as PX4 answers). ArduPilot sets its own pace with --speedup. */
  speed?: number;
  /** Write the true track (1 Hz) and the closest approach to any tree here. */
  truthPath?: string;
  /** Stop after this many simulated seconds. */
  durationSec?: number;
  /** ArduPilot only: stop when it has been silent this long (wall seconds) after its first frame. Default 5. */
  idleSec?: number;
  seed?: number;
  log?: (line: string) => void;
  /** Called once the socket is listening, with its port (useful with port 0). */
  onListening?: (port: number) => void;
}

export interface ServeSummary {
  autopilot: Autopilot;
  simTimeSec: number;
  steps: number;
  timeouts: number;
  everArmed: boolean;
  minTreeClearanceM: number | null;
  touchdownSpeedMps: number;
  /** Why the session ended. */
  ended: 'disconnected' | 'idle' | 'duration' | 'stopped';
}

/** A running session: `done` settles when the autopilot goes away or the duration is up; `stop` ends it now. */
export interface ServeHandle {
  done: Promise<ServeSummary>;
  stop(): void;
}

export function serveAutopilot(opts: ServeOptions): ServeHandle {
  const { autopilot, world } = opts;
  const log = opts.log ?? ((line: string) => console.log(line));
  const port = opts.port ?? AUTOPILOT_PORTS[autopilot];
  const speed = autopilot === 'px4' ? (opts.speed ?? 1) : 0;
  const idleMs = (opts.idleSec ?? 5) * 1000;
  const truth: number[][] = [];
  let minTree = Infinity;
  let touchdown = 0;
  let everArmed = false;
  let stopped = false;
  let closeTransport = (): void => {};
  let finish: (ended: ServeSummary['ended']) => void = () => {};
  let sim: AutopilotSim | null = null;

  const writeTruth = (): void => {
    if (!opts.truthPath) return;
    writeFileSync(
      opts.truthPath,
      `${JSON.stringify({
        autopilot,
        columns: ['t', 'east', 'north', 'up', 'armed'],
        track: truth,
        minTreeClearanceM: Number.isFinite(minTree) ? +minTree.toFixed(2) : null,
        touchdownSpeedMps: +touchdown.toFixed(2),
      })}\n`,
    );
  };

  const done = new Promise<ServeSummary>((resolve, reject) => {
    let settled = false;
    finish = (ended) => {
      if (settled) return;
      settled = true;
      stopped = true;
      sim?.abort();
      closeTransport();
      writeTruth();
      const st = sim?.stats;
      resolve({
        autopilot,
        simTimeSec: +(sim?.simTimeSec ?? 0).toFixed(3),
        steps: st?.steps ?? 0,
        timeouts: st?.timeouts ?? 0,
        everArmed,
        minTreeClearanceM: Number.isFinite(minTree) ? +minTree.toFixed(2) : null,
        touchdownSpeedMps: +touchdown.toFixed(2),
        ended,
      });
    };

    /** The lockstep loop, shared by both transports. `alive` says whether the autopilot is still there. */
    const run = async (s: AutopilotSim, alive: () => 'yes' | 'disconnected' | 'idle'): Promise<void> => {
      const wall0 = performance.now();
      let nextTruth = 0;
      let nextLog = 0;
      let wasAirborne = false;
      while (!stopped) {
        const state = alive();
        if (state !== 'yes') return finish(state);
        const vz = s.state.vel[2];
        await s.step();
        const t = s.simTimeSec;
        const st = s.state;
        everArmed ||= s.armed;
        if (!st.onGround) wasAirborne = true;
        if (wasAirborne && st.onGround) touchdown = Math.max(touchdown, vz);
        const [n, e, d] = st.pos;
        if (!st.onGround && world.trees.length) minTree = Math.min(minTree, treeClearance(world.trees, world.pad.x + e, world.pad.y + n, world.pad.groundZ - d));
        if (t >= nextTruth) {
          truth.push([Math.round(t * 10) / 10, +e.toFixed(2), +n.toFixed(2), +(-d).toFixed(2), s.armed ? 1 : 0]);
          nextTruth += 1;
        }
        if (t >= nextLog) {
          const motors = Array.from(s.motors, (m) => m.toFixed(2)).join(',');
          log(`t=${t.toFixed(0)}s armed=${s.armed} ned=(${n.toFixed(1)}, ${e.toFixed(1)}, ${d.toFixed(1)}) motors=${motors} timeouts=${s.stats.timeouts}`);
          nextLog += 10;
          writeTruth();
        }
        if (opts.durationSec !== undefined && t >= opts.durationSec - 1e-9) return finish('duration');
        if (speed > 0) {
          const ahead = t * 1000 - (performance.now() - wall0) * speed;
          if (ahead > 5) await new Promise((r) => setTimeout(r, ahead / speed));
        }
      }
    };

    const simOptions = { home: world.home, seed: opts.seed, lockstepTimeoutMs: 100, groundDown: world.groundDown };

    if (autopilot === 'px4') {
      let client: Socket | null = null;
      const server = createServer((socket) => {
        if (client) {
          // One autopilot per session: a second connection would fight the first for the vehicle.
          socket.destroy();
          return;
        }
        client = socket;
        server.close();
        socket.setNoDelay(true);
        log(`PX4 connected from ${socket.remoteAddress}:${socket.remotePort}`);
        let open = true;
        const s = createAutopilotSim('px4', (bytes) => socket.write(bytes), simOptions);
        sim = s;
        socket.on('data', (chunk: Buffer) => s.receive(chunk));
        socket.on('close', () => {
          open = false;
          s.abort();
        });
        socket.on('error', () => {
          open = false;
        });
        void run(s, () => (open ? 'yes' : 'disconnected')).catch(reject);
      });
      closeTransport = () => {
        server.close();
        client?.destroy();
      };
      server.on('error', reject);
      server.listen(port, '127.0.0.1', () => {
        const bound = (server.address() as { port: number }).port;
        log(`waiting for PX4 on TCP ${bound} (${world.label})`);
        opts.onListening?.(bound);
      });
      return;
    }

    const socket = createSocket('udp4');
    let peer: { address: string; port: number } | null = null;
    let lastPacket = 0;
    const s = createAutopilotSim('ardupilot', (bytes) => {
      if (peer) socket.send(bytes, peer.port, peer.address);
    }, simOptions);
    sim = s;
    socket.on('message', (msg, rinfo) => {
      if (rinfo.address !== '127.0.0.1') return;
      if (!peer) log(`ArduPilot connected from ${rinfo.address}:${rinfo.port}`);
      peer = { address: rinfo.address, port: rinfo.port };
      lastPacket = performance.now();
      s.receive(msg);
    });
    socket.on('error', reject);
    closeTransport = () => {
      try {
        socket.close();
      } catch {
        // already closed
      }
    };
    socket.bind(port, '127.0.0.1', () => {
      const bound = socket.address().port;
      log(`waiting for ArduPilot on UDP ${bound} (${world.label})`);
      opts.onListening?.(bound);
      void run(s, () => (peer && performance.now() - lastPacket > idleMs ? 'idle' : 'yes')).catch(reject);
    });
  });

  return { done, stop: () => finish('stopped') };
}
