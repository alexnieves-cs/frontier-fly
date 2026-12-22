# frontier-fly

**A crash test for indoor drone autopilots: bring your pilot, drone and building, and see where and why it fails, in simulation.**

[![ci](https://github.com/alexnieves-cs/frontier-fly/actions/workflows/ci.yml/badge.svg)](https://github.com/alexnieves-cs/frontier-fly/actions/workflows/ci.yml)
[![pages](https://github.com/alexnieves-cs/frontier-fly/actions/workflows/pages.yml/badge.svg)](https://github.com/alexnieves-cs/frontier-fly/actions/workflows/pages.yml)
[![release](https://img.shields.io/github/v/release/alexnieves-cs/frontier-fly?sort=semver)](https://github.com/alexnieves-cs/frontier-fly/releases/latest)
[![license: MIT](https://img.shields.io/badge/license-MIT-informational.svg)](LICENSE)
[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.23717793.svg)](https://doi.org/10.5281/zenodo.23717793)

<p align="center">
  <a href="https://alexnieves-cs.github.io/frontier-fly/lab.html"><img src="public/hero/report.webp" alt="A crash test report: not ready, 15 of 100 flights crashed, with a flight that hit a wall in a draught beside the same flight in calm air" width="640"></a>
</p>

### [▶ Crash-test a pilot](https://alexnieves-cs.github.io/frontier-fly/lab.html) · [How the test works](docs/CRASH_TEST.md) · [Scoreboard](#frontierbench-scoreboard) · [Watch a mission](https://alexnieves-cs.github.io/frontier-fly/film.html) · [Docs](https://alexnieves-cs.github.io/frontier-fly/docs.html)

Built by **Alex Nieves** · [portfolio](https://alexnieves.me) · [GitHub](https://github.com/alexnieves-cs) · [about the project](#about-the-project)

## The crash test

Bring what you fly, or pick a built-in for any of the three:

- **A pilot** in [TypeScript, JavaScript or Python](docs/PILOTS.md), called 20 times a second with what the drone senses.
- **A drone** as a [drone file](docs/DRONES.md): mass, thrust, size, sensors, battery.
- **A building** as a [floor plan](docs/BUILDINGS.md): GeoJSON, DXF or a robot's occupancy map.

It flies them through [ten conditions](docs/CRASH_TEST.md#the-ten-conditions), from an ordinary day to a draught, people walking, closing doors, a drifting position and dead sensors. The report replays its crashes beside the same flight in calm air, names the likely cause with the measurement behind it, and gives a verdict: not ready, ready with limits, passed or not proven. It can also [turn one condition up](docs/BREAKING_POINTS.md) until the pilot crashes, to find its limit. The rules are strict: this project's own view-first planner is not ready on the standard test.

```bash
git clone https://github.com/alexnieves-cs/frontier-fly && cd frontier-fly
npm ci
npm run crash-test -- office.geojson --pilot my-pilot.py --drone my-drone.json
```

The [page](https://alexnieves-cs.github.io/frontier-fly/lab.html) does the same in your browser with nothing uploaded, and a [GitHub Action](docs/CRASH_TEST.md#run-it) does it on every pull request. **Every flight is simulated.** A pass is a reason to go on to careful real tests, never a safety certificate; [FIDELITY.md](docs/FIDELITY.md) compares the simulator with public logs of real flights.

A pilot can be tuned to a test it knows. The [blind test](docs/BLIND_TEST.md) flies pilots, yours too if you enter it, in buildings drawn after their code is fixed. In [round 1](https://alexnieves-cs.github.io/frontier-fly/results.html), the view-first planner was ready with limits and the other nine pilots were not ready. All ten were this project's own; nobody else has entered yet.

## Run it

| Way | What you get | Needs |
| --- | --- | --- |
| [Browser](https://alexnieves-cs.github.io/frontier-fly/lab.html) | The crash test, plus missions and flights to watch or fly yourself | Nothing to install |
| [Terminal or Docker](docs/CLI.md) | The same test and report from one command | Node 22, or Docker |
| [GitHub Action](docs/CRASH_TEST.md#run-it) | The test on every pull request; the [gate](docs/GATE.md) also fails a planner that got worse than the base commit | A GitHub repository |
| [Python](python/README.md#install) | The crash test and a Gymnasium env, from one pip command | Python 3.10+ |
| [PX4, ArduPilot](docs/AUTOPILOTS.md) and [ROS 2](docs/ROS2.md) | Your autopilot flying in the simulator, or [through the crash test](docs/CRASH_TEST_AUTOPILOTS.md) | Your autopilot stack |

To run the site on your computer: `npm ci && npm run dev`, then open http://127.0.0.1:3000.

Five short [tutorials](docs/tutorials/README.md), each tested in CI: [evaluate your planner](docs/tutorials/evaluate-your-planner.md), [train a policy](docs/tutorials/train-a-policy.md), [import your building](docs/tutorials/import-your-building.md), [gate your CI](docs/tutorials/gate-your-ci.md) and [embed a mission](docs/tutorials/embed-a-mission.md).

## How far to trust it

- **Simulation only.** Nothing here has flown on real hardware, and that is not planned. The simulator is kinder than real flight in several ways, each measured in [FIDELITY.md](docs/FIDELITY.md). For one, its flight controller stops the quadrotor in about a quarter of the distance PX4's default gains need.
- **Civilian and defensive use only.** The built-in drone searches, inspects and confirms clear. It never pursues anyone.
- **Repeatable.** A seed gives the same flight on [every platform](docs/DETERMINISM.md), so anyone can check a report.

Deciding whether it fits your work? Read [intended use and limits](docs/INTENDED_USE.md), the [FAQ](docs/FAQ.md), [how the crash test compares with the alternatives](docs/COMPARISON.md) and the [one-page brief for teams](docs/TEAM_BRIEF.md).

## FrontierBench scoreboard

The pilots that ship with the crash test are measured too. They search buildings for a missing person without a floor plan, and FrontierBench scores them against published methods on held-out buildings:

<!-- generated:proof:start -->
- **Leads 6 of 8 benchmark tracks.** The learned explorer flies held-out test buildings against five published exploration methods and a random walk; Information gain and BA* coverage win the other two ([scoreboard](docs/LEADERBOARD.md#scoreboard)).
- **0.25% of flights** call a building clear with someone inside, measured by a failure atlas over 2,000 sampled flights ([safety numbers](https://alexnieves-cs.github.io/frontier-fly/atlas.html)).
- **95.0% of unseen buildings searched** by four drones, each flown by its own PX4 autopilot, with no crashes in 120 drone flights ([swarm replay](https://alexnieves-cs.github.io/frontier-fly/swarm.html)).
<!-- generated:proof:end -->

Over a realistic mix of wind, moving people and faults, fewer than half of its missions end as expected. [RESULTS.md](docs/RESULTS.md) has the good and bad numbers and what was hard to get right. [LEADERBOARD.md](docs/LEADERBOARD.md) has every track and how to enter your own pilot.

## Docs

The [docs site](https://alexnieves-cs.github.io/frontier-fly/docs.html) has everything with search and an API reference; the [docs index](docs/README.md) lists the same pages here. To send a change, start with [your first contribution](docs/FIRST_CONTRIBUTION.md) and [CONTRIBUTING.md](CONTRIBUTING.md). [SUPPORT.md](docs/SUPPORT.md) says what is supported, [ROADMAP.md](ROADMAP.md) what comes next, and the [changelog](CHANGELOG.md) what changed.

## About the project

Built by [Alex Nieves](https://alexnieves.me) ([GitHub](https://github.com/alexnieves-cs)). It started as a browser drone demo, grew into a research simulator, and is now a crash test other people's autopilots can take. It covers reinforcement and imitation learning, quadrotor dynamics and control, lidar mapping and localization, PX4 and ROS 2, benchmark design, and TypeScript, WebGL and Python engineering.

To cite it, see [CITATION.cff](CITATION.cff). Code is [MIT](LICENSE). Assets are CC0, MIT, Apache-2.0 or CC BY 4.0 and credited in [CREDITS.md](CREDITS.md); shipped models and datasets have [cards](docs/cards/README.md), and bundled packages are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
