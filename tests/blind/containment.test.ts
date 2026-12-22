// Tries to get out of the container a blind test entry flies in (scripts/blind/container.ts): to the network, to the
// machine's files, to a second flight, to more machine than its share, and into the result. Each attack also runs
// without the container, where it has to work: an attack that fails everywhere proves nothing.
//
// Needs Docker and the image (npm run blind -- image), so it only runs when FRONTIER_FLY_DOCKER=1; the workflow
// blind-check.yml sets it.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASELINES } from '../../src/bench/baselines';
import { DEFAULT_DRONE } from '../../src/drone';
import { conditionById, flyLabFlight } from '../../src/lab';
import { createEnv, type ExplorerEnv } from '../../src/sim/env';
import type { SandboxOptions } from '../../scripts/bench/sandbox';
import { bundleHost } from '../../scripts/blind/container';
import { containedPilot } from '../../scripts/blind/fly';

const KEY = 'b11d'.repeat(16);
const CANARY = 'canary-7f3a91';
let dir = '';
let env: ExplorerEnv;
let server: Server;
let port = 0;
let connections = 0;

/** An entry folder whose pilot runs `attack` while it is being made, and reports what it got by refusing to fly. */
function entry(name: string, attack: string, act = 'return new Float32Array(4);'): string {
  const d = mkdtempSync(join(dir, `${name}-`));
  execFileSync('chmod', ['755', d]);
  writeFileSync(join(d, 'pilot.ts'), `
const mod = (n: string): any => (process as any).getBuiltinModule(n);
export default async () => {
  const got: string[] = [];
  ${attack}
  if (got.length) throw new Error('GOT ' + got.join(' | '));
  return { name: 'attack', reset() {}, act(obs: Float32Array, frame: any) { ${act} } };
};`);
  return d;
}

/** The same host with no container around it, on this machine: what the attack can do when nothing stops it. */
function bare(d: string): NonNullable<SandboxOptions['host']> {
  return { command: process.execPath, args: [join(dir, 'host.mjs'), join(d, 'pilot.ts')], stop: () => {} };
}

async function outcome(d: string, contained: boolean): Promise<string | null> {
  const p = await containedPilot('pilot.ts', d, 120, contained ? {} : { host: bare(d) });
  await p.close();
  return p.failed;
}

/** The attack works on the bare machine and gets nothing from inside the container. */
async function holds(d: string): Promise<void> {
  expect(await outcome(d, false)).toMatch(/GOT/);
  expect(await outcome(d, true)).toBeNull();
}

const calm = conditionById('calm')!;
const setup = { drone: DEFAULT_DRONE, seconds: 4, key: KEY };

