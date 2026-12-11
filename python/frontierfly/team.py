"""Drone teams: several drones exploring one building, with the PettingZoo parallel API.

    import frontierfly

    team = frontierfly.make_team("hard", drones=3)
    obs, infos = team.reset(seed=0)                     # {"drone_0": array(1088), ...}
    while team.agents:
        actions = {a: team.action_space(a).sample() for a in team.agents}
        obs, rewards, terminated, truncated, infos = team.step(actions)
    print(team.state()["team_coverage"])

The class follows ``pettingzoo.ParallelEnv`` (``agents``, ``possible_agents``, ``observation_space(agent)``,
``action_space(agent)``, dict-in dict-out ``reset`` and ``step``) without needing PettingZoo installed, so
it drops into PettingZoo-based trainers as is.

Every drone has the single-drone env's observation, action and reward: its own lidar, its own map of
what *it* has flown. The team's result is the union: ``team_coverage`` (the share of the building any
drone has flown), and ``team_new`` in each step's infos (what the team gained that step) for a shared
reward of your own. Drones launch one at a time from the entry, ``launch_gap`` steps apart, as in the
team study (``src/team/run.ts``); a drone not launched yet ignores its action. Drones do not stop each
other's lidar or bodies, so ``drone_contacts`` counts every step two drones are closer than 0.35 m.

A drone leaves ``agents`` when its own episode ends (it crashed, left the building or was cut off). The
team's episode ends for every drone when the team has flown 95% of the building (terminated) or the
time runs out (truncated).
"""

from __future__ import annotations

from typing import Any

import numpy as np
from gymnasium import spaces
from numpy.typing import NDArray

from ._bridge import Bridge
from .drone import DroneSpec, load_drone
from .env import _snake

AgentID = str


