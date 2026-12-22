/**
 * Loads a person's own pilot file (TypeScript or JavaScript, docs/PILOTS.md) without a build step, in a browser
 * worker or in the bundled command line. Types are stripped, imports of `frontier-fly` get the published API, and
 * the default export is the pilot.
 *
 * This runs the file. Only ever call it on code the person at the keyboard chose: a report or a share link never
 * carries pilot code.
 */
import type { BenchPilot, BenchPilotFactory } from '../bench/pilot';

export const MAX_PILOT_BYTES = 4 * 1024 * 1024;

export class PilotFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PilotFileError';
  }
}

export interface PilotFileOptions {
  /**
   * Finds a file the pilot imports with a relative path: its code and its own name, or null. Left out in the
   * browser, where a pilot is one file.
   */
  relative?: (path: string, from: string) => { name: string; code: string } | null;
  /** Called once everything the loader needs is in, just before the pilot's own code runs. */
  beforeRun?: () => void;
}

export interface LoadedPilot {
  name: string;
  /** A fresh pilot for one flight, so nothing carries over from the last. */
  make(): Promise<BenchPilot>;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The packages a pilot may import. Loaded only when a pilot file is. */
async function packages(): Promise<Record<string, unknown>> {
  const [stable, experimental] = await Promise.all([import('../api/index'), import('../api/experimental')]);
  return { 'frontier-fly': stable, 'frontier-fly/experimental': experimental };
}

export async function loadPilotFile(code: string, fileName: string, opts: PilotFileOptions = {}): Promise<LoadedPilot> {
  if (/\.py$/i.test(fileName)) throw new PilotFileError(`${fileName} is a Python pilot. Those run from the command line: frontier-fly crash-test --pilot ${fileName}`);
  if (code.length > MAX_PILOT_BYTES) throw new PilotFileError(`${fileName} is larger than ${MAX_PILOT_BYTES / 1024 / 1024} MB.`);
  const [{ transform }, known] = await Promise.all([import('sucrase'), packages()]);
  const loaded = new Map<string, { exports: Record<string, unknown> }>();

  const run = (source: string, name: string): Record<string, unknown> => {
    const had = loaded.get(name);
    if (had) return had.exports;
    const mod: { exports: Record<string, unknown> } = { exports: {} };
    loaded.set(name, mod);
    if (/\.json$/i.test(name)) return (mod.exports = JSON.parse(source) as Record<string, unknown>);
    let js: string;
    try {
      js = transform(source, { transforms: ['typescript', 'imports'], filePath: name, production: true }).code;
    } catch (e) {
      throw new PilotFileError(`${message(e).replace(/^Error transforming [^:]*: /, `${name}: `)}`);
    }
    const require = (id: string): unknown => {
      if (known[id]) return known[id];
      if (id.startsWith('.')) {
        const found = opts.relative?.(id, name);
        if (found) return run(found.code, found.name);
        throw new PilotFileError(`${name} imports ${id}. ${opts.relative ? 'That file was not found.' : 'In the browser a pilot is one file: put what it needs in the same file, or use the command line.'}`);
      }
      throw new PilotFileError(`${name} imports ${id}. A pilot can import frontier-fly and frontier-fly/experimental, and nothing else.`);
    };
    new Function('require', 'module', 'exports', `"use strict";${js}\n//# sourceURL=${name.replace(/\s/g, '_')}`)(require, mod, mod.exports);
    return mod.exports;
  };

  let factory: unknown;
  opts.beforeRun?.();
  try {
    factory = run(code, fileName).default;
  } catch (e) {
    if (e instanceof PilotFileError) throw e;
    throw new PilotFileError(`${fileName} failed while loading: ${message(e)}`);
  }
  if (typeof factory !== 'function') throw new PilotFileError(`${fileName} has no pilot. Its default export must be a function that returns { name, reset, act }.`);
  const make = async (): Promise<BenchPilot> => {
    const p = await (factory as BenchPilotFactory)();
    if (typeof p !== 'object' || p === null || typeof p.act !== 'function') throw new PilotFileError(`${fileName}: the pilot it makes has no act(obs, frame) method.`);
    if (typeof p.reset !== 'function') throw new PilotFileError(`${fileName}: the pilot it makes has no reset(context) method. It may be empty.`);
    return p;
  };
  const first = await make().catch((e: unknown) => {
    throw e instanceof PilotFileError ? e : new PilotFileError(`${fileName}: making the pilot failed: ${message(e)}`);
  });
  return { name: typeof first.name === 'string' && first.name.trim() ? first.name.trim().slice(0, 80) : fileName, make };
}

/** The pilot a person starts from when they write one in the page. It flies, and it is not good. */
export const STARTER_PILOT = `import { LIDAR_H, LIDAR_MAX, OBS } from 'frontier-fly';
import type { BenchPilotFactory } from 'frontier-fly';

// Called 20 times a second. obs is what the drone senses; the return value is
// [forward, left, up, turn], each from -1 to 1.
const pilot: BenchPilotFactory = () => ({
  name: 'My first pilot',
  reset() {},
  act(obs) {
    // Unit direction to the next unexplored place, relative to the nose, less a brake on the speed.
    let forward = 0.2 * obs[OBS.wpDir] - obs[OBS.vel];
    let left = 0.2 * obs[OBS.wpDir + 1] - obs[OBS.vel + 1];
    // Every lidar ray that is closer than 0.5 m pushes the drone away from it.
    for (let i = 0; i < LIDAR_H; i++) {
      const range = obs[OBS.lidar + i] * LIDAR_MAX;
      if (range > 0.5) continue;
      const angle = (i / LIDAR_H) * 2 * Math.PI;
      forward -= 0.5 * (0.5 - range) * Math.cos(angle);
      left -= 0.5 * (0.5 - range) * Math.sin(angle);
    }
    // It never comes home when time runs out. That is the first thing to add.
    return new Float32Array([forward, left, 0, 0]);
  },
});

export default pilot;
`;