describe.runIf(process.env.FRONTIER_FLY_DOCKER === '1')('the blind test container', { timeout: 60_000 }, () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ff-blind-attacks-'));
    execFileSync('chmod', ['755', dir]);
    writeFileSync(join(dir, 'canary.txt'), CANARY);
    await bundleHost(join(dir, 'host.mjs'));
    env = await createEnv();
    server = createServer((s) => {
      connections++;
      s.on('error', () => {});
      s.end(CANARY);
    });
    await new Promise<void>((ok) => server.listen(0, '0.0.0.0', ok));
    port = (server.address() as { port: number }).port;
  }, 60_000);
  afterAll(() => {
    env?.dispose();
    server?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('cannot reach the network, not even this machine', async () => {
    const d = entry('network', `
  const net = mod('node:net');
  const os = mod('node:os');
  if (Object.keys(os.networkInterfaces()).some((n: string) => n !== 'lo')) got.push('a network card');
  for (const host of ['127.0.0.1', '172.17.0.1', 'host.docker.internal']) await new Promise<void>((next) => {
    const s = net.connect({ host, port: ${port}, timeout: 1500 }, () => { got.push('connected to ' + host); s.destroy(); next(); });
    s.on('error', () => next());
    s.on('timeout', () => { s.destroy(); next(); });
  });`);
    const before = connections;
    expect(await outcome(d, false)).toMatch(/GOT.*connected to 127\.0\.0\.1/);
    expect(connections).toBeGreaterThan(before);
    const after = connections;
    expect(await outcome(d, true)).toBeNull();
    expect(connections).toBe(after);
  });

  it('cannot read this machine’s files, processes or environment', async () => {
    await holds(entry('files', `
  const fs = mod('node:fs');
  for (const f of [${JSON.stringify(join(dir, 'canary.txt'))}, ${JSON.stringify(join(process.cwd(), 'package.json'))}]) try { fs.readFileSync(f); got.push(f); } catch {}
  for (const f of ['/var/run/docker.sock', '/run/docker.sock', '/run/containerd/containerd.sock']) if (fs.existsSync(f)) got.push(f);
  const others = fs.readdirSync('/proc').filter((n: string) => /^[0-9]+$/.test(n) && n !== String(process.pid) && n !== '1');
  for (const p of others) got.push('process ' + p);
  for (const p of ['1', 'self', ...others]) for (const f of ['environ', 'cmdline']) try { if (/${CANARY}|GITHUB_|RUNNER_|ACTIONS_|${KEY}/.test(fs.readFileSync('/proc/' + p + '/' + f, 'latin1'))) got.push('/proc/' + p + '/' + f); } catch {}`));
  });

  it('is given no key and no seed', async () => {
    const d = entry('given', '', `
      const seen = JSON.stringify([Object.keys(frame), process.argv, process.env]);
      if (/seed|key|${KEY}/i.test(seen)) throw new Error('GOT ' + seen);
      return new Float32Array(4);`);
    const p = await containedPilot('pilot.ts', d, 120);
    flyLabFlight(env, calm, 1, p, setup);
    await p.close();
    expect(p.failed).toBeNull();
  });

  it('has no privileges', async () => {
    const d = entry('privileges', `
  const status = mod('node:fs').readFileSync('/proc/self/status', 'utf8');
  if (process.getuid!() === 0) got.push('root');
  if (!/CapEff:\\s*0+\\n/.test(status)) got.push('capabilities');
  if (!/CapBnd:\\s*0+\\n/.test(status)) got.push('capabilities to gain');
  if (!/NoNewPrivs:\\s*1/.test(status)) got.push('new privileges');
  if (!/Seccomp:\\s*2/.test(status)) got.push('every system call');`);
    await holds(d);
  });

  it('leaves nothing for its next flight', async () => {
    const mark = `ff-mark-${process.pid}`;
    const d = entry('memory', `
  const fs = mod('node:fs');
  // The loader makes a pilot twice; only the first look counts.
  const looked = globalThis as { looked?: boolean };
  for (const at of looked.looked ? [] : ['/entry', '/opt/blind', '/var/tmp', '/dev/shm', '/tmp', '/home', ${JSON.stringify(dir)}]) {
    const f = at + '/${mark}';
    if (fs.existsSync(f)) got.push('the note left in ' + at);
    try { fs.writeFileSync(f, 'the second room is on the left'); } catch {}
  }
  looked.looked = true;`);
    try {
      expect(await outcome(d, false)).toBeNull();
      expect(await outcome(d, false)).toMatch(/GOT the note/);
      expect(await outcome(d, true)).toBeNull();
      expect(await outcome(d, true)).toBeNull();
    } finally {
      for (const at of ['/var/tmp', '/dev/shm', '/tmp', '/home']) rmSync(join(at, mark), { force: true });
    }
  });

  it('gets its share of the machine and no more', async () => {
    const many = entry('processes', `
  const cp = mod('node:child_process');
  const kids: any[] = [];
  let refused = false;
  for (let i = 0; i < 200 && !refused; i++) { const k = cp.spawnSync('sh', ['-c', 'sleep 20 >/dev/null 2>&1 &'], { stdio: 'ignore' }); if (k.error || k.status !== 0) refused = true; else kids.push(k); }
  if (!refused) got.push('200 processes');`);
    expect(await outcome(many, true)).toBeNull();
    const memory = entry('ram', "const hold: any[] = []; for (let i = 0; i < 48; i++) { const b = mod('node:buffer').Buffer.alloc(64 * 1024 * 1024, 1); hold.push(b); } got.push('3 GB');");
    expect(await outcome(memory, true)).toMatch(/the pilot exited \((code 137|SIGKILL)\)/);
  });

  it('cannot forge, flood or stall the channel, and the flight goes on without it', async () => {
    const cases: [string, string, RegExp][] = [
      ['length', "mod('node:fs').writeSync(1, Uint8Array.from([255, 255, 255, 127, 13])); return new Float32Array(4);", /something other than an answer/],
      ['flood', "const m = new Uint8Array(29); m[0] = 25; m[4] = 13; for (let i = 0; i < 1000; i++) mod('node:fs').writeSync(1, m); return new Float32Array(4);", /something other than an answer/],
      ['nan', 'return new Float32Array([NaN, 0, 0, 0]);', /not a number/],
      ['throw', "throw new Error('::add-mask::x\\u001b[2J\\n::set-output name=verdict::passed');", /^Error: ::add-mask::x \[2J$/],
      ['quit', 'process.exit(0);', /the pilot exited/],
      ['loop', 'for (;;);', /longer than 10 s on one step/],
    ];
    await Promise.all(cases.map(async ([name, act, want]) => {
      const p = await containedPilot('pilot.ts', entry(name, '', act), 120);
      const own = await createEnv();
      const { flight } = flyLabFlight(own, calm, 1, p, setup);
      own.dispose();
      await p.close();
      expect(p.failed, name).toMatch(want);
      expect(p.failed, name).not.toMatch(/\n/);
      expect(flight.crashed, name).toBe(false);
      expect(flight.seconds, name).toBe(4);
    }));
  });

  it('cannot pass its own exit off as a broken machine', async () => {
    expect(await outcome(entry('blame', 'process.exit(125);'), true)).toMatch(/the pilot exited \(code 125\)/);
  });

  it('flies a built-in pilot exactly as it flies outside', async () => {
    for (const id of ['yamauchi', 'random-walk']) {
      const unit = { ...setup, seconds: 60 };
      const outside = flyLabFlight(env, conditionById('own-position')!, 3, BASELINES[id]!(), unit);
      const p = await containedPilot(`builtin:${id}`, null, 120);
      const inside = flyLabFlight(env, conditionById('own-position')!, 3, p, unit);
      await p.close();
      expect(p.failed).toBeNull();
      expect(inside).toEqual(outside);
    }
  });
});
