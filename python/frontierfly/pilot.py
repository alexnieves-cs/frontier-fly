"""The FrontierBench pilot interface, version 1, for Python pilots.

It is the same contract as the TypeScript ``BenchPilot`` (``src/bench/pilot.ts``),
field for field, so a pilot written against either one sees the same flight:

* ``reset(ctx)`` at the start of every flight, with a :class:`Context`;
* ``act(obs, frame)`` every 50 ms step, with the observation vector
  (``frontierfly.obs``) and a :class:`SensorFrame` (pose, lidar, the voxels seen
  and flown; never the floor plan). It returns four numbers in [-1, 1]: forward,
  left, up and yaw rate, scaled by the task's speed cap;
* ``protection_level()`` after each ``act``, optional: on the integrity track,
  the horizontal radius in metres the pilot claims holds its true position
  (``math.inf`` for no trust). The default claims 0, a pose taken as exact.

A leaderboard entry is a folder ``bench/entries/<name>/`` holding ``pilot.py``
with a ``make_pilot()`` function that returns a :class:`Pilot`, and the
``result.json`` its test-split run wrote. CI re-scores the entry from its code
in a separate process (``scripts/bench/sandbox.ts``). Score it locally the same
way with either of::

    npm run bench:score -- --pilot bench/entries/<name>/pilot.py --split dev
    python -m frontierfly.bench --entry bench/entries/<name>/pilot.py --split dev

``docs/PILOTS.md`` is the full contract, wire format included.
"""

from __future__ import annotations

import importlib.util
import math
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Literal, Optional, Sequence

import numpy as np
from numpy.typing import NDArray

#: The version of this interface. A pilot written for version 1 keeps working through every 2.x release.
PILOT_API_VERSION = 1

#: Integrity-track pose tracking states, as ``PoseHealth.state`` reports them.
TRACK_STATES = ("tracking", "degraded", "lost")


@dataclass(frozen=True)
class DroneInfo:
    """The drone flown, when it is not the default airframe (a drone file, docs/DRONES.md)."""

    id: str
    #: Collision radius, metres.
    radius_m: float
    #: Lidar range, metres.
    lidar_range_m: float
    #: What a full vertical action asks for, m/s.
    speed_v: float
    #: What a full yaw action asks for, rad/s.
    yaw_rate: float


@dataclass(frozen=True)
class Context:
    """What a pilot is told at the start of a flight (TypeScript ``BenchContext``)."""

    #: Speed a full horizontal action asks for this flight, m/s.
    speed_h: float
    #: Policy steps in this flight (20 per second).
    max_steps: int
    dynamics: Literal["kinematic", "quad"]
    #: A return task: the flight counts only if the drone is back home when time runs out.
    home: bool = False
    #: An overwatch task: ``SensorFrame.person`` carries the camera's sighting of a lost person.
    person: bool = False
    #: A multi-floor task on which every explorer shares the stair supervisor.
    stairs: bool = False
    #: A dynamic-hazards task: people walk through the building and doors may shut.
    dynamic: bool = False
    #: The drone flown, when it is not the default airframe (0.15 m, 8 m, 1 m/s, pi/2 rad/s); ``speed_h`` is already its own.
    drone: Optional[DroneInfo] = None


@dataclass(frozen=True)
class PersonSighting:
    """The camera's sighting of the lost person (overwatch tasks only)."""

    #: Estimated feet position, world frame, metres (noisy).
    pos: tuple[float, float, float]
    #: Horizontal range to that position, metres.
    range: float
    #: Bearing from the drone's heading, radians, positive to the left.
    bearing: float


@dataclass(frozen=True)
class PoseHealth:
    """The onboard pose estimator's report on itself (drift tasks only). It never reads the truth."""

    #: False once the estimator declares itself lost.
    ok: bool
    #: 1-sigma horizontal position error in the building frame along the worst axis, metres.
    sigma_m: float
    #: The same relative to the drone's own map.
    sigma_map_m: float
    sigma_yaw_rad: float
    state: Literal["tracking", "degraded", "lost"]


