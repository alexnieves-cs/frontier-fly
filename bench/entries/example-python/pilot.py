"""A FrontierBench entry written in Python: steer along the observation's frontier waypoint.

This is the TypeScript `waypoint` baseline (src/sim/waypointPilot.ts) ported line by line. CI re-scores
it from this file in a sandboxed Python process and checks the result against its twin's committed one
(bench/results/waypoint.json), so the two languages are held to the same flights. Copy this folder to
enter a Python pilot:

    npm run bench:score -- --pilot bench/entries/<name>/pilot.py --split test --out bench/entries/<name>/result.json

A pilot sees only the context, the observation and the sensor frame (python/frontierfly/pilot.py), never
the floor plan. Tune on the dev split; score the test split once.
"""

from __future__ import annotations

import math

import numpy as np

from frontierfly import obs as O
from frontierfly.pilot import Context, Pilot, SensorFrame


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


class WaypointPilot(Pilot):
    name = "Example (Python): frontier waypoint follower"

    def reset(self, ctx: Context) -> None:
        pass  # stateless

    def act(self, obs: np.ndarray, frame: SensorFrame) -> list[float]:
        fx, fy = float(obs[O.WP_DIR][0]), float(obs[O.WP_DIR][1])
        vz = clamp((1 - float(obs[O.ALT]) * O.FLOOR_HEIGHT_M) * 3, -0.6, 0.6)
        if obs[O.HAS_FRONTIER] < 0.5:
            return [0, 0, vz, 0.5]
        err = math.atan2(fy, fx)
        return [clamp(fx * 0.9, -0.35, 0.9), clamp(fy * 0.75, -0.75, 0.75), vz, clamp(err / (math.pi / 3), -0.8, 0.8)]


def make_pilot() -> Pilot:
    return WaypointPilot()
