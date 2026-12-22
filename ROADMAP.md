# Roadmap

Where frontier-fly is going, in order. There are no dates: this is a one-maintainer project, and an item ships
when it passes its own test, not on a schedule. The [changelog](CHANGELOG.md) is the record of what shipped.

Every item stays inside the project's rules: **simulation only** (no hardware flights), **civilian use only**
([INTENDED_USE.md](docs/INTENDED_USE.md)), and **no capability without a scored number**
([the benchmark rule](CONTRIBUTING.md#the-benchmark-rule)). The committed scoreboard does not move.

Want something here sooner, or something that is not here? Open an issue saying what you would use it for.

## The direction: the crash test

frontier-fly is becoming one thing: the [crash test](docs/CRASH_TEST.md) an indoor drone autopilot takes before a real
flight. Work goes into bringing your own pilot, drone and building, into the report, and into how closely the
simulator matches real flights. The [blind test](docs/BLIND_TEST.md) flies pilots, yours too, in buildings nobody had
seen. New built-in planners, benchmark tracks and pages are not planned.

## Now: 2.0.0, the stable release

The crash test ships in a release for the first time, and from 2.0.0 the [API contract](docs/API.md) applies in
full: stable names, commands, file formats and scores keep working for the whole major version. The code is done;
what is left is the release itself ([releases](https://github.com/alexnieves-cs/frontier-fly/releases)).

| Item | What it gives you | Done when |
| --- | --- | --- |
| Release 2.0.0 | Release notes and every artifact, signed | the release is published |

## Next: 2.1.0, connecting to other tools

| Item | What it gives you | Done when |
| --- | --- | --- |
| Container family | Images for the CLI, the ROS 2 bridge and notebooks, for Intel and ARM, and an updated dev container | each image builds and passes a smoke test in CI on both architectures |
| Release 2.1.0 | The integrations release | the release is published |

## Done recently

The crash test: its page, report, breaking points, command, Python call and GitHub Action, the same test for PX4,
ArduPilot and ROS 2, the blind test, and a comparison of the simulator with real flight logs. Before it: a browser
and device matrix, the same flight on six platforms, signed artifacts with bills of materials, fuzzed inputs, speed
budgets, errors with exit codes and a `doctor`, one-click releases, scheduled health checks, model and data cards;
then the public API contract, the TypeScript SDK, drone files, the pilot interface for TypeScript and Python,
building import, standard outputs (CSV, JSON Lines, JUnit, MCAP), the docs site, the sweep runner, the CI gate for
other teams, PX4 and ArduPilot in the loop, the embeddable player, the ROS 2 bridge in simulation, scenario packs,
`pip install` with no Node.js, upgrade checks for files saved by 1.x, five task tutorials and a cookbook run in CI,
the [support promise](docs/SUPPORT.md) and this contributor on-ramp.

## Not planned

- **Flying real hardware.** frontier-fly is a crash test in simulation. Its reports say where simulated pilots
  fail and how they compare; they do not make any drone safe to fly ([INTENDED_USE.md](docs/INTENDED_USE.md)).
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
