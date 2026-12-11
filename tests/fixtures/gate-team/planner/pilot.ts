// The team's planner, as FrontierBench flies it: a factory that makes a pilot (docs/PILOTS.md).
// It imports frontier-fly by its package name, as code outside the frontier-fly repository does.
import { plannerPilot } from 'frontier-fly/experimental';
import type { BenchPilotFactory } from 'frontier-fly';
import { CRUISE_MPS } from './tuning';

const factory: BenchPilotFactory = () => plannerPilot(`Team planner (${CRUISE_MPS} m/s)`, { speed: CRUISE_MPS });
export default factory;
