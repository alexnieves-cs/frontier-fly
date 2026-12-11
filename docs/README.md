# Documentation

Three tiers. **Start here** is enough to know what the project is, how good it is and how it was measured.
**Deep dives** take one topic each, for when a number on the scoreboard raises a question. **Reference** is for
running, extending or shipping the code.

## Start here

| Page | What it covers |
| --- | --- |
| [GUIDE.md](GUIDE.md) | The missions and their recordings, each page of the site, how to run and train, and the honest limits |
| [LEADERBOARD.md](LEADERBOARD.md) | FrontierBench: every track's full board against five published methods, the tasks, and how to submit a pilot. The summary is the [scoreboard](../README.md#frontierbench-scoreboard) |
| [REPORT.md](REPORT.md) | The tech report: methods and every study, with 95% intervals. Also a [PDF](https://alexnieves-cs.github.io/frontier-fly/frontier-fly-report.pdf) |

**Thinking of using it?** Four short pages and the cards for anyone deciding whether frontier-fly fits their work:

| Page | What it covers |
| --- | --- |
| [INTENDED_USE.md](INTENDED_USE.md) | What it is for and not for: simulation only, civilian only, not a certified tool, and how far the numbers go |
| [FAQ.md](FAQ.md) | Short answers on setup, GPUs, PX4, Python, reproducibility, licences and citing |
| [COMPARISON.md](COMPARISON.md) | An honest, sourced comparison with Gazebo, AirSim, Isaac Lab, Pegasus, Aerial Gym, gym-pybullet-drones, Flightmare and Webots |
| [TEAM_BRIEF.md](TEAM_BRIEF.md) | One page to hand to a team: what it is, what it has shown, and a 30-minute evaluation |
| [cards/](cards/README.md) | A model card for every shipped model and a data card for every dataset: what it is, how it was trained, its numbers and its limits. Third-party software is in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) |

## Deep dives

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

## Reference

| Page | What it covers |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | A map of the code under `src/`, generated from its import graph |
| [BENCHMARKS.md](BENCHMARKS.md) | Coverage, missions and throughput on the project's own protocol, and how each is measured |
| [DETERMINISM.md](DETERMINISM.md) | Same seed, same flight on Linux, macOS and Windows, x64 and ARM: how CI proves it, and its limits |
| [API.md](API.md) | The public API: what is stable, experimental and internal, how versions are numbered, and how a name is deprecated. The exact list is [api/frontier-fly.api.md](../api/frontier-fly.api.md) |
| [SDK.md](SDK.md) | The TypeScript SDK: install the simulator, FrontierBench, the mission format and a flight viewer into a Node or browser project, from a release tarball |
| [PILOTS.md](PILOTS.md) | The pilot interface, version 1: the one contract a TypeScript or Python pilot implements, how either is scored and sandboxed, and the Python wire format |
| [CLI.md](CLI.md) | The headless CLI and the Docker image |
| [FORMATS.md](FORMATS.md) | Standard outputs: flights as CSV and JSON Lines, JUnit reports for CI, MCAP flight logs for Foxglove, and their schemas |
| [SWEEPS.md](SWEEPS.md) | Sweeps: one experiment file runs every pilot on every config and seed in parallel, resumes after a stop, and writes a self-contained HTML report |
| [GATE.md](GATE.md) | The CI gate: a GitHub Action that flies your planner on every pull request, compares it flight by flight with the base commit, and fails the build when it got worse |
| [DRONES.md](DRONES.md) | Bring your own drone: the drone file (airframe, battery, limits, sensors, faults, world), and flying it from the CLI, Python and TypeScript |
| [../python/README.md](../python/README.md) | The Python package: a Gymnasium env and the FrontierBench scorer |
| [PX4.md](PX4.md) | Exported missions flown by PX4 in software-in-the-loop, and a team of up to four PX4 drones searching a building |
| [QGC_EXPORT.md](QGC_EXPORT.md) | Exporting a planned mission to QGroundControl |
| [CRAZYFLIE.md](CRAZYFLIE.md) | A Crazyflie version of the explorer, its room-scale simulator and flight script (simulation only) |
| [RELEASING.md](RELEASING.md) | How the site, the image, the Python package and releases ship |
| [HEALTH.md](HEALTH.md) | Scheduled health checks (live site, newest browsers, links, scoreboard, dependencies, image, PX4) that open an issue when one fails and close it when it recovers |

### Data in this folder

The `*.json` files here are the measured results the pages above are generated from. `npm run docs` rebuilds
the generated pages and the README's results table from them, and CI fails if a page drifts from its data.

| Folder | What |
| --- | --- |
| [atlas/](atlas) | Failure atlas runs, read by `ATLAS.md` |
| [media/](media) | Screenshots, GIFs and films used by the README and the site |
| [report/](report) | Figures for the tech report |
| [history/](history/README.md) | Retired write-ups, the original spec and an early coordination log, kept for the record |

Older runs that the docs still cite are in [results/archive](../results/archive/README.md).
