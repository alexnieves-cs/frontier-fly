<!-- tutorial: needs=python timeout=900 -->
# Evaluate your planner in 10 minutes

You have a drone planner, or an idea for one, and you want to know how good it is at exploring a building it
has never seen. In this tutorial you install frontierfly with pip, score a strong built-in planner as a
reference, write a planner of your own as a FrontierBench pilot, score it on the same flights, and read the
comparison flight by flight to find out what to fix. Then you fix it and measure again.

You need Python 3.10 or newer on Linux, macOS or Windows, and nothing else: no clone, no Node.js, no GPU. The
commands are for a bash or zsh shell. Everything here is simulation: a good score says how your planner explores
simulated buildings, not that it is safe to fly ([INTENDED_USE.md](../INTENDED_USE.md)).

## 1. Install

Make a folder for the tutorial and a virtual environment in it, then install the package from the project's
pip index (it is not on PyPI yet):

```bash
python3 -m venv .venv
. .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install frontierfly --extra-index-url https://alexnieves-cs.github.io/frontier-fly/pip/simple/
```

The simulator is the same TypeScript code the [live site](https://alexnieves-cs.github.io/frontier-fly/) runs,
bundled into the wheel, and Node.js comes with it from PyPI. Check that this machine can run it:

```bash
python -m frontierfly.doctor
```

```text output
ok    Reference flight  planner on room, seed 82001: 95.1% in 920 steps, identical to the published result
All 8 checks passed: this machine can run frontierfly.
```

The last check flies one published flight and compares it with the leaderboard's copy bit for bit. If anything
fails, the line says how to fix it.

## 2. Score a reference

FrontierBench flies a pilot through a fixed list of buildings, with fixed seeds, so two pilots can be compared
flight by flight. Each task has a **dev** split to work on as often as you like and a **test** split to score
once at the end. Start with two tasks: `room` (one furnished room) and `hard` (rooms, hallways and loops), 20
dev buildings each, and the view-first planner, the strongest built-in pilot:

```bash
python -m frontierfly.bench --pilot planner-view --split dev --tasks room,hard --out planner-view.json
```

```text output
room: 95.1% over 20 flights, 0 crashed
hard: 62.3% over 20 flights, 0 crashed
planner-view: score 78.7%, 100% of flights touched nothing
```

A task's number is its **flown coverage**: the share of the building's reachable air the drone flew through
before time ran out, averaged over the task's flights. A flight **crashed** if the drone hit something
at more than 0.5 m/s. The score is the mean over tasks. It takes about a minute (the numbers on your machine are the same to the
last digit: every flight is deterministic).

## 3. Write your planner as a pilot

A pilot is a Python class with a `reset` and an `act` method. Twenty times a second, `act` gets the drone's
observation (1088 numbers: lidar, attitude, velocity, local maps and a frontier waypoint) and a sensor frame
(pose, lidar in metres, the voxels seen so far; never the floor plan), and returns four numbers in [-1, 1]:
forward, left, up and yaw rate. [PILOTS.md](../PILOTS.md) is the whole contract.

A first planner: turn toward the frontier waypoint the observation hands you and fly at it, holding one metre
above the floor. Save this as `my_pilot/pilot.py`:

```python file=my_pilot/pilot.py
"""My planner: chase the frontier waypoint."""

import math

import numpy as np

from frontierfly import obs as O
from frontierfly.pilot import Context, Pilot, SensorFrame


class MyPilot(Pilot):
    name = "My planner"

    def reset(self, ctx: Context) -> None:
        pass  # called before each flight; ctx says the task's speed cap, step budget and dynamics

    def act(self, obs: np.ndarray, frame: SensorFrame) -> list[float]:
        up = float(np.clip((1 - obs[O.ALT] * O.FLOOR_HEIGHT_M) * 3, -0.6, 0.6))  # hold 1 m
        if obs[O.HAS_FRONTIER] < 0.5:
            return [0.0, 0.0, up, 0.5]  # no frontier in reach: turn on the spot and look
        fx, fy = float(obs[O.WP_DIR][0]), float(obs[O.WP_DIR][1])  # unit vector, body frame
        turn = float(np.clip(math.atan2(fy, fx) / (math.pi / 3), -0.8, 0.8))
        return [fx * 0.9, fy * 0.75, up, turn]


def make_pilot() -> Pilot:
    return MyPilot()
```

`frontierfly.obs` names every slot of the observation, so `obs[O.WP_DIR]` is the waypoint and `obs[O.LIDAR]`
the 32 lidar rays. Score it on the same flights:

```bash
python -m frontierfly.bench --entry my_pilot/pilot.py --split dev --tasks room,hard --out mine.json
```

```text output
room: 52.8% over 20 flights, 20 crashed
hard: 20.2% over 20 flights, 20 crashed
My planner: score 36.5%, 0% of flights touched nothing
```

## 4. Compare, flight by flight

The two result files hold every flight. A short script puts them side by side and lists the flights where your
planner trails the reference most. Save it as `compare.py`:

```python file=compare.py
"""Compare two FrontierBench result files: python compare.py mine.json reference.json"""

import json
import sys

mine, ref = (json.load(open(path)) for path in sys.argv[1:3])
print(f"{'task':<6} {mine['name']:>12} {ref['name']:>13}   crashed")
for task, m in mine["tasks"].items():
    r = ref["tasks"][task]
    print(f"{task:<6} {m['coverage']:>12.1%} {r['coverage']:>13.1%}   {m['crashedFlights']} vs {r['crashedFlights']}")

by_flight = {(e["task"], e["seed"]): e for e in ref["episodes"]}
gap = lambda e: e["coverage"] - by_flight[e["task"], e["seed"]]["coverage"]
print("\nwhere yours trails most:")
for e in sorted(mine["episodes"], key=gap)[:5]:
    r = by_flight[e["task"], e["seed"]]
    print(f"  {e['task']} seed {e['seed']}: {e['coverage']:.0%} vs {r['coverage']:.0%}, {e['collisions']} contacts")
```

```bash
python compare.py mine.json planner-view.json
```

```text output
task     My planner  planner-view   crashed
room          52.8%         95.1%   20 vs 0
hard          20.2%         62.3%   20 vs 0
where yours trails most:
```

Every one of your flights crashed. The waypoint is the next step of a shortest path to the nearest
unexplored space, and a shortest path cuts corners and runs along walls: a drone that flies it at speed clips
them. On the [scoreboard](../LEADERBOARD.md) a pilot that touches walls is not a pilot anyone would fly, so this
is the first thing to fix.

## 5. Fix it and measure again

Brake for what is ahead: look up the lidar ray in the direction you are about to fly, and scale the command
down as that ray gets shorter, to a stop 0.3 m from a wall. Replace `my_pilot/pilot.py` with:

```python file=my_pilot/pilot.py
"""My planner: chase the frontier waypoint, and brake for whatever is in the way."""

import math

import numpy as np

from frontierfly import obs as O
from frontierfly.pilot import Context, Pilot, SensorFrame

STOP_M = 0.3  # stop this close to an obstacle in the direction of travel
SLOW_M = 1.0  # start slowing down here


class MyPilot(Pilot):
    name = "My planner"

    def reset(self, ctx: Context) -> None:
        pass

    def act(self, obs: np.ndarray, frame: SensorFrame) -> list[float]:
        up = float(np.clip((1 - obs[O.ALT] * O.FLOOR_HEIGHT_M) * 3, -0.6, 0.6))
        if obs[O.HAS_FRONTIER] < 0.5:
            return [0.0, 0.0, up, 0.5]
        fx, fy = float(obs[O.WP_DIR][0]), float(obs[O.WP_DIR][1])
        forward, left = fx * 0.9, fy * 0.75

        # Ray i of the lidar points at yaw + i * 2pi/32 and reads 0..1 of its 8 m range.
        ranges = obs[O.LIDAR] * O.LIDAR_MAX_M
        ray = round(math.atan2(left, forward) / (2 * math.pi / O.LIDAR_RAYS)) % O.LIDAR_RAYS
        clear = min(ranges[(ray + k) % O.LIDAR_RAYS] for k in (-1, 0, 1))
        brake = float(np.clip((clear - STOP_M) / (SLOW_M - STOP_M), 0.0, 1.0))

        turn = float(np.clip(math.atan2(fy, fx) / (math.pi / 3), -0.8, 0.8))
        return [forward * brake, left * brake, up, turn]


def make_pilot() -> Pilot:
    return MyPilot()
```

```bash
python -m frontierfly.bench --entry my_pilot/pilot.py --split dev --tasks room,hard --out mine.json
python compare.py mine.json planner-view.json
```

```text output
task     My planner  planner-view   crashed
room          43.8%         95.1%   0 vs 0
hard          15.2%         62.3%   1 vs 0
```

Crashes went from 40 flights to 1, and coverage went down: a drone that stops short of every wall sits in front
of the first doorway that is narrower than its stopping distance on both sides. That trade (safer but slower) is
the honest result of this change, and it is the kind of thing a single average hides and a flight-by-flight
comparison shows. The view-first planner gets both because it plans paths that keep away from walls and picks
where to look next ([VIEW_FIRST.md](../VIEW_FIRST.md)), rather than braking on a path that does not.

## What to do next

- **Keep iterating on dev.** Change one thing, score, compare. `--tasks` takes any of `room`, `hard`, `dark`,
  `fast`, `floors`, `quad` and `apartments`; leave it out for all seven.
- **Try a harder track.** `--track hard` scores 40 m buildings, 30 s sprints, the quadrotor in the dark and
  several floors, ranked by what a forward camera saw (`python -m frontierfly.bench --list-tracks` lists every
  track). The [scoreboard](../LEADERBOARD.md) shows where the published methods stand.
- **Score the test split once,** when you are done tuning: `--split test`. Then you can
  [enter the leaderboard](../LEADERBOARD.md#submit-an-entry) with the same `pilot.py`.
- **Keep it from getting worse.** [Gate your CI](gate-your-ci.md) flies your planner on every pull request
  and fails the ones that make it fly worse.
- **Learn a pilot instead of writing one:** [Train a policy](train-a-policy.md).
