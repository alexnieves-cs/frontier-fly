/**
 * A team's SITL build: is it there, and is it one? Kept apart from sitl.ts so the command line can ask
 * without loading the PX4 link, whose imports read the command line themselves (scripts/physics/maneuvers.ts).
 */
import { existsSync } from 'node:fs';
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
