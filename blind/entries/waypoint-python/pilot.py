"""A blind test entry in Python: steer along the observation's waypoint to the next unexplored place.

Copy this folder to enter a Python pilot (docs/BLIND_TEST.md). It is the `waypoint` pilot of
src/sim/waypointPilot.ts, line by line. It never comes home, which the crash test holds against it.
"""

from __future__ import annotations

import math

import numpy as np

from frontierfly import obs as O
from frontierfly.pilot import Context, Pilot, SensorFrame


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


class WaypointPilot(Pilot):
    name = "Waypoint follower (Python)"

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
