// Episodes in an imported building. Kept apart from the importers so that a page which only reads
// and checks a plan does not load the simulator.
import type { BuildingSpec, EpisodeConfig } from '../../shared/types';
import { defaultEpisodeConfig, policyEpisodeLimits } from '../../sim/env';
import { lightingPreset, type LightingPreset } from '../../sim/lighting';
import { PLAN_STAGE } from '../index';

/** Lighting a flight in an imported building may use. */
export type BuildingLighting = LightingPreset;

/**
 * An episode in an imported building, set up as the real-plan flights are (stage-3 limits, kinematic
 * dynamics): the same shape as planEpisodeSetup. `seed` draws the lighting and sensor noise.
 */
export function buildingEpisodeSetup(spec: BuildingSpec, seed: number, lighting: LightingPreset = 'day'): { spec: BuildingSpec; envSeed: number; cfg: EpisodeConfig & { maxSteps: number } } {
  const nRooms = spec.floors.reduce((n, floor) => n + floor.rooms.length, 0);
  const cfg = defaultEpisodeConfig(PLAN_STAGE, nRooms);
  Object.assign(cfg, policyEpisodeLimits(PLAN_STAGE));
  cfg.dynamics = 'kinematic';
  cfg.lighting = lightingPreset(lighting, nRooms);
  return { spec, envSeed: seed >>> 0, cfg: cfg as EpisodeConfig & { maxSteps: number } };
}
