/**
 * A team's SITL build: is it there, and is it one? Kept apart from sitl.ts so the command line can ask
 * without loading the PX4 link, whose imports read the command line themselves (scripts/physics/maneuvers.ts).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join, resolve } from 'node:path';

export type Firmware = 'px4' | 'ardupilot';
export const FIRMWARE_NAME: Readonly<Record<Firmware, string>> = { px4: 'PX4', ardupilot: 'ArduPilot' };

export class SitlError extends Error {}

/** The files a build directory must hold, and how to get one. */
export function checkBuild(firmware: Firmware, build: string | undefined): string {
  const env = firmware === 'px4' ? 'PX4_BUILD' : 'ARDUPILOT_BUILD';
  if (!build) throw new SitlError(`no ${FIRMWARE_NAME[firmware]} build: pass --build or set ${env}`);
  const dir = resolve(build);
  const need = firmware === 'px4' ? ['bin/px4', 'etc'] : ['bin/arducopter'];
  for (const f of need) {
    if (!existsSync(join(dir, f))) {
      const how = firmware === 'px4' ? 'make px4_sitl_default builds it in build/px4_sitl_default' : './waf configure --board sitl && ./waf copter builds it in build/sitl';
      throw new SitlError(`${dir} has no ${f}. ${how}.`);
    }
  }
  return dir;
}

const VERSION: Readonly<Record<Firmware, RegExp>> = { px4: /PX4 version: (?:Release )?v?(\d+\.\d+\.\d+)/iu, ardupilot: /ArduCopter V?(\d+\.\d+\.\d+)/u };

/** The version in what an autopilot says about itself, or undefined. */
export function parseVersion(firmware: Firmware, text: string): string | undefined {
  return VERSION[firmware].exec(text)?.[1];
}

/** The version of a build. PX4 answers its own `ver` command while `instance` runs; ArduCopter carries its banner in the program. */
export function buildVersion(firmware: Firmware, build: string, instance: number): string | undefined {
  if (firmware === 'ardupilot') return parseVersion(firmware, readFileSync(join(build, 'bin/arducopter'), 'latin1'));
  const ver = join(build, 'bin/px4-ver');
  if (!existsSync(ver)) return undefined;
  return parseVersion(firmware, spawnSync(ver, ['--instance', String(instance), 'all'], { encoding: 'utf8', timeout: 3000 }).stdout ?? '');
}

/** Simulator instances that can run at once: past this, one instance's MAVLink ports reach the next one's. */
const MAX_INSTANCES = 20;
/** Loopback ports held for a whole test, one per instance: the autopilots' own ports are free for a moment between flights. */
const CLAIM_PORT: Readonly<Record<Firmware, number>> = { px4: 4700, ardupilot: 4740 };

const listenOn = (port: number): Promise<Server | null> =>
  new Promise((done) => {
    const server = createServer((s) => s.destroy());
    server.once('error', () => done(null));
    server.listen(port, '127.0.0.1', () => done(server));
  });

/** `n` simulator instances whose ports nobody uses, so tests can run side by side. `release` gives them back, as does the end of the process. */
export async function claimInstances(firmware: Firmware, n: number): Promise<{ instances: number[]; release: () => void }> {
  const held: Server[] = [];
  const instances: number[] = [];
  const release = () => held.splice(0).forEach((s) => s.close());
  for (let i = 0; i < MAX_INSTANCES && instances.length < n; i++) {
    const claim = await listenOn(CLAIM_PORT[firmware] + i);
    if (!claim) continue;
    // PX4 connects to the simulator on this TCP port; another simulator may be there already.
    const sim = firmware === 'px4' ? await listenOn(4560 + i) : null;
    if (firmware === 'px4' && !sim) {
      claim.close();
      continue;
    }
    if (sim) await new Promise((r) => sim.close(r));
    held.push(claim);
    instances.push(i);
  }
  if (instances.length === n) return { instances, release };
  release();
  throw new SitlError(`no free simulator ports for ${n} ${FIRMWARE_NAME[firmware]} at once: ${instances.length} of ${MAX_INSTANCES} sets are free. Stop other simulators or lower --jobs`);
}
