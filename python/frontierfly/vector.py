"""Many envs, few processes: a Gymnasium vector env that steps a batch in one round trip per process.

    import gymnasium as gym
    import frontierfly

    envs = gym.make_vec("FrontierFly-hard-v0", num_envs=16)       # or frontierfly.make_vec("hard", 16)
    obs, infos = envs.reset(seed=0)                               # env i flies building 0 + i
    obs, rewards, terminated, truncated, infos = envs.step(envs.action_space.sample())

``gym.vector.AsyncVectorEnv`` runs one Python process and one Node process per env and pays two
pipe hops per env per step. :class:`FrontierFlyVectorEnv` instead holds ``num_envs`` simulators in
``workers`` Node processes (one per core by default) and asks each process for its whole share of the
batch in one message, all processes at once. Flights are the same as the single env's: env ``i`` reset
with seed ``s`` flies exactly what ``FrontierFlyEnv.reset(seed=s)`` flies.

Episodes restart the way Gymnasium's own vector envs do (next-step autoreset): the step after an env
ends returns that env's first observation of a new building, with reward 0 and both flags False, and
ignores its action.
"""

from __future__ import annotations

import os
from typing import Any, Sequence

import gymnasium as gym
import numpy as np
from gymnasium import spaces
from numpy.typing import NDArray

from ._bridge import Bridge
from .drone import DroneSpec, load_drone
from .env import _snake

try:  # Gymnasium 1.1+ names the autoreset mode; 1.0 always means next-step.
    from gymnasium.vector import AutoresetMode

    _METADATA: dict[str, Any] = {"render_modes": [], "autoreset_mode": AutoresetMode.NEXT_STEP}
except ImportError:  # pragma: no cover - gymnasium 1.0
    _METADATA = {"render_modes": []}

Obs = NDArray[np.float32]


def _split(n: int, parts: int) -> list[int]:
    base, extra = divmod(n, parts)
    return [base + (1 if i < extra else 0) for i in range(parts)]


