"""Bring your own building: fly frontier-fly in your own floor plan.

    from frontierfly import building

    info = building.check("office.dxf")            # what was read, and whether every room is reachable
    result = building.fly("office.dxf", pilot="planner", flights=3)
    env = frontierfly.make(None, building="office.geojson")   # a Gymnasium env that flies it

Formats (docs/BUILDINGS.md): GeoJSON with ``kind`` = wall / door / window / room features, ASCII DXF
with wall / door / window / room layers, a ROS map_server map (``map.yaml`` plus its PGM or PNG; the
image is read from beside the ``.yaml``), or a plan ``.json`` written by ``frontier-fly import --out``.
Rooms and doors are found from the walls when a file leaves them out.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any, Union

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
    pilot: str = "planner",
    *,
    flights: int = 3,
    seed: int = 1,
    lighting: str = "day",
    quad: bool = False,
    drone: Any = None,
) -> dict[str, Any]:
    """Fly a built-in pilot through your floor plan, one scored flight per seed.

    Returns ``coverage`` (mean share of the reachable air flown), ``footprint`` (mean share swept by
    the 3 m sensor footprint), ``crashes`` and ``episodes`` (each flight's full record, as
    ``frontier-fly fly --out`` writes them). ``drone`` flies your own drone, as ``FrontierFlyEnv``'s
    ``drone`` does.
    """
    from .env import FrontierFlyEnv

    env = FrontierFlyEnv(None, building=source, lighting=lighting, dynamics="quad" if quad else "kinematic", drone=drone)
    episodes = []
    try:
        for k in range(int(flights)):
            env.building_reset(seed=int(seed) + k)
            while True:
                _, _, terminated, truncated, info = env.step_pilot(pilot)
                if "episode" in info:
                    episodes.append(info["episode"])
                    break
                if terminated or truncated:
                    raise RuntimeError("the flight ended without a score")
    finally:
        env.close()
    n = max(1, len(episodes))
    return {
        "building": env.building["id"] if env.building else None,
        "pilot": pilot,
        "coverage": sum(e["coverage"] for e in episodes) / n,
        "footprint": sum(e["footprint"] for e in episodes) / n,
        "crashes": sum(1 for e in episodes if e["crashed"]),
        "episodes": episodes,
    }
