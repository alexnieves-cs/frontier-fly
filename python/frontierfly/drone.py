"""Bring your own drone: drone files (``drones/drone.schema.json``) for the env and the scorer.

A drone is a built-in id (``frontier-ducted``, the default every published score was
flown with, ``micro-whoop``, ``heavy-inspector`` and ``crazyflie-21``), the path of a drone file, or a
drone file already loaded as a dict. The simulator checks it and says which field is
wrong; ``docs/DRONES.md`` explains every field.

    env = frontierfly.make("hard", drone="micro-whoop")
    env = frontierfly.make("hard", drone="my-drone.json")

``python -m frontierfly drone --new my-drone.json`` writes the default airframe's file to start from,
and ``python -m frontierfly drone my-drone.json`` checks yours (``check_drone`` from Python).
"""

from __future__ import annotations

import json
import os
from typing import Any, Union

#: What ``drone=`` accepts: a built-in id, a drone file's path, or its parsed JSON.
DroneSpec = Union[str, "os.PathLike[str]", "dict[str, Any]"]


def load_drone(drone: DroneSpec | None) -> str | dict[str, Any] | None:
    """What the simulator is sent for ``drone``: a built-in id, or the file's JSON.

    A string that names an existing file, or ends in ``.json``, is read as a drone file;
    any other string is a built-in id (the simulator lists them if it is unknown).
    """
    if drone is None:
        return None
    if isinstance(drone, dict):
        return drone
    path = os.fspath(drone)
    if os.path.isfile(path) or path.endswith(".json"):
        try:
            with open(path, encoding="utf8") as fh:
                data = json.load(fh)
        except FileNotFoundError:
            raise ValueError(f"drone file {path!r} not found") from None
        except json.JSONDecodeError as e:
            raise ValueError(f"drone file {path!r} is not JSON: {e}") from None
        if not isinstance(data, dict):
            raise ValueError(f"drone file {path!r} must hold a JSON object")
        return data
    return path


def check_drone(drone: DroneSpec) -> dict[str, Any]:
    """Check a drone without flying it: ``id``, a one-line ``description`` and its full file as ``spec``.

    Raises ``BridgeError`` naming every field that is missing or out of range.
    """
    from ._bridge import Bridge

    bridge = Bridge()
    try:
        reply, _ = bridge.call("drone", drone=load_drone(drone))
    finally:
        bridge.close()
    return reply
