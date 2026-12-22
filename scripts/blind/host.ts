// The pilot's side of the blind test, inside its container: loads one entry's pilot and answers the simulator over
// stdin and stdout. The simulator, the building and the key are in another process on the other side of the
// container's wall. It speaks the same wire format as python/frontierfly/_host.py (docs/PILOTS.md), which a
// pilot.py is handed to instead (blind/Dockerfile).
//
//   node host.mjs /entry/pilot.ts      an entry's own file
//   node host.mjs builtin:yamauchi     a pilot that ships with frontier-fly
import { existsSync, readFileSync, readSync, statSync, writeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { BASELINES } from '../../src/bench/baselines';
import type { BenchContext, BenchPilot } from '../../src/bench/pilot';
import { loadPilotFile } from '../../src/lab/pilotFile';
import type { SensorFrame } from '../../src/sim/sensorPlanner';

const WIRE = 1;
const MSG = { init: 1, reset: 2, act: 3, quit: 4, ready: 10, error: 11, done: 12, action: 13 } as const;
const GRID = { same: 0, full: 1, delta: 2 } as const;

class Closed extends Error {}

/** Waits for exactly `n` bytes: the simulator is waiting for the answer, so there is nothing else to do. */
function readExact(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  let at = 0;
  while (at < n) {
    let got = 0;
    try {
      got = readSync(0, out, at, n - at, null);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EAGAIN') continue;
      if ((e as NodeJS.ErrnoException).code !== 'EOF') throw e;
    }
    if (got === 0) throw new Closed();
    at += got;
  }
  return out;
}

function receive(): { kind: number; body: Uint8Array<ArrayBuffer> } {
  const n = new DataView(readExact(4).buffer).getUint32(0, true);
  const m = readExact(n);
  // A copy, so the body starts at byte 0 and its number arrays are aligned.
  return { kind: m[0]!, body: m.slice(1) };
}

function send(kind: number, body: Uint8Array = new Uint8Array(0)): void {
  const m = new Uint8Array(5 + body.length);
  new DataView(m.buffer).setUint32(0, 1 + body.length, true);
  m[4] = kind;
  m.set(body, 5);
  for (let at = 0; at < m.length; ) at += writeSync(1, m, at);
}

const text = (s: string): Uint8Array => new TextEncoder().encode(s);

interface Layout {
  wire: number;
  meta: Record<string, number>;
  metaLen: number;
  healthStates: readonly ('tracking' | 'degraded' | 'lost')[];
}

/** Rebuilds what the pilot is given from the simulator's messages. The grids arrive as changes since the last step. */
export class Frames {
  private grids: (Uint8Array | null)[] = [null, null, null];

  constructor(private readonly layout: Layout) {}

  context(body: Uint8Array<ArrayBuffer>): BenchContext {
    this.grids = [null, null, null];
    const m = this.layout.meta;
    const v = new Float64Array(body.buffer, 0, this.layout.metaLen);
    const at = 8 * this.layout.metaLen;
    return {
      speedH: v[m.speedH!]!, maxSteps: v[m.maxSteps!]!, dynamics: v[m.dynamics!] ? 'quad' : 'kinematic',
      ...(v[m.home!] ? { home: true } : {}), ...(v[m.personTask!] ? { person: true } : {}), ...(v[m.stairs!] ? { stairs: true } : {}), ...(v[m.dynamicTask!] ? { dynamic: true } : {}),
      ...(v[m.hasDrone!]
        ? { drone: { id: new TextDecoder().decode(body.subarray(at, at + v[m.droneIdLen!]!)), radiusM: v[m.droneRadius!]!, lidarRangeM: v[m.droneLidar!]!, speedV: v[m.droneSpeedV!]!, yawRate: v[m.droneYawRate!]! } }
        : {}),
    };
  }

  step(body: Uint8Array<ArrayBuffer>): { obs: Float32Array; frame: SensorFrame } {
    const m = this.layout.meta;
    const v = new Float64Array(body.buffer, 0, this.layout.metaLen);
    let at = 8 * this.layout.metaLen;
    const take = (n: number): Uint8Array<ArrayBuffer> => body.slice(at, (at += n));
    const obs = new Float32Array(take(4 * v[m.obsLen!]!).buffer);
    const lidar = new Float64Array(take(8 * v[m.lidarLen!]!).buffer);
    const cells = v[m.cells!]!;
    const slots = v[m.hasOccupied!] ? 3 : 2;
    for (let s = 0; s < slots; s++) {
      const mode = body[at++];
      if (mode === GRID.full) this.grids[s] = take(cells);
      else {
        const g = this.grids[s];
        if (!g) throw new Error('a grid changed before it was sent');
        if (mode === GRID.delta) {
          const k = new DataView(body.buffer, at, 4).getUint32(0, true);
          at += 4;
          const idx = new Uint32Array(take(4 * k).buffer);
          const val = take(k);
          for (let i = 0; i < k; i++) g[idx[i]!] = val[i]!;
        }
      }
    }
    if (slots === 2) this.grids[2] = null;
    const p = m.pos!;
    // The pilot gets copies of the grids: one that writes to them would drift from the simulator's.
    const frame: SensorFrame = {
      seen: this.grids[0]!.slice(), visited: this.grids[1]!.slice(), ...(this.grids[2] ? { occupied: this.grids[2].slice() } : {}),
      vw: v[m.vw!]!, vd: v[m.vd!]!, floors: v[m.floors!]!, floorHeight: v[m.floorHeight!]!,
      pos: [v[p]!, v[p + 1]!, v[p + 2]!], yaw: v[m.yaw!]!, lidar, alt: v[m.alt!]!,
      ...(v[m.hasVel!] ? { vel: [v[m.vel!]!, v[m.vel! + 1]!] as [number, number] } : {}),
      ...(v[m.hasHealth!]
        ? { health: { ok: v[m.healthOk!] === 1, sigmaM: v[m.sigmaM!]!, sigmaMapM: v[m.sigmaMapM!]!, sigmaYawRad: v[m.sigmaYaw!]!, state: this.layout.healthStates[v[m.healthState!]!] ?? 'lost' } }
        : {}),
    };
    return { obs, frame };
  }
}

/** A file the pilot imports by relative path. The container holds nothing but the entry and this host. */
function relative(path: string, from: string): { name: string; code: string } | null {
  const base = resolve(dirname(from), path);
  for (const name of [base, `${base}.ts`, `${base}.js`, `${base}.mjs`, `${base}.json`, resolve(base, 'index.ts'), resolve(base, 'index.js'), base.replace(/\.js$/, '.ts')]) {
    if (existsSync(name) && statSync(name).isFile()) return { name, code: readFileSync(name, 'utf8') };
  }
  return null;
}

async function open(pilot: string): Promise<BenchPilot> {
  if (pilot.startsWith('builtin:')) {
    const id = pilot.slice('builtin:'.length);
    if (!Object.hasOwn(BASELINES, id)) throw new Error(`there is no built-in pilot called ${id}`);
    return BASELINES[id]!();
  }
  return (await loadPilotFile(readFileSync(pilot, 'utf8'), resolve(pilot), { relative })).make();
}

async function main(): Promise<void> {
  // Answers go out on stdout, so nothing the pilot prints may.
  for (const k of ['log', 'info', 'debug', 'dir', 'table'] as const) console[k] = (...a: unknown[]) => console.error(...a);
  const why = (e: unknown): Uint8Array => text((e instanceof Error ? (e.stack ?? e.message) : String(e)).slice(0, 4000));
  let frames: Frames;
  let pilot: BenchPilot;
  try {
    const layout = JSON.parse(new TextDecoder().decode(receive().body)) as Layout;
    if (layout.wire !== WIRE) throw new Error(`the simulator speaks wire format ${layout.wire}, this host ${WIRE}`);
    frames = new Frames(layout);
    pilot = await open(process.argv[2] ?? '');
  } catch (e) {
    return send(MSG.error, why(e));
  }
  send(MSG.ready, text(JSON.stringify({ wire: WIRE, name: String(pilot.name) })));
  for (;;) {
    const { kind, body } = receive();
    if (kind === MSG.quit) return;
    try {
      if (kind === MSG.reset) {
        pilot.reset(frames.context(body));
        send(MSG.done);
      } else if (kind === MSG.act) {
        const { obs, frame } = frames.step(body);
        const a = pilot.act(obs, frame);
        if (!a || a.length !== 4) throw new Error('act() must return four numbers');
        const out = new DataView(new ArrayBuffer(24));
        for (let i = 0; i < 4; i++) out.setFloat32(4 * i, a[i]!, true);
        out.setFloat64(16, typeof pilot.protectionLevel === 'function' ? Number(pilot.protectionLevel()) : NaN, true);
        send(MSG.action, new Uint8Array(out.buffer));
      } else throw new Error(`unknown message ${kind}`);
    } catch (e) {
      return send(MSG.error, why(e));
    }
  }
}

main().then(
  () => process.exit(0),
  (e: unknown) => process.exit(e instanceof Closed ? 0 : 1),
);
