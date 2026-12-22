# frontierfly: frontier-fly for Python

A [crash test](#crash-test) for indoor drone pilots, which reports where and why yours fails, in simulation.
With it come a Gymnasium environment for the same task (a drone exploring an unknown building
with lidar) and a scorer for **FrontierBench**, the benchmark
the [frontier-fly report](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/REPORT.md)
uses. The simulator is the same TypeScript code the [live demo](https://alexnieves-cs.github.io/frontier-fly/)
runs. It is bundled into one Node script, so Python flies exactly the same physics,
sensors and buildings: the test suite checks that Python's FrontierBench flights
are bit-identical to the committed leaderboard.

## Install

One command, nothing to install first (Python 3.10+ on Linux, macOS or Windows, x86-64 or ARM):

```bash
pip install frontierfly --extra-index-url https://alexnieves-cs.github.io/frontier-fly/pip/simple/
```

The package is not on PyPI yet, so it comes from a pip index on the project site, rebuilt from `main` on every
deploy (each GitHub release also attaches the wheel). The simulator is bundled in the wheel, and Node.js itself, which
runs it, comes from PyPI as the `nodejs-wheel-binaries` dependency: no separate Node.js, npm or clone. On a platform
that dependency has no wheel for, the package uses `node` on `PATH` (Node.js 22+) or `FRONTIERFLY_NODE`.

Two notes on `--extra-index-url`: pip takes the highest version of `frontierfly` across both indexes, so until the
name is registered on PyPI, someone else could publish a higher one there; pin it (`frontierfly==1.5.0`) or check the
sha256 the index lists if that matters to you. To use this index alone for frontierfly, `pip download` the wheel from
`https://alexnieves-cs.github.io/frontier-fly/pip/simple/frontierfly/` and `pip install` the file.

From a checkout instead (to change the simulator):

```bash
git clone https://github.com/alexnieves-cs/frontier-fly && cd frontier-fly
npm ci && npm run build:py      # bundles the simulator into python/frontierfly/_server/
pip install -e python
```

Check the install with `python -m frontierfly.doctor` (`--json` for a report). It checks Python, numpy and
gymnasium, which Node.js it runs on and where that came from, the bundled simulator, starts it, steps an env, and
flies one published FrontierBench flight to compare it with the leaderboard's copy; each failure comes with its fix.
It exits 3 if a check fails. Errors from the simulator process (`frontierfly.BridgeError`) also say what to do next.

## From a terminal

```bash
frontierfly crash-test office.dxf --pilot my_pilot/pilot.py   # where and why your pilot fails
frontierfly check office.dxf                                  # read your floor plan: can it be flown?
frontierfly drone --new my-drone.json                         # a complete drone file to edit
frontierfly drone my-drone.json                               # check it
frontierfly fly office.dxf --pilot my_pilot/pilot.py --drone my-drone.json --quad
frontierfly bench --track hard --pilot my_pilot/pilot.py --split dev
```

`python -m frontierfly <command>` is the same. A mistake prints one message and a next step; the exit code is 1 for
an error in the pilot, 2 for a bad option or file and 3 for a machine that cannot run it.

## Train

```python
import gymnasium as gym
import frontierfly

env = gym.make("FrontierFly-hard-v0")
obs, info = env.reset(seed=0)            # seed n = building n (same layout, lighting, noise)
for _ in range(1000):
    obs, reward, terminated, truncated, info = env.step(env.action_space.sample())
    if terminated or truncated:
        obs, info = env.reset()
env.close()
```

| | |
| --- | --- |
| Observation | `Box(1088,)` float32: 32 + 8 lidar rays, IMU, a frontier navigation block, four 16x16 egocentric maps. Layout: [`OBS_LAYOUT.md`](https://github.com/alexnieves-cs/frontier-fly/blob/main/src/sim/OBS_LAYOUT.md); index it by name with `frontierfly.obs`. |
| Action | `Box(4,)` in [-1, 1]: forward, left, up, yaw rate, scaled to the task's speed cap, 1 m/s and 90 deg/s. 20 steps per second. |
| Reward | New flown volume, new rooms and floors, progress toward the nearest frontier; penalties for impacts, contact, jerky actions and circling (`src/sim/reward.ts`). |
| Terminated | 95% of the reachable volume flown, too many collisions, or out of the building. |
| Truncated | Stalled (500 steps without new volume) or out of time. |
| `info` | `coverage`, `collisions`, `floor`, `success`, `energy_wh`, `new_room`, `new_floor`. |

Registered ids are the FrontierBench tasks: `FrontierFly-room-v0` (one room),
`-hard-v0` (rooms, hallways, loops), `-dark-v0` (lights off), `-fast-v0` (4 m/s),
`-floors-v0` (several floors joined by shafts) and `-quad-v0` (a quadrotor with
randomized dynamics and noise). `FrontierFly-custom-v0` takes your own settings:

```python
env = frontierfly.make(None, stage=4, lighting="night-dark", dynamics="quad", speed=1.5, dr=0.5)
```

### Many envs at once

`gym.make_vec` builds `frontierfly.FrontierFlyVectorEnv`, which holds the whole batch in a few Node processes
(one per core by default, `workers=` to choose) and steps each process's share in one message, all processes at
once. Env `i` of a batch reset with `seed=s` flies exactly the single env's building `s + i`, and episodes restart
the way Gymnasium's own vector envs do (the step after an end returns the new building's first observation).

```python
envs = gym.make_vec("FrontierFly-hard-v0", num_envs=16)       # or frontierfly.make_vec("hard", 16)
obs, infos = envs.reset(seed=0)                               # obs: (16, 1088)
obs, rewards, terminated, truncated, infos = envs.step(envs.action_space.sample())
labels = envs.pilot_actions("planner-view")                  # (16, 4) imitation labels, one round trip
```

On a 4-core cloud container with random actions, 16 batched envs step about 5,300 times a second in all; the
same 16 under `gym.vector.AsyncVectorEnv` (`vectorization_mode="async"`, one Python and one Node process per env)
about 1,600, and one plain env about 2,600.

[`examples/train_imitation.py`](https://github.com/alexnieves-cs/frontier-fly/blob/main/python/examples/train_imitation.py)
trains a pilot with nothing but numpy (DAgger from the view-first planner on a 8-env batch) in about 15 seconds: on
8 held-out one-room buildings the student flies 32% of the room in 1,000 steps, random actions 14%, the planner 95%.
It is a working start, not a strong pilot.

The [cookbook](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/COOKBOOK.md) has short recipes for the
libraries people train with: PPO with Stable-Baselines3 or plain PyTorch on the vector env, a CNN over the maps,
curricula, PettingZoo teams, Minari datasets, ONNX export, your own drone and building. CI runs every one.

### Drone teams

`frontierfly.make_team` puts several drones in one building, with the
[PettingZoo](https://pettingzoo.farama.org) parallel API (it does not need PettingZoo installed):

```python
team = frontierfly.make_team("hard", drones=3)
obs, infos = team.reset(seed=0)                               # {"drone_0": (1088,), "drone_1": ..., ...}
while team.agents:
    obs, rewards, terminated, truncated, infos = team.step({a: team.action_space(a).sample() for a in team.agents})
print(team.state()["team_coverage"], team.state()["drone_contacts"])
```

Each drone has the single env's observation, action and reward (its own lidar, its own map). The team's result is
the union: `team_coverage`, and `team_new` in each step's infos (what the team gained that step) to build a shared
reward from. Drones launch from the entry one at a time, `launch_gap=20` steps apart as in the team study, and a drone
not launched yet ignores its action. A drone leaves `agents` when its own flight ends (crash, out of the building);
the team's episode ends for everyone at 95% team coverage (terminated) or out of time (truncated). Drones do not
block each other's lidar or bodies, so `drone_contacts` counts the steps two were closer than 0.35 m.

`team.step_pilot("planner-view")` flies every drone with a built-in pilot. Those pilots do not share maps, so three
of them from the same entry fly the same path and add nothing over one: splitting the building is the problem the
team API is for. (The radio, shared maps and frontier claims of the team study, `src/team`, are not part of it yet.)

### Type hints

The package ships `py.typed` and passes `mypy --strict` (CI checks it), so editors and type checkers see the
spaces, return types and the drone file type.

### Built-in pilots and imitation data

The repository's baselines run inside the simulator (`env.pilots` lists them):
`planner-view` (the view-first planner, the strongest), `learned-view` (it with a
goal picker trained by PPO), `planner` and `planner-tracker` (the sensor-only
frontier planner, plain and with the quadrotor tracker), the published methods
`yamauchi`, `nbvp`, `info-gain`, `rapid-frontier` and `boustrophedon`,
`random-walk`, `waypoint`, `heuristic` (lidar wall-follower), `policy` (the
shipped DAgger + PPO network) and `guarded` (that network under the lidar safety
filter).

```python
env.step_pilot("planner")          # the planner flies one step; info["action"] is what it chose
env.pilot_action("planner")        # the action it would take now, as a label
env.sensor_frame()                 # pose, lidar in meters, seen/visited voxel grids
```

[`examples/collect_demos.py`](https://github.com/alexnieves-cs/frontier-fly/blob/main/python/examples/collect_demos.py) writes a behavior-cloning
dataset from the planner's flights.

## Benchmark

FrontierBench v3 is 7 frozen tasks with fixed seeds: a dev split (tune freely) and a
test split (score once). The score is mean flown coverage over tasks; `safeShare`
is the share of flights that touched nothing. Current standings are in
[`docs/LEADERBOARD.md`](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/LEADERBOARD.md).

```bash
python -m frontierfly.bench --pilot planner --split dev
python -m frontierfly.bench --policy my_module:MyPolicy --split test --out result.json
```

### FrontierBench Hard scoreboard tracks

`--track` (or `evaluate(..., track=...)`) scores one of the eight harder tracks of the
[scoreboard](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/LEADERBOARD.md#frontierbench-hard),
the same flights as `npm run cli -- bench --track` (the test suite checks they match
`bench/results/hard*` bit for bit). Each has its own dev and test seeds.

| Track | What it asks | Ranked by |
| --- | --- | --- |
| `hard` | 40 x 40 m buildings in 120 s, 30 s sprints, the quadrotor in the dark, several floors | `cameraScore` |
| `return` | the same, and back within 1.5 m of take-off or the flight scores 0 | `cameraScore` |
| `drift` | return flights on the drone's own pose estimate, never the truth | `cameraScore` |
| `sensor` | drift flights with a dead lidar sector, a dead flow sensor, sparse lidar, or failures mid-flight | `cameraScore` |
| `drift-hard` | drift flights with a short-range time-of-flight ring (24 beams to 4 m), up to 240 s | `cameraScore` |
| `overwatch` | find a lost person and keep them in the camera's view from at least 2 m | `watchScore` |
| `integrity` | drift flights where the pilot reports a protection level each step | `integrityScore` |
| `dynamic` | people walking and doors shutting mid-flight | `cameraScore` |

`cameraScore` is the share of the building a forward 90° camera had within 3 m,
so a pilot has to turn to look. `python -m frontierfly.bench --list-tracks` prints
every track's tasks.

```bash
python -m frontierfly.bench --track hard --pilot planner-view --split dev
python -m frontierfly.bench --track return --policy my_module:MyPolicy --split dev --tasks return-sprint
```

On drift tracks `env.sensor_frame()` gives the onboard estimate (`estimated` is
True, `health` is the estimator's report); on overwatch it carries the camera's
`person` sighting. An integrity pilot reports its level with a
`protection_level()` method, or `env.step(action, protection_level=r)`.

```python
from frontierfly.bench import evaluate

result = evaluate(lambda obs: my_net(obs), split="dev", tasks=["room", "hard"])
print(result["score"], result["safeShare"], result["tasks"]["hard"])
```

A policy is a callable `policy(obs) -> action`, or an object with
`act(obs, env)` and an optional `reset(info, env)`; `env.sensor_frame()` gives it
what a bench pilot may see besides the observation (never the floor plan).
[`examples/waypoint_pilot.py`](https://github.com/alexnieves-cs/frontier-fly/blob/main/python/examples/waypoint_pilot.py) ports the TypeScript
`waypoint` baseline to Python and scores identically.

### Leaderboard entries in Python

A leaderboard entry can be written in Python against `frontierfly.pilot`, the same pilot interface the
TypeScript entries use ([docs/PILOTS.md](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/PILOTS.md)):
subclass `Pilot`, implement `reset(ctx)` and `act(obs, frame)`, and put a `make_pilot()` function in
`bench/entries/<name>/pilot.py`. CI re-scores it from that file in a sandboxed Python process.

```python
from frontierfly.pilot import Pilot

class MyPilot(Pilot):
    name = "My pilot"

    def act(self, obs, frame):          # frame: pose, lidar, seen/visited voxels; never the floor plan
        return [0.5, 0.0, 0.0, 0.2]

def make_pilot():
    return MyPilot()
```

```bash
python -m frontierfly.bench --entry bench/entries/<name>/pilot.py --split dev
```

[`bench/entries/example-python`](https://github.com/alexnieves-cs/frontier-fly/tree/main/bench/entries/example-python)
is a complete entry; its test flights match its TypeScript twin's bit for bit.

### Your own drone

Every env and scorer takes `drone=`: a built-in id (`micro-whoop`, `heavy-inspector`, `crazyflie-21`),
the path of a drone file, or the file as a dict. Its size, limits, sensors, faults and
quadrotor physics replace the default airframe's; flights on any drone but the default
record its id and are comparisons, not leaderboard scores. The fields are explained in
[`docs/DRONES.md`](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/DRONES.md).

```python
env = frontierfly.make("hard", drone="my-drone.json")
result = evaluate("planner-view", "dev", ["sprint"], track="hard", drone="micro-whoop")
```

```bash
python -m frontierfly.bench --track hard --pilot planner-view --drone my-drone.json --max-flights 5
```

### Your own building

`frontierfly.building` reads a floor plan (GeoJSON, ASCII DXF, a ROS map `.yaml` with its
PGM or PNG beside it, or a plan `.json`), checks that every room can be reached, and flies
it. An env made with `building=` flies that building on every reset; `building_reset`
starts a scored flight under the apartments task's rules. These are not leaderboard
scores. Formats and limits: [`docs/BUILDINGS.md`](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/BUILDINGS.md).

```python
from frontierfly import building

info = building.check("map.yaml")        # rooms, size, reachable, problems, warnings, plan
result = building.fly("plan.dxf", "planner-view", flights=5, quad=True, drone="micro-whoop")
mine = building.fly("plan.dxf", "my_pilot/pilot.py", flights=5, quad=True)      # or a frontierfly.Pilot object
env = frontierfly.make(None, building="plan.geojson")
```

## Crash test

`frontierfly.lab` puts your pilot, your drone and your building through the crash test: ten conditions (calm, lights
off, a draught, people walking, doors closing, its own drifting position, a lidar sector failing, a dead flow sensor,
a weak motor, several at once) on the same buildings and seeds. The report says whether the pilot is ready, what
breaks it, why, and what to fix first.

```python
from frontierfly import lab
from frontierfly.pilot import Pilot

class MyPilot(Pilot):
    name = "my planner"

    def act(self, obs, frame):          # frame: pose, lidar, the voxels seen so far
        return [0.3, 0, 0, 0.2]         # forward, left, up, yaw rate, each in [-1, 1]

report = lab.crash_test(MyPilot, drone="my-drone.json", building="office.dxf", log=print)
print(report)                           # the verdict and the table behind it
report.verdict                          # "not-ready", "limits", "passed" or "unproven" (too few flights)
report.save("report.html")              # one page with replays, to share; .json for CI
lab.load_report("report.html")          # opens either again and checks it
```

Leave out `drone` for the default airframe and `building` for a new generated building per seed. `depth` is `"quick"`
(30 flights), `"standard"` (100) or `"thorough"` (300); a pass needs at least 60. `compare="planner-view"` flies a
built-in pilot on the same flights, which tells a hard building from a weak pilot. Pass the class, not an object, and
the flights run in parallel. The engine, the flights and the verdict rules are the ones the rest of frontier-fly
uses: the tests fly a Python pilot and its built-in TypeScript twin and require the same report. What the conditions and
the verdict mean is in [docs/CRASH_TEST.md](../docs/CRASH_TEST.md).

To learn how much of a condition the pilot takes, not only whether it passed, name it:

```python
report = lab.crash_test(MyPilot, breaking=["draught", "weak-motor"])   # or "all"
for point in report.breaking:
    print(point["label"], point["summary"])   # "Holds to about a 2.1 m/s draught. Shown to hold at ..."
```

Each condition is turned up until the pilot crashes, up to 800 more flights each at the default
`breaking_flights=100`. The limits are the ones `frontier-fly crash-test --breaking` finds, and they are in the saved report too
([docs/BREAKING_POINTS.md](../docs/BREAKING_POINTS.md)).

From a shell or a CI job, with a `pilot.py` that defines `make_pilot()` (exit code 1 when it is not ready or
raised an error, 2 for a usage error, 3 when this machine cannot run it):

```bash
python -m frontierfly crash-test office.dxf --pilot pilot.py --drone my-drone.json
```

It writes `report.html`, `report.json` and `summary.md` into `crash-test-report/`, and takes the same `--depth`,
`--compare`, `--breaking`, `--require` and `--jobs` as `frontier-fly crash-test`.

Every flight is simulated. The verdict is about this test, not a safety certificate.

## Stability

What this package promises to keep working is listed in [docs/API.md](../docs/API.md): the env, `evaluate`,
`frontierfly.obs`, the pilot interface `frontierfly.pilot` and the command-line options are stable; the pilot
hooks on the env (`sensor_frame`, `pilot_frame`, `pilot_action`, `step_pilot`, `bench_reset`) are experimental, and so are
the vector env (`frontierfly.vector`), the team API (`frontierfly.team`) and the crash test (`frontierfly.lab`), which are new.

## Tests

```bash
npm run test:py      # builds the bundle, then runs python/tests with pytest
```

## Licenses

Code: MIT. The bundled simulator includes [Rapier](https://rapier.rs) (Apache-2.0);
both license texts ship in `frontierfly/_server/`. Node.js (MIT, with its bundled libraries' permissive licenses)
comes from the separate `nodejs-wheel-binaries` package. The real apartment plans
(`_server/assets/plans/swiss-dwellings.json`) are from
[Swiss Dwellings v3.0.0](https://zenodo.org/records/7788422) by Archilyse AG,
doi:10.5281/zenodo.7788422, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/);
the changes are recorded in the file and in [`docs/REAL_PLANS.md`](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/REAL_PLANS.md).
