# Headless CLI and Docker image

`frontier-fly` runs without a browser: the [crash test](CRASH_TEST.md), the FrontierBench scorer, the built-in
autopilot's search mission, and the QGroundControl plan export. It is the same TypeScript the live site runs,
bundled into one Node script, so a seed flies the same flight in a tab, in a terminal and in a container.

## Run it

With Docker, nothing else to install (linux/amd64 and linux/arm64):

```bash
docker run --rm ghcr.io/alexnieves-cs/frontier-fly list
docker run --rm ghcr.io/alexnieves-cs/frontier-fly mission --scenario cabin-day
# Files land in /work; mount a folder there to keep them.
docker run --rm -v "$PWD:/work" --user "$(id -u):$(id -g)" ghcr.io/alexnieves-cs/frontier-fly \
  bench --pilot guarded --split test --out guarded.json
```

From a checkout, with Node 22:

```bash
npm ci
npm run cli -- crash-test --pilot my-pilot.ts
npm run cli -- mission --scenario backpack-night --pilot sensorQuad
npm run build:cli && node dist-cli/frontier-fly.mjs --help   # the bundle the image ships
docker build -t frontier-fly .                               # the image itself
```

Progress goes to stderr and results to stdout, so `frontier-fly plan > woods.plan` works. If something does not
work, `frontier-fly doctor` says what and how to fix it.

## Errors and exit codes

The commands, options, accepted values, exit codes and JSON error fields below are stable API: they keep
working for the whole major version ([API.md](API.md)). The wording of messages and progress lines is not.

Every error prints what went wrong and a next step on stderr:

```text
$ frontier-fly plan --out results/woods.plan
frontier-fly: cannot write results/woods.plan: the folder results does not exist.
  next: Create it first (mkdir -p results) or write somewhere else.
```

| Code | Meaning |
| --- | --- |
| 0 | Done |
| 1 | A bug in frontier-fly (the message says where to report it; `FRONTIER_FLY_DEBUG=1` prints the stack trace) |
| 2 | Usage error: an unknown command, option, scenario, pilot or value. Nothing ran |
| 3 | This machine cannot run it: Node older than 22, no WebAssembly, a missing or damaged data file, an output file it cannot write, or a failed `doctor` check |

For scripts, `--json-errors` (or `FRONTIER_FLY_ERRORS=json`) prints the error as one JSON line instead:

```json
{"error":{"kind":"environment","exitCode":3,"message":"cannot write results/woods.plan: the folder results does not exist.","hint":"Create it first (mkdir -p results) or write somewhere else.","frontierFly":"1.5.0"}}
```

`kind` is `usage`, `environment`, `failure` or `internal`; `code` is added when Node gave one (`EACCES`, ...).

## Commands

### `crash-test`: find where a pilot fails

`frontier-fly crash-test [building file]` flies a pilot through the [crash test](CRASH_TEST.md)'s ten conditions and writes
`report.html`, `report.json` and `summary.md`. The building is any file `import` reads; without one, the test
generates 3, 10 or 30 (`--depth`), the same ones in every condition. It exits 0 when the verdict meets `--require`, 1 when it does not, and 2 when nothing could
be flown.

| Option | Default | |
| --- | --- | --- |
| `--pilot` | | Your `pilot.ts`, `.js` or `.py`, or a built-in id |
| `--drone` | `frontier-ducted` | A built-in id or a [drone file](DRONES.md) |
| `--depth` | `standard` | `quick` (30 flights), `standard` (100) or `thorough` (300) |
| `--compare` | | Fly this pilot on the same flights too, and show both |
| `--breaking` | | Also turn these conditions up until it crashes: `all`, or some of the ids `--help` lists ([BREAKING_POINTS.md](BREAKING_POINTS.md)) |
| `--breaking-flights` | `100` | Flights at each strength, 30 to 899 |
| `--out` | `crash-test-report` | Folder for the report |
| `--require` | `limits` | What exits 0: `limits` (anything but not ready), `passed` or `none` |
| `--replays` | `24` | Failed flights to keep replays of |
| `--jobs` | one per core | Flights at once |
| `--check` | | Fly a saved report's flights again and say whether they match |

