"""Score a pilot on FrontierBench, the same way the TypeScript CLI does.

FrontierBench is a frozen set of indoor exploration tasks with fixed seeds: each
task has a dev split (tune on it freely) and a test split (score on it once).

Without ``--track`` this is the v3 board (``src/bench/tasks.ts``, ``npm run
bench:score``): the score is the mean flown coverage over tasks; ``safeShare`` is
the share of flights that touched nothing.

With ``--track`` it is one of the FrontierBench Hard scoreboard tracks
(``src/bench/hard.ts``, ``frontier-fly bench --track``): ``hard`` (40 m buildings,
30 s sprints, the quadrotor in the dark, several floors), ``return`` (come home or
score 0), ``drift`` (fly on your own pose estimate), ``sensor`` (broken sensors),
``drift-hard`` (a short-range ToF ring), ``overwatch`` (keep a lost person in
view), ``integrity`` (report how far your pose may be off) and ``dynamic``
(people walking, doors shutting). A track ranks pilots by ``cameraScore`` (the
forward camera's footprint), except overwatch (``watchScore``) and integrity
(``integrityScore``).

    python -m frontierfly.bench --pilot planner --split dev --tasks room,hard
    python -m frontierfly.bench --track hard --pilot planner-view --split dev
    python -m frontierfly.bench --policy my_module:make_policy --split test --out result.json
    python -m frontierfly.bench --entry bench/entries/example-python/pilot.py --split dev
"""

from __future__ import annotations

import argparse
import importlib
import json
import os
import sys
import time
from typing import Any, Callable

import numpy as np

from .env import FrontierFlyEnv
from .drone import DroneSpec
from .pilot import Pilot, action_array, context_from, load_pilot, protection_level_of

Policy = Any

#: The FrontierBench Hard scoreboard tracks, in the order the scoreboard lists them.
TRACKS = ("hard", "return", "drift", "sensor", "drift-hard", "overwatch", "integrity", "dynamic")


def _flights(env: FrontierFlyEnv, task: str, split: str, track: str | None) -> int:
    if track is not None:
        return int(env._bridge.hello["tracks"][track]["flights"][split])
    _, info = env.bench_reset(task, split, 0)
    return int(info["flights"])


def track_score(result: dict[str, Any]) -> tuple[str, float]:
    """The number a scoreboard track ranks pilots by, and its name, for a result of ``evaluate(track=...)``."""
    track = result.get("track", "hard")
    if track == "overwatch":
        return "overwatch score", float(result.get("watchScore", 0.0))
    if track == "integrity":
        return "integrity score", float(result.get("integrityScore", 0.0))
    return "camera score", float(result.get("cameraScore", 0.0))


def _task_value(e: dict[str, Any], track: str | None) -> float:
    if track is None:
        return float(e["coverage"])
    if track == "overwatch":
        return float(e["watch"]["score"])
    if track == "integrity":
        return float(e["integrity"]["score"])
    return float(e["camera"]["footprint"])


def _fly_flight(env: FrontierFlyEnv, policy: Policy, obs: Any, info: dict[str, Any]) -> tuple[dict[str, Any], str]:
    """Fly one flight that ``bench_reset`` or ``building_reset`` just started, with any ``evaluate`` policy.

    Returns the scored episode and why the flight ended: ``covered`` (95% of the air flown), ``crashed``,
    ``contacts`` (too many touches, or out of the building), ``stalled`` (no new air flown for a while, so
    the flight was cut) or ``time``.
    """
    builtin = isinstance(policy, str)
    v1 = isinstance(policy, Pilot)
    pl = getattr(policy, "protection_level", None) if not builtin and not v1 else None
    max_steps = int(info["context"]["maxSteps"])
    if v1:
        policy.reset(context_from(info["context"]))
    elif not builtin and hasattr(policy, "reset"):
        policy.reset(info, env)
    while True:
        if builtin:
            obs, _, term, trunc, step = env.step_pilot(policy)
        elif v1:
            action = action_array(policy.act(obs, env.pilot_frame()))
            level = protection_level_of(policy)
            obs, _, term, trunc, step = env.step(action, protection_level=None if np.isnan(level) else level)
        else:
            action = policy.act(obs, env) if hasattr(policy, "act") else policy(obs)
            claim = pl() if pl is not None else None
            obs, _, term, trunc, step = env.step(np.asarray(action, dtype=np.float32), protection_level=claim)
        if term or trunc:
            episode: dict[str, Any] = step["episode"]
            if episode["crashed"]:
                ended = "crashed"
            elif step["success"]:
                ended = "covered"
            elif episode["steps"] >= max_steps:
                ended = "time"
            else:
                ended = "contacts" if term else "stalled"
            return episode, ended


#: How a flight's end reads in a sentence. ``time`` and ``crashed`` need no explaining.
_ENDINGS = {
    "covered": "{n} flew 95% and finished early",
    "contacts": "{n} ended on too many contacts",
    "stalled": "{n} cut short after 25 s without flying through new air",
}


