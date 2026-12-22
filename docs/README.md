# Documentation

**Start here** is all you need to put your own autopilot through the crash test. **Tutorials** and **Reference** are
for going further. **Research** is about the pilots that ship with it and how they were measured; you can skip it.

The same pages are a [docs site](https://alexnieves-cs.github.io/frontier-fly/docs.html) with search, a version
switch and an API reference for TypeScript and Python generated from the code (see [The docs site](#the-docs-site)).

## Start here

| Page | What it covers |
| --- | --- |
| [CRASH_TEST.md](CRASH_TEST.md) | The crash test: put your pilot, drone and building through ten conditions and get a report of where and why it fails |
| [BREAKING_POINTS.md](BREAKING_POINTS.md) | Breaking points: how much wind, darkness, drift or motor loss a pilot takes before it starts to crash, and how sure that is |
| [BLIND_TEST.md](BLIND_TEST.md) | The blind test: the crash test in buildings nobody had seen, how to enter a pilot, how well hidden the buildings are and what could still leak |
| [PILOTS.md](PILOTS.md) | The pilot interface, version 1: the one contract a TypeScript or Python pilot implements, how either is scored and sandboxed, and the Python wire format |
| [DRONES.md](DRONES.md) | Bring your own drone: the drone file (airframe, battery, limits, sensors, faults, world), and flying it from the CLI, Python and TypeScript |
| [BUILDINGS.md](BUILDINGS.md) | Bring your own building: import a floor plan from GeoJSON, DXF or a robot's ROS occupancy map (or draw one), check it, and fly it on the site, from the CLI and from Python |
| [CRASH_TEST_AUTOPILOTS.md](CRASH_TEST_AUTOPILOTS.md) | Crash-test PX4, ArduPilot or a ROS 2 node, in simulation: the same ten conditions and the same report as every other pilot |
| [AUTOPILOTS.md](AUTOPILOTS.md) | PX4 and ArduPilot in the loop, in simulation: `frontier-fly autopilot` as either one's simulator, the flight checks CI runs on every exported plan, and their results |
| [ROS2.md](ROS2.md) | The ROS 2 bridge, in simulation: lidar, odometry, TF, camera and the floor plan out, `/cmd_vel` and a reset in, on the sim clock, tested against ROS 2 Jazzy in CI |
| [FIDELITY.md](FIDELITY.md) | The simulator against public logs of real flights: what matches, what is off and by how much, and what no data covers |

**Deciding whether to use it**

| Page | What it covers |
| --- | --- |
| [INTENDED_USE.md](INTENDED_USE.md) | What it is for and not for: simulation only, civilian only, not a certified tool, and how far the numbers go |
| [FAQ.md](FAQ.md) | Short answers on setup, GPUs, PX4, Python, reproducibility, licences and citing |
| [COMPARISON.md](COMPARISON.md) | The crash test beside the alternatives: PX4 failure injection, ArduPilot autotest, Aerialist, Surrealist, PGFuzz, Gazebo and other simulators, with sources and when each is the better choice |
| [TEAM_BRIEF.md](TEAM_BRIEF.md) | One page to hand to a team: what it is, what it has shown, and a 30-minute evaluation |
| [SUPPORT.md](SUPPORT.md) | What it runs on (browsers, Node.js, Python, platforms), which releases get fixes, deprecation, and response times |

## Tutorials

One task each, from an empty folder to a result, with every command on the page. CI runs all five on every pull
request, so they keep working ([tutorials/](tutorials/README.md)).

| Tutorial | What you do |
| --- | --- |
| [Evaluate your planner in 10 minutes](tutorials/evaluate-your-planner.md) | pip install, write a planner as a pilot, score it next to the view-first planner, compare flight by flight |
| [Train a policy](tutorials/train-a-policy.md) | Train a network by imitation with numpy alone, wrap it as a pilot, score it against controls |
| [Import your building](tutorials/import-your-building.md) | Draw a flat in GeoJSON or bring a robot's map, check it, fly pilots through it, train on it |
| [Gate your CI](tutorials/gate-your-ci.md) | Fail the pull requests that make your planner fly worse, locally and in GitHub Actions |
| [Embed a mission](tutorials/embed-a-mission.md) | Put a recorded mission and a live flight on your own web page |
| [All tutorials, and how they are tested](tutorials/README.md) | What each needs and how long it takes, and how CI runs every command on every page |

## Reference

**Running it**

| Page | What it covers |
| --- | --- |
| [CLI.md](CLI.md) | The headless CLI and the Docker image |
| [../python/README.md](../python/README.md) | The Python package: a Gymnasium env and the FrontierBench scorer |
| [COOKBOOK.md](COOKBOOK.md) | Short recipes for training with Stable-Baselines3, PyTorch, PettingZoo, Minari and ONNX, plus notebooks; CI runs every one |
| [GATE.md](GATE.md) | The CI gate: a GitHub Action that flies your planner on every pull request, compares it flight by flight with the base commit, and fails the build when it got worse |
| [PACKS.md](PACKS.md) | Scenario packs: versioned acceptance tests (smoke, hazards, drift, faults) with pass ranges, for checking your own autonomy code |
| [SWEEPS.md](SWEEPS.md) | Sweeps: one experiment file runs every pilot on every config and seed in parallel, resumes after a stop, and writes a self-contained HTML report |
| [FORMATS.md](FORMATS.md) | Standard outputs: flights as CSV and JSON Lines, JUnit reports for CI, MCAP flight logs for Foxglove, and their schemas |
| [DETERMINISM.md](DETERMINISM.md) | Same seed, same flight on Linux, macOS and Windows, x64 and ARM: how CI proves it, and its limits |

**Building on it**

| Page | What it covers |
| --- | --- |
| [API.md](API.md) | The public API: what is stable, experimental and internal, how versions are numbered, and how a name is deprecated. The exact list is [api/frontier-fly.api.md](../api/frontier-fly.api.md) |
| [SDK.md](SDK.md) | The TypeScript SDK: install the simulator, FrontierBench, the mission format and a flight viewer into a Node or browser project, from a release tarball |
| [EMBED.md](EMBED.md) | Embed a flight in any web page with two lines: a live FrontierBench flight or a recorded flight log, steered from script by a small message API |
| [UPGRADING.md](UPGRADING.md) | Upgrading from 1.x: every file 1.4.0 saved still loads (checked in CI against golden files), and every change since, with a before and after |
| [PX4.md](PX4.md) | PX4 in detail: the MAVLink bridge, PX4 flying the page in the browser, and a team of up to four PX4 drones searching a building |
| [QGC_EXPORT.md](QGC_EXPORT.md) | Exporting a planned mission to QGroundControl |
| [CRAZYFLIE.md](CRAZYFLIE.md) | A Crazyflie version of the explorer, its room-scale simulator and flight script (simulation only) |

## Research

| Page | What it covers |
| --- | --- |
| [RESULTS.md](RESULTS.md) | How good the built-in autopilot is, where it fails, and what turned out to be hard. Start here |
| [GUIDE.md](GUIDE.md) | The simulator and the demos: missions and their recordings, each page of the site, how to run and train, and the honest limits |
| [LEADERBOARD.md](LEADERBOARD.md) | FrontierBench: every track's full [scoreboard](LEADERBOARD.md#scoreboard) against five published methods, the tasks, and how to submit a pilot |
| [REPORT.md](REPORT.md) | The tech report: methods and every study, with 95% intervals. Also a [PDF](https://alexnieves-cs.github.io/frontier-fly/frontier-fly-report.pdf) |
| [BENCHMARKS.md](BENCHMARKS.md) | Coverage, missions and throughput on the project's own protocol, and how each is measured |
| [cards/](cards/README.md) | A model card for every shipped model and a data card for every dataset: what it is, how it was trained, its numbers and its limits. Third-party software is in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) |

**How the pilots decide**

| Page | What it covers |
| --- | --- |
| [VIEW_FIRST.md](VIEW_FIRST.md) | The view-first planner: going after what the sensors have not seen, and why each rule is there |
| [LEARNED_EXPLORER.md](LEARNED_EXPLORER.md) | The learned explorer: a goal picker for the view-first planner, trained with RL on the score the board counts |
| [QUAD_STUDENT.md](QUAD_STUDENT.md) | A learned policy that flies the quadrotor end to end, and the negative result that came before it |
| [QUAD_PICKER.md](QUAD_PICKER.md) | The learned goal picker inside the default quadrotor pilot |

**Safety and failure**

| Page | What it covers |
| --- | --- |
| [SAFETY_CASE.md](SAFETY_CASE.md) | False clears, collisions and fault recovery, with the runs behind them |
| [ATLAS.md](ATLAS.md) | The failure atlas: importance-sampled searches for rare mistakes |
| [INTEGRITY.md](INTEGRITY.md) | What a drifting pose costs each pilot, and a learned monitor that says when the pose has gone bad |
| [MISSION_MIX.md](MISSION_MIX.md) | Missions over the realistic mix: why they stop, and waiting out passing faults on the pad |

**Real data and harder worlds**

| Page | What it covers |
| --- | --- |
| [REAL_PLANS.md](REAL_PLANS.md) | The pilots on 60 real apartment floor plans |
| [MULTI_FLOOR.md](MULTI_FLOOR.md) | Multi-floor flight on generated buildings and 60 real multi-storey homes, under the 120 s budget and on a battery |
| [PHYSICS_VALIDATION.md](PHYSICS_VALIDATION.md) | The quadrotor model checked against PX4 and rotor measurements |
| [JOINT_MISSION.md](JOINT_MISSION.md) | A joint mission with the Denied Signal Stack: a GPS-denied ingress handed to the indoor search |

## Contribute

| Page | What it covers |
| --- | --- |
| [FIRST_CONTRIBUTION.md](FIRST_CONTRIBUTION.md) | From a clone to a merged pull request: setup, the checks CI runs, how long each takes, and what review looks for |
| [ADD_A_PILOT.md](ADD_A_PILOT.md) | Put your own planner or policy on the scoreboard, in TypeScript or Python |
| [ADD_A_WORLD.md](ADD_A_WORLD.md) | Fly your own building, change the conditions, or add a new kind of world to the generator |
| [ADD_A_SENSOR.md](ADD_A_SENSOR.md) | Give every pilot a new reading, from the simulator through the sandbox to Python |
| [ARCHITECTURE.md](ARCHITECTURE.md) | A map of the code under `src/`, generated from its import graph |
| [RELEASING.md](RELEASING.md) | How the site, the image, the Python package and releases ship |
| [HEALTH.md](HEALTH.md) | Scheduled health checks (live site, newest browsers, links, scoreboard, dependencies, image, PX4) that open an issue when one fails and close it when it recovers |
| [../ROADMAP.md](../ROADMAP.md) | What comes next, what is not planned, and where help is wanted |
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | The project's rules for changes, and every check in detail |

### Data in this folder

The `*.json` files here are the measured results the pages above are generated from. `npm run docs` rebuilds
the generated pages and the tables in `RESULTS.md` from them, and CI fails if a page drifts from its data.

| Folder | What |
| --- | --- |
| [atlas/](atlas) | Failure atlas runs, read by `ATLAS.md` |
| [media/](media) | Screenshots, GIFs and films used by the README and the site |
| [report/](report) | Figures for the tech report |
| [history/](history/README.md) | Retired write-ups, the original spec and an early coordination log, kept for the record |

Older runs that the docs still cite are in [results/archive](../results/archive/README.md).

## The docs site

`npm run build` turns every Markdown file in this folder into a page of the site, next to the README, the
changelog, the contributing guide, the Python package's README and the API report
(`scripts/docs-site/build.ts`). A new page needs no other step: it appears in the sidebar where the tables above
list it, or under **More** until they do. Links between Markdown files become links between pages, and a
link to any other file in the repository goes to it on GitHub.

- **API reference.** One page per TypeScript entry point (`frontier-fly`, `frontier-fly/experimental`,
  `frontier-fly/viewer`, `frontier-fly/embed`) and one for the Python package, generated from the code by the same rules as the
  [API report](../api/frontier-fly.api.md): every export with its signature, members, doc comment and source line.
- **Search.** Every heading of every page, searched in the browser from a small index built with the pages.
  Press `/` on any docs page.
- **Versions.** The pages of `main` and of the newest release of each of the last five minor versions.
  `node scripts/docs-site/fetch-versions.mjs` checks the releases out into `.docs-versions/` before the build
  (the Pages workflow does); without it the site has `main` only.
- **Checks.** `tests/unit/docsSite.test.ts` fails on a link to a page, heading or image that does not exist,
  and on an export the API reference leaves out; `tests/e2e/docs.spec.ts` tries search, the sidebar and the
  phone layout in Chromium.

`npm run dev` serves the pages at `/docs.html` and rebuilds them when a Markdown file changes.
