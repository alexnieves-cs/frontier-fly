"""Bring your own building: fly frontier-fly in your own floor plan.

    from frontierfly import building

    info = building.check("office.dxf")            # what was read, and whether every room is reachable
    result = building.fly("office.dxf", pilot="planner", flights=3)   # or pilot=MyPilot(), or "my_pilot/pilot.py"
    env = frontierfly.make(None, building="office.geojson")   # a Gymnasium env that flies it

Formats (docs/BUILDINGS.md): GeoJSON with ``kind`` = wall / door / window / room features, ASCII DXF
with wall / door / window / room layers, a ROS map_server map (``map.yaml`` plus its PGM or PNG; the
image is read from beside the ``.yaml``), or a plan ``.json`` written by ``frontier-fly import --out``.
Rooms and doors are found from the walls when a file leaves them out.

From a terminal: ``python -m frontierfly check office.dxf`` and
``python -m frontierfly fly office.dxf --pilot my_pilot/pilot.py``.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any, Callable, Union

from ._bridge import Bridge

__all__ = ["check", "fly", "load_files"]

_PathLike = Union[str, "os.PathLike[str]"]


def load_files(source: Any) -> list[tuple[str, bytes]]:
    """The file names and bytes a building import needs: a ``.yaml`` brings the image it names."""
    paths = [Path(p) for p in (source if isinstance(source, (list, tuple)) else [source])]
    if not paths:
        raise ValueError("name the floor plan file")
    files = []
    for p in paths:
        if not p.is_file():
            raise FileNotFoundError(f"no such file: {p}")
        files.append((p.name, p.read_bytes()))
    if len(paths) == 1 and paths[0].suffix.lower() in (".yaml", ".yml"):
        m = re.search(r"^\s*image\s*:\s*['\"]?([^'\"#\n]+?)['\"]?\s*(#.*)?$", files[0][1].decode("utf-8", "replace"), re.M)
        if not m:
            raise ValueError(f"{paths[0]} does not name its image (the image: key)")
        image = paths[0].parent / Path(m.group(1).strip()).name
        if not image.is_file():
            raise FileNotFoundError(f"{paths[0]} names {image.name}, which is not beside it")
        files.append((image.name, image.read_bytes()))
    return files


def _import(bridge: Bridge, source: Any, *, format: str | None = None, resolution: float | None = None, door_width: float | None = None) -> dict[str, Any]:
    files = load_files(source)
    opts: dict[str, Any] = {}
    if format is not None:
        opts["format"] = format
    if resolution is not None:
        opts["resolution"] = float(resolution)
    if door_width is not None:
        opts["doorWidth"] = float(door_width)
    reply, _ = bridge.call(
        "building",
        b"".join(data for _, data in files),
        names=[name for name, _ in files],
        sizes=[len(data) for _, data in files],
        **opts,
    )
    # The wire says "flyable": "ok" is the protocol's own success flag.
    info = {"ok": bool(reply.pop("flyable", False))}
    info.update(reply)
    return info


def check(source: _PathLike | list[_PathLike], *, format: str | None = None, resolution: float | None = None, door_width: float | None = None) -> dict[str, Any]:
    """Import a floor plan and check it can be flown.

    Returns ``ok`` (it converts and every free voxel at flight altitude is reachable from the
    start), ``problems``, ``warnings`` (what the importer guessed), ``summary`` (rooms, size, doors,
    whether an entrance was found) and ``plan`` (the plan record; save it as JSON to fly it again).
    """
    bridge = Bridge()
    try:
        return _import(bridge, source, format=format, resolution=resolution, door_width=door_width)
    finally:
        bridge.close()


def fly(
    source: _PathLike | list[_PathLike],
    pilot: Any = "planner",
    *,
    flights: int = 3,
    seed: int = 1,
    lighting: str = "day",
    quad: bool = False,
    drone: Any = None,
    log: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Fly a pilot through your floor plan, one scored flight per seed.

    ``pilot`` is a built-in id, the path of a ``pilot.py`` (``make_pilot()``, ``docs/PILOTS.md``), or
    anything ``frontierfly.bench.evaluate`` takes as a policy: a ``frontierfly.Pilot``, a callable
    ``policy(obs)``, or an object with ``act(obs, env)``. ``drone`` flies your own drone, as
    ``FrontierFlyEnv``'s ``drone`` does. ``log`` is called with a line after every flight.

    Pass ``quad=True`` when you fly more than one: without it the drone has no noise, so a deterministic
    pilot flies the same flight on every seed.

    Returns ``coverage`` (mean share of the reachable air flown), ``footprint`` (mean share swept by
    the 3 m sensor footprint), ``crashes``, ``endings`` (why each flight ended: ``covered``,
    ``crashed``, ``contacts``, ``stalled`` or ``time``) and ``episodes`` (each flight's full record, as
    ``frontier-fly fly --out`` writes them).
    """
    # bench imports env, which imports this module's importer when it is given a building.
    from .bench import _ending_text, _fly_flight, _policy_name, _resolve_policy
    from .env import FrontierFlyEnv

    if int(flights) < 1:
        raise ValueError("flights must be at least 1")
    env = FrontierFlyEnv(None, building=source, lighting=lighting, dynamics="quad" if quad else "kinematic", drone=drone)
    episodes: list[dict[str, Any]] = []
    endings: list[str] = []
    try:
        policy = _resolve_policy(pilot, env.pilots)
        for k in range(int(flights)):
            obs, info = env.building_reset(seed=int(seed) + k)
            episode, ended = _fly_flight(env, policy, obs, info)
            episodes.append(episode)
            endings.append(ended)
            if log:
                log(f"flight {k + 1} (seed {int(seed) + k}): flew {episode['coverage'] * 100:.1f}%, saw {episode['footprint'] * 100:.1f}%, {episode['collisions']} contacts, {_ending_text(ended, episode['steps'] / 20)}")
    finally:
        env.close()
    n = len(episodes)
    return {
        "building": env.building["id"] if env.building else None,
        "pilot": _policy_name(policy),
        "coverage": sum(e["coverage"] for e in episodes) / n,
        "footprint": sum(e["footprint"] for e in episodes) / n,
        "crashes": sum(1 for e in episodes if e["crashed"]),
        "endings": endings,
        "episodes": episodes,
    }


if __name__ == "__main__":
    raise SystemExit("frontierfly: this module has no command line.\n  next: python -m frontierfly check <plan>, or python -m frontierfly fly <plan> --pilot my_pilot/pilot.py")