def _ending_text(ended: str, seconds: float) -> str:
    """How one flight ended, for its log line."""
    if ended == "time":
        return f"flew the whole {seconds:.0f} s"
    if ended == "stalled":
        return f"cut short at {seconds:.0f} s after 25 s without flying through new air"
    return {"covered": "covered the building", "crashed": "crashed", "contacts": "stopped for too many contacts"}[ended] + f" at {seconds:.0f} s"


def _endings_text(ended: list[str]) -> str:
    """The endings worth telling a person about, or an empty string."""
    parts = [text.format(n=ended.count(key)) for key, text in _ENDINGS.items() if key in ended]
    return "; ".join(parts)


def _resolve_policy(policy: Policy, pilots: list[str]) -> Policy:
    """Turn what a person passed as a pilot into something ``_fly_flight`` flies: a ``pilot.py`` path is loaded, an id is checked."""
    if isinstance(policy, os.PathLike) or (isinstance(policy, str) and policy.endswith(".py")):
        return load_pilot(os.fspath(policy))
    if isinstance(policy, str):
        if policy not in pilots:
            raise ValueError(f"unknown pilot {policy!r}; known: {', '.join(pilots)}, or the path of a pilot.py")
    elif not callable(policy) and not callable(getattr(policy, "act", None)):
        raise TypeError(f"a pilot is a built-in id, a pilot.py path, a Pilot, or a callable policy(obs); got {type(policy).__name__}")
    return policy


def _policy_name(policy: Policy) -> str:
    """The name a result carries for a pilot."""
    if isinstance(policy, str):
        return policy
    return str(getattr(policy, "name", None) or getattr(policy, "__name__", None) or type(policy).__name__)


def evaluate(
    policy: Policy,
    split: str = "dev",
    tasks: list[str] | None = None,
    *,
    name: str | None = None,
    log: Callable[[str], None] | None = None,
    max_flights: int | None = None,
    track: str | None = None,
    drone: DroneSpec | None = None,
) -> dict[str, Any]:
    """Fly every flight of ``split`` (or the listed ``tasks``) and score it.

    ``policy`` is one of:

    * a built-in pilot id (``env.pilots``: ``planner-view``, ``learned-view``,
      ``planner``, ``planner-tracker``, the published baselines ``yamauchi``,
      ``nbvp``, ``info-gain``, ``rapid-frontier``, ``boustrophedon``, and more),
      flown inside the simulator;
    * the path of a ``pilot.py`` whose ``make_pilot()`` returns a ``Pilot``;
    * a callable ``policy(obs) -> action``;
    * a :class:`frontierfly.pilot.Pilot` (pilot interface v1, the one leaderboard
      entries use): ``reset(ctx)``, ``act(obs, frame)``, ``protection_level()``,
      fed exactly what the TypeScript scorer feeds a ``pilot.py`` entry;
    * an object with ``act(obs, env) -> action`` and optionally ``reset(info, env)``,
      called at the start of each flight, and ``protection_level() -> float``,
      asked after each ``act`` on the integrity track (meters; ``math.inf`` for no
      trust; without it the claim is 0). ``env.sensor_frame()`` gives the pose,
      lidar and seen/visited grids a bench pilot may use.

    ``track`` scores a FrontierBench Hard scoreboard track (``TRACKS``) instead of
    the v3 tasks; ``tasks`` then names that track's tasks.

    ``drone`` flies a drone of your own (``frontierfly.drone``): a built-in id, a
    drone file's path or its JSON. Any drone but the default (``frontier-ducted``) is
    not a leaderboard score; the result and every episode record the drone's id.

    ``max_flights`` caps the flights per task (for smoke tests; a capped run is
    not a FrontierBench score). Returns the summary the TypeScript scorer writes:
    ``score``, ``safeShare``, per-task stats, every episode, and on a track its
    ``cameraScore``, ``watchScore`` or ``integrityScore``.
    """
    if split not in ("dev", "test"):
        raise ValueError('split must be "dev" or "test"')
    if track is not None and track not in TRACKS:
        raise ValueError(f"unknown track {track!r}; known: {', '.join(TRACKS)}")
    env = FrontierFlyEnv("room", drone=drone)
    try:
        hello = env._bridge.hello
        task_defs = hello["tracks"][track]["tasks"] if track is not None else hello["tasks"]
        all_tasks = [t["id"] for t in task_defs]
        chosen = tasks or all_tasks
        unknown = [t for t in chosen if t not in all_tasks]
        if unknown:
            raise ValueError(f"unknown task(s) {unknown}; known: {all_tasks}")
        policy = _resolve_policy(policy, env.pilots)
        builtin = isinstance(policy, str)
        episodes: list[dict[str, Any]] = []
        t0 = time.time()
        endings: dict[str, list[str]] = {}
        for task in chosen:
            n = _flights(env, task, split, track)
            if max_flights is not None:
                n = min(n, max_flights)
            mine = []
            endings[task] = []
            for i in range(n):
                obs, info = env.bench_reset(task, split, i, track)
                episode, ended = _fly_flight(env, policy, obs, info)
                mine.append(episode)
                endings[task].append(ended)
            episodes.extend(mine)
            if log:
                value = sum(_task_value(e, track) for e in mine) / max(1, len(mine))
                crashed = sum(1 for e in mine if e["crashed"])
                log(f"{task}: {value * 100:.1f}% over {len(mine)} flights, {crashed} crashed ({time.time() - t0:.0f} s)")
                # The number above is air flown through. A pilot that looks into every room from the door scores
                # low on it, so say what it saw, and why flights ended before their time ran out.
                notes = [f"flew through {value * 100:.0f}% of the air, sensors swept {sum(e['footprint'] for e in mine) / max(1, len(mine)) * 100:.0f}% of the floor"] if track is None else []
                early = _endings_text(endings[task])
                if early:
                    notes.append(early)
                if notes:
                    log(f"  {'; '.join(notes)}")
        extra: dict[str, Any] = {} if track is None else {"track": track}
        reply, _ = env._bridge.call("summarize", episodes=episodes, **extra)
    finally:
        env.close()
    label = name or _policy_name(policy)
    head: dict[str, Any] = {"bench": hello["benchVersion"]} if track is None else {"hard": hello["hardVersion"], **({"track": track} if track != "hard" else {})}
    return {
        **head,
        "name": label,
        "source": f"baseline:{policy}" if builtin else "python",
        "split": split,
        "partial": max_flights is not None,
        **({"drone": episodes[0]["drone"]} if episodes and "drone" in episodes[0] else {}),
        # A track's result lists the tasks flown (as the CLI's does); v3's lists all seven (as bench:score's does).
        "taskDefs": task_defs if track is None else [t for t in task_defs if t["id"] in chosen],
        **reply["summary"],
        "episodes": episodes,
    }


