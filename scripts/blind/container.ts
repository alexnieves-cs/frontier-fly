// The wall around a blind test entry: one container per flight. What each option takes away from the pilot is
// written beside it, and tests/blind/containment.test.ts tries to get it back (docs/BLIND_TEST.md).
import { build } from 'esbuild';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SandboxOptions } from '../bench/sandbox';

export const IMAGE = 'frontier-fly-blind';

/** `docker run` options for one flight. */
export function containerArgs(name: string, entryDir: string | null, pilot: string, image = IMAGE): string[] {
  return [
    'run', '--rm', '--interactive', '--name', name,
    '--network', 'none', // no way out: what it sees in a hidden building cannot be sent anywhere
    '--read-only', // nothing written in one flight is there in the next
    '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=64m', // scratch space that goes with the container
    '--user', '65534:65534', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--ipc', 'none', '--pids-limit', '64', '--memory', '2g', '--memory-swap', '2g', '--cpus', '1', '--ulimit', 'core=0',
    '--log-driver', 'none', // Docker keeps no copy of what it says
    '--pull', 'never',
    ...(entryDir === null ? [] : ['--volume', `${resolve(entryDir)}:/entry:ro`]),
    image, pilot,
  ];
}

/** What a container that never ran looks like (1 is a Docker that is not running). A pilot can exit with these codes too, so fly.ts asks a second container before it believes them. */
export const DOCKER_FAILED = /exited \(code (1|12[567])\)|the pilot stopped reading|could not start docker/;

/** How the pilot sandbox (scripts/bench/sandbox.ts) starts and stops one flight's container. */
export function containerHost(entryDir: string | null, pilot: string, show = false): NonNullable<SandboxOptions['host']> {
  const name = `ff-blind-${randomBytes(8).toString('hex')}`;
  let stopped = false;
  return {
    command: 'docker', args: containerArgs(name, entryDir, pilot), show,
    stop: () => {
      if (stopped) return;
      stopped = true;
      // Ending the docker client does not end a container stuck in a loop; this does. Already gone is fine.
      spawn('docker', ['rm', '--force', name], { stdio: 'ignore', detached: true }).unref();
    },
  };
}

/** Build the image from this checkout. */
export async function buildImage(nodeImage?: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'ff-blind-image-'));
  try {
    await stageImage(dir);
    execFileSync('docker', ['build', '--quiet', '--tag', IMAGE, ...(nodeImage ? ['--build-arg', `NODE_IMAGE=${nodeImage}`] : []), dir], { stdio: ['ignore', 'ignore', 'inherit'] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Everything the image is built from, and nothing else of this checkout. */
export async function stageImage(dir: string): Promise<void> {
  mkdirSync(join(dir, 'python/frontierfly'), { recursive: true });
  await bundleHost(join(dir, 'host.mjs'));
  for (const f of ['Dockerfile', 'run.sh', 'requirements.txt']) copyFileSync(join('blind', f), join(dir, f));
  for (const f of readdirSync('python/frontierfly').filter((x) => x.endsWith('.py'))) copyFileSync(join('python/frontierfly', f), join(dir, 'python/frontierfly', f));
}

/** The host as one file with everything a pilot may import inside. */
export async function bundleHost(outfile: string): Promise<void> {
  await build({
    entryPoints: ['scripts/blind/host.ts'], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'error',
    banner: { js: "import { createRequire as __ffCreateRequire } from 'node:module'; const require = __ffCreateRequire(import.meta.url);" },
  });
}