class FrontierFlyTeamEnv:
    """A team of ``drones`` drones in one building (PettingZoo parallel API).

    Args:
        task: a FrontierBench task id (``room``, ``hard``, ``dark``, ``fast``, ``floors``,
            ``quad``), or ``None`` with the episode settings of :class:`frontierfly.FrontierFlyEnv`.
        drones: team size, 1 to 16.
        launch_gap: steps between launches (20 = one second).
        stage, lighting, dynamics, speed, dr, max_steps, drone: as for
            :class:`frontierfly.FrontierFlyEnv`; every drone of the team is the same drone.
    """

    metadata: dict[str, Any] = {"render_modes": [], "name": "frontierfly_team_v0", "is_parallelizable": True}
    render_mode = None

    def __init__(
        self,
        task: str | None = "hard",
        *,
        drones: int = 3,
        launch_gap: int = 20,
        stage: int | None = None,
        lighting: str | None = None,
        dynamics: str | None = None,
        speed: float | None = None,
        dr: float | None = None,
        max_steps: int | None = None,
        drone: DroneSpec | None = None,
    ) -> None:
        if not 1 <= int(drones) <= 16:
            raise ValueError("drones must be 1..16")
        if int(launch_gap) < 0:
            raise ValueError("launch_gap must be >= 0")
        custom = {"stage": stage, "lighting": lighting, "dynamics": dynamics, "speed": speed, "dr": dr}
        if task is not None and any(v is not None for v in custom.values()):
            raise ValueError("pass either task=... or task=None with stage/lighting/dynamics/speed/dr, not both")
        self._bridge = Bridge()
        hello = self._bridge.hello
        self.task = task
        episode: dict[str, Any] = {"task": task, "drones": int(drones), "launchGap": int(launch_gap)}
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
        self.possible_agents: list[AgentID] = [f"drone_{i}" for i in range(int(drones))]
        self.agents: list[AgentID] = []
        self.pilots: list[str] = list(hello["pilots"])
        self._obs_dim = int(hello["obsDim"])
        self._act_dim = int(hello["actDim"])
        self._obs_space = spaces.Box(-np.inf, np.inf, shape=(self._obs_dim,), dtype=np.float32)
        self._act_space = spaces.Box(-1.0, 1.0, shape=(self._act_dim,), dtype=np.float32)
        self.observation_spaces = {a: self._obs_space for a in self.possible_agents}
        self.action_spaces = {a: self._act_space for a in self.possible_agents}
        self._rng = np.random.default_rng()
        self._team: dict[str, Any] = {}

    # PettingZoo parallel API --------------------------------------------------

    def observation_space(self, agent: AgentID) -> spaces.Box:
        return self.observation_spaces[agent]

    def action_space(self, agent: AgentID) -> spaces.Box:
        return self.action_spaces[agent]

    @property
    def num_agents(self) -> int:
        return len(self.agents)

    @property
    def max_num_agents(self) -> int:
        return len(self.possible_agents)

    def reset(self, seed: int | None = None, options: dict[str, Any] | None = None) -> tuple[dict[AgentID, NDArray[np.float32]], dict[AgentID, dict[str, Any]]]:
        """Start a team episode: ``seed=n`` flies building ``n``, as the single-drone env does."""
        if seed is not None:
            self._rng = np.random.default_rng(int(seed))
            building = int(seed)
        else:
            building = int(self._rng.integers(0, 2**31 - 1))
        reply, payload = self._bridge.call("team_reset", seed=building, **self._episode)
        info = _snake(reply["info"])
        self._team = info
        obs = Bridge.floats(payload).reshape(-1, self._obs_dim)
        self.agents = list(self.possible_agents)
        launched = info["launched"]
        return (
            {a: obs[i] for i, a in enumerate(self.agents)},
            {a: {"launched": bool(launched[i]), "pos": np.asarray(info["pos"][i])} for i, a in enumerate(self.agents)},
        )

    def step(self, actions: dict[AgentID, Any]) -> tuple[
        dict[AgentID, NDArray[np.float32]],
        dict[AgentID, float],
        dict[AgentID, bool],
        dict[AgentID, bool],
        dict[AgentID, dict[str, Any]],
    ]:
        """One 50 ms step of the whole team. Drones missing from ``actions`` hover (zero action)."""
        return self._step(actions, None)

    def render(self) -> None:
        return None

    @property
    def unwrapped(self) -> "FrontierFlyTeamEnv":
        """The env itself (PettingZoo's wrappers and its ``parallel_api_test`` look for it)."""
        return self

    def close(self) -> None:
        self._bridge.close()

    def state(self) -> dict[str, Any]:
        """The team as a whole: ``team_coverage``, ``drone_contacts``, each drone's ``pos`` and ``yaw``, ``step``."""
        team = dict(self._team)
        if "pos" in team:
            team["pos"] = np.asarray(team["pos"], dtype=np.float64)
        return team

    # Extras ------------------------------------------------------------------

    def step_pilot(self, pilot: str | dict[AgentID, str | None] = "planner-view") -> tuple[
        dict[AgentID, NDArray[np.float32]],
        dict[AgentID, float],
        dict[AgentID, bool],
        dict[AgentID, bool],
        dict[AgentID, dict[str, Any]],
    ]:
        """Step with built-in pilots flying: one id for every drone, or a dict per drone (None = hover).

        Each drone's pilot keeps its own map; the drones do not share maps or split frontiers (the team
        study's radio and frontier claims, ``src/team``, are not part of this API).
        """
        per: dict[AgentID, str | None] = {a: pilot for a in self.possible_agents} if isinstance(pilot, str) else dict(pilot)
        return self._step({}, per)

    def pilot_actions(self, pilot: str = "planner-view") -> dict[AgentID, NDArray[np.float32]]:
        """Each flying drone's built-in pilot action now: imitation labels for the whole team."""
        if not self.agents:
            raise RuntimeError("call reset() first")
        _, payload = self._bridge.call("team_act", pilot=pilot)
        acts = Bridge.floats(payload).reshape(-1, self._act_dim)
        return {a: acts[i] for i, a in enumerate(self.possible_agents) if a in self.agents}

    def _step(self, actions: dict[AgentID, Any], pilots: dict[AgentID, str | None] | None) -> tuple[
        dict[AgentID, NDArray[np.float32]],
        dict[AgentID, float],
        dict[AgentID, bool],
        dict[AgentID, bool],
        dict[AgentID, dict[str, Any]],
    ]:
        if not self.agents:
            raise RuntimeError("call reset() first: the team episode is over")
        n = len(self.possible_agents)
        batch = np.zeros((n, self._act_dim), dtype="<f4")
        for agent, action in actions.items():
            if agent not in self.agents:
                raise ValueError(f"{agent!r} is not flying (agents: {', '.join(self.agents)})")
            a = np.asarray(action, dtype="<f4").reshape(-1)
            if a.shape[0] != self._act_dim:
                raise ValueError(f"{agent}: action must have {self._act_dim} values, got {a.shape[0]}")
            if not np.isfinite(a).all():
                raise ValueError(f"{agent}: action must be finite")
            batch[self.possible_agents.index(agent)] = a
        extra: dict[str, Any] = {}
        if pilots is not None:
            extra["pilots"] = [pilots.get(a) if a in self.agents else None for a in self.possible_agents]
        reply, payload = self._bridge.call("team_step", batch.tobytes(), **extra)
        obs_all = Bridge.floats(payload).reshape(-1, self._obs_dim)
        team = _snake(reply["team"])
        self._team = team
        obs, rewards, terms, truncs, infos = {}, {}, {}, {}, {}
        for i, agent in enumerate(self.possible_agents):
            if agent not in self.agents:
                continue
            info = _snake(reply["infos"][i])
            if "action" in info:
                info["action"] = np.asarray(info["action"], dtype=np.float32)
            info["pos"] = np.asarray(team["pos"][i], dtype=np.float64)
            info["team_coverage"] = team["team_coverage"]
            obs[agent] = obs_all[i]
            rewards[agent] = float(reply["rewards"][i])
            terms[agent] = bool(reply["terminated"][i])
            truncs[agent] = bool(reply["truncated"][i])
            infos[agent] = info
        self.agents = [a for a in self.agents if not (terms[a] or truncs[a])]
        return obs, rewards, terms, truncs, infos


def make_team(task: str | None = "hard", drones: int = 3, **kwargs: Any) -> FrontierFlyTeamEnv:
    """Build a :class:`FrontierFlyTeamEnv`."""
    return FrontierFlyTeamEnv(task, drones=drones, **kwargs)
