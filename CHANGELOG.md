# Changelog

Notable changes to frontier-fly. Each release on GitHub carries the full notes and the tech report PDF, and
Zenodo archives it under the concept DOI [10.5281/zenodo.23717793](https://doi.org/10.5281/zenodo.23717793).

## Unreleased

## 2.0.0 (2026-12-22)

The crash test, and the stable release. frontier-fly is now a crash test for indoor drone autopilots: bring a pilot,
a drone and a building, on the site, from the command line, from Python or in GitHub Actions, and get a report that
says where and why it fails and at what point it breaks. PX4, ArduPilot and ROS 2 autopilots can take it too, and
the blind test flies pilots in buildings nobody had seen. All of it is simulation: a verdict is never a safety
certificate. From this release the [API contract](docs/API.md) applies in full, and nothing saved by 1.4.0 needs
changing ([UPGRADING.md](docs/UPGRADING.md)). No published score moved. 1.5.0 was staged but never published as a
GitHub release, so this one also brings everything listed under 1.5.0 in the [changelog](CHANGELOG.md).

### Buildings, not only flights (2026-12-22)

- A crash-test report says in how many of its buildings the pilot crashed, in place of a range that treated every flight as independent. The ten conditions share their buildings, so one hard building can account for many crashes: seven of our view-first planner's 12 in the standard test. The verdicts and their rules do not change. The results page and the guides say the same about their 95% intervals.
- Fixed: the crash-test page and `crash-test --help` said every flight gets its own generated building. Every condition flies the same ones.

### The comparison page is about the crash test (2026-12-22)

- [docs/COMPARISON.md](docs/COMPARISON.md) now sets the crash test beside what a team would otherwise use: PX4 failure injection, ArduPilot autotest, Aerialist, Surrealist, PGFuzz, or its own Gazebo scripts. It says when each is the better choice and how to use them together, with a source for every claim. The table of general simulators is still there.
- The command-line guide documents `crash-test`, which it had left out.
- The contributor guide, roadmap, FAQ, Python package, drone and building guides, model card and `CITATION.cff` describe the project as a crash test, not mainly as a search-and-rescue autopilot.

### One Demos menu (2026-12-22)

- The menu bar is Home, Crash test, Results, Docs, GitHub and one **Demos** menu, which holds every page that shows the built-in autopilot. It replaces Try it and More. No address changed; About is in the footer.
- The daily health check no longer reports the live site as broken when Microsoft's apt mirror is down.

### Triage labels pull requests again (2026-12-22)

- The triage workflow's pull request job used `pull_request_target`, which GitHub has blocked in public repositories by default since 2026-12-02: every run since then ended in `startup_failure` and no pull request got its area labels or first-contribution welcome. Pull requests are now swept every 30 minutes from `main` instead (open pull requests updated in the last six hours), which needs no repository setting, works for pull requests from forks, and still never runs a pull request's code. Issue triage was not affected.

### Breaking points (2026-12-22)

- Breaking points from Python: `lab.crash_test(MyPilot, breaking=["draught", "weak-motor"])` and `report.breaking`, or `frontierfly crash-test --breaking draught,weak-motor`. Same flights and limits as `frontier-fly crash-test --breaking`.
- The crash-test page and report show how much of a condition a pilot takes: under a report, *Find its limit* turns one condition up until the pilot crashes and adds the answer to the report, its link and its file. `frontier-fly crash-test --breaking weak-motor,draught` and the Action's `breaking` input do the same. The report file gains an optional `breaking` list; opening a report works its limits out again. The verdict does not use them.
- *Find its limit* also works on a report from another version, such as the example and the blind rounds: it first flies one flight of each condition again and goes on only when all come out as the report has them.
- New `npm run breaking -- <pilot>` and `src/lab/breaking.ts`: turns each of the nine crash-test conditions up until the pilot starts to crash, and reports where, with the strongest level shown to hold and the weakest shown to break (exact tests, 95% each). The built-in pilots' limits are in [docs/BREAKING_POINTS.md](docs/BREAKING_POINTS.md).

- The homepage, the crash-test page and the guide point to the crash test for PX4, ArduPilot and ROS 2.
- `npm run crash-test:autopilot -- ros2 --map built` gives a ROS 2 node a `/map`, for explorers that need one. It is drawn only from the node's own scans and position, never from the floor plan, and the report says it was used. `--scan-beams 360` suits nodes written for a 360-beam scanner: it repeats the lidar's 32 rays and adds no sensing.
- `frontier-fly ros` reports how much of the building the drone has seen (`footprint` in the status, *saw* in the terminal) beside how much air it flew through. An explorer that had been through most of a building was shown as 13%.
- Fixed: the ROS 2 topics showed a lidar beam that met nothing as a wall just short of 8 m about half the time, because range noise is added to it too. With `--map built` that drew walls across open rooms and could close the way home. `/scan` and `/map` now read it as no return.

### The crash test for PX4, ArduPilot and ROS 2 (2026-12-22)

- New `npm run crash-test:autopilot -- px4|ardupilot|ros2` (from a checkout): a team's own SITL build and tuning, or its ROS 2 node over rosbridge, flies the crash test's ten conditions on the same buildings and seeds as every other pilot, and gets the same report. Any drone file and floor plan. Simulation only. Guide: [docs/CRASH_TEST_AUTOPILOTS.md](docs/CRASH_TEST_AUTOPILOTS.md).
- Fixed: PX4 flight checks sometimes failed with "Battery unhealthy" and a failsafe 5 s after arming. PX4 1.15 has a race that can drop its simulated sensors' timers when it arms; our scripts now avoid it (`scripts/px4/startup.sh`, [docs/PX4.md](docs/PX4.md)).

### The blind test (2026-12-22)

- New [blind test](docs/BLIND_TEST.md): the crash test in buildings that are drawn after the pilots' code is fixed, so nobody can have tuned to them, us included. Add a folder with a TypeScript, JavaScript or Python pilot to `blind/entries` to enter. Each flight's pilot runs in a container of its own with no network, and never sees the building, the key or its result. The guide says plainly how well hidden the buildings are and what could still leak.
- New page `results.html`, **Results** in the menu bar in place of Scoreboard, which it links to: each round's pilots with their verdict, crashes with a 95% interval, conditions, and every flight. `lab.html?report=...` opens a published report.
- `npm run blind`: `try` an entry as a round would fly it, `check` it, and `verify` a published round by flying it again.
- A crash-test report can carry `seeds.key`, 64 hexadecimal digits that change every building and random draw. A report without one is what it always was, and so are its flights.
- Fixed: a sandboxed pilot that exits while loading or between two steps is reported with its reason, at once. It could be reported as `code 0`, or only after the step's time limit.

### Brought buildings at their true widths (2026-12-22)

- A floor plan you bring keeps its corridors and rooms at their real clear width, to the nearest metre. Before, a 2 m corridor could be flown 1 m wide, which made pilots look worse than they are: in our sample clinic the view-first planner went from 27 of 30 flights that did not come back to 3. Flights in your own building can differ from earlier versions; results in generated buildings, the shipped apartments and the scoreboard do not change.
- The crash-test report and the guides say how a plan is redrawn before it is flown.
- Fixed: the report could name the most common cause of a crash as the most common cause of failure, when more flights had failed to come back.
- Fixed: a crash into a furniture edge just above or below the drone was put down to the floor or ceiling, and to losing height. It is now reported as furniture the level lidar rays do not see.

### A shorter README, homepage and docs index (2026-12-22)

- The README is about the crash test: what it is, how to run it, how far to trust it. The results table, the scoreboard, the newer studies and what turned out to be hard moved to the new [docs/RESULTS.md](docs/RESULTS.md). Its section links still work.
- The homepage ends sooner. The scoreboard and the recorded bench flights are folded until you ask for them or follow the Scoreboard link; the coverage bars are gone from it (the numbers are in [docs/GUIDE.md](docs/GUIDE.md#benchmarks)). The tour's first step now points at the mission replay.
- The docs index starts with what you need to test your own autopilot, and research comes after the reference pages.

### The crash test, used from outside (2026-12-22)

We ran the crash test as an outside team would, with a Python pilot, a drone file and a floor plan of our own.

- A `pilot.py` that this machine cannot start says so once, with what to install, and exits 3. It used to print one traceback per core and blame the pilot.
- The GitHub Action takes `requirements`, a `requirements.txt` for the packages a `pilot.py` imports. CI runs the Action on a sample team's repository (`tests/fixtures/crash-team`).
- The Docker image builds again: it lacked the real-flight comparison the crash-test report reads.
- The site deploy is no longer cancelled by the next merge, so a run of merges cannot keep the live site out of date.

### The site leads with the crash test (2026-12-22)

- The homepage, README, link previews and descriptions now say what frontier-fly is for: a crash test for indoor drone autopilots. The homepage opens on an example report, says what to bring and what is flown, and moves the search-and-rescue mission and the scoreboard below it. No page or link moved.
- The menu bar is Home, Crash test, Scoreboard, Docs, Try it and More. **Watch** is now **Watch a mission** under Try it.

### The crash test from Python (2026-12-22)

- New `frontierfly.lab` (experimental): `lab.crash_test(MyPilot, drone=..., building=...)` flies your own Python pilot, drone file and floor plan through the crash test and returns the engine's report: verdict, conditions, causes and limits, `print(report)` for a summary, `save` for the one-file HTML report or its JSON, `load_report` to open either. `frontierfly crash-test --pilot pilot.py` does the same from a shell, with the options and exit codes of `frontier-fly crash-test`. A Python pilot and its built-in TypeScript twin get the same flights, replays and verdict (tested). Pilot classes fly in parallel.

- Fixed: a pilot file flown in the sandbox (`crash-test`, `bench`, `fly` and `ros` with a `.py` pilot, and the leaderboard scorer) could now and then get a step twice, or have its previous action used again, when the machine was busy. The same command could then give slightly different flights from run to run. Each side now waits for the other's count to move instead of trusting a wake-up.

### The crash test: page, command line and GitHub Action (2026-12-22)

- New page `lab.html`, **Crash test**: choose or bring a pilot (TypeScript or JavaScript, or written on the page), a drone file and a floor plan, fly 30, 100 or 300 simulated flights in the browser, and get a report of where and why the pilot fails, with replays beside the calm twin and a verdict. Save it as one HTML file, share it as a link, open someone else's, and fly it again to check it. Nothing a person brings is uploaded.
- New command `frontier-fly crash-test` (`npm run crash-test`): the same test and report from a terminal, Python pilots included, with `--compare`, `--require` and `--check`. New GitHub Action `alexnieves-cs/frontier-fly/crash-test`. Guide: [docs/CRASH_TEST.md](docs/CRASH_TEST.md).
- A flight that did not come back now says why: it came home to the wrong place, was still out when time ran out, or was shut in by a door. Shut-in flights count against nothing. A crash into a wood or metal wall is no longer called furniture.
- The terminal and `summary.md` name the most common cause and, with `--compare`, how the other pilot did on the same flights.

### The simulator against real flights (2026-12-22)

- New [docs/FIDELITY.md](docs/FIDELITY.md) and [docs/fidelity.json](docs/fidelity.json): how closely the simulator matches public logs of real drones, one row per thing compared, with what matches, what is off and by how much, who has it easier, and what no public data covers. Values were fitted on one part of each data set and scored on the other. Each row names the crash-test conditions it bears on, so a report can cite it (`rowsFor` in `src/fidelity`). `npm run fidelity:fetch` and `npm run fidelity` compute it again; the logs themselves are not in the repository.
- `--drone crazyflie-21`: a 41 g drone whose thrust, motor lag, drag, battery sag and range sensors were fitted to real flights.
- New optional drone-file fields, all off unless a file sets them: `airframe.inducedDrag`, `airframe.tunedController` (flight-controller gains scaled to the drone's inertia; without it a drone much heavier than the default leans back and forth in a hover), `battery.thrustLossAtEmpty`, `sensors.noise.lidarFalloff` and `sensors.noise.lidarLagTicks`. The localizer's sensors gain the same range loss and delay, and `MEASURED_TOF_FLOW` sets them to what was measured. Every published score and recorded flight is unchanged.

### Bring your own pilot, everywhere (2026-12-22)

We used the published package as an outside team would, with our own pilot, drone file and building, and fixed what stopped us.

- `frontier-fly bench`, `fly` and `ros` take `--pilot <file>`: a `pilot.py`, `.js` or `.ts` of your own, in the sandbox leaderboard entries run in. The CLI bundle carries that sandbox. Before, only the scorer from a checkout could.
- `frontierfly.building.fly` takes any pilot (a `Pilot` object, a `pilot.py` path, a callable) and returns why each flight ended.
- New command `frontierfly` (`python -m frontierfly`): `fly`, `check`, `drone`, `bench`, `doctor`. `drone --new` writes a complete drone file, so pip users no longer need the repository to start one. Errors are one message and a next step; an error inside the pilot keeps its traceback.
- `frontier-fly ros --map built` publishes only what the scan has seen, so a frontier explorer has something to explore: with the true map, ours never moved. `--scan-beams` sets how dense `/scan` is.
- `fly` says when every flight was identical. The kinematic drone has no noise, so five seeds of a deterministic pilot are one result; `--quad` makes each seed count. The docs said the seed changed the furniture. It does not.

### The crash test: engine (2026-12-22)

- New `src/lab` (in `frontier-fly/experimental`): the standard crash test, `crash-test@1`. Ten conditions (calm, lights off, a draught, people walking, doors closing, its own drifting position, a lidar sector failing, a dead flow sensor, a weak motor, and several at once) flown on the same buildings with the same seeds, so a calm twin shows what each condition changed. `flyLabFlight` flies one with any pilot, drone file and building, and says what a crash hit and the likely cause with the measurement behind it; `judge` turns the flights into one of four verdicts; `buildLabReport` and `parseLabReport` write and check the report file. FrontierBench's tracks and scores are untouched.

### Support promise and contributor on-ramp (2026-12-11)

- [docs/SUPPORT.md](docs/SUPPORT.md): what frontier-fly runs on and how CI tests each one (seven browser targets, Node.js 22, 24 and 26, Python 3.10 to 3.15, six operating-system and processor pairs, both Docker architectures, the PX4 and ArduPilot versions), which releases get fixes (the newest; high and critical security fixes for the previous major for 90 days after a new one), how platforms are deprecated, and response times (security: a first reply within a week; everything else: aim for two weeks). `tests/unit/supportTable.test.ts` reads the workflows and fails when the page and CI disagree. SECURITY.md gains the supported-versions table and the five steps after a report.
- CI now tests what the page promises: the unit tests also run on Node 26 (the current long-term-support release), the same-flight check runs under Node 26 on all six platforms (18 machines; flights identical), and the Python package is tested on 3.14 and 3.15 as well as 3.10 and 3.13.
- A contributor on-ramp: [your first contribution](docs/FIRST_CONTRIBUTION.md) (clone to merged pull request, walked through in a clean container with each step timed), guides to [add a pilot](docs/ADD_A_PILOT.md), [a world](docs/ADD_A_WORLD.md) and [a sensor](docs/ADD_A_SENSOR.md), a public [ROADMAP.md](ROADMAP.md), and a "New here?" section in CONTRIBUTING.md.
- Triage automation (`.github/workflows/triage.yml`, rules in `.github/triage.json`): new issues from outside get `needs-triage` until a maintainer labels, assigns or closes them; pull requests get an area label for each part of the repository they touch; a first-time contributor's first pull request gets a welcome. It runs no pull request code. Labelled starter issues (`good first issue`) are open on GitHub.

### A tested cookbook (2026-12-11)

- New [docs/COOKBOOK.md](docs/COOKBOOK.md): ten short recipes and two notebooks in [python/cookbook](python/cookbook), one file each, for the libraries people train with: PPO with Stable-Baselines3 scored on FrontierBench, PPO in plain PyTorch on the batched vector env, a CNN over the egocentric maps imitating the planner, a Stable-Baselines3 curriculum over stages and domain randomization, Gymnasium wrappers (a smaller observation, a `Dict` with the maps as an image, episode statistics), a PettingZoo drone team with a shared reward, a Minari offline-RL dataset of planner flights, ONNX export flown by ONNX Runtime, training across drone-file variants, and training and scoring in your own building from a ROS SLAM map. The page is generated from the files (`npm run docs`; `docs:check` fails when it is stale), so it shows exactly the code that runs.
- New workflow `cookbook` runs every recipe, both notebooks and every script in `python/examples` against the package built from the commit, in quick mode (`FRONTIERFLY_QUICK=1`: the same code, fewer steps), on each pull request that touches the Python package or the simulator it bundles, weekly, and on Dependabot's bumps of the pinned libraries in `python/cookbook/requirements.txt`. `python python/cookbook/run.py` does the same locally; `--full` runs them full length.
- `frontierfly.FrontierFlyTeamEnv` gains `unwrapped` (the env itself), so PettingZoo's `parallel_api_test` and wrappers accept it; the cookbook runs that test.

### Five task tutorials, tested in CI (2026-12-11)

- New [docs/tutorials/](docs/tutorials/README.md): **Evaluate your planner in 10 minutes** (pip install, write a planner as a pilot, score it next to the view-first planner and compare flight by flight), **Train a policy** (numpy-only DAgger on the vector env, wrapped as a pilot and scored against random actions and its expert), **Import your building** (a hand-drawn GeoJSON flat, what a missing door does, three pilots through it, a robot's occupancy map, an env on it), **Gate your CI** (a planner repository whose gate passes a refactor and fails a slower cruise, then the workflow) and **Embed a mission** (a mission recorded as MCAP and a live flight on your own page). Linked from the README, the docs index and the docs site's sidebar.
- `npm run tutorials` runs them as a reader would: each in a fresh folder, every shell block in page order in one shell, every `file=` block written where the page says, and each command's output checked against the output block under it (words must match; numbers may move). Pages that use the project site get it from the commit under test: a pip index of the wheel built from `python/`, the built site for `embed.js`, and `public/` for the sample buildings. `--site dist` serves the built site; `--list`, `--keep` and `--verbose` help write one. Runner: `scripts/tutorials/`.
- CI job `tutorials` builds the site and runs all five on every pull request (about four minutes), so a tutorial that stops working fails the build.
- The docs site shows a code block's language only and captions a `file=` block with its path.
- [docs/BUILDINGS.md](docs/BUILDINGS.md) said a room with no way in is named in the check's problems; it is closed off and counted in `droppedRooms` instead, and the page now says so.

### Files saved by 1.x keep loading (2026-12-11)

- Every file frontier-fly 1.4.0 saved loads in this release unchanged and means the same thing: mission files and share links, exported `.plan`, `.waypoints` and MAVLink files, result JSON from the CLI and the Python package, mission reports, schema 1 swarm replays and checkpoints in every form, plus the browser's saved drafts and checkpoints. No file needed a migration.
- Golden files made by 1.4.0 itself live in `tests/fixtures/v1.4.0/` (`scripts/upgrade/capture.ts` ran in a 1.4.0 checkout and recorded what 1.4.0 read back from each file; the CLI and Python outputs came from 1.4.0's own commands). `tests/unit/upgrade.test.ts` loads every one through the stable entry point and requires 1.4.0's reading exactly; `npm run upgrade:check` (CI's new `upgrade` job) re-runs 1.4.0's commands on today's code and requires the same output, field for field, then reads the old results with `convert`.
- [docs/UPGRADING.md](docs/UPGRADING.md), the upgrade guide: what still loads and how it is checked, then every change since 1.4.0 that someone upgrading could notice (swarm replay schema 2, stricter checkpoint and share-link reading, exit code 3, pip install, the TypeScript entry points, the `beforeAct` observation, the airframe file, sandboxed pilots' full context, flights on ARM), each with a before and after. No flight, score or format changed.

### pip install, no Node.js (2026-12-11)

- `pip install frontierfly --extra-index-url https://alexnieves-cs.github.io/frontier-fly/pip/simple/` installs the Python package with nothing else first: the simulator is in the wheel and Node.js comes from PyPI as the new `nodejs-wheel-binaries` dependency (Linux, macOS and Windows, x86-64 and ARM; elsewhere the package still uses `node` on `PATH` or `FRONTIERFLY_NODE`). pages.yml builds the wheel from `main` on every deploy and publishes a PEP 503 index next to the site (`scripts/py/pip-index.mjs`, `npm run pip:index`). `python -m frontierfly.doctor` says which Node.js it runs on and where it came from.
- pypi.yml's new install jobs serve that index and install from it with one pip command on Linux x64 and ARM, macOS and Windows, and in a bare `python:3.12-slim` container with no Node.js; each runs the doctor (which flies a published flight and requires it bit for bit), trains the new example and, outside the container, runs the package's tests on the installed wheel.
- New experimental `frontierfly.FrontierFlyVectorEnv` (`gym.make_vec("FrontierFly-hard-v0", num_envs=16)`, `frontierfly.make_vec`): the batch lives in one Node process per core and each process steps its share in one message, so 16 envs step about 5,300 times a second on 4 cores against about 1,600 under Gymnasium's `AsyncVectorEnv`. Env `i` flies the single env's building `seed + i` exactly (tested), with next-step autoreset; `pilot_actions` and `step_pilot` give the whole batch's built-in pilot actions in one round trip.
- New experimental `frontierfly.FrontierFlyTeamEnv` (`frontierfly.make_team("hard", drones=3)`): several drones in one building with the PettingZoo parallel API, launched one at a time from the entry, each with its own observation and reward, and the team's union coverage, per-step team gain and drone contacts reported. A one-drone team flies exactly the single env (tested).
- The package ships `py.typed` and passes `mypy --strict` (CI's python job checks it); `FrontierFlyEnv`'s `reset`, `step`, `step_pilot`, `bench_reset` and `frontierfly.obs.maps` now carry return types.
- New example [python/examples/train_imitation.py](python/examples/train_imitation.py): numpy-only DAgger from the view-first planner on a vector env, about 15 seconds; on held-out one-room buildings the student flies 32% in 1,000 steps against 14% for random actions and 95% for the planner.
- The Python bridge protocol moves to 5 (batch and team commands; every single-env command is unchanged). No flight or score changed: the bench parity tests and the doctor's reference flight are bit-identical, on Node 22 and on the Node 24 that pip installs.

### API changes (pip install)

- Type annotations only, so `mypy --strict` passes; each accepts and returns what it did before: `frontierfly.make` (`**kwargs: Any`), `frontierfly.obs.maps` (an observation array in, the maps array out), `frontierfly.pilot.context_from` (`dict[str, Any]`), and `frontierfly.env.FrontierFlyEnv`, which now subclasses `gym.Env[Obs, NDArray[np.float32]]`.
- The same on Python 3.10, whose newest numpy (2.2) rejects a bare `np.ndarray` under `mypy --strict`: `frontierfly.pilot.SensorFrame` (`grid` and the grid and lidar fields), `frontierfly.pilot.Pilot` (`act`'s observation) and `frontierfly.pilot.action_array` now name their arrays' dtypes (`NDArray[np.uint8]`, `NDArray[np.float64]`, `NDArray[np.float32]`); the arrays are the same as before.

### Scenario packs: acceptance tests for your autonomy code (2026-12-11)

- `npm run pack -- <pack> --pilot <pilot>` flies a pilot (built-in, `pilot.ts` or `pilot.py`) through a scenario pack and says whether it passed: a table for the job summary, `verdict.json`, JUnit, and each scenario's sweep report. Exit 0 pass, 1 fail, 2 usage. Guide: [docs/PACKS.md](docs/PACKS.md).
- Four packs ship, each version 1.0.0: **smoke** (20 flights, under a minute), **hazards** (people walking, doors shutting, 3 m/s wind, all at once in the 40 x 40 m building), **drift** (flying on the onboard estimate, getting home on it, a short-range ToF ring) and **faults** (lidar and flow failing mid-flight, a sparse lidar, a motor at 70% thrust, three dead forward rays).
- Pass ranges come from one rule on calibration seeds the packs never fly: at least the nearest-frontier explorer's score less two standard errors, at most the view-first planner's crash share plus two. Every pack records what the view-first planner and the nearest-frontier explorer scored on its own seeds when it was published.
- Packs are versioned: `packs/versions.json` holds the hash of every published version, and a changed pack that keeps its old version fails the tests (`npm run pack:lock -- --check`). Pack seeds (340001-359999) are reserved in the seed ledger and lie outside every scoreboard split; no scoreboard number changes.
- CI job `packs`: the smoke pack passes the view-first planner and fails a random walk.

### API changes (scenario packs)

- New experimental file format: scenario packs ([`src/packs/pack.schema.json`](src/packs/pack.schema.json), `schemaVersion` 1), listed in the API report with every shipped pack's version.

### Embeddable player (2026-12-11)

- A drone flight in any web page with two lines ([docs/EMBED.md](docs/EMBED.md)): `<script type="module" src="https://alexnieves-cs.github.io/frontier-fly/embed.js">` and `<frontier-fly-player>`. With no attributes it flies the planner's scoreboard flight on the `room` task live, in the reader's browser; `track`, `task`, `seed` and `pilot` pick any built-in pilot on any task of the v3 set or of the eight scoreboard tracks, and `src` replays an MCAP flight log (or the same log as JSON) that the host page serves.
- The player (`embed.html`) draws the flight top-down: the building, the path flown so far, the drone's heading and its lidar, only the drone's floor solid, with play, pause, a scrubber, a speed menu (0.25 to 16x) and the task's running score; keyboard and screen-reader friendly (axe-checked). The simulator runs in a worker and streams the flight while it flies, so a 120 s Hard flight starts playing within a second.
- A small versioned message API over `postMessage` (`protocol: 'frontier-fly-embed'`, `v: 1`): `play`, `pause`, `seek`, `speed`, `load`, `hello` in; `ready`, `time`, `ended` (with the scored episode) and `error` out. The element wraps it as methods, properties and DOM events; a page can also speak it to a bare iframe. Both sides check every field, the player takes commands only from its parent and sends back only flight data, and it fetches nothing from other sites (the site's Content Security Policy is unchanged; a cross-site `src` is fetched by the host page and handed over as bytes).
- The embedded live flight equals the committed scoreboard result field for field: `tests/e2e/embed.spec.ts` puts the two lines on a blank page served from another origin and checks the `ended` episode against `bench/results/planner.json`, steers a bare iframe through the message API, and replays an MCAP log made by `frontier-fly bench --mcap`. The player also runs in the browser and device matrix, has a speed budget, and passes the page check (it is the one page that is not cross-origin isolated, on purpose: other sites' pages decide that).
- `embed.js` is 5 kB (2 kB compressed) with no dependencies; the player page is 9 kB compressed before the simulator loads.
- No simulator code or score changed.

### API changes (embeddable player)

- New experimental entry point `frontier-fly/embed` (src/api/embed.ts), also in the SDK tarball: `definePlayer`, `playerUrl`, `PLAYER_TAG`, `PLAYER_ATTRIBUTES`, the message API (`EmbedCommand`, `EmbedEvent`, `EmbedSource`, `EMBED_PROTOCOL`, `embedMessage`, `readEmbedCommand`, `readEmbedEvent`) and the replay reader (`parseReplay`, `flightFromLog`, `flightFromMessages`, `EmbedFlight`). `recordBenchFlight` takes an optional `onFrame` callback that receives each frame as it is recorded.

### Autopilots in the loop: PX4 and ArduPilot (2026-12-11)

- `frontier-fly autopilot` makes frontier-fly the simulator for a real autopilot running in software ([docs/AUTOPILOTS.md](docs/AUTOPILOTS.md)): `--firmware px4` listens on TCP 4560 for PX4 SITL, `--firmware ardupilot` on UDP 9002 for ArduPilot SITL started with `--model JSON`. The autopilot's own estimator and controllers fly frontier-fly's motor-level quadrotor over the woods of `--seed` (or a plan's own), and `--truth` records the true track. Simulation only; loopback only.
- ArduPilot is new: frontier-fly speaks ArduPilot's JSON SITL protocol (servo packets in, one line of vehicle state out, lockstep on ArduPilot's frames), with [`scripts/ardupilot/frontier-iris.parm`](scripts/ardupilot/frontier-iris.parm) for the vehicle. A unit test reads the state line the way ArduPilot's own parser does.
- The flight check (`scripts/px4/flight_check.py --autopilot ardupilot`) flies an exported plan on ArduCopter the way QGroundControl does: home as item 0, fence upload and `FENCE_ENABLE`, Guided, arm, `MAV_CMD_MISSION_START`. CI (`px4.yml`) now builds ArduCopter 4.5.7 SITL once and flies all five plans on ArduPilot's own quad and on frontier-fly's physics, beside the three PX4 runs. Every plan passes all nine checks on both autopilots ([results](docs/AUTOPILOTS.md#results)).
- The PX4 headless check now runs through `frontier-fly autopilot` too. The results table moved to docs/AUTOPILOTS.md (`docs/px4-flight-check.json` is now `docs/autopilot-flight-check.json`). No simulator code or score changed.

### API changes (autopilots)

- New stable exports: `createAutopilotSim`, `AUTOPILOTS`, `AUTOPILOT_PORTS`, `AUTOPILOT_TRANSPORTS`, `AUTOPILOT_STEP_US` and the types `Autopilot`, `AutopilotSim`, `AutopilotSimOptions`, `AutopilotSimStats`, `AutopilotVehicleState`. New stable CLI command `autopilot`. New experimental exports for ArduPilot's wire format: `ArduPilotSimSession`, `decodeServoPacket`, `encodeServoPacket`, `encodeJsonState`, `pwmToOutput`, `SERVO_MAGIC_16`, `SERVO_MAGIC_32`.

### ROS 2 bridge, in simulation (2026-12-11)

- `frontier-fly ros` connects one simulated drone to ROS 2 through a rosbridge server ([docs/ROS2.md](docs/ROS2.md)): `/clock` (simulated time, which keeps counting through resets), `/odom`, `/tf` and `/tf_static` (REP 105 frames), `/scan` (the 32-beam lidar ring), a forward camera as `/camera/image_raw` (rgb8), `/camera/depth/image_raw` (32FC1 metres) and `/camera/camera_info`, `/map` (the true plan of the floor the drone is on) and `/frontier_fly/status` (JSON) go out; `/cmd_vel` (body-frame `geometry_msgs/Twist`) and the `/frontier_fly/reset` service (`std_srvs/Trigger`) come in. Odometry, lidar and TF at 20 Hz, the camera at 5 Hz, all on the simulator's clock.
- It flies a FrontierBench task's building (`--task`, `--seed`) or your own (any file `import` reads, including a ROS `map.yaml`), any drone (`--drone`), at real time or faster (`--rate`), under a namespace (`--namespace`). With `--pilot`, a bench pilot flies whenever `/cmd_vel` has been quiet for 0.5 s and ROS takes over the moment a command arrives; without it the drone hovers. Commands go through the same dynamics, collisions and crash rule as every pilot.
- frontier-fly needs no ROS install: it speaks the rosbridge protocol over a WebSocket (Node 22's or a browser's). The camera draws any building with the vision camera's rasterizer; its centre pixel's depth matches the lidar beam it looks along.
- CI's new `ros2` workflow builds a ROS 2 Jazzy image with rosbridge (`scripts/ros/Dockerfile`), connects the bridge and runs `scripts/ros/check_bridge.py`, a ROS 2 node that checks every topic, rate, frame and the tf2 tree, flies the drone with `/cmd_vel` (move, turn, climb, stop, hover) and calls the reset. Three cases must pass all 19 checks: a bench room, the sample ROS map with the planner flying and a namespace at twice real time, and the randomized quadrotor. `scripts/ros/run-check.sh` runs the same on any machine with Docker.
- Episodes gain an optional `openEnded` flag (keep flying after full coverage), used only by the bridge. No score changed.

### API changes (ROS 2 bridge)

- New CLI command `ros`. New experimental TypeScript exports: `RosSimBridge`, `RosbridgeClient`, `BridgeCamera`, `ROS_TOPICS`, `ROS_TYPES`, `DEFAULT_FRAMES` and the message helpers. `EpisodeConfig` gains the optional `openEnded`. Nothing existing changed.

### Bring your own building (2026-12-11)

- Import a floor plan and fly it: GeoJSON (metres, other units, or longitude and latitude), ASCII DXF (walls, doors, windows and rooms by layer, units from `$INSUNITS`) and ROS occupancy maps (`map.yaml` with a PGM or PNG, as slam_toolbox, Cartographer and GMapping save them), plus the plan JSON the shipped apartments use. Plans that are turned are straightened; rooms and doors a file leaves out are found from the walls. Guide: [docs/BUILDINGS.md](docs/BUILDINGS.md).
- A new page, [Your building](https://alexnieves-cs.github.io/frontier-fly/build.html), reads a file in the browser, shows the building the simulator made of it, draws one with a small wall editor, downloads it as GeoJSON or plan JSON, and flies it in the 3D sim (`sim.html?plan=mine`).
- `frontier-fly import <file>` checks a plan and saves it (`--out`, `--geojson`); `frontier-fly fly <file>` flies a pilot through it under the apartments task's rules (`--pilot`, `--flights`, `--seed`, `--lighting`, `--quad`, `--drone`, `--out`). Python: `frontierfly.building.check` / `fly`, `FrontierFlyEnv(None, building=...)` and `env.building_reset`. TypeScript: `importBuilding`, `checkBuilding`, `planToGeoJson`, `buildingTask`, `buildingRuns` in `frontier-fly/experimental`.
- Sample office in every format in `public/buildings/` (`npm run plans:samples`), unit tests for each importer (the twelve shipped plans survive a GeoJSON round trip), fuzzers for each format, and an end-to-end test of the page. The converter the scoreboard uses (`planToBuilding`) is unchanged.
- The Python bridge protocol moves to 4.

### API changes (bring your own building)

- New CLI commands `import` and `fly`, which take the plan file as a positional argument. `FrontierFlyEnv` takes an optional `building` keyword and gains `building_reset`; `frontierfly.building` is new. New experimental TypeScript exports listed above. Nothing existing changed.

### CI gate for other teams (2026-12-11)

- A GitHub Action, `uses: alexnieves-cs/frontier-fly@<tag>` ([docs/GATE.md](docs/GATE.md)), and a reusable workflow (`.github/workflows/gate.yml`) that gate a team's own planner: on every pull request they fly the pilot as it is in the pull request and as it was at the base commit, pair the flights (same config, task, seed and plan), and fail the check when the score drops by more than `maxDrop` (default 2 points) or more flights crash. Optional per-task, minimum-score and crash-rate rules; the baseline can also be another pilot (a floor) or saved flights.
- The rules live in a new `gate` block of the sweep experiment file; a plain sweep ignores it and it stays out of the resume hash. Pilots may be `pilot.ts` (importing `frontier-fly` by package name) or `pilot.py`, and run in the bench's sandbox.
- Because every flight is deterministic, a change that does not change how the drone flies scores a difference of exactly zero: the gate never fails on noise and never needs a retry. The summary still gives a 95% bootstrap interval for the seed sample, a row per config, every rule and the ten flights that changed most; the artifact holds `gate.md`, `gate.json`, a JUnit report (one case per rule, valid against `junit.xsd`) and both sides' sweep reports.
- `npm run gate -- <experiment.json> --base-ref <ref>` runs the same gate from a checkout (exit 0 pass, 1 fail, 2 usage).
- `tests/fixtures/gate-team` is a sample outside-style repository. CI's new `gate` job lays it out as a fresh git repository and runs the Action on it end to end: a refactor passes with a difference of exactly 0, a slower cruise speed fails (−11.9 points on its three flights). `tests/unit/gate.test.ts` covers the rules, the outputs and the same repository through the command line, including a first pull request with no baseline yet. A Python pilot gated against its TypeScript twin (`waypoint`) also scores a difference of exactly 0.
- No simulator code or score changed.

### API changes (CI gate)

- New experimental surface: the GitHub Action's inputs and outputs and the reusable workflow, now listed in the API report; the sweep experiment file gains the optional `gate` block. `runSweep` takes `pilots` (fly only some of the experiment's pilots) and `replaceStale`; `src/sweep/report.ts` exports `stratified`.

### Docs site (2026-12-11)

- Every page in `docs/` is now also a page of the website, at [docs.html](https://alexnieves-cs.github.io/frontier-fly/docs.html), in the site's own look and with the shared nav (**More > Docs**). The README, changelog, contributing guide, the Python package's README and the API report are pages too. A new Markdown file in `docs/` becomes a page on the next build with no other step; the sidebar follows the groups of [docs/README.md](docs/README.md).
- An API reference generated from the code: one page for each TypeScript entry point (`frontier-fly`, `frontier-fly/experimental`, `frontier-fly/viewer`) with every export's signature, members, doc comment and source line, through the same compiler walk as `api/frontier-fly.api.md`, and one for the Python package `frontierfly` from its docstrings.
- Search across every heading of every page, in the browser from an index built with the site (press `/`), and a version switch between `main` and the newest release of each of the last five minor versions (`scripts/docs-site/fetch-versions.mjs`), which keeps the page you are on when the other version has it.
- Built by `npm run build` (`scripts/docs-site/`); CI builds it with two releases and fails if the Python reference cannot be made. `tests/unit/docsSite.test.ts` fails on any link to a page, heading or image that does not exist and on an export the reference leaves out; `tests/e2e/docs.spec.ts` covers search, the sidebar, the version list, axe and the phone layout. The site footer's report link now opens the report on the site.

### Sweep runner (2026-12-11)

- `npm run sweep -- <experiment.json>` runs an experiment ([docs/SWEEPS.md](docs/SWEEPS.md)): one file names the track, the seeds, the pilots (built-in ids or `pilot.ts`/`pilot.py` files) and the configs (built-in drones, drone files, or a drone with some fields changed), and every pilot flies every config on every task and seed, one flight per core at a time.
- Every flight goes to a journal the moment it lands, so a stopped sweep (Ctrl-C, SIGKILL, a cancelled CI job) resumes where it stopped. A resume checks a hash of the experiment, its drone and pilot files and the version, and never mixes in flights of a changed setup.
- The report is one self-contained HTML file: a pilots x configs score grid with 95% bootstrap intervals and crashes, paired comparisons against the baseline pilot and config, per-task means, every flight as a dot, the crashed flights, and how to reproduce it. It depends only on the experiment and its flights, so a sweep killed and resumed writes the same bytes as one run straight through. Alongside: `summary.json`, `flights.csv` (the standard flight table with a `config` column) and the JSON Lines journal.
- The 1,000-flight example (`examples/sweeps/pilots-by-drone.json`: five explorers on two airframes) was killed with SIGKILL at 665 flights (mid-write) and resumed, and its report, summary and flight table matched an uninterrupted run byte for byte. A sweep stopped with Ctrl-C exits 130 with a partial report and resumes the same way. CI's new `sweep` job repeats the kill-and-resume check on the 40-flight smoke sweep on every pull request. A sweep's flights equal `frontier-fly bench`'s flight for flight.
- No simulator code or score changed.

### API changes (sweep runner)

- New experimental file format: the sweep experiment file ([src/sweep/experiment.schema.json](src/sweep/experiment.schema.json)), listed in the API report. `scripts/bench/lib.ts` exports `blockRuns`.

### Standard outputs (2026-12-11)

- Results in formats other tools already read ([docs/FORMATS.md](docs/FORMATS.md)): every flight as a CSV row or a JSON Lines record (`frontier-fly bench --csv/--jsonl`), a JUnit XML test report with a test case per flight for CI systems (`--junit`, failed on a crash, a missed return or, with `--fail-below`, a low score), and flight logs as MCAP that open in Foxglove with the building, the drone, its lidar and the log (`bench --mcap <dir>`, `mission --mcap <file>`).
- `frontier-fly convert --in <results>` turns result JSON from any release, including everything in `bench/results/`, into one CSV, JSON Lines or JUnit file.
- Each format has a schema: [bench-result.schema.json](src/formats/bench-result.schema.json) for result files, [flight.schema.json](src/formats/flight.schema.json) for flight rows, [junit.xsd](src/formats/junit.xsd) for reports, and a documented channel list for MCAP. Tests convert all 237 committed result files (31,440 flights) to CSV and JSON Lines and read them back bit for bit, validate every result and flight against its schema, validate the reports with `xmllint`, and check flight logs with the official `mcap doctor`; CI's new `formats` job runs them with both tools installed.
- Recording a flight log only reads the drone's state; a recorded flight's episode equals the published one (tested). No simulator code or score changed.
- New dependency: `@mcap/core` (MIT) for writing and reading MCAP.

### API changes (standard outputs)

- `bench-results`: the result JSON is now specified by a schema and stable (it was experimental). The schema's required fields (`source`, `split`, `episodes`, and one of `hard`, `bench`, `teamBench`) are ones every result has always had, so nothing that reads or writes results changes.
- New stable exports for the flight tables and JUnit (`flightRecords`, `flightsToCsv`, `parseFlightsCsv`, `flightsToJsonl`, `parseFlightsJsonl`, `resultToJunit`, `parseJunit` and friends); new experimental exports for MCAP flight logs (`recordBenchFlight`, `missionFlightLog`, `writeFlightLog`, `readFlightLog`). `runBenchEpisode`'s optional `beforeAct` callback now also receives the observation. The CLI gains `bench --csv/--jsonl/--junit/--fail-below/--mcap`, `mission --mcap` and the `convert` command.

### Pilot plug-in interface v1 (2026-12-11)

- One pilot interface in two languages, written down in [docs/PILOTS.md](docs/PILOTS.md): `reset(context)`, `act(observation, frame)` and an optional protection level, with the same context, the same frame fields and the same four-number action in TypeScript (`BenchPilot`) and Python (the new stable module `frontierfly.pilot`: `Pilot`, `Context`, `SensorFrame`, `load_pilot`).
- Python pilots can enter the leaderboard. An entry folder holds `pilot.py` with a `make_pilot()` function instead of `pilot.ts`; `npm run bench:score -- --pilot .../pilot.py` scores it and `npm run bench:verify` re-scores it in CI. It runs in a sandbox like a TypeScript entry: a separate `python -I` process with an empty environment, driven by a worker thread over a binary stdin/stdout protocol that sends the voxel grids as changes, so floats cross bit for bit.
- `bench/entries/example-python` is a complete Python entry: the waypoint baseline ported line by line. Its 240 test flights are bit for bit those of its TypeScript twin, and an entry that names a twin (`"twin": "baseline:waypoint"`) is checked flight by flight against the twin's committed result. CI re-scores it whenever the pilot plumbing changes; a twin is a check, so it is not listed on the leaderboard.
- `python -m frontierfly.bench --entry <pilot.py>` and `evaluate(Pilot)` fly a v1 pilot through the Python package with the same context and frames (new experimental `FrontierFlyEnv.pilot_frame()`).
- Sandboxed TypeScript pilots now receive the whole `BenchContext` (the `home`, `person`, `stairs` and `dynamic` flags and the `drone` were dropped before). No leaderboard task sets them, so every committed entry re-scores unchanged.
- No simulator code or score changed.

### TypeScript SDK (2026-12-10)

- The simulator, FrontierBench, the mission file format and a new flight viewer install into other projects as the `frontier-fly` package, from a tarball every release carries (`frontier-fly-sdk-<version>.tgz`, signed, with an SPDX bill of materials): `npm install <release URL>`, no registry account. The modules are ES2022 and import in Node 22+ and in browser bundlers; the declarations hold without `@types/node` or Vite's types and under `"moduleResolution": "node16"`. Guide: [docs/SDK.md](docs/SDK.md).
- New experimental entry point `frontier-fly/viewer` (src/api/viewer.ts): `recordFlight` keeps a bench flight's path without changing the flight, and `flightSvg` / `drawFlight` draw it top-down over the floor plan as SVG or onto any 2D canvas.
- `npm run build:sdk` builds the package (scripts/sdk/build.mjs; it fails if a public module imports a Node built-in or uses Vite-only syntax). `npm run test:sdk` installs the tarball into clean copies of [examples/sdk/node](examples/sdk/node) and [examples/sdk/web](examples/sdk/web), type-checks both, runs the Node script, builds the web page with Vite and flies it in Chromium; both flights must equal the committed scoreboard flight field for field. CI's new `sdk` job runs it on every pull request and uploads the tarball; release staging attaches it.
- src/eval/missions.ts loads `node:fs` where it reads the checkpoint instead of at the top of the file, so browser bundles never import it. No flight or score changed.

### Bring your own drone (2026-12-10)

- A drone file ([drones/drone.schema.json](drones/drone.schema.json), guide [docs/DRONES.md](docs/DRONES.md)) describes the airframe, battery, speed limits, sensors, standing faults and world overrides a flight uses. Three ship: `frontier-ducted` (the default every score was flown with), and two examples, `micro-whoop` (45 g, 4 m range ring) and `heavy-inspector` (1.4 kg, 0.24 m radius).
- The default airframe's constants now live in `drones/frontier-ducted.json`: `shared/airframe.ts`, the rigid-body parameters (`sim/dynamics/dr.ts`) and the energy model read it. Every value is what the code used before, bit for bit; a unit test flies flights with and without the default file and requires equal episodes, and the scoreboard and determinism checks are untouched.
- `frontier-fly bench --drone <id or file>` flies any track on a drone, and `frontier-fly drone [--check <file>]` lists the built-in drones or checks a file, naming every bad field (exit 2). Python: `FrontierFlyEnv(..., drone=...)`, `evaluate(..., drone=...)`, `python -m frontierfly.bench --drone`, and `frontierfly.load_drone`. TypeScript: `BenchRun.drone`, and `parseDrone`, `validateDrone`, `DRONES`, `applyDrone` and friends in `frontier-fly/experimental`. `npm run drone:compare` flies the same flights on several drones.
- A drone sets the collision sphere, speed limits, crash speed, lidar range, dead lidar rays, fixed noise and energy on every task, and the quadrotor physics and per-motor thrust on the quadrotor tasks. The built-in planners keep their lidar margins from the drone's own surface (`BenchContext.drone`, `SensorPlannerOptions.radius`). Flights on any drone but the default record its id and are not leaderboard scores.
- The drone file format is experimental (a new experimental section of the API report); the Python bridge protocol moves to 3.

### API changes (bring your own drone)

- `frontierfly.env.FrontierFlyEnv` and `frontierfly.bench.evaluate` take an optional `drone` keyword; nothing else about them changed. `BenchContext` gains the optional `drone`, and the CLI's `bench` the optional `--drone` and a new `drone` command.

### A refreshed draft release keeps its tag (2026-12-10)

- When the `release-pr` workflow refreshed a draft release it edited the draft without naming its tag, and GitHub replaced the tag with a placeholder (`untagged-...`); publishing that draft would have made a tag of that name. The edit now names the tag, a draft that already lost its tag is found by its title and repaired, and the staging job fails if the draft does not carry the tag `vX.Y.Z`.

### Public API contract (2026-12-10)

- [docs/API.md](docs/API.md) says what frontier-fly promises to keep working: three tiers (stable, experimental, internal) across TypeScript, the CLI, the Python package and the file formats; Semantic Versioning for all of them under one version number; what counts as breaking; and how a name is deprecated and removed. The contract applies from 2.0.0.
- Two TypeScript entry points, mapped by `exports` in package.json: `frontier-fly` (src/api/index.ts: the pilot contract, track ids and seeds, the observation layout, mission files and share links, flight-plan export, checkpoints) and `frontier-fly/experimental` (src/api/experimental.ts: the env, episode runner, built-in pilots, mission runner, buildings and floor plans).
- `api/frontier-fly.api.md` records the whole surface, one line per declaration and member, generated by `npm run api:report` (TypeScript compiler API, the CLI's own option table, the Python package read with `ast`, and the JSON schemas). CI's new `api` job fails when it is out of date and, on a pull request, when a stable line disappears or changes without being named under `### Breaking` or `### API changes` here. `npm run release:prepare` refuses anything but a major release while Unreleased lists breaking changes.
- No simulator code or score changed.

## 1.5.0 (2026-12-10)

The hardening release. Nothing a pilot flies or scores changed: every committed flight and the scoreboard are
bit for bit what 1.4.0 shipped. What changed is how far the project can be trusted outside the machine it was
built on. Every page is tested in Chrome, Firefox and Safari engines and on phones; one seed gives the same
flight on Linux, macOS and Windows, Intel and ARM; everything that reads outside input is fuzzed and every page
ships a Content Security Policy; each artifact carries a bill of materials and signed provenance; unit tests
cover more than three quarters of the code, pages included; CI fails when a page gets heavier or the simulator
slower; every error ends with a next step; scheduled health checks open an issue when something breaks with no
commit behind it; every model and dataset has a card and every shipped package its licence notice; and a release
is staged from one button. The sections below are in reverse order of landing.

### Model cards, data cards and third-party notices (2026-12-10)

- Every learned model frontier-fly ships has a model card in [docs/cards](docs/cards/README.md): the indoor policy, the quad student, the quad goal picker, the learned explorer, the integrity monitor, the camera detector and the map predictor. Each says what the model does by default, how it was trained and on which seeds, its held-out results, its limits and how to reproduce it, with the size and SHA-256 of each file.
- Every dataset has a data card: the Swiss Dwellings apartments and multi-storey homes, the Intel Research Lab log, and the generated FrontierBench buildings (the seed ranges of every test split).
- The cards are written by `npm run docs` from `docs/cards/manifest.json` and the same results JSON the README and the study pages use, so `docs:check` fails in CI when a checkpoint, a study or a dataset changes and its card does not. The Hugging Face card for the policy is now built by the same code.
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists every runtime npm package in `package-lock.json` with its licence text and any NOTICE file, and the data that needs attribution. `npm run notices` writes it and CI checks it. The site, the CLI, the Docker image and the Python wheel now each carry the same notices for exactly what they bundle.
- No simulator, pilot or benchmark code changed; the scoreboard is unchanged.

### Scheduled health checks (2026-12-10)

- `.github/workflows/health.yml` checks the things that break without a commit: the live site (daily), and weekly the newest browser releases, every link in the Markdown, the scoreboard re-scored and re-flown bit for bit, dependency advisories and majors fallen behind, the published container image flying the reference flight, and the PX4 SITL flight check on main.
- A failing check opens an issue titled "Health check failing: <check>" with the label `health-check`, comments on each repeat, and closes it the first time the check passes again, so the open issues are what is broken now ([docs/HEALTH.md](docs/HEALTH.md)).
- The PX4 flight check relaunches a vehicle that never armed (a simulated sensor stalling at startup), up to three launches; nothing after arming is flown again, each report records `launchAttempts`, and a relaunch leaves a warning on the run.
- No simulator code or score changed.

### Speed budgets (2026-12-10)

- CI's new `budgets` job fails when a page gets heavier or slower to load, or the simulator's steps per second drop. `npm run perf:budgets` loads each of the 13 pages in headless Chromium over a throttled link (10 Mbit/s, 40 ms) and checks three numbers against `tests/perf/budgets/<page>.json`: gzipped code loaded up front and bytes on the wire until the page is ready (each may grow 5%), and time to ready (may grow 50% plus 3 s, since CI machines vary).
- `npm run perf:throughput` times three single-thread workloads (kinematic step, stage-3 lidar heuristic, stage-5 rigid-body quad) against a calibration loop and fails one that falls more than 25% below `tests/perf/budgets/throughput.json`. CONTRIBUTING.md explains the tolerances and how to re-baseline.
- The swarm page no longer waits on its code before fetching its replay: an 8.8 kB entry starts the replay download and loads the 3D player at the same time (211.3 kB of gzipped code up front before). Replays are stored as column deltas in thousandths (schema 2), 1.78 MB to 1.01 MB raw; every frame decodes to the same double, and schema 1 files still load.
- No flight or score changed, and no media needs re-rendering.

### Hardened inputs and a Content Security Policy (2026-12-10)

- Every page ships a Content Security Policy (`scripts/security/csp.mjs`): same-origin only, inline scripts by hash, no `eval`, no plugins or frames. `npm run check:pages` fails on a page without it or on any violation, locally and against the live site after each deploy.
- Fuzz and property tests (`tests/fuzz/`, fast-check, fixed seed and budget, part of `npm test`; `npm run test:fuzz` alone) for share links, mission links, QGroundControl imports, checkpoints, floor plans and CLI options. They found and this fixes:
  - Share links could reach the simulator with Infinity, NaN, fractional or out-of-range values (`?seed=1e400`, `?tod=-5`, `?drones=2.5`, `?inspect=Infinity`, `?length=-1`); every reader now clamps or falls back, and links the site writes open unchanged.
  - The PX4 page relayed telemetry to any WebSocket address a link named; it now accepts only this machine.
  - A checkpoint with a short or missing weight array parsed and then failed inside the network; a binary one with a negative shape threw a RangeError. Both are now refused with "invalid checkpoint" and the reason.
  - A floor plan with a huge or broken ring made the converter allocate gigabytes; plan and home sets are now checked first.
  - A `.plan` file whose home altitude was out of range crashed the importer, and a mission link whose budget rounded to zero opened an invalid mission; both are refused with a message.
  - `frontier-fly --constructor` was taken as an option, and an integer option beyond 2^53 lost digits; both are usage errors now.

### One-click releases (2026-12-10)

- A `release-pr` workflow stages a release from one button: it bumps the version in every file that carries it, cuts the changelog's Unreleased section into a dated section, and opens a release pull request with the notes as they will appear. Merging it builds the tech report, the CLI tarball and the wheel and sdist with their bills of materials and a checksum list, signs them, and saves them with the notes as a draft release; publishing the draft is the only step left to a person ([docs/RELEASING.md](docs/RELEASING.md#cutting-a-release)).
- `release.yml` keeps the report and CLI a staged draft already carries, so what was reviewed is what ships. `npm run release:prepare` and `npm run release:notes` do the same edits locally.
- A staged draft stays at the commit it was cut from. A later merge restages it only when it changes the version or that version's section of the changelog, so unreleased work merged while a release waits to be published does not slide into it.
- A dry run stages a complete draft under a throwaway tag, checks it carries every file, and deletes it; every pull request that changes the release scripts runs one.
- No simulator, pilot or benchmark code changed; the scoreboard is unchanged.

### Errors people can act on, and a doctor command (2026-12-10)

- Every CLI error ends with a next step, and exit codes mean one thing each: 0 done, 1 a bug (with where to report it), 2 a usage error, 3 this machine cannot run it (Node older than 22, no WebAssembly, a missing or damaged data file, an output file it cannot write). `--json-errors` or `FRONTIER_FLY_ERRORS=json` prints the error as one JSON line. Closing stdout early (`frontier-fly plan | head`) is no longer an error. See docs/CLI.md.
- `frontier-fly doctor` checks Node, WebAssembly, the data files, the physics engine and the output folder, then flies one published FrontierBench flight and compares it with `bench/results/planner.json`. `python -m frontierfly.doctor` does the same for the Python package. CI runs both, and the Docker image's smoke test runs `doctor` inside the image.
- Every page shows one error screen when it cannot start: what happened, then the next step (turn on WebGL or WebAssembly, reload after a failed download, or reload and report a bug through a prefilled issue), then a link to the recorded flights. Before, only an unsupported browser got an explanation; other failures showed the raw error.
- No flight, score or default changed.

### An adoption kit for people deciding whether to use it (2026-12-10)

- Four new pages, linked from the README and the docs index: [intended use and limits](docs/INTENDED_USE.md) (simulation only, civilian only, not a certified tool, and how far the numbers go), an [FAQ](docs/FAQ.md), an [honest comparison with eight other drone simulators](docs/COMPARISON.md) with every claim backed by a source read on 2026-12-10, and a [one-page brief for teams](docs/TEAM_BRIEF.md) with a 30-minute evaluation.
- The brief's headline numbers are generated from the same data as the README's, and a unit test checks that every comparison claim cites a listed, dated source and that the pages' links resolve.
- No simulator, pilot or benchmark code changed; the scoreboard is unchanged.

### Same seed, same flight, on every platform (2026-12-10)

- CI's `same flight` job re-flies 61 committed benchmark flights, 9 whole missions and 5 environment traces on twelve machines (Linux, macOS and Windows, each on x64 and ARM, under Node 22 and 24) and fails if any differs by one bit from `bench/results`. `npm run determinism` runs the same check locally, and [docs/DETERMINISM.md](docs/DETERMINISM.md) states the guarantee, how it is checked and its limits.
- The first run found a real difference: on ARM, V8's `Math.sin`, `cos`, `tan`, `log`, `pow` and friends differ from x64 in the last bit, and 17 of 61 flights drifted. The simulator now calls `src/shared/fdlibm.ts`, a TypeScript port of V8's own implementation of those 15 functions, so the answer no longer depends on how the platform's compiler built them. Drawing code still uses `Math`.
- On x64 the port matches `Math` bit for bit, so every committed result and the scoreboard are unchanged.

### Every page tested in Firefox, Safari's engine, phones and a tablet (2026-12-10)

- `tests/e2e/browsers.spec.ts` loads all 13 pages and checks that each starts, throws no uncaught error and does not scroll sideways. It runs in desktop Chromium with the existing end-to-end suite, and in Firefox, WebKit (Safari's engine), an Android phone, an iPhone and an iPad in a new `e2e-browsers` CI matrix. `npm run test:browsers` runs the matrix locally.
- A browser that cannot run a page now gets a message, tested: with WebGL off, the six 3D pages explain it and link to the recorded flights, and the 2D pages still run; without WebAssembly, the six physics pages say so. Before, the two-drone page and the swarm film showed a raw `Error creating WebGL context`, and five pages a raw `WebAssembly is not defined`.
- No default, simulator code or score changed.

### Tests cover the pages and 3D scenes (2026-12-10)

- Unit test line coverage of `src/` rises from 61.1% to 78.8%, and the CI floor from 60% to 77%. The simulator, mission, benchmark, generator, localization, team and plan-conversion folders each get a floor of their own (88% to 99%), so a drop in the library cannot hide behind page tests.
- New tests run page and scene code in a DOM test environment (happy-dom, a dev dependency) with a stand-in canvas context and WebGL renderer (`tests/helpers/fakeDom.ts`): the mission editor (drawing with mouse, touch and keyboard, links, QGroundControl export and import, and three full flights with operator prompts), the mission console, the film page (standalone, embedded, record mode and a PX4 replay with the flight-controller panel), the swarm film, the team page, the How it works explorer and the failure atlas (every replay link on the page decodes to a valid case).
- No page or library code changed.

### Supply-chain security (2026-12-10)

- Code scanning: `codeql.yml` runs CodeQL on the TypeScript and JavaScript, the Python package and the workflows themselves, on every pull request, on main and weekly.
- `supply-chain.yml` adds three gates. Dependency review fails a pull request that adds a dependency with a moderate-or-worse advisory (it needs the repository's dependency graph; until that is on, the job says so and passes). An audit job runs `npm audit --audit-level=high` and `pip-audit`; it found two dev-only packages with advisories (cross-spawn, minimatch), bumped here. A licence gate (`npm run check:licenses`) checks every npm and Python package against `.github/license-policy.json`: permissive licences pass, MPL-2.0 passes only for dev tools that never ship.
- Every artifact carries a bill of materials: `scripts/security/sbom.mjs` writes a deterministic SPDX file into the site, the CLI bundle (so the Docker image) and the wheel, and the wheel's Python dependencies get a CycloneDX one.
- Signed build provenance and SBOM attestations for the site archive, the container image, the wheel and sdist, and a new reproducible CLI tarball attached to each release. [SECURITY.md](SECURITY.md#supply-chain) shows how to verify one with `gh attestation verify`.
- No simulator code changed.

## 1.4.0 (2026-12-10)

The landing release. A learned explorer now leads the scoreboard, a dynamic-hazards track joins it, the own-pose
drift gap is mostly closed, the view-first planner reports a protection level with a conformal guarantee,
missions wait out passing faults, the Python package scores every scoreboard track, and the README, homepage and
docs open with one identity line, a compact board and a three-tier docs index. The films, clips and stills are
re-rendered from this code. 1.3.0 was staged but never published as a GitHub release, so the v1.4.0 release
notes cover everything since 1.2.0. The sections below are in reverse order of landing.

### One identity and a shorter first screen (2026-12-10)

- The README, the homepage, the social card and the page metadata lead with one line: a search-and-rescue drone autopilot that runs in your browser, measured against five published methods on held-out tests. Three generated numbers follow it (tracks the learned explorer leads, the false-clear rate, the PX4 swarm).
- The homepage and the README show a compact scoreboard: the learned explorer, the view-first planner, the strongest published method on each track and a random walk. The full board is one click away on the homepage and now heads docs/LEADERBOARD.md.
- The README results table includes the learned explorer and says one sentence per cell.
- The site nav has four items (Home, Watch, Try it, Scoreboard) and a More menu; on phones the menu scrolls and labels its groups.
- The README no longer names a release version the badge may not show yet.

### Docs consolidated into three tiers (2026-12-10)

- `docs/README.md` is now a three-tier index: start here (guide, leaderboard, report), deep dives grouped by topic, and reference.
- Retired two write-ups the scoreboard superseded, kept in `docs/history/` with a status line: the view-first planner's round-by-round log (`VIEW_FIRST_LOG.md`) and the quadrotor fine-tuning negative result (`QUAD_POLICY.md`).
- `docs/VIEW_FIRST.md` is rewritten as how the planner works and why each rule is there; its results now live only on the scoreboard and leaderboard. `docs/QUAD_STUDENT.md` opens its backstory with a short version of the negative result.
- Fixed the broken `#scoreboard` README links (the heading is "FrontierBench scoreboard").

### Site and CLI polish (2026-12-09)

- One shared footer on the scrolling pages; page stylesheets no longer recolour the shared header; every title reads "<page> — frontier-fly" and matches its h1; main landmarks, labelled asides and heading order fixed across the site, and every page passes axe at desktop and phone sizes.
- Two ways in on phones gives the 3D scene the screen; the swarm page links home; the homepage bench replay holds its place while it loads; How it works shows readable observation blocks.
- `frontier-fly bench --track <id>` scores any FrontierBench Hard track, the same flights as `npm run bench:hard`.
- Eight unused functions removed; the 404 page matches the nav.

### The Python package scores the scoreboard tracks (2026-12-09)

- `python -m frontierfly.bench --track <id>` and `evaluate(..., track=...)` score all eight FrontierBench Hard tracks (hard, return, drift, sensor, drift-hard, overwatch, integrity, dynamic), the same flights as `frontier-fly bench --track`. Drift tracks run the pose estimator every step whether or not the pilot reads its frame; `env.sensor_frame()` returns the estimate (`estimated`, `health`) there and the lost person's sighting on overwatch; an integrity pilot reports a protection level with `protection_level()` or `env.step(action, protection_level=r)`. `--list-tracks` prints the tasks.
- Checked against `bench/results/hard*`: planner-view's full test split on every track, flown in Python, matches the committed flights bit for bit (pytest checks one flight per track in CI). Bridge protocol 2.

### A learned explorer on the scoreboard (2026-12-09)

- New pilot `learned-view` (docs/LEARNED_EXPLORER.md): the view-first planner with its goal choice made by a small network (`MlpPicker`, 24 features, 6 of them new view-first features) trained with decision-level PPO on the score the board counts (camera footprint, zero for a return flight that misses home, overwatch time in view). `npm run train:view`, `train.yml` script `train:view`. Before training it flies exactly planner-view's flights; the quad picker's 18-feature weights are zero-padded and fly bit-identically.
- Fresh report blocks, flown once after freezing, paired against the view-first planner: Hard +2.4 (CI +1.1 to +3.8), overwatch +8.4 (+3.1 to +13.9), return, drift, degraded sensors and hard drift within noise, dynamic hazards (never trained on) −2.8 (−5.3 to −0.4). It beats information gain on every camera block, and ties it on overwatch.
- Scoreboard test splits, scored once: first on 7 of 9 rows and first by mean rank; overwatch still goes to information gain and integrity to BA* coverage.

### Missions wait out passing faults; why realistic-mix missions stop (2026-12-09)

- After a safety return for a GNSS, camera or operator-link outage, the drone waits on the pad with its monitors running and, once every fault raised since the return has been clear for 20 s, takes off again and finishes the search (`runner.ts` `RESUME_*`). Wind, a failed motor, a blind lidar arc, a sagging pack, a collision or a no-fly return still end the mission on the pad. Realistic-mix missions on a fresh 6,000-flight block (276001+), paired with main on the same seeds: 42.7% → 46.2% end as expected, 209 better and 0 worse; GNSS-loss flights 10.5% → 46.2%, camera dropouts 8.7% → 31.0%; crashes 36 → 40. The fault bench finishes 452 faulted missions instead of 392, same 8 crashes. `docs/MISSION_MIX.md` has the cause breakdown, the two versions dropped on the way (waiting out wind; trusting a lidar monitor that is quiet on the pad) and the runs.
- Atlas flights record `firstStop` and `faultResumes`; the README's realistic-mix row now gives the paired before/after and why the rest stopped. `scripts/study/atlas-causes.ts` tags dev flights the same way.
- Swarm page: a loader with download progress and build steps, an h1, named canvases, controls that wrap on phones; added to the accessibility test. Unit tests for the drift frame (`tests/unit/benchDrift.test.ts`).

### FrontierBench Hard: the dynamic-hazards track (2026-12-09)

- New track (`src/bench/dynamic.ts`, `--track dynamic`): people walk loops through the rooms at 1.0 to 1.4 m/s and interior doors swing shut mid-flight; no pilot is told what moves. Each pilot also flies the same seeds with nothing moving, the paired control. Test 211001+ (scored once): view-first planner 76.0% against information gain 62.4% and NBVP 59.0%. `docs/LEADERBOARD.md` has the section.

### Own-pose return: closing most of the hard drift gap (2026-12-09)

- The shared return supervisor (`src/bench/homeReturn.ts`, version 2) gains three things on a pose estimate, none reading the truth: it turns back earlier once the estimator has doubted itself for 5 s; it re-anchors on the take-off room (`src/sim/homeAnchor.ts`: the first seconds of lidar kept as a frozen map, matched near home, home moved by at most 3σ); and it gets unstuck (a no-path home plan retried over all seen-free space, a 1.5 s move along the open beam nearest home after 2 s without progress, an explorer stuck for 10 s sent home). On the true pose nothing changes.
- Hard drift board (111001+, all pilots re-scored): view-first 48.1% → 58.9% on its own estimate (+10.8, 95% CI +4.6 to +17.1), 77 → 104 of 120 home; the cost of drift against the true pose falls from 29.0 to 18.2 points. Every baseline gains 2 to 8 points. Drift and degraded-sensor boards re-scored with it: no pilot moves more than 0.4 points.
- Designed on dev only; three fresh blocks, each flown once with both supervisors: 112001+ (+8.0, but 13 crashes from an unstuck move that skipped the safety filter, fixed), 113001+ (+8.9), and the final version on 280001+ (+8.4, CI +2.8 to +14.4; 100 vs 82 home, 4 crashes each). `scripts/study/drift-return-diag.ts` shows per-flight return outcomes on dev seeds.

### Learned integrity monitor with a conformal guarantee (2026-12-08)

- The view-first planner now reports a protection level from a learned monitor: a 22-32-32-1 network over the estimator's internals (`src/loc/integrity.ts`, `src/bench/integrityModel.ts`) whose margin is set by conformal risk control over flights, so the expected share of hazardous steps is at most 2%. Trained on 190001+, chosen on validation 160001+, calibrated once on 191001+, scored once on fresh 192001+ (400 flights): 76.7% against 49.2% for the estimator's 1σ (+27.5, 95% CI +21.7 to +33.8), 1.56% hazardous. BA* on the same seeds: 72.9% (tie). Integrity board 161001+ (same flights, new level, scored once): 55.7% → 76.1%, 6th → 2nd. `docs/INTEGRITY.md` section 4.
- The estimator records its last sweep's returns, used points and match correction (`EstimatorStats`), read-only.

## 1.3.0 (2026-12-08)

FrontierBench becomes the front door: a scoreboard of eight tracks and eight pilots on the homepage, five
published exploration baselines, and new tracks for drift, degraded sensors, overwatch and integrity. PX4 now
flies the whole search and drone teams, a learned student flies the quadrotor end to end, and multi-floor flight
reaches every floor of real multi-storey homes. The sections below are in reverse order of landing.

### Scoreboard and stair-shaft re-score (2026-12-08)

- **The `floors-quad` cells of FrontierBench Hard are re-scored with the same stair supervisor for every pilot.**
  The task sets `stairs`, so every explorer pilot climbs with `STAIR_CLIMB` and flies the shared shaft search
  between floors, which multi-floor round 2 had left opt-in. Nothing was tuned; the test flights 93401-93430 were
  flown again once per pilot at `fdb1432`. The published methods gain the most: information gain 44.9% -> 75.6%,
  NBVP 62.5% -> 81.3%, nearest frontier 38.8% -> 72.0%; the view-first planner 87.0% -> 87.9%. On the whole Hard
  track the view-first planner's lead over the strongest published method (information gain) is now 13.8 points
  (87.9% vs 74.1%), down from 19.8. A fresh report-only block flown once (100401-100430,
  `bench/results/hard-100001-floors/`) agrees. No other track changed.
- **Homepage scoreboard.** The legacy FrontierBench v3 row, which scores flown share and where a random walk beats
  NBVP, moves to the bottom under a "legacy metric, not ranked" divider and no longer counts in the column order or
  in who leads. The two house pilots read "View-first planner" and "Mission planner". The headline no longer
  promises speed, a still of the drone sits beside it above the fold, and on phones the table becomes one card per
  track, pilots best first.
- **README.** The learned-policy row splits in two (the original policy loses on the quadrotor; the quad student
  ties the planner and trails its teacher), and the project status says the same.
- Dev tooling bumped (#147). Unit tests for the scoreboard layout and the stair flag.

### PX4 flies the search, PX4 teams and the swarm replay (2026-11-27 to 11-28)

- `scripts/px4/mission.ts`: PX4 v1.15.4 SITL flies a whole mission (woods, approach, entry, indoor search, return)
  on frontier-fly's physics in lockstep, with EKF2 on external vision once GNSS is cut indoors. Three presets fly with
  0 collisions. `film.html?px4=<url>` replays a flight with PX4's side of it.
- `scripts/px4/team.ts`: up to four PX4 instances fly one building, one per drone. On the test buildings four PX4
  drones search 95.0% of the hard 20 m ones and 70.8% of the large 40 m ones, with 0 crashes in 600 drone flights,
  against 95.1% and 81.5% for the quadrotor model ([REPORT.md](docs/REPORT.md#px4-flying-every-drone)).
- `swarm.html` replays three of the PX4 team flights in 3D, with a chase camera and close-pass cues.

### Joint mission with the Denied Signal Stack (2026-11-27)

- `docs/JOINT_MISSION.md`: a vision-only DSS ingress over real PNOA imagery hands its position to the indoor search.
  The handoff error alone ends 2.5% of 120 missions as expected; a modelled facade re-anchor brings it to 72.5%, with
  no false clears in any arm. A 3D replay page was built and then left out, because its leg data is generated rather
  than committed; the write-up says how to restore it.

### Two ways in (2026-11-28)

- `duo.html` and `docs/two-ways-in.json`: two drones split the outside survey of a cabin and each can take its own
  opening. Over 60 seeds the linked pair finds the person in a median 119 s against 145 s for one drone, with one
  collision in 60 missions; a pair that shares nothing is no faster.

### False-clear variants (2026-11-27)

- `scripts/study/falseclear-variants.ts`: a thermal camera and a lower floor for dropping doubtful tracks, alone and
  together, against the shipped planner. Letting a doubtful track block a clear removes false clears on the 40-case
  block but leaves most empty buildings for a person. Defaults unchanged.

### Tests (2026-11-29)

- 128 unit tests for the PX4 link, the swarm replay, the flight log, the team relay and the site header. Line
  coverage is 60.2%, over the 60% floor.

### View-first rows re-scored on main's code (2026-11-27)

- The view-first planner's hard, return, drift and FrontierBench v3 test rows had been flown without main's
  map-backed safety filter (`mapFill`), so main's code no longer replayed them. Re-flown at `6f511e9`: hard 87.8%
  (5 crashes in 150, was 3), return 75.3% (75.5%), drift 78.0% (78.7%, 1 crash in 120), v3 unchanged. Only
  quadrotor flights changed. Details in `docs/VIEW_FIRST.md`.

### Multi-floor round 2: real multi-storey homes, shaft search, battery budget (2026-11-27)

- New page `docs/MULTI_FLOOR.md`: five sensor-only pilots fly 30 fresh generated multi-floor buildings, 60 real
  two- and three-storey homes from Swiss Dwellings (CC BY 4.0) and 12 held-out homes, under 120 s, 120 s per floor
  and the airframe's own battery (`scripts/study/storeys-study.ts`, `docs/storeys-study.json`). On the battery the
  planner flies 95.0% of the generated buildings and 94.8% of the real homes, reaching every floor of every one.
- The climber gains a shaft search, faster climbs and a fix for L- and U-shaped stairwells, all opt-in
  (`STAIR_CLIMB`, flown by `STAIR_BASELINES`). FrontierBench and FrontierBench Hard fly the climber as before, so
  their flights are the same as on main.

### FrontierBench: the scoreboard, published baselines, overwatch and integrity (2026-11-27)

- The homepage and the README open on a generated scoreboard: 8 tracks by 8 pilots, every cell from
  `bench/results` with its test seed block (`docs/scoreboard.json`). Below it, two test flights replayed in the
  browser, recorded from the bench's own episodes (`npm run bench:replay`) and checked against the result files
  when the docs are generated.
- Baselines on every track and the same seeds: random walk, greedy information gain (Gonzalez-Banos & Latombe
  2002) and rapid frontier (Cieslewski et al. 2017).
- `npm run bench:hard -- --track overwatch` (dev 150001+, test 151001+): find a lost person who never reacts to
  the drone and keep them in view from 2 m or more, with one watch layer shared by every explorer pilot.
  Information gain leads at 61.8%; the view-first planner is 2nd at 56.3% (v4).
- `npm run bench:hard -- --track integrity` (dev 160001+, test 161001+): the pilot reports a protection level,
  scored as availability minus 10 x the hazardously misleading rate (alert limit 1.5 m, time to alert 2 s). BA*
  coverage leads at 81.5% by reporting nothing; the view-first planner, reporting its estimator's 1 sigma, is 6th
  at 55.7%. Draft writeup: `docs/INTEGRITY.md`.
- CONTRIBUTING: no capability lands without a scored track and a number attached.

### Fix the planner's known weak spots (2026-11-27)

- View-first planner v4 (`ViewOptions.frontiers`, kinematic airframe): the edge of unmapped space competes with
  unviewed voxels by path cost from the start. The kinematic 40 m tie with nearest frontier is now a lead: fresh
  block 153001+ 84.5% vs 73.4% (+11.1, +6.6 to +16.1); hard 87.0% vs v3's 84.7%. Hard test 87.8% (v3 86.0%), return
  test 75.5% (74.0%). Off on the quadrotor, where it cost 11 points flying on the pose estimate.
- Quadrotor mission touches at stairwells: the shaft-centring probe now centres on the stretch it saw open and
  settles between probes, and indoors the up and down range finders veto a climb or descent into a slab. Practice
  compound sweeps: touched flights 8 to 0 (estimate) and 4 to 0 (true pose) of 152; fresh 79401+: 8 to 4 of 240,
  the four left on one seed with a different cause.

### FrontierBench Hard: the hard drift track (2026-11-27)

- `npm run bench:hard -- --track drift-hard`: four return tasks on the drift estimate with a short-range
  ranging ring (24 beams to 4 m, `TOF_RING` in `src/bench/hard.ts`) instead of 90 beams to 8 m: the 40 m
  building and back in 120 s and 240 s, in wind, and dark rooms. `DriftProfile` in `src/bench/drift.ts` sets
  the sensor suite and estimator per task.
- Test 111001+: view-first 48.1% on its estimate vs 77.1% on the true pose (−29.0, CI −35.5 to −22.7; 77 vs
  118 of 120 flights home); still +14.2 over nearest frontier and +16.7 over NBVP.
- Loop closure in flight (`--loop`, `LoopCloser` with multi-sweep keyframes, `accumulate`): 47.8%, a tie
  (−0.3, −8.4 to +8.1). More flights home (90 of 120) but less seen. Looked +10 on tuning seeds, −3.7 on
  held-out dev, so not the default.

### FrontierBench Hard: the degraded-sensor track (2026-11-27)

- `npm run bench:hard -- --track sensor`: four quadrotor tasks on the drift estimate with sensor faults that hit
  the pilot and the estimator alike (`SensorFaults` in `src/bench/drift.ts`): a dead 90° lidar sector, a dead
  flow sensor in the dark, one lidar ray in four, and 120° of lidar plus flow failing at 20-60 s. `--healthy`
  flies the same seeds with working sensors.
- `SensorPlannerOptions.mapFill` (on for the view-first planner on the quadrotor): a no-return lidar ray brakes
  for the walls and unknown space on the drone's own map, and a lidar the map keeps contradicting slows the
  drone to 0.6x. Dev crashes 18 -> 0 of 80; no change on the healthy tracks' dev splits.
- Test 141001+: view-first 80.0% (3 crashes in 120) vs 87.2% with healthy sensors; NBVP 53.0% (52 crashes),
  nearest frontier 47.0% (61), BA* 46.0% (24), quad-aware planner 30.7% (42).

### FrontierBench Hard: the drift track (2026-11-26)

- `npm run bench:hard -- --track drift`: four quadrotor tasks flown with no ground truth in the pilot's loop. The
  pose is the src/loc estimator's (IMU, flow, range finder, lidar matched to its own map), the seen and flown maps
  are painted from it (`src/bench/drift.ts`), and the score stays on the true pose. `--truth` flies the same seeds
  on the true pose as a paired control.
- Test 99001+: view-first planner 78.7% (89 of 90 home, no crash) vs 78.5% on the true pose; NBVP 55.9%
  (20 crashes), nearest frontier 51.0% (28), BA* 41.5%, quad-aware planner 36.2%. Mean pose error 0.12 to 0.22 m.

### FrontierBench Hard: the return track (2026-11-26)

- `npm run bench:hard -- --track return`: four tasks (40 m and back on the quadrotor, the same in 1 m/s wind, dark
  rooms in 40 s, a 30 s sprint) where the camera score counts only if the drone ends within 1.5 m of take-off.
  Every explorer pilot shares one return supervisor (`HOME_RETURN`); `SensorPlanner` gained `homing` and
  `homeDistance()`; bench tasks take `home` and `wind`.
- Test 97001+: view-first planner 74.0% with 120 of 120 home and no crash, nearest frontier 53.1% (17 crashes),
  NBVP 49.7% (22), BA* 32.3%, quad-aware planner 26.0%.
- Tried and not shipped: information-gain goal scoring (+4.6 on dev, +1.0 on test, slightly worse on v3).

### View-first planner v3: camera aiming and a wall fix (2026-11-26)

- `ViewOptions.look`: the planner keeps a camera view mask and turns a 90° forward camera toward what it has not
  had in view (quadrotor only in `planner-view`, up to 0.8 rad/s). Fix: the edge-of-unknown test counted mapped
  walls as unknown, so in some 40 m buildings the drone worked along walls (one dev building 32% to 70%).
- Fresh report-only hard block 95001+ (900 flights, every pilot once): camera score 85.8% (v2 78.9%) against NBVP
  64.5%, nearest frontier 57.1%; ties nearest frontier on the kinematic 40 m task (+0.6, −3.4 to +5.2). Crashes
  4 of 150 (v2 2, NBVP 18). Hard test 86.0% (v2 79.1%); v3 test 99.1% footprint, 67.4% flown, 0 crashes.
- `bench:hard --base N --count M` flies a ledger block.

### FrontierBench Hard (2026-11-26)

- New track `npm run bench:hard` (src/bench/hard.ts): 40 x 40 m buildings in 120 s (kinematic and quadrotor), 30 s
  sprints, the quadrotor in the dark and across floors, scored by a forward 90° camera footprint (3 m, along the
  heading). v3 stays frozen. Test split 93001+: view-first planner 79.1%, NBVP 65.6%, nearest frontier 58.4%,
  boustrophedon 44.6%, quad-aware planner 39.5%, guarded policy 38.6%.
- View-first planner v2: fly to the edge of unknown space before sweeping (the hard track's 40 m buildings showed
  v1 giving up on corridors the lidar had not mapped to the end). Fresh block 94001+: 99.6% footprint vs NBVP 89.3%,
  0 crashes in 240; v3 test 99.0% footprint, 64.6% flown (v1 67.9%).
- `FootprintCoverage` takes a field of view; bench episodes on camera tasks record `camera`.

### The learned quad picker is the default quad explorer (2026-11-25)

- `quadPilot()` (src/eval/pilots.ts, src/sim/quadPilot.ts): the planner with braking filter and tracker, its goal
  chosen by the frozen learned picker, planning with a more cautious braking model (0.25 s reaction, 4 m/s²).
- Report-only seeds 89401-89732, flown once: 54.2% coverage with 1 crash in 664 flights, against 45.9% and 30 crashes
  for the planner-only quad pilot. Most of the crash cut is the braking model; the coverage lead is the picker.
  Missions, teams and FrontierBench are unchanged. Write-up in [docs/QUAD_PICKER.md](docs/QUAD_PICKER.md).

### View-first planner (2026-11-25)

- New baseline `planner-view` (`SensorPlannerOptions.view`): goals are voxels the drone's own lidar has not had in
  line of sight within 3 m, then a sweep of unflown voxels. On a fresh report-only block (91001+) its footprint
  coverage is 99.4% against NBVP's 89.6% (paired +9.8, 95% interval +8.4 to +11.2), with 0 crashes in 240 flights
  (NBVP 7, quad-aware planner 0) and about the same flown coverage. FrontierBench test: 98.7% footprint, 1 crash in
  240. docs/VIEW_FIRST.md.
- `bench:score --base N` flies a seed block outside the bench's splits.

### Claims audit (2026-11-17)

No study was rerun and no number changed; the wording around the numbers did.

- README results: the mission row now says its four scenarios are staged, and a new row gives the rate over the
  failure atlas's mix of conditions (41.2% of 6,000 flights end as expected). One false-clear number (the atlas's,
  at the shipped code) replaces three. The collision rate is the 6,000-flight plain draw, since the collision search
  never produced an importance-sampled estimate. The fault row breaks "ends safely" into finished, flew home,
  landed in place and crashed. The policy row counts flights that touched a wall, and the dark row says the drone
  flies on lidar.
- Leaderboard: crash counts instead of rounded shares (the leader has 1 crash in 240 flights, not 0%), and a paired
  95% interval between neighbouring ranks; ranks 2 to 4 are tied.
- Model card: the policy alone crashes on 7 of 30 hard flights (it said "most"), and the guarded coverage number has
  no planner fallback in it.
- Report limits: staged missions, free slow contacts, the built-in controller braking harder than PX4, and the one
  report block (79201+, quadrotor on its pose estimate) where a bug was traced on a published seed.

## 1.2.0 (2026-11-12)

The wrap-up release. frontier-fly is at a stable stopping point: everything below was finished, measured and
documented, and no new features or studies are planned.

### Benchmark

- **FrontierBench v3 under the crash rule.** A flight ends on a contact faster than the crash speed and energy
  is priced on the current airframe, as in every study in the report. Episodes record crashes, the summaries
  report crashed flights and crash share, and the leaderboard has a crash column. The v2 results move to
  `bench/results/v2/` and stay on the leaderboard page for reference (#120).
- **Baselines re-scored under v3.** The quad-aware planner leads (68.0%, no crashes); the planner scores 66.2%
  and the guarded policy 62.7%, with 21% of its flights ended by a crash. New baseline `planner-tracker`, the
  report's quadrotor pilot (#120).
- **A learned goal picker for the quadrotor.** The sensor planner can hand its next-goal choice to a picker
  trained with decision-level PPO from the tuned planner. On report-only quadrotor buildings it covers 54.8%
  against 46.2% for the published pilot and 51.1% for the tuned planner, with 21 against 27 crashes in 664
  flights. Write-up in [docs/QUAD_PICKER.md](docs/QUAD_PICKER.md) (#117).

### Missions

- **A safer way out of buildings.** When the lidar shield blocks the route to the exit, the drone no longer
  flies the unshielded fly-through from metres away; it re-routes, then lands in place if the opening stays
  out of reach (#120).
- Mission bench re-run on its published seed block: expected outcomes unchanged in every arm; the quadrotor on
  the pose estimate touches something in 5 of 120 flights (was 6) (#120).

### Docs, media and release

- Films, the story video, clips and stills re-rendered from the release code (#119).
- The guide and report say what the replayed touches have in common, and generated notes cover the saturated
  easy stage and the night ratio (#120).
- A **Project status** section in the README, and this changelog.
- `frontierfly` is not on PyPI yet, so the README and `python/README.md` now say to install it from a checkout.
  The `pypi` workflow still builds and tests the wheel on every Python change, publishes on a published GitHub
  release (or by hand) once the trusted publisher is set up and the `PYPI_PUBLISHING` variable is `true`, and
  skips the upload with a notice instead of failing until then ([docs/RELEASING.md](docs/RELEASING.md)).
- `ci.yml` also runs on pushes to main, so its badge reflects main; Dependabot holds TypeScript 7 until
  typescript-eslint supports it; the Python package version follows `package.json`, checked by a test (#120).
- Credits links use https.

## 1.1.0 (2026-11-11)

False clears fell from 3.55% to 0.25% of flights, a crash rule and a retrained policy, one shared quadrotor
airframe validated against PX4 SITL, indoor hazards (doors, glass, smoke) and an opt-in thermal camera,
published baselines on FrontierBench, a headless CLI and Docker image, the `frontierfly` Python package, a
Crazyflie explorer, and a published negative result on quadrotor policy training.
[Release notes](https://github.com/alexnieves-cs/frontier-fly/releases/tag/v1.1.0).

## 1.0.0 (2026-10-28)

First release. [Release notes](https://github.com/alexnieves-cs/frontier-fly/releases/tag/v1.0.0).
