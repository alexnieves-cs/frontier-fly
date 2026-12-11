# Scenario packs: an acceptance test for your autonomy code

A scenario pack is a named, versioned set of test scenarios with pass ranges. Point one at your pilot and it
answers a plain question: does this autonomy code explore at least as well as classic frontier exploration,
and about as safely as the reference planner, when the world gets hard in one particular way?

```bash
npm run pack -- smoke --pilot ../my-planner/pilot.ts      # 20 flights, under a minute on 4 cores
npm run pack -- hazards --pilot ../my-planner/pilot.ts    # people, doors, wind
npm run pack -- --list                                     # every shipped pack and its scenarios
```

The pilot is a built-in pilot id (`frontier-fly list`) or your own pilot file, `pilot.ts` or `pilot.py`,
written to the pilot interface ([PILOTS.md](PILOTS.md)). Every flight is deterministic, so the same pilot on the
same pack version gets the same numbers on any machine ([DETERMINISM.md](DETERMINISM.md)).

Simulation only, civilian use only ([INTENDED_USE.md](INTENDED_USE.md)). Passing a pack says your pilot did
well on these simulated buildings; it does not say it is safe to fly.

The pack file format is **experimental** ([API.md](API.md)): it may change in a minor release, and the
[API report](../api/frontier-fly.api.md) lists it field by field, with the version of every shipped pack.

## The shipped packs

<!-- generated:packs:start -->
- **smoke** (20 flights): Twenty short flights a pilot should clear before any longer pack: the 30 s rooms sprint on the kinematic airframe and the quadrotor with the lights off. Under a minute on four cores. Passing says the pilot loads, explores and does not crash; it says little about how well.
- **hazards** (50 flights): The world does not hold still: people walk loops through the building, doors swing shut mid-flight, wind pushes the quadrotor. Passing says the pilot keeps exploring and keeps clear of what moves.
- **drift** (40 flights): No true position: the pilot flies on the onboard estimator (IMU, optical flow, range finder, lidar matched to its own map), and is scored on the truth. Passing says the pilot still explores, and still gets home, when where it thinks it is drifts from where it is.
- **faults** (50 flights): Hardware that fails: lidar sectors and the flow sensor dying mid-flight, a sparse lidar, a motor at 70% thrust, a blind forward arc. Passing says the pilot degrades instead of crashing.

| Pack | Scenario | Flights | Score | Crashed | View-first planner | Nearest frontier |
| --- | --- | --- | --- | --- | --- | --- |
| **smoke@1.0.0** | Rooms, hallways and loops in 30 s (`rooms-sprint`) | 10 | >= 61.0% | <= 14.0% | 95.0%, 0 crashed | 62.6%, 0 crashed |
|  | Quadrotor, lights off, 120 s (`quad-dark`) | 10 | >= 55.0% | <= 14.0% | 98.0%, 0 crashed | 62.0%, 2 crashed (fails) |
| **hazards@1.0.0** | Four people walking, 40 s (`people`) | 20 | >= 55.0% | <= 10.0% | 92.3%, 0 crashed | 61.2%, 1 crashed |
|  | Doors shut mid-flight, quadrotor, 40 s (`doors`) | 10 | >= 42.0% | <= 14.0% | 61.3%, 0 crashed | 43.7%, 1 crashed |
|  | Quadrotor in a 3 m/s wind, 120 s (`wind`) | 10 | >= 55.0% | <= 14.0% | 97.4%, 0 crashed | 55.2%, 2 crashed (fails) |
|  | 40 x 40 m, 8 people, 8 doors, quadrotor, 120 s (`busy-large`) | 10 | >= 25.0% | <= 19.0% | 44.3%, 0 crashed | 37.4%, 2 crashed (fails) |
| **drift@1.0.0** | Rooms on its own pose, quadrotor (`own-pose`) | 20 | >= 63.0% | <= 10.0% | 94.5%, 0 crashed | 73.2%, 1 crashed |
|  | 40 x 40 m and back on its own pose, 120 s (`own-pose-home`) | 10 | >= 16.0% | <= 14.0% | 63.2%, 0 crashed | 22.9%, 5 crashed (fails) |
|  | Short-range ToF ring, lights off, 40 s (`tof-ring`) | 10 | >= 38.0% | <= 14.0% | 79.7%, 0 crashed | 69.5%, 0 crashed |
| **faults@1.0.0** | Lidar and flow fail mid-flight; sparse lidar (`sensors-fail`) | 20 | >= 30.0% | <= 35.0% | 90.5%, 3 crashed | 42.4%, 14 crashed (fails) |
|  | Flow sensor dead, lights off, 40 s (`flow-dead-dark`) | 10 | >= 44.0% | <= 14.0% | 91.2%, 0 crashed | 64.2%, 2 crashed (fails) |
|  | Front-right motor at 70% thrust, quadrotor (`weak-motor`) | 10 | >= 36.0% | <= 46.0% | 89.2%, 1 crashed | 52.7%, 3 crashed |
|  | Three forward lidar rays dead, 30 s (`blind-front`) | 10 | >= 65.0% | <= 14.0% | 79.5%, 0 crashed | 70.0%, 0 crashed |
<!-- generated:packs:end -->

