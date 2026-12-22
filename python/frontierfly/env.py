"""Gymnasium environment: a drone exploring an unknown building, frontier-fly's indoor task."""

from __future__ import annotations

from typing import Any

import gymnasium as gym
import numpy as np
from gymnasium import spaces
from numpy.typing import NDArray

from ._bridge import Bridge
from .drone import DroneSpec, load_drone
from .pilot import PersonSighting, PoseHealth, SensorFrame

_CUSTOM_KEYS = ("stage", "lighting", "dynamics", "speed", "dr")


def _snake(info: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in info.items():
        snake = "".join("_" + c.lower() if c.isupper() else c for c in key)
        out[snake] = value
    return out


def _decode_frame(head: dict[str, Any], payload: bytes) -> SensorFrame:
    """A pilot's sensor frame from its wire message (scripts/py/frame.ts)."""
    n = head["lidarRays"] * 8
    cells = int(head["floors"]) * int(head["vd"]) * int(head["vw"])
    grids = np.frombuffer(payload, dtype=np.uint8, offset=n)

    def grid(slot: int) -> NDArray[np.uint8]:
        g: NDArray[np.uint8] = grids[slot * cells : (slot + 1) * cells].copy()
        g.flags.writeable = False
        return g

    person = head.get("person")
    health = head.get("health")
    return SensorFrame(
        seen=grid(0),
        visited=grid(1),
        occupied=grid(2) if head["occupied"] else None,
        vw=int(head["vw"]),
        vd=int(head["vd"]),
        floors=int(head["floors"]),
        floor_height=float(head["floorHeight"]),
        pos=tuple(float(v) for v in head["pos"]),  # type: ignore[arg-type]
        yaw=float(head["yaw"]),
        lidar=np.frombuffer(payload[:n], dtype="<f8").copy(),
        alt=float(head["alt"]),
        vel=tuple(float(v) for v in head["vel"]) if "vel" in head else None,  # type: ignore[arg-type]
        person=PersonSighting(pos=tuple(float(v) for v in person["pos"]), range=float(person["range"]), bearing=float(person["bearing"])) if person else None,  # type: ignore[arg-type]
        has_person="person" in head,
        health=PoseHealth(ok=bool(health["ok"]), sigma_m=float(health["sigmaM"]), sigma_map_m=float(health["sigmaMapM"]), sigma_yaw_rad=float(health["sigmaYawRad"]), state=health["state"]) if health else None,
    )


#: One observation: 1088 float32 values (``src/sim/OBS_LAYOUT.md``).
Obs = NDArray[np.float32]
#: What ``step`` returns: observation, reward, terminated, truncated, info.
StepResult = tuple[Obs, float, bool, bool, dict[str, Any]]


class FrontierFlyEnv(gym.Env[Obs, NDArray[np.float32]]):
    """Explore an unknown building with lidar, as fast and as safely as you can.

    Every episode is a procedurally generated building (rooms, hallways, loops,
    furniture, optionally several floors). The drone starts inside and is
    rewarded for flying through space it has not flown yet. The episode ends
    when 95% of the reachable volume is flown, after too many collisions, when
    the drone stalls, or when time runs out.

    Observation: 1088 float32 values (lidar rings, IMU, a frontier navigation
    block and four 16x16 egocentric maps); the layout is ``src/sim/OBS_LAYOUT.md``.

    Action: 4 values in [-1, 1]: forward, left, up and yaw rate, scaled to the
    task's speed cap (2 m/s by default), 1 m/s and 90 deg/s. Steps are 50 ms (20 Hz).

    Args:
        task: a FrontierBench task id (``room``, ``hard``, ``dark``, ``fast``,
            ``floors``, ``quad``). Pass ``None`` to set the episode yourself with
            the keyword arguments below.
        stage: building difficulty 0..5 (0 = one room, 3 = rooms + hallways + loops,
            4 = several floors, 5 = several floors with harder layouts).
        lighting: ``day``, ``dusk``, ``night-lit``, ``night-dark`` or ``ir``.
        dynamics: ``kinematic`` (velocity tracking) or ``quad`` (a quadrotor model).
        speed: horizontal speed of a full action, m/s.
        dr: domain-randomization scale for the quadrotor (mass, thrust, drag, lag, noise).
        max_steps: override the episode length in steps.
        drone: fly this drone instead of the default airframe: a built-in id
            (``micro-whoop``, ``heavy-inspector``, ``crazyflie-21``), a drone file's path, or its JSON
            as a dict (``frontierfly.drone``, ``docs/DRONES.md``). Its speed limits,
            size, sensors and physics replace the default's; a full action then asks
            for the drone's speeds.
        building: your own floor plan instead of generated buildings: a path to a GeoJSON,
            ASCII DXF, ROS map ``.yaml`` (its image is read from beside it) or plan ``.json``
            file, or a list of paths (a ``.yaml`` and its image). Every episode flies that
            building; ``lighting`` and ``dynamics`` still apply, ``stage`` does not. Needs
            ``task=None``. ``env.building`` says what was read; see ``frontierfly.building``.

    ``reset(seed=n)`` flies building ``n``: the same seed is the same building,
    lighting and noise. Without a seed, the env draws building seeds from its own
    seeded generator.
    """

    metadata = {"render_modes": []}

    def __init__(
        self,
        task: str | None = "hard",
        *,
        stage: int | None = None,
        lighting: str | None = None,
        dynamics: str | None = None,
        speed: float | None = None,
        dr: float | None = None,
        max_steps: int | None = None,
        drone: DroneSpec | None = None,
        building: Any = None,
    ) -> None:
        custom = {"stage": stage, "lighting": lighting, "dynamics": dynamics, "speed": speed, "dr": dr}
        if task is not None and any(v is not None for v in custom.values()):
            raise ValueError("pass either task=... or task=None with stage/lighting/dynamics/speed/dr, not both")
        if building is not None and task is not None:
            raise ValueError("building=... flies your own floor plan: pass task=None with it")
        self._bridge = Bridge()
        hello = self._bridge.hello
        self.tasks = {t["id"]: t for t in hello["tasks"]}
        if task is not None:
            if task not in self.tasks:
                raise ValueError(f"unknown task {task!r}; known: {', '.join(self.tasks)}")
            if self.tasks[task].get("plans"):
                raise ValueError("the apartments task flies fixed real plans; score it with frontierfly.bench.evaluate")
        self.task = task
        self._episode: dict[str, Any] = {"task": task}
        if task is None:
            self._episode.update(
                stage=0 if stage is None else int(stage),
                lighting=lighting or "day",
                dynamics=dynamics or "kinematic",
                speedH=2.0 if speed is None else float(speed),
                dr=0.0 if dr is None else float(dr),
            )
        if max_steps is not None:
            self._episode["maxSteps"] = int(max_steps)
        self._drone = load_drone(drone)
        if self._drone is not None:
            self._episode["drone"] = self._drone
        #: Built-in drone ids the simulator knows.
        self.drones: list[str] = list(hello.get("drones", []))
        #: What the importer read from ``building`` (rooms, size, reachability, notes), or None.
        self.building: dict[str, Any] | None = None
        if building is not None:
            from .building import _import

            self.building = _import(self._bridge, building)
            if not self.building["ok"]:
                self._bridge.close()
                raise ValueError(f"the building cannot be flown: {'; '.join(self.building['problems'])}")
            self._episode = {"building": True, "lighting": lighting or "day", "dynamics": dynamics or "kinematic"}
            if max_steps is not None:
                self._episode["maxSteps"] = int(max_steps)
            if self._drone is not None:
                self._episode["drone"] = self._drone
        self.observation_space = spaces.Box(-np.inf, np.inf, shape=(hello["obsDim"],), dtype=np.float32)
        self._act_dim = int(hello["actDim"])
        self.action_space = spaces.Box(-1.0, 1.0, shape=(self._act_dim,), dtype=np.float32)
        self.pilots: list[str] = list(hello["pilots"])

    # Gymnasium API -----------------------------------------------------------

    def reset(self, *, seed: int | None = None, options: dict[str, Any] | None = None) -> tuple[Obs, dict[str, Any]]:
        super().reset(seed=seed)
        building = int(seed) if seed is not None else int(self.np_random.integers(0, 2**31 - 1))
        reply, payload = self._bridge.call("reset", seed=building, **self._episode)
        return Bridge.floats(payload), _snake(reply["info"])

    def step(self, action: Any, *, protection_level: float | None = None) -> StepResult:
        """One 50 ms step.

        ``protection_level`` matters only on the integrity track's flights: the horizontal
        radius, meters, you claim holds your true position this step (``math.inf`` when
        you do not trust your pose). Left out, the claim is 0: a pose taken as exact.
        """
        a = np.asarray(action, dtype="<f4").reshape(-1)
        act_dim = self._act_dim
        if a.shape[0] != act_dim:
            raise ValueError(f"action must have {act_dim} values, got {a.shape[0]}")
        extra: dict[str, Any] = {}
        if protection_level is not None:
            level = float(protection_level)
            if np.isnan(level) or level < 0:
                raise ValueError("protection_level must be a number >= 0 (math.inf for no trust)")
            # JSON has no Infinity: the server reads a negative level as "no trust".
            extra["protectionLevel"] = -1.0 if np.isinf(level) else level
        return self._unpack(*self._bridge.call("step", a.tobytes(), **extra))

    def close(self) -> None:
        self._bridge.close()
        super().close()

    # Extras ------------------------------------------------------------------

    def step_pilot(self, pilot: str = "planner") -> StepResult:
        """Step with a built-in pilot flying (one round trip). ``info['action']`` is what it chose."""
        return self._unpack(*self._bridge.call("step", pilot=pilot))

    def pilot_action(self, pilot: str = "planner") -> NDArray[np.float32]:
        """The action a built-in pilot would take now, e.g. as an imitation-learning label.

        Pilots: ``planner`` (the sensor-only frontier planner, the strongest
        baseline), ``planner-momentum``, ``waypoint``, ``heuristic`` (lidar
        wall-follower), ``policy`` (the shipped DAgger + PPO network) and
        ``guarded`` (that network under the lidar safety filter). Stateful pilots
        keep their own map, so ask the same pilot every step.
        """
        _, payload = self._bridge.call("act", pilot=pilot)
        return Bridge.floats(payload)

    def sensor_frame(self) -> dict[str, Any]:
        """What a FrontierBench pilot may see besides the observation.

        Pose, measured velocity, the 32 horizontal lidar ranges in meters, and two
        voxel grids (0.5 m cells, shape ``floors x vd x vw``): ``seen`` (free space the
        lidar has swept) and ``visited`` (space the drone has flown). Never the floor plan.

        On the drift, sensor, hard drift and integrity tracks the pose is the onboard
        estimator's, not the truth, and the grids are painted from it (``estimated`` is
        True, ``health`` is the estimator's own report). On the overwatch track,
        ``person`` is the camera's sighting of the lost person this step (``pos``,
        ``range``, ``bearing``), or None.
        """
        head, payload = self._bridge.call("frame")
        n = head["lidarRays"] * 4
        shape = (head["floors"], head["vd"], head["vw"])
        size = int(np.prod(shape))
        grids = np.frombuffer(payload[n:], dtype=np.uint8)
        return {
            "pos": np.array(head["pos"], dtype=np.float64),
            "yaw": float(head["yaw"]),
            "vel": np.array(head["vel"], dtype=np.float64),
            "alt": float(head["alt"]),
            "lidar": np.frombuffer(payload[:n], dtype="<f4").astype(np.float32),
            "seen": grids[:size].reshape(shape).copy(),
            "visited": grids[size : 2 * size].reshape(shape).copy(),
            "floor_height": float(head["floorHeight"]),
            "estimated": bool(head.get("estimated", False)),
            **({"person": head["person"]} if "person" in head else {}),
            **({"health": head["health"]} if "health" in head else {}),
        }

    def pilot_frame(self) -> SensorFrame:
        """This step's sensor frame exactly as a bench pilot gets it (``frontierfly.pilot.SensorFrame``).

        The same numbers the TypeScript scorer hands a ``pilot.py`` entry: lidar in float64, the
        occupied grid where the task has one, and the overwatch sighting and pose health where it does.
        """
        head, payload = self._bridge.call("frame", exact=True)
        return _decode_frame(head, payload)

    def building_reset(self, seed: int = 1) -> tuple[Obs, dict[str, Any]]:
        """Start a scored flight in the imported building (``building=...``): the apartments task's rules.

        The last step's ``info['episode']`` is its score, as for ``bench_reset``. ``seed`` draws the
        lighting, sensor noise and (with ``dynamics="quad"``) the quadrotor's dynamics.
        """
        if self.building is None:
            raise ValueError("building_reset needs an env made with building=...")
        extra = {k: v for k, v in self._episode.items() if k in ("lighting", "dynamics", "drone")}
        reply, payload = self._bridge.call("bench_reset", building=True, seed=int(seed), **extra)
        return Bridge.floats(payload), _snake(reply["info"])

    def bench_reset(self, task: str, split: str, index: int, track: str | None = None) -> tuple[Obs, dict[str, Any]]:
        """Start flight ``index`` of a FrontierBench split; the last step's ``info['episode']`` is its score.

        ``track`` picks a FrontierBench Hard scoreboard track (``frontierfly.bench.TRACKS``);
        left out, ``task`` is a FrontierBench v3 task.
        """
        extra: dict[str, Any] = {} if track is None else {"track": track}
        if self._drone is not None:
            extra["drone"] = self._drone
        reply, payload = self._bridge.call("bench_reset", task=task, split=split, index=int(index), **extra)
        return Bridge.floats(payload), _snake(reply["info"])

    def _unpack(self, reply: dict[str, Any], payload: bytes) -> StepResult:
        info = _snake(reply["info"])
        if "action" in info:
            info["action"] = np.asarray(info["action"], dtype=np.float32)
        return Bridge.floats(payload), float(reply["reward"]), bool(reply["terminated"]), bool(reply["truncated"]), info