def _load(spec: str) -> Policy:
    module, _, attr = spec.partition(":")
    obj = getattr(importlib.import_module(module), attr or "policy")
    # A factory (class or zero-argument function) builds the policy.
    if isinstance(obj, type) or (callable(obj) and getattr(obj, "__frontierfly_factory__", False)):
        return obj()
    return obj


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m frontierfly.bench", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    who = parser.add_mutually_exclusive_group()
    who.add_argument("--pilot", default=None, help="built-in pilot id, or the path of a pilot.py (default: planner)")
    who.add_argument("--policy", default=None, help="module:attr of a policy callable, policy object or policy class")
    who.add_argument("--entry", default=None, help="a leaderboard entry's pilot.py (make_pilot() returning a frontierfly.pilot.Pilot)")
    parser.add_argument("--track", default=None, choices=TRACKS, help="a FrontierBench Hard scoreboard track (default: the v3 tasks)")
    parser.add_argument("--split", default="dev", choices=["dev", "test"])
    parser.add_argument("--tasks", default="", help="comma-separated task ids (default: all of the track's or v3's)")
    parser.add_argument("--drone", default=None, help="fly this drone: a built-in id or a drone file (default: the default airframe)")
    parser.add_argument("--max-flights", type=int, default=None, help="cap flights per task (smoke tests only)")
    parser.add_argument("--out", default="", help="write the result JSON here")
    parser.add_argument("--list-tracks", action="store_true", help="print each scoreboard track's tasks and exit")
    args = parser.parse_args(argv)
    if args.list_tracks:
        env = FrontierFlyEnv("room")
        try:
            for track, spec in env._bridge.hello["tracks"].items():
                print(f"{track:<12} {', '.join(t['id'] for t in spec['tasks'])}")
        finally:
            env.close()
        return 0
    policy: Policy = load_pilot(args.entry) if args.entry else _load(args.policy) if args.policy else (args.pilot or "planner")
    tasks = [t for t in args.tasks.split(",") if t] or None
    result = evaluate(policy, args.split, tasks, log=print, max_flights=args.max_flights, track=args.track, drone=args.drone)
    partial = " [partial run: not comparable to the leaderboard]" if result["partial"] else ""
    if not partial and result.get("drone", "frontier-ducted") != "frontier-ducted":
        partial = f" [drone {result['drone']}: not comparable to the leaderboard]"
    if args.track is not None:
        label, value = track_score(result)
        crashed = sum(1 for e in result["episodes"] if e["crashed"])
        print(f"{result['name']}: {args.track} track {label} {value * 100:.1f}%, {crashed}/{len(result['episodes'])} crashed{partial}")
    else:
        print(f"{result['name']}: score {result['score'] * 100:.1f}%, {result['safeShare'] * 100:.0f}% of flights touched nothing{partial}")
    if args.out:
        with open(args.out, "w", encoding="utf8") as fh:
            json.dump(result, fh, indent=2)
            fh.write("\n")
    return 0


if __name__ == "__main__":
    from . import _cli

    sys.exit(_cli.run(main, "python -m frontierfly.bench"))
