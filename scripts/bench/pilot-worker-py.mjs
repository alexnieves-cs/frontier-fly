// Runs one submitted Python pilot (pilot.py) for the scorer. This worker thread speaks the same shared-memory
// protocol as pilot-worker.mjs (see sandbox.ts), and drives a Python child process (python/frontierfly/_host.py)
// that holds the pilot. The child has its own process and an empty environment: it cannot reach the scorer's
// env, the building it is flying or the scorer's code. Each step it gets the observation and the sensor frame
// (the voxel grids as changes since its last step) and hands back the action and the protection level.
// Wire format: docs/PILOTS.md.
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { workerData } from 'node:worker_threads';

const { port, file, ctrl: ctrlBuf, meta: metaBuf, obs: obsBuf, lidar: lidarBuf, grids: gridBuf, action: actionBuf, text: textBuf, layout, python, pythonPath, host } = workerData;
const ctrl = new Int32Array(ctrlBuf);
const meta = new Float64Array(metaBuf);
const action = new Float32Array(actionBuf);
const M = layout.meta;
const CMD = layout.cmd;

/** What messages call the process. */
const WHO = host ? 'the pilot' : 'the Python pilot';
/** Must match WIRE_VERSION in python/frontierfly/_host.py. */
const WIRE = 1;
const MSG = { init: 1, reset: 2, act: 3, quit: 4, ready: 10, error: 11, done: 12, action: 13 };
const GRID = { same: 0, full: 1, delta: 2 };

function reply(ok, message) {
  if (!ok) port.postMessage({ error: String(message) });
  Atomics.store(ctrl, 2, ok ? 0 : 1);
  Atomics.add(ctrl, 1, 1);
  Atomics.notify(ctrl, 1);
}

// The child's interpreter is isolated (-I: no PYTHONPATH, no user site, no script folder on sys.path); the
// frontierfly package comes from this checkout's python/ folder, so the scorer and the host always match.
const boot = `import sys; sys.path.insert(0, ${JSON.stringify(pythonPath)}); from frontierfly._host import main; sys.exit(main())`;
// With `host` the pilot runs behind another command (a container, scripts/blind/container.ts) that speaks the same format.
const child = spawn(host ? host.command : python, host ? host.args : ['-I', '-c', boot, file], {
  cwd: host ? undefined : dirname(file),
  // No secrets, tokens or CI variables reach the pilot.
  env: { PATH: process.env.PATH ?? '', ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}) },
  stdio: ['pipe', 'pipe', host && !host.show ? 'ignore' : 'inherit'],
  windowsHide: true,
});

// A process that is gone breaks this pipe before its exit is announced, and the exit says why: give it a moment.
child.stdin.on('error', (e) => setTimeout(() => onGone(`${WHO} stopped reading: ${e.message}`), 1000));

// Messages from the child: u32 byte count, then a u8 kind and the body.
let pending = Buffer.alloc(0);
const queue = [];
let waiter = null;
let closed = null;
/** No answer is longer than an error's text, and a pilot answers one question at a time. */
const MAX_MESSAGE = 1 << 20;
const MAX_WAITING = 4;
child.stdout.on('data', (chunk) => {
  pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
  while (pending.length >= 4) {
    const n = pending.readUInt32LE(0);
    if (n < 1 || n > MAX_MESSAGE || queue.length >= MAX_WAITING) {
      child.stdout.destroy();
      onGone('the pilot sent something other than an answer');
      return;
    }
    if (pending.length < 4 + n) break;
    queue.push({ kind: pending[4], body: pending.subarray(5, 4 + n) });
    pending = pending.subarray(4 + n);
  }
  if (waiter && queue.length) {
    const w = waiter;
    waiter = null;
    w();
  }
});
function onGone(why) {
  closed ??= why;
  if (waiter) {
    const w = waiter;
    waiter = null;
    w();
  }
}
child.on('exit', (code, signal) => onGone(`${WHO} exited (${signal ?? `code ${code}`})`));
child.on('error', (e) => onGone(`could not start ${host ? host.command : python}: ${e.message}.${host ? '' : ' Set FRONTIER_FLY_PYTHON to a Python with numpy and gymnasium'}`));

async function receive() {
  while (!queue.length) {
    if (closed) throw new Error(closed);
    await new Promise((done) => (waiter = done));
  }
  const m = queue.shift();
  if (m.kind === MSG.error) throw new Error(m.body.toString('utf8'));
  return m;
}

