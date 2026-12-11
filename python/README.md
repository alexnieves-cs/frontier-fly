# frontierfly: frontier-fly for Python

A Gymnasium environment for frontier-fly's indoor task (a drone exploring an
unknown building with lidar) and a scorer for **FrontierBench**, the benchmark
the [frontier-fly report](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/REPORT.md)
uses. The simulator is the same TypeScript code the [live demo](https://alexnieves-cs.github.io/frontier-fly/)
runs. It is bundled into one Node script, so Python flies exactly the same physics,
sensors and buildings: the test suite checks that Python's FrontierBench flights
are bit-identical to the committed leaderboard.

## Install

You need Python 3.10+ and Node.js 22+ on `PATH`. Nothing from npm is needed at run time.

`frontierfly` is not on PyPI yet, so install it from a checkout of the repository:

```bash
git clone https://github.com/alexnieves-cs/frontier-fly && cd frontier-fly
npm ci && npm run build:py      # bundles the simulator into python/frontierfly/_server/
pip install -e python           # or: pip install ./python
```

Each CI run also builds the wheel (the `python-dist` artifact of the
[pypi workflow](https://github.com/alexnieves-cs/frontier-fly/actions/workflows/pypi.yml)), which installs
with `pip install frontierfly-*.whl`. Once the package is published, `pip install frontierfly` will work too.

Check the install with `python -m frontierfly.doctor` (`--json` for a report). It checks Python, numpy and
gymnasium, Node.js, the bundled simulator, starts it, steps an env, and flies one published FrontierBench flight
to compare it with the leaderboard's copy; each failure comes with its fix. It exits 3 if a check fails.
Errors from the simulator process (`frontierfly.BridgeError`) also say what to do next.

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

Each env runs its own Node process, so `gym.vector.AsyncVectorEnv` spreads over
cores. On a 4-core cloud runner one env steps about 2,600 times a second with
random actions, and four async envs together about 2,500.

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

Every env and scorer takes `drone=`: a built-in id (`micro-whoop`, `heavy-inspector`),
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
result = building.fly("plan.dxf", "planner-view", flights=5, drone="micro-whoop")
env = frontierfly.make(None, building="plan.geojson")
```

## Stability

What this package promises to keep working is listed in [docs/API.md](../docs/API.md): the env, `evaluate`,
`frontierfly.obs`, the pilot interface `frontierfly.pilot` and the command-line options are stable; the pilot
hooks on the env (`sensor_frame`, `pilot_frame`, `pilot_action`, `step_pilot`, `bench_reset`) are experimental.

## Tests

```bash
npm run test:py      # builds the bundle, then runs python/tests with pytest
```

## Licenses

Code: MIT. The bundled simulator includes [Rapier](https://rapier.rs) (Apache-2.0);
both license texts ship in `frontierfly/_server/`. The real apartment plans
(`_server/assets/plans/swiss-dwellings.json`) are from
[Swiss Dwellings v3.0.0](https://zenodo.org/records/7788422) by Archilyse AG,
doi:10.5281/zenodo.7788422, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/);
the changes are recorded in the file and in [`docs/REAL_PLANS.md`](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/REAL_PLANS.md).
