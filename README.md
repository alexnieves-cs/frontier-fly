# frontier-fly

**FrontierBench: a benchmark for drones that explore buildings they have never seen, and the browser simulator it runs on. Five published exploration methods, a random walk and the house planners fly the same test seeds on eight tracks, and every number below is regenerated from the bench output on each build.**

[![ci](https://github.com/alexnieves-cs/frontier-fly/actions/workflows/ci.yml/badge.svg)](https://github.com/alexnieves-cs/frontier-fly/actions/workflows/ci.yml)
[![pages](https://github.com/alexnieves-cs/frontier-fly/actions/workflows/pages.yml/badge.svg)](https://github.com/alexnieves-cs/frontier-fly/actions/workflows/pages.yml)
[![release](https://img.shields.io/github/v/release/alexnieves-cs/frontier-fly?sort=semver)](https://github.com/alexnieves-cs/frontier-fly/releases/latest)
[![license: MIT](https://img.shields.io/badge/license-MIT-informational.svg)](LICENSE)
[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.23717793.svg)](https://doi.org/10.5281/zenodo.23717793)

<p align="center">
  <img src="docs/media/film-hero.gif" alt="Mission film: the drone crosses the roof of the cabin and lines up on the garage gap it will fly through" width="720">
</p>

### [▶ Try it live](https://alexnieves-cs.github.io/frontier-fly/) · [Mission film](https://alexnieves-cs.github.io/frontier-fly/film.html) · [How it works](https://alexnieves-cs.github.io/frontier-fly/how.html) · [Drone swarm](https://alexnieves-cs.github.io/frontier-fly/swarm.html) · [Safety numbers](https://alexnieves-cs.github.io/frontier-fly/atlas.html) · [Tech report (PDF)](https://alexnieves-cs.github.io/frontier-fly/frontier-fly-report.pdf) · [Project guide](docs/GUIDE.md) · [All docs](docs/README.md)

Built by **Alex Nieves** · [portfolio](https://alexnieves.me) · [GitHub](https://github.com/alexnieves-cs) · [about the project](#about-the-project)

The drone sweeps a geofenced patch of woods, finds the building, picks an opening it fits through, searches room by room for a missing person or confirms the place is clear, flies home and files a report. Physics, sensors, training and rendering all run in the tab, with no server, and a seed rebuilds the same world exactly. Civilian and defensive use only: it searches, inspects and confirms clear, and never pursues anyone.

## FrontierBench scoreboard

<!-- generated:scoreboard:start -->
| Track (test seeds) | Learned explorer | View-first planner | Information gain | Nearest frontier | NBVP | Rapid frontier | Random walk | BA* coverage | Mission planner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Hard** (93001+, 30 per task × 5) | **89.0%** | 87.9% | 74.1% | 65.1% | 69.4% | 62.8% | 51.7% | 45.2% | 39.3% |
| **Return** (97001+, 30 per task × 4) | **76.6%** | 75.3% | 62.0% | 53.1% | 49.7% | 50.6% | 37.8% | 32.3% | 26.0% |
| **Drift** (99001+, 30 per task × 4) | **80.1%** | 78.0% | 63.0% | 51.0% | 55.9% | 55.5% | 44.9% | 41.5% | 36.2% |
| **Hard drift** (111001+, 30 per task × 4) | **62.1%** | 58.9% | 43.6% | 38.8% | 33.9% | 34.6% | 29.8% | 25.2% | 20.1% |
| **Degraded sensors** (141001+, 30 per task × 4) | **80.7%** | 80.0% | 50.0% | 47.1% | 53.0% | 48.4% | 42.2% | 45.9% | 30.3% |
| **Overwatch** (151001+, 30 per task × 3) | 57.1% | 56.3% | **61.8%** | 55.7% | 48.2% | 54.1% | 47.2% | 45.8% | 40.8% |
| **Integrity** (161001+, 30 per task × 4) | 80.9% | 76.1% | 56.9% | 59.5% | 52.7% | 72.3% | 66.2% | **81.5%** | −7.9% |
| **Dynamic hazards** (211001+, 30 per task × 4) | **77.2%** | 76.0% | 62.4% | 51.3% | 59.0% | 50.2% | 44.3% | 36.2% | 32.0% |
| *Legacy: FrontierBench v3* (82001+, 30 per task × 7) | 68.6% | 67.6% | 13.8% | 8.8% | 27.1% | 9.7% | 47.1% | 65.4% | 68.0% |

Each cell is the mean over the track's tasks of the per-task mean on the test seeds, every pilot on the same flights; bold is the best in the row. Columns are ordered by mean rank over every row but the legacy one, which is last and in italics. The legacy row is the first version of the bench, kept for history and not counted in the ranking. It scores the share flown through, not what the camera saw, so the frontier and next-best-view methods, which stop once their lidar has mapped every room, rank low and a random walk beats NBVP; judge pilots on the camera tracks above. Learned explorer: this repository (the camera-first planner with a learned goal choice, docs/LEARNED_EXPLORER.md); View-first planner: this repository (the camera-first planner); Information gain: Gonzalez-Banos & Latombe 2002; Nearest frontier: Yamauchi 1997; NBVP: Bircher et al. 2016; Rapid frontier: Cieslewski et al. 2017; Random walk: the floor, no map and no plan; BA* coverage: Viet et al. 2013; Mission planner: this repository (the planner the missions fly). Intervals, crashes, the control runs and the commit of every cell are in [docs/scoreboard.json](docs/scoreboard.json) and [docs/LEADERBOARD.md](docs/LEADERBOARD.md).
<!-- generated:scoreboard:end -->

Score your own pilot on any track with `npm run bench:hard -- --pilot bench/entries/<you>/pilot.ts --track <track> --split dev`, then test once; [LEADERBOARD.md](docs/LEADERBOARD.md#submit-an-entry) has the rules, every track's full board and how to submit. The [live scoreboard](https://alexnieves-cs.github.io/frontier-fly/) shows the same numbers with intervals, and replays recorded bench flights in the browser.

## Search-and-rescue results

<!-- generated:headline:start -->
| Question | Measured | On |
| --- | --- | --- |
| Do staged missions end the right way? | 98.3% (94.1–99.5%) found the target or correctly cleared | 120 missions on the quadrotor: four fixed scenarios, calm air, no faults, any person lying still |
| **And over a realistic mix of conditions?** | **46.2%** (44.9–47.4%) end as expected (42.7% on the same seeds before missions waited out passing faults on the pad; 420 flights took off again), 56.2% with no fault injected; an empty site is correctly cleared in 46.3% of sweeps. The rest hand back to a person: wind over the 3 m/s limit sent 18.5% of all flights home, a fault that did not pass 17.6%, 8.8% searched everything and missed the target, 6.6% ran out of time or battery, 0.7% crashed and 1.7% ended another way (most left a building undecided); see [MISSION_MIX.md](docs/MISSION_MIX.md) | 6,000 flights drawn from the failure atlas's declared mix of missions, people who walk or hide, wind, and a fault on 40% of flights |
| **How often does it call a building clear with someone inside?** | **0.25% per flight** (0.16–0.35%); a plain draw gives 0.20% (12 of 6,000). It was 4.05% before unconfirmed people blocked a clear (0.30% after, both versions on the same 2,000 seeds) | 2,000 importance-sampled flights over the same mix |
| How often does it hit something? | 1.22% per flight (0.97–1.53%) | 6,000 flights drawn from the same mix |
| Does it end safely when something breaks? | 96.8% (95.5–97.7%) of faulted flights end safely: 452 finished the mission, 421 flew home, 79 landed where they were, 8 crashed | 960 flights with sensor, motor, battery, link, GNSS or wind faults |
| What does the learned policy add? | On the simple airframe, more coverage: 75.1% (70.5–79.4%) behind its lidar guard, 1 of 30 crashed, against 65.5% for the sensor-only planner, which touched nothing; alone it covers 67.5%, 7 of 30 crashed and 16 of 30 touched a wall (contacts slower than 0.5 m/s do not end a flight). On quadrotor dynamics this policy loses: the planner covers 46.9% with 0 crashes, the policy 11.9% and crashes in 30 of 30 | 30 hard buildings per airframe |
| And a network trained on the quadrotor? | It ties the planner and trails its teacher: the [quad student](docs/QUAD_STUDENT.md) flies the quadrotor end to end, 52.4% behind the braking shield with 7 of 664 crashed, against 51.4% for the hand-built planner-only pilot and 54.3% for the default quad pilot that taught it | 664 report-only quad flights, day and night |
| Does it need light? | No: it flies on lidar. With every room light off and its flashlight on it covers 77.0% (guarded policy; the planner 65.8%). In this simulator darkness only adds 5% lidar dropout, so this checks the design, not a harder condition | the same buildings |
<!-- generated:headline:end -->

Every number comes from report-only seed blocks that no model or setting was tuned on, with 95% intervals, and is regenerated from the study's JSON by `npm run docs`. The blocks are re-flown when the code changes, so they are held out, not unseen. Read the first two rows together: staged scenarios go well, and a realistic mix of conditions does not. The false-clear rate is the next one to read: it is why this is a research simulator and not a product. The learned policy is the one to read second: nine further training runs did not get it past the planner on the quadrotor ([QUAD_STUDENT.md](docs/QUAD_STUDENT.md#before-the-student-a-negative-result)); a new network trained on the quadrotor itself does, by one point, behind a braking shield ([QUAD_STUDENT.md](docs/QUAD_STUDENT.md)). The [project guide](docs/GUIDE.md#honest-limits) lists the other limits.

Newer studies, outside the table above:

<p align="center">
  <img src="docs/media/swarm-px4.jpg" alt="Four drones, each flown by its own PX4, search a 20 by 20 m building; the panels show each drone's share of the floor and the map relayed to the base station" width="720"><br>
  <sub>The <a href="https://alexnieves-cs.github.io/frontier-fly/swarm.html">PX4 swarm replay</a>, 18 s in: four PX4 SITL drones search a 20 m building they never trained on, with no GNSS indoors. Simulation, not a flight test.</sub>
</p>

- **PX4 flying every drone.** PX4 v1.15.4 in software-in-the-loop flies the search itself, one copy per drone, on frontier-fly's physics, with GNSS cut indoors. Four PX4 drones search 95.0% of the 30 hard 20 m test buildings and 70.8% of the 30 large 40 m ones, with no crashes in 600 drone flights; frontier-fly's own quadrotor model reaches 95.1% and 81.5% on the same buildings ([report](docs/REPORT.md#px4-flying-every-drone), [3D replay](https://alexnieves-cs.github.io/frontier-fly/swarm.html)).
- **Joint GPS-denied mission.** The [Denied Signal Stack](https://github.com/alexnieves-cs/denied-signal-stack) flies a vision-only ingress over real aerial imagery and hands its position to the indoor search. Its 3.3 m median handoff error alone ends only 2.5% of missions as expected; re-referencing on the building's facade, which is modelled rather than simulated, brings that to 72.5% ([JOINT_MISSION.md](docs/JOINT_MISSION.md)).
- **Two ways in.** Two linked drones that split the outside survey and share what they measured find the person in a median 119 s, against 145 s for one drone, over 60 seeds, with one collision in 60 missions; two drones that share nothing are no faster ([page](https://alexnieves-cs.github.io/frontier-fly/duo.html), [data](docs/two-ways-in.json)).

## Run it

Everything runs in a browser tab, on desktop or phone. Pick the way that suits you:

| Way | What you get | Needs |
| --- | --- | --- |
| [Live site](https://alexnieves-cs.github.io/frontier-fly/) | Every page: the film, missions, race, drone team, safety numbers, indoor and outdoor flying, the mission planner and PX4 | Nothing, just a browser |
| Your computer | The site, training and benchmarks (`npm run train:ppo`, `npm run study:missions`, ...) | Node 22 |
| Terminal or Docker | The whole mission, FrontierBench and QGroundControl plan export with no browser: `docker run --rm ghcr.io/alexnieves-cs/frontier-fly mission`, see [CLI.md](docs/CLI.md) | Docker, or Node 22 |
| Python | A Gymnasium env (`gym.make("FrontierFly-hard-v0")`) and the FrontierBench scorer, on the same simulator, install from a checkout (not on PyPI yet), see [python/](python/README.md#install) | Python 3.10+ and Node 22 |

Also: [GitHub Codespaces](https://codespaces.new/alexnieves-cs/frontier-fly?quickstart=1), the PX4 autopilot in the loop in simulation ([PX4.md](docs/PX4.md)), and a simulated Crazyflie model ([CRAZYFLIE.md](docs/CRAZYFLIE.md)).

```bash
npm ci && npm run dev   # Node 22, then open http://127.0.0.1:3000
```

The [project guide](docs/GUIDE.md) covers the pages, every benchmark table, the studies, and how to train the policy, and the [docs index](docs/README.md) lists every write-up. [ARCHITECTURE.md](docs/ARCHITECTURE.md) maps the code, and [CONTRIBUTING.md](CONTRIBUTING.md) explains how to send changes. Code is [MIT](LICENSE). Every asset is CC0, MIT, Apache-2.0 or CC BY 4.0 and listed in [CREDITS.md](CREDITS.md).

## Project status

frontier-fly is a simulation project, by design: every flight on this page is simulated, and flying on real hardware is not planned. The simulator is at a stable point as of [v1.3.0](CHANGELOG.md): the site, the CLI and Docker image and the Python package are complete and tested in CI. New work goes into FrontierBench, under one rule: no capability lands without a scored track and a number attached ([CONTRIBUTING.md](CONTRIBUTING.md#the-benchmark-rule)). The limits above stay as measured: fewer than half of missions end as expected over a realistic mix of conditions, the false-clear rate is not zero, and on the quadrotor the original learned policy loses to the planner, while the quad student trained there ties the planner (52.4% against 51.4%) and trails the default quad pilot that taught it (54.3%). The built-in flight controller also stops the quadrotor in about a quarter of the distance PX4's default gains need on the same physics ([PHYSICS_VALIDATION.md](docs/PHYSICS_VALIDATION.md)), so crash and braking numbers are optimistic next to a PX4-flown model.

## About the project

frontier-fly is built by [Alex Nieves](https://alexnieves.me) ([GitHub](https://github.com/alexnieves-cs)). It started as a browser drone demo and grew into a research-style simulator: a sensor-only planner, a failure atlas, a learned pilot measured against both, PX4 in the loop, a Python package, and a benchmark anyone can enter.

What turned out to be hard, and what the repository does about it:

- **A good average hides rare failures.** The mission bench looked fine, but the failure atlas found the drone calling a building clear with a walking or hiding person inside on about 4% of flights. Tracking people across views and letting an unconfirmed person block a clear took that to 0.3% on the same seeds. The price is that many sweeps now end incomplete instead of clear.
- **Free contacts teach bad habits.** The learned policy covered the most of any pilot, then a crash rule showed it was sliding along walls. Retraining under the rule cut the policy's own crashes from 19 of 30 flights to 7, and the lidar guard takes that to 1. The habit moved below the threshold more than it went away: alone, the retrained policy still touches a wall slowly in 16 of 30 flights, and under the guard in 5.
- **Small fixed evaluations flatter.** The early 86% was partly seed luck. Every headline now comes from held-out seed blocks with 95% intervals, and the generated docs fail CI if a number drifts from its JSON.
- **A learned pilot is not automatically the better pilot.** Behind a guard on a simple airframe the policy covers ten points more than the planner. On quadrotor dynamics it crashes in every flight, and nine training runs (planner imitation, braking labels, memory, quad-only training) closed only part of the gap ([QUAD_STUDENT.md](docs/QUAD_STUDENT.md#before-the-student-a-negative-result)). A network trained on the quadrotor from scratch, by DAgger from the default quad pilot and then shielded RL, flies it end to end and edges past the hand-built planner, but it still trails its teacher and crashes in 15% of flights without its braking shield ([QUAD_STUDENT.md](docs/QUAD_STUDENT.md)). Missions keep the planner as the pilot of last resort. A learned network does earn a place on the scoreboard when it makes one decision instead of flying: picking the view-first planner's next viewpoint, trained with RL on the camera score, it adds 2.4 points on fresh Hard seeds and 8.4 on overwatch, ties on the own-pose tracks and leads 7 of 9 scoreboard rows ([LEARNED_EXPLORER.md](docs/LEARNED_EXPLORER.md)).
- **Simulators lie in specific ways.** Kinematic drones stop instantly and quadrotors don't. A braking filter, a quad-aware tracker and PX4 SITL in CI keep the gap visible.

Skills it covers: reinforcement and imitation learning (behavior cloning, DAgger, PPO), quadrotor dynamics and control, lidar mapping and scan-matching localization, PX4 and MAVLink, benchmark design, TypeScript, three.js and WebGL, Python packaging, and CI on GitHub Actions. To cite it, see [CITATION.cff](CITATION.cff).
