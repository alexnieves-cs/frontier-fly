// Command line of the CI gate: npm run gate -- <experiment.json> [options]. gate.ts does the work.
import { gateMain } from './gate';

process.exitCode = await gateMain(process.argv.slice(2));
