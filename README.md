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

It flies them through [ten conditions](docs/CRASH_TEST.md#the-ten-conditions), from an ordinary day to a draught, people walking, closing doors, a drifting position and dead sensors. The report replays its crashes beside the same flight in calm air, names the likely cause with the measurement behind it, and gives a verdict: not ready, ready with limits, passed or not proven. The rules are strict: this project's own planner is not ready either.

```bash
npm ci
npm run crash-test -- office.geojson --pilot my-pilot.py --drone my-drone.json
```

The [page](https://alexnieves-cs.github.io/frontier-fly/lab.html) does the same in your browser with nothing uploaded, and a [GitHub Action](docs/CRASH_TEST.md#run-it) does it on every pull request. **Every flight is simulated.** A pass is a reason to go on to careful real tests, never a safety certificate; [FIDELITY.md](docs/FIDELITY.md) compares the simulator with public logs of real flights.

## The autopilot that ships with it

<!-- generated:proof:start -->
- **Leads 6 of 8 benchmark tracks.** The learned explorer flies held-out test buildings against five published exploration methods and a random walk; Information gain and BA* coverage win the other two ([scoreboard](#frontierbench-scoreboard)).
- **0.25% of flights** call a building clear with someone inside, measured by a failure atlas over 2,000 sampled flights ([safety numbers](https://alexnieves-cs.github.io/frontier-fly/atlas.html)).
- **95.0% of unseen buildings searched** by four drones, each flown by its own PX4 autopilot, with no crashes in 120 drone flights ([swarm replay](https://alexnieves-cs.github.io/frontier-fly/swarm.html)).
<!-- generated:proof:end -->

The drone sweeps a geofenced patch of woods, finds the building, picks an opening it fits through, searches room by room for a missing person or confirms the place is clear, flies home and files a report. It flies on its own lidar and camera, without the floor plan. Physics, sensors, training and rendering all run in the tab, with no server, and a seed rebuilds the same world exactly. Civilian and defensive use only: it searches, inspects and confirms clear, and never pursues anyone.

## FrontierBench scoreboard

FrontierBench is the benchmark behind the numbers: every pilot flies the same seeded buildings it has never seen, and every cell below is regenerated from the bench's result files on each build.

<!-- generated:scoreboard:start -->
| Track | Learned explorer (this repo) | View-first planner (this repo) | Best published method | Random walk |
| --- | --- | --- | --- | --- |
| **Hard** | **89.0%** | 87.9% | 74.1% (Information gain) | 51.7% |
| **Return** | **76.6%** | 75.3% | 62.0% (Information gain) | 37.8% |
| **Drift** | **80.1%** | 78.0% | 63.0% (Information gain) | 44.9% |
| **Hard drift** | **62.1%** | 58.9% | 43.6% (Information gain) | 29.8% |
| **Degraded sensors** | **80.7%** | 80.0% | 53.0% (NBVP) | 42.2% |
| **Overwatch** | 57.1% | 56.3% | **61.8%** (Information gain) | 47.2% |
| **Integrity** | 80.9% | 76.1% | **81.5%** (BA* coverage) | 66.2% |
| **Dynamic hazards** | **77.2%** | 76.0% | 62.4% (Information gain) | 44.3% |

Learned explorer leads 6 of 8 tracks; Information gain and BA* coverage lead the rest. Each cell is the track's mean score on its held-out test seeds, every pilot on the same flights; bold is the best of all 9 pilots in the row. The best published method is the strongest of the five reimplemented papers on that track. The [full scoreboard](docs/LEADERBOARD.md#scoreboard), with every pilot, intervals, crashes and the seeds of each row, is in LEADERBOARD.md, and [docs/scoreboard.json](docs/scoreboard.json) has the commit behind every cell.
<!-- generated:scoreboard:end -->

Score your own pilot on any track with `npm run bench:hard -- --pilot bench/entries/<you>/pilot.ts --track <track> --split dev`, then test once; [LEADERBOARD.md](docs/LEADERBOARD.md#submit-an-entry) has the rules, every track's full board and how to submit. The [live scoreboard](https://alexnieves-cs.github.io/frontier-fly/) shows the same numbers with intervals, and replays recorded bench flights in the browser.

## Search-and-rescue results

<!-- generated:headline:start -->
| Question | Measured | On |
| --- | --- | --- |
| **Does learning make the search better?** | **Yes, as the goal picker:** the [learned explorer](docs/LEARNED_EXPLORER.md) leads 6 of 8 scoreboard tracks and sees 89.0% of the Hard buildings, against 87.9% for the hand-built planner it steers and 74.1% for the best published method (Information gain). | 150 held-out Hard test flights per pilot, scored by a forward camera |
| Do staged missions end the right way? | 98.3% (94.1–99.5%) find the target or correctly clear the site. | 120 quadrotor missions: four fixed scenarios, calm air, no faults |
| **And over a realistic mix of conditions?** | **46.2%** (44.9–47.4%) end as expected, and most of the rest hand the job back to a person ([why](docs/MISSION_MIX.md)). | 6,000 flights with wind, people who walk or hide, and a fault on 40% of them |
| **How often does it call a building clear with someone inside?** | **0.25% of flights** (0.16–0.35%), down from 4.05% before an unconfirmed person could block a clear. | 2,000 importance-sampled flights over the same mix |
| How often does it hit something? | 1.22% of flights (0.97–1.53%). | 6,000 flights drawn from the same mix |
| Does it end safely when something breaks? | 96.8% (95.5–97.7%) of faulted flights finish, fly home or land, and 8 of 960 crash. | 960 flights with sensor, motor, battery, link, GNSS or wind faults |
| Can a network fly the quadrotor itself? | It ties the planner: the [quad student](docs/QUAD_STUDENT.md) covers 52.4% behind its braking shield (7 of 664 crashed), against 51.4% for the planner and 54.3% for the pilot that taught it. | 664 report-only quad flights, day and night |
| Does it need light? | No: it flies on lidar and covers 77.0% with every room light off, though darkness here only adds 5% lidar dropout. | 30 hard buildings, flashlight on |
<!-- generated:headline:end -->

Every number comes from report-only seed blocks that no model or setting was tuned on, with 95% intervals, and is regenerated from the study's JSON by `npm run docs`; the blocks are re-flown when the code changes, so they are held out, not unseen. Read the two mission rows together: staged scenarios go well, and a realistic mix of conditions does not. The false-clear rate is why this is a research simulator and not a product. Learning earns its place by choosing where to look rather than by flying: the original learned policy loses to the planner on the quadrotor ([QUAD_STUDENT.md](docs/QUAD_STUDENT.md#before-the-student-a-negative-result)). The [project guide](docs/GUIDE.md#honest-limits) lists the other limits.

Newer studies, outside the table above:

<p align="center">
  <img src="docs/media/swarm-px4.jpg" alt="Four drones, each flown by its own PX4, search a 20 by 20 m building; the panels show each drone's share of the floor and the map relayed to the base station" width="720"><br>
  <sub>The <a href="https://alexnieves-cs.github.io/frontier-fly/swarm.html">PX4 swarm replay</a>, 18 s in: four PX4 SITL drones search a 20 m building they never trained on, with no GNSS indoors. Simulation, not a flight test.</sub>
</p>

- **PX4 flying every drone.** PX4 v1.15.4 in software-in-the-loop flies the search itself, one copy per drone, on frontier-fly's physics, with GNSS cut indoors. Four PX4 drones search 95.0% of the 30 hard 20 m test buildings and 70.8% of the 30 large 40 m ones, with no crashes in 600 drone flights; frontier-fly's own quadrotor model reaches 95.1% and 81.5% on the same buildings ([report](docs/REPORT.md#px4-flying-every-drone), [3D replay](https://alexnieves-cs.github.io/frontier-fly/swarm.html)).
- **Joint GPS-denied mission.** The Denied Signal Stack (a separate project, not public yet) flies a vision-only ingress over real aerial imagery and hands its position to the indoor search. Its 3.3 m median handoff error alone ends only 2.5% of missions as expected; re-referencing on the building's facade, which is modelled rather than simulated, brings that to 72.5% ([JOINT_MISSION.md](docs/JOINT_MISSION.md)).
- **Two ways in.** Two linked drones that split the outside survey and share what they measured find the person in a median 119 s, against 145 s for one drone, over 60 seeds, with one collision in 60 missions; two drones that share nothing are no faster ([page](https://alexnieves-cs.github.io/frontier-fly/duo.html), [data](docs/two-ways-in.json)).

## Run it

Besides the crash test, the whole simulator runs in a browser tab, on desktop or phone. Pick the way that suits you:

| Way | What you get | Needs |
| --- | --- | --- |
| [Live site](https://alexnieves-cs.github.io/frontier-fly/) | Every page: the film, missions, race, drone team, safety numbers, indoor and outdoor flying, the mission planner and PX4 | Nothing, just a browser |
| Your computer | The site, training and benchmarks (`npm run train:ppo`, `npm run study:missions`, ...) | Node 22 |
| Terminal or Docker | The whole mission, FrontierBench and QGroundControl plan export with no browser: `docker run --rm ghcr.io/alexnieves-cs/frontier-fly mission`, see [CLI.md](docs/CLI.md) | Docker, or Node 22 |
| TypeScript | The simulator, FrontierBench, mission files and a flight viewer as typed modules for Node and browser bundlers, installed from a release tarball (no registry account), see [SDK.md](docs/SDK.md) | Node 22, or any bundler |
| GitHub Actions | Your own planner flown on every pull request against itself at the base commit, failing the build when it flies worse: `uses: alexnieves-cs/frontier-fly@<tag>`, see [GATE.md](docs/GATE.md) | A GitHub repository |
| Python | A Gymnasium env (`gym.make("FrontierFly-hard-v0")`), a batched vector env, drone teams and the FrontierBench scorer, on the same simulator; one pip command from the site's own index (not on PyPI yet), see [python/](python/README.md#install) | Python 3.10+ (pip brings Node.js) |

Also: [GitHub Codespaces](https://codespaces.new/alexnieves-cs/frontier-fly?quickstart=1), the PX4 and ArduPilot autopilots in the loop in simulation ([AUTOPILOTS.md](docs/AUTOPILOTS.md)), and a simulated Crazyflie model ([CRAZYFLIE.md](docs/CRAZYFLIE.md)).

```bash
npm ci && npm run dev   # Node 22, then open http://127.0.0.1:3000
```

New here with a job to do? Five [tutorials](docs/tutorials/README.md), each tested in CI: [evaluate your planner in 10 minutes](docs/tutorials/evaluate-your-planner.md), [train a policy](docs/tutorials/train-a-policy.md), [import your building](docs/tutorials/import-your-building.md), [gate your CI](docs/tutorials/gate-your-ci.md) and [embed a mission](docs/tutorials/embed-a-mission.md).

Deciding whether it fits your work? Read [intended use and limits](docs/INTENDED_USE.md), the [FAQ](docs/FAQ.md), a [sourced comparison with other drone simulators](docs/COMPARISON.md) and the [one-page brief for teams](docs/TEAM_BRIEF.md).

The [project guide](docs/GUIDE.md) covers the pages, every benchmark table, the studies, and how to train the policy, and the [docs index](docs/README.md) lists every write-up; the [docs site](https://alexnieves-cs.github.io/frontier-fly/docs.html) has them all with search, a version switch and an API reference for TypeScript and Python generated from the code. [ARCHITECTURE.md](docs/ARCHITECTURE.md) maps the code, [CONTRIBUTING.md](CONTRIBUTING.md) explains how to send changes (start with [your first contribution](docs/FIRST_CONTRIBUTION.md)), [SUPPORT.md](docs/SUPPORT.md) says which browsers, Node.js and Python versions are supported and tested, and [ROADMAP.md](ROADMAP.md) what comes next. Code is [MIT](LICENSE). Every asset is CC0, MIT, Apache-2.0 or CC BY 4.0 and listed in [CREDITS.md](CREDITS.md); every shipped model and dataset has a [card](docs/cards/README.md), and the open-source packages it ships are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Project status

frontier-fly is a simulation project, by design: every flight on this page is simulated, and flying on real hardware is not planned. The simulator is at a stable point (see the [latest release](https://github.com/alexnieves-cs/frontier-fly/releases/latest) and the [changelog](CHANGELOG.md)): the site, the CLI and Docker image and the Python package are complete and tested in CI. New work goes into the crash test: easier ways to bring a pilot, clearer reports and a simulator that is closer to real flight. The scoreboard stays as it is, and no capability lands without a number attached ([CONTRIBUTING.md](CONTRIBUTING.md#the-benchmark-rule)). The limits above stay as measured: fewer than half of missions end as expected over a realistic mix of conditions, the false-clear rate is not zero, and on the quadrotor the original learned policy loses to the planner, while the quad student trained there ties the planner (52.4% against 51.4%) and trails the default quad pilot that taught it (54.3%). The built-in flight controller also stops the quadrotor in about a quarter of the distance PX4's default gains need on the same physics ([PHYSICS_VALIDATION.md](docs/PHYSICS_VALIDATION.md)), so crash and braking numbers are optimistic next to a PX4-flown model.

## About the project

frontier-fly is built by [Alex Nieves](https://alexnieves.me) ([GitHub](https://github.com/alexnieves-cs)). It started as a browser drone demo, grew into a research-style simulator, and is now a crash test other people's autopilots can take. Along the way it gained a sensor-only planner, a failure atlas, a learned pilot measured against both, PX4 in the loop, a Python package, and a benchmark anyone can enter.

What turned out to be hard, and what the repository does about it:

- **A good average hides rare failures.** The mission bench looked fine, but the failure atlas found the drone calling a building clear with a walking or hiding person inside on about 4% of flights. Tracking people across views and letting an unconfirmed person block a clear took that to 0.3% on the same seeds. The price is that many sweeps now end incomplete instead of clear.
- **Free contacts teach bad habits.** The learned policy covered the most of any pilot, then a crash rule showed it was sliding along walls. Retraining under the rule cut the policy's own crashes from 19 of 30 flights to 7, and the lidar guard takes that to 1. The habit moved below the threshold more than it went away: alone, the retrained policy still touches a wall slowly in 16 of 30 flights, and under the guard in 5.
- **Small fixed evaluations flatter.** The early 86% was partly seed luck. Every headline now comes from held-out seed blocks with 95% intervals, and the generated docs fail CI if a number drifts from its JSON.
- **A learned pilot is not automatically the better pilot.** Behind a guard on a simple airframe the policy covers ten points more than the planner. On quadrotor dynamics it crashes in every flight, and nine training runs (planner imitation, braking labels, memory, quad-only training) closed only part of the gap ([QUAD_STUDENT.md](docs/QUAD_STUDENT.md#before-the-student-a-negative-result)). A network trained on the quadrotor from scratch, by DAgger from the default quad pilot and then shielded RL, flies it end to end and edges past the hand-built planner, but it still trails its teacher and crashes in 15% of flights without its braking shield ([QUAD_STUDENT.md](docs/QUAD_STUDENT.md)). Missions keep the planner as the pilot of last resort. A learned network does earn a place on the scoreboard when it makes one decision instead of flying: picking the view-first planner's next viewpoint, trained with RL on the camera score, it adds 2.4 points on fresh Hard seeds and 8.4 on overwatch, ties on the own-pose tracks and leads 6 of the 8 scoreboard tracks ([LEARNED_EXPLORER.md](docs/LEARNED_EXPLORER.md)).
- **Simulators lie in specific ways.** Kinematic drones stop instantly and quadrotors don't. A braking filter, a quad-aware tracker and PX4 SITL in CI keep the gap visible.

Skills it covers: reinforcement and imitation learning (behavior cloning, DAgger, PPO), quadrotor dynamics and control, lidar mapping and scan-matching localization, PX4 and MAVLink, benchmark design, TypeScript, three.js and WebGL, Python packaging, and CI on GitHub Actions. To cite it, see [CITATION.cff](CITATION.cff).
