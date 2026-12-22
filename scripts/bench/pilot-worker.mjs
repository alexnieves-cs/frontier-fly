// Runs one submitted FrontierBench pilot in a worker thread (see sandbox.ts for the protocol).
// The worker has its own heap and its own module instances: the pilot cannot reach the scorer's
// env, the building it is flying or the scorer's code. It sees only what the scorer copies into
// the shared buffers, and the scorer reads back only the four action numbers and the protection level.
import { receiveMessageOnPort, workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';

const { port, file, ctrl: ctrlBuf, meta: metaBuf, obs: obsBuf, lidar: lidarBuf, grids: gridBuf, action: actionBuf, text: textBuf, layout } = workerData;
const ctrl = new Int32Array(ctrlBuf);
const meta = new Float64Array(metaBuf);
const action = new Float32Array(actionBuf);
const M = layout.meta;
const CMD = layout.cmd;

function reply(ok, message) {
  if (!ok) port.postMessage({ error: String(message) });
  Atomics.store(ctrl, 2, ok ? 0 : 1);
  Atomics.add(ctrl, 1, 1);
  Atomics.notify(ctrl, 1);
}

let server;

/** A .js or .mjs pilot is plain JavaScript; a .ts one goes through this checkout's vite, which the CLI bundle does not carry. */
async function load() {
  if (!file.endsWith('.ts')) return import(pathToFileURL(file).href);
  let vite;
  let client;
  let host;
  try {
    vite = await import('vite');
    client = await import('vite-node/client');
    host = await import('vite-node/server');
  } catch {
    throw new Error('a TypeScript pilot needs a checkout of frontier-fly (npm ci, then npm run cli); this build flies .py, .js and .mjs pilots');
  }
  server = await vite.createServer({ optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, ws: false, watch: null }, logLevel: 'error' });
  const node = new host.ViteNodeServer(server);
  const runner = new client.ViteNodeRunner({
    root: server.config.root,
    base: server.config.base,
    fetchModule: (id) => node.fetchModule(id),
    resolveId: (id, importer) => node.resolveId(id, importer),
  });
  return runner.executeFile(file);
}

let pilot;
try {
  const mod = await load();
  if (typeof mod.default !== 'function') throw new Error('the pilot module has no default export that makes a pilot');
  pilot = await mod.default();
  if (!pilot || typeof pilot.act !== 'function' || typeof pilot.reset !== 'function') throw new Error('the pilot needs reset() and act()');
  port.postMessage({ ready: true, name: String(pilot.name) });
} catch (e) {
  port.postMessage({ error: e instanceof Error ? (/^a TypeScript pilot/.test(e.message) ? e.message : (e.stack ?? e.message)) : String(e) });
}

// From here on the worker only answers the scorer, one command at a time.
let seq = 0;
for (;;) {
  // A late notify can end a wait with no new command, so look again until the count has moved.
  while (Atomics.load(ctrl, 0) === seq) Atomics.wait(ctrl, 0, seq);
  seq = Atomics.load(ctrl, 0);
  const cmd = Atomics.load(ctrl, 3);
  if (cmd === CMD.quit || !pilot) break;
  try {
    if (cmd === CMD.reset) {
      pilot.reset({
        speedH: meta[M.speedH],
        maxSteps: meta[M.maxSteps],
        dynamics: meta[M.dynamics] ? 'quad' : 'kinematic',
        ...(meta[M.home] ? { home: true } : {}),
        ...(meta[M.personTask] ? { person: true } : {}),
        ...(meta[M.stairs] ? { stairs: true } : {}),
        ...(meta[M.dynamicTask] ? { dynamic: true } : {}),
        ...(meta[M.hasDrone]
          ? {
              drone: {
                id: new TextDecoder().decode(new Uint8Array(textBuf, 0, meta[M.droneIdLen]).slice()),
                radiusM: meta[M.droneRadius],
                lidarRangeM: meta[M.droneLidar],
                speedV: meta[M.droneSpeedV],
                yawRate: meta[M.droneYawRate],
              },
            }
          : {}),
      });
    } else if (cmd === CMD.act) {
      const cells = meta[M.cells];
      const frame = {
        seen: new Uint8Array(gridBuf, 0, cells),
        visited: new Uint8Array(gridBuf, layout.gridCap, cells),
        ...(meta[M.hasOccupied] ? { occupied: new Uint8Array(gridBuf, 2 * layout.gridCap, cells) } : {}),
        vw: meta[M.vw],
        vd: meta[M.vd],
        floors: meta[M.floors],
        floorHeight: meta[M.floorHeight],
        pos: [meta[M.pos], meta[M.pos + 1], meta[M.pos + 2]],
        yaw: meta[M.yaw],
        lidar: new Float64Array(lidarBuf, 0, meta[M.lidarLen]),
        alt: meta[M.alt],
        ...(meta[M.hasVel] ? { vel: [meta[M.vel], meta[M.vel + 1]] } : {}),
        ...(meta[M.hasPerson] === 2
          ? { person: { pos: [meta[M.person], meta[M.person + 1], meta[M.person + 2]], range: meta[M.personRange], bearing: meta[M.personBearing] } }
          : meta[M.hasPerson] === 1
            ? { person: null }
            : {}),
        ...(meta[M.hasHealth]
          ? { health: { ok: meta[M.healthOk] === 1, sigmaM: meta[M.sigmaM], sigmaMapM: meta[M.sigmaMapM], sigmaYawRad: meta[M.sigmaYaw], state: layout.healthStates[meta[M.healthState]] ?? 'lost' } }
          : {}),
      };
      const a = pilot.act(new Float32Array(obsBuf, 0, meta[M.obsLen]), frame);
      if (!a || a.length !== 4) throw new Error('act() must return four numbers');
      for (let i = 0; i < 4; i++) action[i] = a[i];
      const pl = typeof pilot.protectionLevel === 'function' ? Number(pilot.protectionLevel()) : NaN;
      action[4] = pl;
    }
    reply(true);
  } catch (e) {
    reply(false, e instanceof Error ? (e.stack ?? e.message) : e);
  }
}
// Drain anything left so the port closes cleanly, then let the thread end.
while (receiveMessageOnPort(port)) {
  /* nothing */
}
port.close();
await server?.close();