```bash
frontier-fly crash-test office.dxf --pilot my-pilot.py --drone my-drone.json
```

### `mission`: fly the search-and-rescue mission

Takes off, sweeps the geofenced woods, finds the building, picks an opening and enters, searches the rooms,
flies home, and prints the after-action report (outcome, coverage, false clears, collisions, battery).

| Option | Default | |
| --- | --- | --- |
| `--scenario` | `cabin-day` | `cabin-day`, `compound-clear`, `backpack-night`, or `compound-occupied` (the clear sweep with a person inside, from the mission bench) |
| `--seed` | the scenario's | World seed; the scenarios' own seeds are the demo's |
| `--pilot` | `policy` | Indoor explorer: `policy` (the trained network under its lidar guard, with the planner as fallback), `sensor` (sensor-only planner), `oracle` (planner on the true floor plan, a reference), the `Quad` variants on the quadrotor airframe, and the `Loc` variants on the drone's own pose estimate |
| `--json` | | Report, phases, entries, collisions, battery and log as JSON |
| `--report` | | The report as Markdown |
| `--track` | | The flown track as CSV: `t,x,y,z,phase`, meters in the sim frame (x east, y north) |
| `--mcap` | | The flight log as MCAP, to open in Foxglove: the track, phases, log and buildings ([FORMATS.md](FORMATS.md#flight-logs-as-mcap)) |
| `--log` | | Print the mission log |

A marginal opening asks the operator to approve entry. Headless, the CLI approves, as the mission bench
does, and the report notes how many times it was asked. A mission takes 1 to 6 s of wall time.

### `bench`: score a pilot on FrontierBench

With `--track`, one of the eight scoreboard tracks: the same flights as `npm run bench:hard` (a unit test
checks they match `bench/results/hard/`), scored the way the scoreboard ranks them (what the camera saw; the
overwatch and integrity tracks by their own scores). Without it, the legacy v3 tasks and `npm run bench:score`
(checked against `bench/results/`). Pilots are the published baselines, the house planners and the shipped
policy. Submitting a pilot of your own goes through the repository; see [LEADERBOARD.md](LEADERBOARD.md#submit-an-entry).

```bash
frontier-fly bench --track hard --pilot planner-view --split test --limit 3   # a quick look
frontier-fly bench --track drift --pilot nbvp --split test --out nbvp-drift.json
```

| Option | Default | |
| --- | --- | --- |
| `--track` | | `hard`, `return`, `drift`, `sensor`, `drift-hard`, `overwatch`, `integrity`, `dynamic`; leave out for the legacy v3 tasks |
| `--pilot` | `planner` | `planner-view` (the view-first planner), `planner-tracker` (the mission planner), `info-gain`, `yamauchi`, `nbvp`, `rapid-frontier`, `boustrophedon`, `random-walk`, the other house planners, `policy`, `guarded`; `frontier-fly list` has them all. Or a pilot file of yours, `.py`, `.js` or `.ts` ([PILOTS.md](PILOTS.md)): it runs in the sandbox leaderboard entries run in. A `pilot.py` needs Python with numpy and gymnasium (`FRONTIER_FLY_PYTHON` picks which; the Docker image has none), a `.ts` a checkout |
| `--split` | `dev` | `dev` (20 flights a task) or `test` (30; on v3 also the 60 eval plans on `apartments`) |
| `--tasks` | all | Comma list of the track's tasks (`frontier-fly list` names them) |
| `--limit` | | First n flights of each task: a smoke run, marked `partial` and not comparable to the leaderboard |
| `--drone` | the default airframe | A built-in drone (`micro-whoop`, `heavy-inspector`, `crazyflie-21`) or a drone file ([DRONES.md](DRONES.md)). The result records the drone; anything but the default is not comparable to the leaderboard |
| `--out` | | The result JSON, in the leaderboard's shape ([bench-result.schema.json](../src/formats/bench-result.schema.json)) |
| `--csv` | | One row per flight as CSV ([FORMATS.md](FORMATS.md#flights-as-csv-and-json-lines)) |
| `--jsonl` | | One line per flight as JSON Lines |
| `--junit` | | A JUnit XML test report for CI: a test case per flight, failed on a crash or a missed return ([FORMATS.md](FORMATS.md#test-reports-as-junit-xml)) |
| `--fail-below` | | In the JUnit report, also fail a flight scoring under this share (0 to 1) |
| `--mcap` | | A folder: each flight's log as MCAP (pose, lidar, building, log), to open in Foxglove |

A Hard-track flight takes 1 to 3 s; a full test split (120 to 150 flights) takes a few minutes on one core.

### `convert`: results to CSV, JSON Lines or JUnit

Reads result JSON files (`bench --out`, anything in `bench/results/`, from any release) and writes their flights
as one table or one test report. With no output named, CSV goes to stdout. See [FORMATS.md](FORMATS.md).

```bash
frontier-fly convert --in bench/results/hard/planner-view.json,bench/results/hard/nbvp.json --csv hard.csv
frontier-fly convert --in run.json --junit report.xml --fail-below 0.6
```

| Option | Default | |
| --- | --- | --- |
| `--in` | | Result files, comma-separated (required) |
| `--csv`, `--jsonl`, `--junit` | CSV on stdout | Where to write each format |
| `--fail-below` | | As for `bench` |

### `plan`: export a QGroundControl plan

The woods coverage sweep the mission planner page exports, as a QGroundControl `.plan` for PX4 or ArduPilot;
see [QGC_EXPORT.md](QGC_EXPORT.md). `--seed` (4242), `--home` (`px4-sitl` or `ardupilot-sitl`), `--firmware`,
`--finish` (`rtl` or `land`), `--out`.

### `autopilot`: be the simulator for PX4 or ArduPilot

frontier-fly's motor-level quadrotor, flown by a real autopilot running in software (simulation only). With
`--firmware px4` it listens on TCP 4560 for PX4 SITL (airframe 10016); with `--firmware ardupilot` on UDP 9002 for
ArduPilot SITL started with `--model JSON`. `--seed` (4242) picks the woods under the route, `--home` the pad on the
globe, `--plan` takes both from an exported plan; `--port`, `--speed` (PX4 only), `--duration`, `--truth` and
`--json` as in [AUTOPILOTS.md](AUTOPILOTS.md#the-command). It exits 0 with a summary when the autopilot goes away,
and 3 if the port is taken.

```bash
frontier-fly autopilot --firmware ardupilot --seed 4242 --truth track.json
```

### `drone`: list or check drones

With no option, the built-in drones. With `--check <id or file>`, checks a drone file against
[drones/drone.schema.json](../drones/drone.schema.json) and a few physical rules, and prints what it flies like;
an invalid file exits 2 with every bad field named. See [DRONES.md](DRONES.md).

```bash
frontier-fly drone --check my-drone.json
frontier-fly bench --track hard --pilot planner-view --drone my-drone.json --limit 5
```

In Docker, mount the folder that holds the file: `-v "$PWD:/work"` and pass `--drone my-drone.json`.

### `import`: read your own floor plan

`frontier-fly import <file>` reads a GeoJSON, ASCII DXF, ROS occupancy map (`.yaml`; its image is read from
beside it, or name the `.pgm`/`.png` after it) or plan `.json`, turns it into a building, and prints the rooms,
size, doors and whether every room can be reached from the entrance. It exits 1 if the plan cannot be flown,
naming each problem, and 2 if the file cannot be read. `--out <file>` saves the plan as JSON, `--geojson <file>`
as GeoJSON to edit and import again, `--json` prints the summary as JSON. `--format` overrides the guess from the
file, `--resolution` sets the metres per pixel of a map image given without its `.yaml` (0.05), and
`--door-width` the narrowest gap read as a corridor when rooms are found from the walls (0.9). See
[BUILDINGS.md](BUILDINGS.md).

### `fly`: fly a pilot through your floor plan

`frontier-fly fly <file>` flies a pilot through any file `import` reads under the apartments task's rules and
prints the share of the reachable air it flew, the share of the floor its sensors swept, the crashes and why each
flight ended. `--pilot` (as for `bench`: a built-in id or a pilot file of yours; default `planner`), `--flights`
(3), `--seed` (1), `--lighting` (`day`), `--quad` (the quadrotor, whose sensor noise and dynamics each seed draws;
without it every seed flies the same flight), `--drone` (as for `bench`), `--out` (every
flight as bench results JSON). These are not leaderboard scores.

```bash
frontier-fly import office-map.yaml --out office.json
frontier-fly fly office.json --pilot planner-view --flights 5 --quad --out flights.json
frontier-fly fly office.json --pilot my_pilot/pilot.py --quad          # your own pilot (PILOTS.md)
```

In Docker, mount the folder that holds the plan: `-v "$PWD:/work"`.

### `ros`: fly a drone through ROS 2 (simulation only)

`frontier-fly ros [file]` connects to a rosbridge server (`--url`, default `ws://localhost:9090`) and flies one
drone on the simulator's clock: lidar, odometry, TF, a camera and the floor plan out as ROS 2 topics, `/cmd_vel`
and a reset service in. With no file it flies a FrontierBench task's building (`--task`, default `room`; `--seed`);
with a file, any building `import` reads (`--lighting`, `--quad`). `--drone` as for `bench`; `--pilot` flies a
bench pilot (or a pilot file) whenever `/cmd_vel` is quiet; `--map built` publishes only what the scan has seen so
far, which a frontier explorer needs, and `--scan-beams` sets how many beams `/scan` has; `--rate` (1 is real time, 0 as fast as it goes), `--duration` (simulated
seconds; default until Ctrl-C), `--namespace`, `--no-camera`. Exits 3 when no rosbridge answers. Topics, frames
and how CI checks it against ROS 2 Jazzy: [ROS2.md](ROS2.md).

```bash
ros2 launch rosbridge_server rosbridge_websocket_launch.xml &   # in ROS 2
frontier-fly ros --task hard --pilot planner
docker run --rm --network host ghcr.io/alexnieves-cs/frontier-fly ros   # the image, on the host's network
```

### `list`

Scenarios, mission pilots, bench pilots, the tasks of every track, and the built-in drones.

### `doctor`: check this machine

One line per check, each failure with its fix: Node.js (22 or newer), WebAssembly, the data files (the policy
network and the floor plans, each parsed), the physics engine, and whether the working folder takes output
files. Last, it flies one published FrontierBench flight (the sensor-only planner on the first `room` test seed)
and compares it field by field with `bench/results/planner.json`, so a pass means this machine flies the same
flights as the leaderboard, not only that it starts. Exits 0, or 3 if a check fails; `--json` prints the report.
CI runs it on the bundle and inside the Docker image.

```text
$ docker run --rm ghcr.io/alexnieves-cs/frontier-fly doctor
frontier-fly 1.5.0 doctor

  ok    Node.js           v22.23.5 (needs 22 or newer)
  ok    Machine           linux x64, 4 CPUs, 15.7 GB memory
  ok    WebAssembly       available (the physics engine needs it)
  ok    Data files        in /opt/frontier-fly/assets
  ok    Policy network    checkpoints/policy.bin: 1088 inputs, 4 outputs, 512x256 hidden
  ok    Floor plans       80 real floor plans
  ok    Physics engine    Rapier started in 25 ms
  ok    Reference flight  planner on room, seed 82001: 95.1% in 920 steps, identical to the published result (481 ms)
  ok    Output folder     /work is writable

All 9 checks passed: this machine can run every frontier-fly command.
```

The Python package has its own: `python -m frontierfly.doctor` (see [python/README.md](../python/README.md)).

## What is in the image

`node:22-bookworm-slim`, plus `/opt/frontier-fly/`: the bundled CLI (`frontier-fly.mjs`, about 3 MB), the
actor-only shipped policy, the published flight `doctor` compares against, the Swiss Dwellings floor-plan set (CC BY 4.0, see [REAL_PLANS.md](REAL_PLANS.md)),
and the licenses of everything bundled (`BUNDLED.txt` lists the npm packages: Rapier, Apache-2.0). It runs as
the unprivileged `node` user. Images are tagged `latest` (main), `sha-<commit>`, and the version of each
release tag; see [RELEASING.md](RELEASING.md).
