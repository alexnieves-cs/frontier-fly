// The reference flight `frontier-fly doctor` and `python -m frontierfly.doctor` fly again and compare:
// one published FrontierBench flight (the sensor-only planner on the first room test seed), copied out
// of bench/results/planner.json beside each bundle by build:cli and build:py, so it never goes stale.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const REFERENCE_FLIGHT_FILE = 'reference-flight.json';
export const REFERENCE_RESULTS = 'bench/results/planner.json';
const PICK = { pilot: 'planner', task: 'room', split: 'test', run: 0 };

/** The reference flight, from a bench result shaped like bench/results/planner.json. */
export function referenceFromResults(results) {
  if (results.split !== PICK.split) throw new Error(`${REFERENCE_RESULTS} is the ${results.split} split, expected ${PICK.split}`);
  const episode = results.episodes.filter((e) => e.task === PICK.task)[PICK.run];
  if (!episode) throw new Error(`${REFERENCE_RESULTS} has no ${PICK.task} flight`);
  return { ...PICK, episode };
}

/** Write reference-flight.json into a bundle's assets folder. */
export function writeReferenceFlight(assetsDir, repo = '.') {
  const ref = referenceFromResults(JSON.parse(readFileSync(join(repo, REFERENCE_RESULTS), 'utf8')));
  writeFileSync(join(assetsDir, REFERENCE_FLIGHT_FILE), `${JSON.stringify(ref, null, 2)}\n`);
  return ref;
}
