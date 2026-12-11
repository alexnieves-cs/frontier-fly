"""Train across airframes: randomized drone variants.

Needs: nothing beyond `frontierfly`

A policy trained on one airframe learns that airframe's speed, inertia and sensor range. `drone=` on any env,
vector env, team or `evaluate` takes a built-in id (`env.drones`), a drone file's path, or the file loaded as a
dict, so variants are a few lines of dict edits (docs/DRONES.md explains every field). The recipe makes four
variants of the shipped micro quad and collects planner flights on each, the way a training loop would sample
one per batch; the simulator rejects a bad edit and names the field.

Full run (1,000 steps, quad dynamics, stage 1): the planner covers 41.7% with the stock micro quad, 42.7% 30% heavier,
46.3% with a 6 m range ring instead of 4 m, and 47.2% allowed 2 m/s instead of 1.5.
"""

import copy
import json
import os
import urllib.request
from pathlib import Path

import numpy as np

import frontierfly

QUICK = os.environ.get("FRONTIERFLY_QUICK") == "1"
STEPS = 100 if QUICK else 1_000

# A drone file from the repository: the local checkout if there is one, else GitHub.
local = Path(__file__).resolve().parents[2] / "drones" / "micro-whoop.json"
if local.exists():
    base = json.loads(local.read_text())
else:
    url = "https://raw.githubusercontent.com/alexnieves-cs/frontier-fly/main/drones/micro-whoop.json"
    base = json.load(urllib.request.urlopen(url))


def variant(name, mass=1.0, lidar=None, speed=None):
    d = copy.deepcopy(base)
    d["id"], d["name"] = f"micro-{name}", f"Micro quad, {name}"
    d["airframe"]["massKg"] *= mass
    d["airframe"]["inertiaKgM2"] = [i * mass for i in d["airframe"]["inertiaKgM2"]]
    if lidar is not None:
        d["sensors"]["lidarRangeM"] = lidar
    if speed is not None:
        d["limits"]["maxSpeedH"] = speed
    return d


variants = [variant("stock"), variant("heavy", mass=1.3), variant("long-range", lidar=6.0), variant("fast", speed=2.0)]
for drone in variants:  # a training loop would draw one at random for each batch
    envs = frontierfly.make_vec(None, 4, stage=1, dynamics="quad", drone=drone)
    envs.reset(seed=7)  # the same four buildings for every variant, so the numbers compare
    for _ in range(STEPS):
        _, _, _, _, infos = envs.step_pilot("planner-view")  # or your policy's actions
    envs.close()
    print(f"{drone['id']:>17}: planner covered {np.mean(infos['coverage']):.1%} in {STEPS} steps on the same 4 buildings")