@dataclass
class SensorFrame:
    """What a pilot may sense besides the observation vector (TypeScript ``SensorFrame``).

    The voxel grids are 0.5 m cells, flat, in the layout ``f * vw * vd + vy * vw + vx``
    (``grid(name)`` reshapes one to ``floors x vd x vw``). Treat every array as read-only:
    the scorer reuses them from step to step.
    """

    #: Seen-free voxels: free space the lidar has swept.
    seen: NDArray[np.uint8]
    #: Voxels the drone's centre has flown through.
    visited: NDArray[np.uint8]
    vw: int
    vd: int
    floors: int
    floor_height: float
    #: Position, metres, world frame (the onboard estimate on drift tasks).
    pos: tuple[float, float, float]
    yaw: float
    #: Horizontal lidar ranges, metres, ray i at yaw + i * 2 pi / len(lidar); LIDAR_MAX means no return.
    lidar: NDArray[np.float64]
    #: Distance to whatever is below, metres.
    alt: float
    #: Voxels a lidar return landed in (walls, furniture). None when the task does not provide it.
    occupied: Optional[NDArray[np.uint8]] = None
    #: Measured horizontal velocity, world frame, m/s. None when the task does not provide it.
    vel: Optional[tuple[float, float]] = None
    #: Overwatch tasks: the sighting this step, or None when the person is out of view. Absent (``has_person``
    #: False) on every other task.
    person: Optional[PersonSighting] = None
    has_person: bool = False
    #: Drift tasks: the estimator's health. None elsewhere.
    health: Optional[PoseHealth] = None
    _shape: tuple[int, int, int] = field(init=False, repr=False)

    def __post_init__(self) -> None:
        self._shape = (int(self.floors), int(self.vd), int(self.vw))

    def grid(self, name: Literal["seen", "visited", "occupied"]) -> NDArray[np.uint8]:
        """One voxel grid as a ``floors x vd x vw`` view."""
        g = getattr(self, name)
        if g is None:
            raise ValueError(f"this frame has no {name} grid")
        out: NDArray[np.uint8] = g.reshape(self._shape)
        return out


class Pilot:
    """Base class for a Python FrontierBench pilot. Subclass it, set ``name`` and override ``act``."""

    #: A short name for tables. An entry's result.json must carry the same name.
    name: str = "unnamed Python pilot"

    def reset(self, ctx: Context) -> None:
        """Called at the start of every flight."""

    def act(self, obs: NDArray[np.float32], frame: SensorFrame) -> Sequence[float]:
        """Return forward, left, up and yaw rate, each in [-1, 1]."""
        raise NotImplementedError

    def protection_level(self) -> float:
        """Integrity tasks: metres the pilot claims bound its position error; ``math.inf`` for no trust."""
        return 0.0


#: What an entry's ``pilot.py`` must define: ``make_pilot() -> Pilot``.
PilotFactory = Callable[[], Pilot]


def context_from(c: dict[str, Any]) -> Context:
    """A :class:`Context` from the scorer's JSON (``BenchContext``: camelCase keys)."""
    d = c.get("drone")
    drone = DroneInfo(id=str(d["id"]), radius_m=float(d["radiusM"]), lidar_range_m=float(d["lidarRangeM"]), speed_v=float(d["speedV"]), yaw_rate=float(d["yawRate"])) if d else None
    return Context(
        speed_h=float(c["speedH"]),
        max_steps=int(c["maxSteps"]),
        dynamics=c["dynamics"],
        home=bool(c.get("home")),
        person=bool(c.get("person")),
        stairs=bool(c.get("stairs")),
        dynamic=bool(c.get("dynamic")),
        drone=drone,
    )


def load_pilot(path: str | Path) -> Pilot:
    """Import an entry's ``pilot.py`` and call its ``make_pilot()``. Its folder goes on ``sys.path`` first."""
    file = Path(path).resolve()
    if not file.is_file():
        raise FileNotFoundError(f"no pilot file at {file}")
    folder = str(file.parent)
    if folder not in sys.path:
        sys.path.insert(0, folder)
    spec = importlib.util.spec_from_file_location(f"frontierfly_entry_{abs(hash(str(file)))}", file)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot import {file}")
    module = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(module)
    except ModuleNotFoundError as err:
        if err.name is None or err.name.split(".")[0] in sys.stdlib_module_names:
            raise
        # The same exception type, with the next step in its message.
        raise ModuleNotFoundError(f"{file} needs the module {err.name!r}, which is not installed in this Python ({sys.executable}). Install it there, or put it beside {file.name}.", name=err.name) from err
    make = getattr(module, "make_pilot", None)
    if not callable(make):
        raise TypeError(f"{file.name} must define make_pilot() returning a frontierfly.pilot.Pilot")
    pilot: Pilot = make()
    check_pilot(pilot)
    return pilot


def check_pilot(pilot: object) -> None:
    """Raise TypeError unless ``pilot`` has the version 1 methods."""
    for method in ("reset", "act"):
        if not callable(getattr(pilot, method, None)):
            raise TypeError(f"a pilot needs {method}(); got {type(pilot).__name__}")
    if not isinstance(getattr(pilot, "name", None), str):
        raise TypeError("a pilot needs a name (str)")


def action_array(action: Sequence[float]) -> NDArray[np.float32]:
    """A pilot's action as the four float32 numbers the scorer applies, as a TypeScript pilot's Float32Array would hold them."""
    a = np.asarray(action, dtype=np.float32).reshape(-1)
    if a.shape[0] != 4:
        raise ValueError(f"act() must return four numbers, got {a.shape[0]}")
    return a


def protection_level_of(pilot: object) -> float:
    """The pilot's protection level after a step, NaN when it reports none (the scorer then claims 0)."""
    fn = getattr(pilot, "protection_level", None)
    if fn is None:
        return math.nan
    level = float(fn())
    if math.isnan(level) or level < 0:
        raise ValueError("protection_level() must return a number >= 0 (math.inf for no trust)")
    return level
