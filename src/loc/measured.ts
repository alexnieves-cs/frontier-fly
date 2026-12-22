import type { LocNoise } from './sensors';

/**
 * What small-drone sensors did in public real flights, as overrides of `locNoise()` for a flight that
 * locates itself with a ring of time-of-flight sensors and a flow deck (bench/drift.ts DriftProfile.noise
 * with `lidarRange: 4`). Fitted on half the flights and scored on the other half by scripts/fidelity;
 * docs/FIDELITY.md has the comparison: on the held-out flights the real
 * sensors fell between the defaults in sensors.ts (the good day) and these (the bad day) for range loss and
 * flow drift; the noise and the delay held.
 */
export const MEASURED_TOF_FLOW: Partial<LocNoise> = {
  beams: 24,
  // A VL53L5CX on a wood panel: 1 to 2 cm of noise once its delay is taken out.
  lidarSigma: 0.01,
  lidarSigmaRel: 0.004,
  // It stops returning some readings from about 1.8 m on, and most of them past 3 m.
  lidarFalloff: { fromM: 1.8, perM: 0.5 },
  // A frame is about 80 ms old when it is stamped.
  scanLagTicks: 2,
  flowSigma: 0.12,
  flowBias: 0.02,
};
