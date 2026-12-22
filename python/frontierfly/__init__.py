"""frontier-fly as a Python library: Gymnasium envs, drone teams and the FrontierBench scorer.

    import gymnasium as gym
    import frontierfly

    env = gym.make("FrontierFly-hard-v0")                          # one drone
    envs = gym.make_vec("FrontierFly-hard-v0", num_envs=16)       # a batch (frontierfly.vector)
    team = frontierfly.make_team("hard", drones=3)                 # several drones, one building (frontierfly.team)

The simulator is the same TypeScript code the browser demo runs, bundled into
one Node script. Node.js itself comes from pip (the ``nodejs-wheel-binaries``
dependency), so nothing else needs installing.
"""

from typing import Any

from gymnasium.envs.registration import register

from . import building, lab
from ._bridge import BridgeError
from .drone import load_drone
from .env import FrontierFlyEnv
from .pilot import PILOT_API_VERSION, Context, Pilot, SensorFrame
from .team import FrontierFlyTeamEnv, make_team
from .vector import FrontierFlyVectorEnv, make_vec

__all__ = ["FrontierFlyEnv", "FrontierFlyVectorEnv", "FrontierFlyTeamEnv", "BridgeError", "TASKS", "building", "lab", "make", "make_vec", "make_team", "load_drone", "Pilot", "Context", "SensorFrame", "PILOT_API_VERSION"]
__version__ = "1.5.0"

#: FrontierBench tasks that work as training envs (``apartments`` flies fixed real plans: score it with ``bench``).
TASKS = ("room", "hard", "dark", "fast", "floors", "quad")

# gym.make_vec(id, num_envs=n) builds the batched FrontierFlyVectorEnv (vector_entry_point);
# vectorization_mode="async" or "sync" still gives Gymnasium's own wrappers around single envs.
for _task in TASKS:
    register(id=f"FrontierFly-{_task}-v0", entry_point="frontierfly.env:FrontierFlyEnv", vector_entry_point="frontierfly.vector:FrontierFlyVectorEnv", kwargs={"task": _task})
register(id="FrontierFly-custom-v0", entry_point="frontierfly.env:FrontierFlyEnv", vector_entry_point="frontierfly.vector:FrontierFlyVectorEnv", kwargs={"task": None})


def make(task: str | None = "hard", **kwargs: Any) -> FrontierFlyEnv:
    """Build an env without the Gymnasium registry (no wrappers, no time limit wrapper)."""
    return FrontierFlyEnv(task, **kwargs)