Score is the scenario's track score (the share of the building the forward camera saw from within 3 m,
[LEADERBOARD.md](LEADERBOARD.md)), as the mean over its tasks of each task's mean flight. A scenario passes
when its score is at least the minimum and its share of crashed flights is at most the maximum; the pack passes
when every scenario does. The reference columns are what two built-in pilots scored on the pack's own seeds
when the pack was published: the view-first planner (`planner-view`, the project's reference) and the
nearest-frontier explorer (`yamauchi`, Yamauchi 1997).

What the reference flights show: the view-first planner passes every scenario of every pack; the
nearest-frontier explorer clears every score bar (by construction it sits near them) but crashes too often on
seven scenarios. The packs are not hard to pass by accident either: a random walk through the same safety
filter fails smoke on the rooms sprint (54.6% against 61%), though it does clear the quadrotor-in-the-dark
scenario. Two crash ranges are wide because the reference planner itself crashes there: a motor at 70% thrust
(4 of 20 calibration flights) and lidar failing mid-flight (7 of 40).

## What a run writes

```text
packs-out/<pack>/<pilot>/
  summary.md         the verdict as a table (also appended to $GITHUB_STEP_SUMMARY in GitHub Actions)
  verdict.json       the same, as JSON: every scenario's score, 95% interval, crashes and checks
  junit.xml          one test case per scenario and rule, for CI test views (src/formats/junit.xsd)
  <scenario>/        that scenario's sweep: report.html, flights.csv, flights.jsonl, summary.json
```

Each scenario runs as a [sweep](SWEEPS.md), so a run that is stopped resumes where it stopped when the same
command runs again. Options: `--only <ids>` flies some scenarios (the verdict covers only those), `--out <dir>`,
`--jobs <n>`, `--fresh`, `--summary <file>`.

Exit codes follow the CLI's ([CLI.md](CLI.md#errors-and-exit-codes)): 0 the pack passed, 1 it failed (or a flight
could not finish), 2 a usage problem, with nothing flown.

## In your CI

From a checkout of frontier-fly pinned to a release tag:

```yaml
- uses: actions/checkout@v4
  with: { path: planner }
- uses: actions/checkout@v4
  with: { repository: alexnieves-cs/frontier-fly, ref: v2.1.0, path: frontier-fly }
- run: npm ci && npm run pack -- hazards --pilot ../planner/pilot.ts
  working-directory: frontier-fly
```

A pack checks a pilot against fixed bars. To catch a pilot getting worse than it was, use the [CI gate](GATE.md),
which compares it with itself at the base commit.

## Versions

A pack has its own version, `major.minor.patch`, and every result names it (`hazards@1.0.0`). Any change to a
published pack, to what it flies or to a pass range or even its wording, is a new version, and
[`packs/versions.json`](../packs/versions.json) records the hash of every version ever published, so a changed pack
that keeps its old version fails the tests (`npm run pack:lock -- --check`, which CI runs). Recording reference
flights is not a change. New seeds or tasks mean a new major version; a moved pass range, a new minor version.

## How the ranges were chosen

Two bars, both measured on calibration seeds that the pack never flies, and one rule for every scenario
(`packRanges` in [`src/packs/pack.ts`](../src/packs/pack.ts), run by `npm run pack:calibrate`):

- **Minimum score** from the nearest-frontier explorer (Yamauchi 1997), flown 20 times per task on the
  calibration block: its mean score, less two standard errors of a mean over the pack's own number of flights,
  rounded down to a whole point. A pilot exactly as good as classic frontier exploration fails about one time
  in forty; a better one rarely does.
- **Maximum crash share** from the view-first planner, flown the same way: its crash share plus two standard
  errors of a share over the pack's flights, rounded up to a whole point. A calibration with no crash counts as
  one, so a single unlucky crash does not fail a scenario on its own.

Small scenarios have wide ranges: five flights of the 40 x 40 m building cannot tell much apart. That is the
honest price of a pack that runs in minutes. For a sharper answer, sweep more seeds of your own
([SWEEPS.md](SWEEPS.md)).

## Seeds

Each scenario flies its own block from the project's seed ledger: pack p (smoke 0, hazards 1, drift 2,
faults 3), scenario s, task i flies `340001 + 5000 p + 1000 s + 100 i` onwards. Calibration used the blocks
20,000 below (320001+). No pack seed is in any scoreboard split, nothing is tuned on them, and the scoreboard
does not change. If you tune your pilot, tune it on the dev splits or on seeds of your own, not on a pack's.

## Write your own pack

A pack is a JSON file that follows [`src/packs/pack.schema.json`](../src/packs/pack.schema.json):

```json
{
  "$schema": "../src/packs/pack.schema.json",
  "schemaVersion": 1,
  "name": "my-site",
  "version": "1.0.0",
  "title": "Our warehouse conditions",
  "scenarios": [
    {
      "id": "gusty",
      "label": "Quadrotor in a 5 m/s wind",
      "track": "hard",
      "tasks": ["quad-dark"],
      "seeds": { "base": 500001, "count": 20 },
      "set": { "world": { "windMps": 5, "lighting": "day" } },
      "pass": { "minScore": 0.5, "maxCrashRate": 0.1 }
    }
  ]
}
```

| Field | |
| --- | --- |
| `name`, `version`, `title` | Lower-case name, `major.minor.patch` version, and a heading |
| `description`, `ranges` | What passing says, and how the ranges were chosen |
| `scenarios[].id`, `label`, `why` | A short name, a heading, and what the scenario checks |
| `scenarios[].track`, `tasks` | A scoreboard track and some of its tasks (`frontier-fly list`), as in a [sweep](SWEEPS.md) |
| `scenarios[].seeds` | `{ "base", "count" }`: task i flies `base + 100 i` onwards, `count` flights |
| `scenarios[].drone`, `set` | A drone (built-in id or a drone file relative to the pack) and fields to change in it, as a partial drone file ([DRONES.md](DRONES.md)): wind, lighting, motor faults, dead lidar rays |
| `scenarios[].pass` | `minScore` and/or `maxCrashRate`, both 0 to 1 |
| `reference` | Optional: what reference pilots scored on the pack's seeds (`npm run pack:reference`) |

Run it with `npm run pack -- my-pack.json --pilot <pilot>`.
