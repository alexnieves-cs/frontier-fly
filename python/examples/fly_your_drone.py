"""Fly a drone of your own: the built-in planner on the default airframe and on a drone file.

    python python/examples/fly_your_drone.py drones/micro-whoop.json

A drone is a built-in id or a drone file (drones/drone.schema.json, docs/DRONES.md).
Flights on any drone but the default are comparisons, not leaderboard scores.
"""

from __future__ import annotations

import sys

from frontierfly.bench import evaluate


def main(drone: str) -> None:
    for which in (None, drone):
        r = evaluate("planner-view", "dev", ["sprint"], track="hard", max_flights=3, drone=which)
        crashed = sum(1 for e in r["episodes"] if e["crashed"])
        print(f"{r.get('drone', 'frontier-ducted'):<18} camera score {r['cameraScore'] * 100:5.1f}%  crashed {crashed}/{len(r['episodes'])}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "micro-whoop")