function send(kind, parts) {
  const n = 1 + parts.reduce((a, p) => a + p.byteLength, 0);
  const head = Buffer.alloc(5);
  head.writeUInt32LE(n, 0);
  head[4] = kind;
  child.stdin.write(Buffer.concat([head, ...parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength))]));
}

// The grids the child holds, so each step sends only the voxels that changed.
let sent = [null, null, null];
const scratchIdx = new Uint32Array(layout.gridCap);
const scratchVal = new Uint8Array(layout.gridCap);

function gridPart(slot, cells) {
  const now = new Uint8Array(gridBuf, slot * layout.gridCap, cells);
  const prev = sent[slot];
  if (!prev || prev.length !== cells) {
    sent[slot] = now.slice();
    return [Uint8Array.of(GRID.full), sent[slot]];
  }
  let k = 0;
  for (let i = 0; i < cells; i++) {
    if (now[i] !== prev[i]) {
      scratchIdx[k] = i;
      scratchVal[k] = now[i];
      prev[i] = now[i];
      k++;
    }
  }
  if (k === 0) return [Uint8Array.of(GRID.same)];
  // A change list costs five bytes a voxel: past a fifth of the grid the whole grid is smaller.
  if (5 * k >= cells) return [Uint8Array.of(GRID.full), prev.slice()];
  const count = new Uint32Array([k]);
  return [Uint8Array.of(GRID.delta), new Uint8Array(count.buffer), new Uint8Array(scratchIdx.buffer, 0, 4 * k).slice(), scratchVal.slice(0, k)];
}

let name = null;
try {
  send(MSG.init, [new TextEncoder().encode(JSON.stringify({ wire: WIRE, meta: M, metaLen: layout.metaLen, healthStates: layout.healthStates }))]);
  const ready = await receive();
  if (ready.kind !== MSG.ready) throw new Error(`${WHO} answered ${ready.kind} instead of ready`);
  const hello = JSON.parse(ready.body.toString('utf8'));
  if (hello.wire !== WIRE) throw new Error(`the Python host speaks wire format ${hello.wire}, the scorer ${WIRE}`);
  name = String(hello.name);
  port.postMessage({ ready: true, name, pid: child.pid });
} catch (e) {
  port.postMessage({ error: e instanceof Error ? e.message : String(e) });
}

// From here on the worker only answers the scorer, one command at a time.
let seq = 0;
// Waiting on shared memory does not keep a thread alive. Without this, a pilot that died between two steps took the
// thread with it, and the scorer waited out the step's time limit instead of hearing why.
const alive = setInterval(() => {}, 1 << 30);
while (name !== null) {
  // Wait for the count, not for a wake: the notify of the last command can land in this wait.
  while (Atomics.load(ctrl, 0) === seq) {
    const w = Atomics.waitAsync(ctrl, 0, seq);
    if (w.async) await w.value;
  }
  seq = Atomics.load(ctrl, 0);
  const cmd = Atomics.load(ctrl, 3);
  if (cmd === CMD.quit) break;
  try {
    if (cmd === CMD.reset) {
      sent = [null, null, null];
      // The meta block, then the drone's id (UTF-8, meta[droneIdLen] bytes) when one is flown.
      send(MSG.reset, [new Uint8Array(metaBuf).slice(), new Uint8Array(textBuf, 0, meta[M.hasDrone] ? meta[M.droneIdLen] : 0).slice()]);
      const m = await receive();
      if (m.kind !== MSG.done) throw new Error(`${WHO} answered ${m.kind} to reset`);
    } else if (cmd === CMD.act) {
      const cells = meta[M.cells];
      const parts = [new Uint8Array(metaBuf).slice(), new Uint8Array(obsBuf, 0, 4 * meta[M.obsLen]).slice(), new Uint8Array(lidarBuf, 0, 8 * meta[M.lidarLen]).slice()];
      const slots = meta[M.hasOccupied] ? 3 : 2;
      for (let s = 0; s < slots; s++) parts.push(...gridPart(s, cells));
      if (slots === 2) sent[2] = null;
      send(MSG.act, parts);
      const m = await receive();
      if (m.kind !== MSG.action || m.body.length !== 24) throw new Error(`${WHO} answered ${m.kind} to act`);
      for (let i = 0; i < 4; i++) action[i] = m.body.readFloatLE(4 * i);
      action[4] = m.body.readDoubleLE(16);
    }
    reply(true);
  } catch (e) {
    reply(false, e instanceof Error ? e.message : e);
  }
}
clearInterval(alive);
try {
  send(MSG.quit, []);
  child.stdin.end();
} catch {
  /* the child is already gone */
}
setTimeout(() => child.kill(), 2000).unref();
port.close();
