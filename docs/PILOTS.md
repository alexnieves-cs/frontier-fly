# Pilot interface

A pilot is the code that flies the drone on FrontierBench: it is handed what the drone senses and answers with
a command, twenty times a second. This page is the contract a pilot is written against. It is one contract in
two languages, TypeScript and Python, and a pilot in either language can enter the
[leaderboard](LEADERBOARD.md#submit-an-entry): CI re-scores both from their code, in a sandbox, on the same
flights.

This is version 1 of the interface (`PILOT_API_VERSION = 1` in Python). It is part of the stable API
([API.md](API.md)): a pilot written for it keeps working through every 2.x release.

## The contract

A pilot has a name and three methods. The scorer calls them in this order on every flight:

| Call | When | TypeScript ([`src/bench/pilot.ts`](../src/bench/pilot.ts)) | Python ([`frontierfly.pilot`](../python/frontierfly/pilot.py)) |
| --- | --- | --- | --- |
| reset | once, before the first step | `reset(ctx: BenchContext): void` | `reset(self, ctx: Context) -> None` |
| act | every 50 ms step | `act(obs: Float32Array, frame: SensorFrame): Float32Array` | `act(self, obs: np.ndarray, frame: SensorFrame) -> Sequence[float]` |
| protection level | after each act, optional | `protectionLevel?(): number` | `protection_level(self) -> float` |

**The context** says what kind of flight this is: `speedH` / `speed_h` (m/s a full horizontal command asks
for), `maxSteps` / `max_steps`, `dynamics` (`kinematic` or `quad`), and four flags that are true only on the
tasks that need them: `home` (a return task: be back where you took off when time runs out), `person` (an
overwatch task: the frame carries the camera's sighting of a lost person), `stairs` (a multi-floor task with the
shared stair supervisor) and `dynamic` (people walk through the building and doors may shut). On a flight with a drone file other than the
default airframe ([DRONES.md](DRONES.md)), `drone` gives its id, collision radius, lidar range and what a full
vertical and yaw command ask for (Python: `DroneInfo`); it is absent on the default airframe.

**The observation** is the 1088-float vector of [OBS_LAYOUT.md](../src/sim/OBS_LAYOUT.md) (observation v2):
lidar, attitude, velocity, the local map and the frontier waypoint. Index it by name: `OBS` in TypeScript,
`frontierfly.obs` in Python.

**The sensor frame** is what else the drone may sense. It never holds the floor plan.

| Field | TypeScript | Python | What |
| --- | --- | --- | --- |
| seen | `seen: Uint8Array` | `seen: np.ndarray` (uint8) | Free space the lidar has swept, one byte per 0.5 m voxel, flat in the layout `f * vw * vd + vy * vw + vx` |
| visited | `visited` | `visited` | Voxels the drone's centre has flown through, same layout |
| occupied | `occupied?` | `occupied` (None when absent) | Voxels a lidar return landed in, on tasks that provide it |
| grid size | `vw`, `vd`, `floors`, `floorHeight` | `vw`, `vd`, `floors`, `floor_height` | Voxel grid width, depth and floors; floor height in metres. Python's `frame.grid("seen")` reshapes to `floors x vd x vw` |
| pose | `pos`, `yaw` | `pos`, `yaw` | Metres and radians, world frame; on drift tasks, the onboard estimate |
| lidar | `lidar` | `lidar` (float64) | Horizontal ranges in metres, ray i at yaw + i * 2π / n; the maximum range means no return. Sensor noise can bring a ray that met nothing a little under it, so treat the last 0.15 m of the range as "nothing there", not as a wall |
| alt | `alt` | `alt` | Distance to whatever is below, metres |
| vel | `vel?` | `vel` (None when absent) | Measured horizontal velocity, world frame, m/s |
| person | `person?` (absent, `null` or a sighting) | `person`, `has_person` | Overwatch tasks: the sighting this step (`pos`, `range`, `bearing`) or none in view |
| health | `health?` | `health` (None when absent) | Drift tasks: the pose estimator's own report (`ok`, `sigmaM` / `sigma_m`, `sigmaMapM` / `sigma_map_m`, `sigmaYawRad` / `sigma_yaw_rad`, `state`) |

Treat the frame as read-only: the scorer reuses its arrays from step to step.

**The action** is four numbers, each in [-1, 1]: forward, left, up and yaw rate, scaled by the task's speed cap.
Python's numbers are rounded to float32, exactly as a TypeScript `Float32Array` holds them.

**The protection level** matters only on the integrity track: after each step, the horizontal radius in metres
the pilot claims holds its true position, or infinity when it does not trust its pose. A pilot without the
method claims 0 on every step, a pose taken as exact. The Python base class returns 0.

## A pilot in each language

TypeScript, `bench/entries/<name>/pilot.ts`, default export a factory:

```ts
import type { BenchPilotFactory } from 'frontier-fly';
import { OBS } from 'frontier-fly';

const factory: BenchPilotFactory = () => ({
  name: 'My pilot',
  reset() {},
  act(obs) {
    return new Float32Array([obs[OBS.wpDir]! * 0.9, obs[OBS.wpDir + 1]! * 0.75, 0, 0]);
  },
});
export default factory;
```

Python, `bench/entries/<name>/pilot.py`, a `make_pilot()` function:

```python
from frontierfly import obs as O
from frontierfly.pilot import Context, Pilot, SensorFrame


class MyPilot(Pilot):
    name = "My pilot"

    def reset(self, ctx: Context) -> None:
        pass

    def act(self, obs, frame: SensorFrame):
        fx, fy = obs[O.WP_DIR]
        return [fx * 0.9, fy * 0.75, 0, 0]


def make_pilot() -> Pilot:
    return MyPilot()
```

A Python pilot may import numpy, anything in the `frontierfly` package and files in its own folder (the folder is
first on `sys.path`, so weights and helper modules can sit next to `pilot.py`).

[`bench/entries/example-python`](../bench/entries/example-python) is a complete Python entry: the TypeScript
waypoint baseline ported line by line. Its 240 test flights are bit for bit those of its twin
(`bench/results/waypoint.json`), and CI checks that whenever the pilot plumbing changes.

## Scoring a pilot

The same command scores either language, and runs the pilot in the same sandbox CI uses:

```bash
npm run bench:score -- --pilot bench/entries/<name>/pilot.py --split dev
npm run bench:score -- --pilot bench/entries/<name>/pilot.ts --split dev
```

A Python pilot needs a Python 3.10+ with numpy and gymnasium (`pip install numpy gymnasium`, or
`pip install -e python`). The scorer runs `python3` (`python` on Windows); set `FRONTIER_FLY_PYTHON` to use
another interpreter, a virtualenv's for example.

To fly your pilot through your own building, on your own drone:

```bash
python -m frontierfly fly office.dxf --pilot my_pilot/pilot.py --drone my-drone.json --quad     # pip install only
frontier-fly fly office.dxf --pilot my_pilot/pilot.py --drone my-drone.json --quad              # the CLI, same sandbox as above
```

The CLI's `bench`, `fly` and `ros` take the same `--pilot <file>`: `.py`, `.js` or `.mjs` anywhere, `.ts` from a
checkout. The Docker image has no Python, so a `pilot.py` needs the pip package or a checkout.

From Python alone, without the repository's Node tools, `python -m frontierfly.bench --entry
bench/entries/<name>/pilot.py --split dev` (or `evaluate(load_pilot(path), "dev")`) flies the same flights
through the Python package's bundled simulator and feeds the pilot the same context and frames. Its tests check
that the example entry flies its twin's test flights there too.

## The sandbox

The pilot never runs in the scorer's process. A TypeScript pilot runs in a worker thread; a Python pilot runs in
a child process (`python -I`, so no `PYTHONPATH` or user site-packages) that a worker thread drives
([`scripts/bench/sandbox.ts`](../scripts/bench/sandbox.ts),
[`pilot-worker-py.mjs`](../scripts/bench/pilot-worker-py.mjs),
[`frontierfly/_host.py`](../python/frontierfly/_host.py)). Either way:

- the pilot gets a copy of the context, observation and frame, and hands back four numbers and a protection
  level. It cannot reach the simulator, the building it is flying, the scorer's objects or its code;
- it sees no environment variables beyond `PATH`, so no tokens or CI secrets;
- it gets 120 s to load and 30 s for any one step, and a Python pilot is capped at 4 GB of address space
  where the platform allows it; a pilot that throws, hangs or exits fails the run.

What it does not stop: a pilot can still read files and open network connections, and the test seeds are public,
so a pilot could be written around answers worked out offline. A maintainer reads every entry's code before it is
merged, and an entry built that way is refused.

## The blind test

The same pilot file can enter the [blind test](BLIND_TEST.md), which flies it in a container of its own, in buildings
drawn after its code is fixed.

## Wire format (Python)

The scorer and a Python pilot talk over the child's stdin and stdout. Everything the pilot prints goes to stderr.
Each message is a little-endian `u32` byte count, then that many bytes: a `u8` kind and its body. Wire version 1.

| Kind | Direction | Body |
| --- | --- | --- |
| 1 INIT | scorer to pilot | JSON: `wire` (1), `meta` (the name to index map of the meta block), `metaLen`, `healthStates` |
| 10 READY | pilot to scorer | JSON: `wire`, `pilotApi`, `name` |
| 2 RESET | scorer to pilot | The meta block (`metaLen` float64): speed, steps, dynamics and the four context flags |
| 12 DONE | pilot to scorer | empty |
| 3 ACT | scorer to pilot | The meta block, the observation (float32), the lidar (float64), then each voxel grid: `u8` mode, 0 unchanged, 1 whole (one byte a voxel), 2 changes (`u32` count, that many `u32` indices, that many `u8` values) |
| 13 ACTION | pilot to scorer | Four float32 actions, then the protection level as float64 (NaN for none) |
| 11 ERROR | pilot to scorer | UTF-8 text, then the pilot exits |
| 4 QUIT | scorer to pilot | empty |

Grids are sent whole at the start of each flight and then as changes, so a step costs a few hundred bytes. The
meta block is the scorer's own step record (`META` in `sandbox.ts`), which keeps every number bit-exact: floats
cross as float64, never through decimal text.

## Versions

The interface version changes only in a major release. Adding an optional context flag or frame field is not a
change of version: a pilot that does not read it flies as before. A new wire version needs a matching scorer and
host, and both ship together, so it is not visible to a pilot.
