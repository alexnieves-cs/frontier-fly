// One sweep worker thread: loads scripts/sweep/fly.ts through vite-node (the simulator is TypeScript) and
// hands it the port the runner talks over. run.ts starts one of these per job.
import { parentPort, workerData } from 'node:worker_threads';
import { createServer } from 'vite';
import { ViteNodeRunner } from 'vite-node/client';
import { ViteNodeServer } from 'vite-node/server';

try {
  const server = await createServer({ optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, ws: false, watch: null }, logLevel: 'error' });
  const node = new ViteNodeServer(server);
  const runner = new ViteNodeRunner({
    root: server.config.root,
    base: server.config.base,
    fetchModule: (id) => node.fetchModule(id),
    resolveId: (id, importer) => node.resolveId(id, importer),
  });
  const mod = await runner.executeFile(workerData.fly);
  await mod.serve(parentPort, workerData, () => server.close());
} catch (e) {
  parentPort.postMessage({ type: 'error', message: e instanceof Error ? (e.stack ?? e.message) : String(e) });
}
