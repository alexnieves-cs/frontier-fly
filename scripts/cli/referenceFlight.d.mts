// Types for referenceFlight.mjs, which the plain-node build scripts import as well as doctor.ts.
export interface ReferenceEpisode {
  task: string;
  seed: number;
  coverage: number;
  collisions: number;
  crashed: boolean;
  steps: number;
  [key: string]: unknown;
}
export interface ReferenceFlight {
  pilot: string;
  task: string;
  split: 'test';
  run: number;
  episode: ReferenceEpisode;
}
export const REFERENCE_FLIGHT_FILE: string;
export const REFERENCE_RESULTS: string;
export function referenceFromResults(results: { split: string; episodes: ReferenceEpisode[] }): ReferenceFlight;
export function writeReferenceFlight(assetsDir: string, repo?: string): ReferenceFlight;