class FrontierFlyVectorEnv(gym.vector.VectorEnv):
    """``num_envs`` copies of :class:`frontierfly.FrontierFlyEnv`, batched.

    Args:
        num_envs: how many envs to step together.
        task: a FrontierBench task id, or ``None`` with the episode settings below
            (the same as :class:`frontierfly.FrontierFlyEnv`'s).
        workers: Node processes to spread the envs over. Default: one per CPU core,
            at most ``num_envs``. Each process steps its envs one after another, so
            more processes than cores buys nothing.
        stage, lighting, dynamics, speed, dr, max_steps, drone: as for
            :class:`frontierfly.FrontierFlyEnv`, for every env of the batch.
    """

    metadata = _METADATA

    def __init__(
        self,
        num_envs: int = 8,
        task: str | None = "hard",
        *,
        workers: int | None = None,
        stage: int | None = None,
        lighting: str | None = None,
        dynamics: str | None = None,
        speed: float | None = None,
        dr: float | None = None,
        max_steps: int | None = None,
        drone: DroneSpec | None = None,
    ) -> None:
        if int(num_envs) < 1:
            raise ValueError("num_envs must be at least 1")
        custom = {"stage": stage, "lighting": lighting, "dynamics": dynamics, "speed": speed, "dr": dr}
        if task is not None and any(v is not None for v in custom.values()):
            raise ValueError("pass either task=... or task=None with stage/lighting/dynamics/speed/dr, not both")
        self.num_envs = int(num_envs)
        procs = min(self.num_envs, int(workers) if workers is not None else (os.cpu_count() or 1))
        if procs < 1:
            raise ValueError("workers must be at least 1")
        self._sizes = [k for k in _split(self.num_envs, procs) if k > 0]
        self._bridges: list[Bridge] = []
        try:
            for k in self._sizes:
                bridge = Bridge()
                self._bridges.append(bridge)
                if k > 1:
                    bridge.send("spawn", count=k)
            for bridge, k in zip(self._bridges, self._sizes):
                if k > 1:
                    bridge.recv()
        except BaseException:
            self.close()
            raise
        hello = self._bridges[0].hello
        tasks = {t["id"]: t for t in hello["tasks"]}
        if task is not None:
            if task not in tasks:
                raise ValueError(f"unknown task {task!r}; known: {', '.join(tasks)}")
            if tasks[task].get("plans"):
                raise ValueError("the apartments task flies fixed real plans; score it with frontierfly.bench.evaluate")
        self.task = task
        episode: dict[str, Any] = {"task": task}
        if task is None:
            episode.update(
                stage=0 if stage is None else int(stage),
                lighting=lighting or "day",
                dynamics=dynamics or "kinematic",
                speedH=2.0 if speed is None else float(speed),
                dr=0.0 if dr is None else float(dr),
            )
        if max_steps is not None:
            episode["maxSteps"] = int(max_steps)
        loaded = load_drone(drone)
        if loaded is not None:
            episode["drone"] = loaded
        self._episode = episode
        self.pilots: list[str] = list(hello["pilots"])
        self._obs_dim = int(hello["obsDim"])
        self._act_dim = int(hello["actDim"])
        self.single_observation_space = spaces.Box(-np.inf, np.inf, shape=(self._obs_dim,), dtype=np.float32)
        self.single_action_space = spaces.Box(-1.0, 1.0, shape=(self._act_dim,), dtype=np.float32)
        self.observation_space = gym.vector.utils.batch_space(self.single_observation_space, self.num_envs)
        self.action_space = gym.vector.utils.batch_space(self.single_action_space, self.num_envs)
        self._needs_reset = np.zeros(self.num_envs, dtype=bool)
        self._started = False
        self._closed = False

    # Gymnasium vector API ------------------------------------------------------

    def reset(self, *, seed: int | Sequence[int] | None = None, options: dict[str, Any] | None = None) -> tuple[Obs, dict[str, Any]]:
        """Start a new episode in every env.

        ``seed=s`` flies buildings ``s, s+1, ..., s+num_envs-1`` and seeds the generator
        that draws later buildings; a list gives each env its own building.
        """
        if seed is not None and not isinstance(seed, (int, np.integer)):
            seeds = [int(s) for s in seed]
            if len(seeds) != self.num_envs:
                raise ValueError(f"seed list must have {self.num_envs} entries, got {len(seeds)}")
            super().reset(seed=seeds[0])
        elif seed is not None:
            first = int(seed)
            super().reset(seed=first)
            seeds = [first + i for i in range(self.num_envs)]
        else:
            super().reset(seed=None)
            seeds = self._draw(self.num_envs)
        replies = self._all("vreset", [{"seeds": part, **self._episode} for part in self._parts(seeds)], [b""] * len(self._bridges))
        infos: dict[str, Any] = {}
        obs: list[Obs] = []
        i = 0
        for head, payload in replies:
            obs.append(Bridge.floats(payload).reshape(-1, self._obs_dim))
            for info in head["infos"]:
                infos = self._add_info(infos, _snake(info), i)
                i += 1
        self._needs_reset[:] = False
        self._started = True
        return np.concatenate(obs), infos

    def step(self, actions: Any) -> tuple[Obs, NDArray[np.float64], NDArray[np.bool_], NDArray[np.bool_], dict[str, Any]]:
        a = np.asarray(actions, dtype="<f4").reshape(self.num_envs, self._act_dim)
        return self._step(a, None)

    def close_extras(self, **kwargs: Any) -> None:
        if getattr(self, "_closed", False):
            return
        for bridge in getattr(self, "_bridges", []):
            bridge.close()
        self._closed = True

    # Extras ------------------------------------------------------------------

    def step_pilot(self, pilot: str = "planner-view") -> tuple[Obs, NDArray[np.float64], NDArray[np.bool_], NDArray[np.bool_], dict[str, Any]]:
        """Step every env with a built-in pilot flying (``infos['action']`` is what it chose)."""
        return self._step(None, pilot)

    def pilot_actions(self, pilot: str = "planner-view") -> NDArray[np.float32]:
        """Every env's built-in pilot action now, shape ``(num_envs, 4)``: imitation labels in one round trip.

        An env that just ended (and restarts on the next step) gets zeros.
        """
        self._require_started()
        replies = self._all("vact", [{"pilot": pilot}] * len(self._bridges), [b""] * len(self._bridges))
        return np.concatenate([Bridge.floats(p).reshape(-1, self._act_dim) for _, p in replies])

    # Internals ---------------------------------------------------------------

    def _draw(self, n: int) -> list[int]:
        return [int(x) for x in self.np_random.integers(0, 2**31 - 1, size=n)]

    def _spans(self) -> list[tuple[int, int]]:
        spans, start = [], 0
        for k in self._sizes:
            spans.append((start, k))
            start += k
        return spans

    def _parts(self, values: Sequence[Any]) -> list[list[Any]]:
        return [list(values[s : s + k]) for s, k in self._spans()]

    def _all(self, cmd: str, fields: list[dict[str, Any]], payloads: list[bytes]) -> list[tuple[dict[str, Any], bytes]]:
        for bridge, f, p in zip(self._bridges, fields, payloads):
            bridge.send(cmd, p, **f)
        return [bridge.recv() for bridge in self._bridges]

    def _require_started(self) -> None:
        if not self._started:
            raise RuntimeError("call reset() first")

    def _step(self, actions: NDArray[np.float32] | None, pilot: str | None) -> tuple[Obs, NDArray[np.float64], NDArray[np.bool_], NDArray[np.bool_], dict[str, Any]]:
        self._require_started()
        if actions is not None and not np.isfinite(actions).all():
            raise ValueError("actions must be finite")
        restart = self._draw(int(self._needs_reset.sum()))
        resets: list[int | None] = [None] * self.num_envs
        for env_index, s in zip(np.flatnonzero(self._needs_reset).tolist(), restart):
            resets[env_index] = s
        fields, payloads = [], []
        for (start, k), part in zip(self._spans(), self._parts(resets)):
            f: dict[str, Any] = {"resets": part}
            if pilot is not None:
                f["pilot"] = pilot
                payloads.append(b"")
            else:
                assert actions is not None
                payloads.append(actions[start : start + k].tobytes())
            fields.append(f)
        replies = self._all("vstep", fields, payloads)
        obs, rewards, terminated, truncated = [], [], [], []
        infos: dict[str, Any] = {}
        i = 0
        for head, payload in replies:
            obs.append(Bridge.floats(payload).reshape(-1, self._obs_dim))
            rewards.extend(head["rewards"])
            terminated.extend(head["terminated"])
            truncated.extend(head["truncated"])
            for info in head["infos"]:
                info = _snake(info)
                if "action" in info:
                    info["action"] = np.asarray(info["action"], dtype=np.float32)
                infos = self._add_info(infos, info, i)
                i += 1
        term = np.asarray(terminated, dtype=bool)
        trunc = np.asarray(truncated, dtype=bool)
        self._needs_reset = term | trunc
        return np.concatenate(obs), np.asarray(rewards, dtype=np.float64), term, trunc, infos


def make_vec(task: str | None = "hard", num_envs: int = 8, **kwargs: Any) -> FrontierFlyVectorEnv:
    """Build a :class:`FrontierFlyVectorEnv` without the Gymnasium registry."""
    return FrontierFlyVectorEnv(num_envs, task, **kwargs)
