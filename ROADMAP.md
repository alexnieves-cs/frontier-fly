# Roadmap

Where frontier-fly is going, in order. There are no dates: this is a one-maintainer project, and an item ships
when it passes its own test, not on a schedule. The [changelog](CHANGELOG.md) is the record of what shipped.

Every item stays inside the project's rules: **simulation only** (no hardware flights), **civilian use only**
([INTENDED_USE.md](docs/INTENDED_USE.md)), and **no capability without a scored number**
([the benchmark rule](CONTRIBUTING.md#the-benchmark-rule)). The committed scoreboard does not move.

Want something here sooner, or something that is not here? Open an issue saying what you would use it for.

## Now: 2.0.0, the stable release

From 2.0.0 the [API contract](docs/API.md) applies in full: stable names, commands, file formats and scores keep
working for the whole major version.

| Item | What it gives you | Done when |
| --- | --- | --- |
| pip-only Python package | `pip install` with no separate Node.js; a vectorised env, a multi-agent API for drone teams, and type hints | one pip command in a clean container with no Node installs it and the example trains, on Linux, macOS and Windows |
| Upgrade safety | Mission files, results, replays and checkpoints saved by 1.x load in 2.0, and a migration guide for anything that changed | golden files from 1.4.0 load in CI; the guide lists every change with a before and after |
| Release 2.0.0 | Release notes and every artifact, signed | the release is published |

## Next: 2.1.0, connecting to other tools

| Item | What it gives you | Done when |
| --- | --- | --- |
| ROS 2 bridge, in simulation | Lidar, odometry, transforms and camera out; velocity commands in | CI starts a ROS 2 container, drives the drone through the bridge and checks the topics |
| Scenario packs | Named, versioned sets of scenarios (smoke, hazards, drift, faults) with pass ranges: an acceptance test for your own autonomy code | packs are versioned files with schemas, and no scoreboard number changes |
| Container family | Images for the CLI, the ROS 2 bridge and notebooks, for Intel and ARM, and an updated dev container | each image builds and passes a smoke test in CI on both architectures |
| Release 2.1.0 | The integrations release | the release is published |

## Then: teaching

| Item | What it gives you | Done when |
| --- | --- | --- |
| Five task tutorials | Evaluate your planner in 10 minutes, train a policy, import your building, gate your CI, embed a mission | CI runs every tutorial's commands, so one that stops working fails the build |
| Tested cookbook | Runnable examples and notebooks for common training libraries | every example runs in CI on each change to the Python package |

## Done recently

The 1.5.0 release and the work since: a browser and device matrix, the same flight on six platforms,
signed artifacts with bills of materials, fuzzed inputs, speed budgets, errors with exit codes and a `doctor`,
one-click releases, scheduled health checks, model and data cards; then the public API contract, the
TypeScript SDK, drone files, the pilot interface for TypeScript and Python, building import, standard outputs
(CSV, JSON Lines, JUnit, MCAP), the docs site, the sweep runner, the CI gate for other teams, PX4 and ArduPilot
in the loop, the embeddable player, the [support promise](docs/SUPPORT.md) and this contributor on-ramp.

## Not planned

- **Flying real hardware.** frontier-fly is a simulator and a benchmark. Its numbers say how simulated pilots
  compare; they do not make any drone safe to fly ([INTENDED_USE.md](docs/INTENDED_USE.md)).
- **Pursuit, targeting, weapons, payload release or surveillance of people.** Closed on sight.
- **Moving a published score.** A change that would is a new track version, and the old results stay published.
- **Paid support or guaranteed fix times** ([SUPPORT.md](docs/SUPPORT.md)).

## Help wanted

These fit the project and are open to anyone; each needs an issue first to agree on the track that scores it.

- New pilots on the FrontierBench Hard tracks, where the built-in pilots are weakest ([ADD_A_PILOT.md](docs/ADD_A_PILOT.md)).
- New hazards in the building generator: stairs with railings, cluttered warehouses, low ceilings ([ADD_A_WORLD.md](docs/ADD_A_WORLD.md)).
- New sensors: an ultra-wideband ranging beacon at the entrance for the drift tracks, a downward camera that reads floor texture ([ADD_A_SENSOR.md](docs/ADD_A_SENSOR.md)).
- Benchmark results from your own machine, with the [benchmark template](https://github.com/alexnieves-cs/frontier-fly/issues/new?template=benchmark_report.yml).

Smaller starting points are labelled [`good first issue`](https://github.com/alexnieves-cs/frontier-fly/labels/good%20first%20issue).
