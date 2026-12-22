// One crash-test worker thread in a checkout: loads scripts/lab/fly.ts through vite-node (the simulator is
// TypeScript). The bundled command line needs none of this: there a worker runs the bundle itself (bin.ts).
import { parentPort, workerData } from 'node:worker_threads';
import { createServer } from 'vite';
import { ViteNodeRunner } from 'vite-node/client';
import { ViteNodeServer } from 'vite-node/server';

try {
  const server = await createServer({ root: workerData.root, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, ws: false, watch: null }, logLevel: 'error' });
  const node = new ViteNodeServer(server);
  const runner = new ViteNodeRunner({
    root: server.config.root,
    base: server.config.base,
    fetchModule: (id) => node.fetchModule(id),
    resolveId: (id, importer) => node.resolveId(id, importer),
  });
  const mod = await runner.executeFile(workerData.fly);
  await mod.serve(parentPort, workerData);
} catch (e) {
  parentPort.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
}
