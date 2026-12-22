"""The command line: fly your pilot, your drone and your building without writing a script.

    python -m frontierfly doctor                                   check this machine can run it
    python -m frontierfly check office.dxf                         read a floor plan and check it can be flown
    python -m frontierfly drone --new my-drone.json                write a drone file to start from
    python -m frontierfly drone my-drone.json                      check a drone file
    python -m frontierfly fly office.dxf --pilot my_pilot/pilot.py --drone my-drone.json
    python -m frontierfly crash-test --pilot my_pilot/pilot.py --drone my-drone.json --building office.dxf
    python -m frontierfly bench --track hard --pilot my_pilot/pilot.py --split dev

``frontierfly <command>`` is the same thing. Each command's ``--help`` lists its options.
Exit codes: 0 done, 1 a failed run or an error in the pilot, 2 a usage error (nothing ran), 3 this
machine cannot run it.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Any

from . import _cli, bench, building, doctor, lab
from .drone import check_drone

_LIGHTING = ("day", "dusk", "night-lit", "night-dark", "ir")


def _progress(line: str) -> None:
    print(line, file=sys.stderr, flush=True)


def _write_json(path: str, value: Any) -> None:
    with open(path, "w", encoding="utf8") as fh:
        json.dump(value, fh, indent=2)
        fh.write("\n")
    _progress(f"wrote {path}")


def _plan_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("plan", nargs="+", help="GeoJSON, ASCII DXF, a ROS map .yaml (its image is read from beside it) or a plan .json")


def _fly(argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="python -m frontierfly fly", description="Fly a pilot through your floor plan and print what it covered.")
    _plan_args(p)
    p.add_argument("--pilot", default="planner", help="a pilot.py (make_pilot() returning a frontierfly.Pilot) or a built-in id (default: planner)")
    p.add_argument("--drone", default=None, help="a built-in drone id or a drone file (default: the default airframe)")
    p.add_argument("--flights", type=int, default=3, help="flights, one per seed (default: 3)")
    p.add_argument("--seed", type=int, default=1, help="first seed (default: 1); with --quad it draws the sensor noise and dynamics, without it every seed flies the same flight")
    p.add_argument("--lighting", default="day", choices=_LIGHTING)
    p.add_argument("--quad", action="store_true", help="fly the quadrotor model, not the kinematic drone")
    p.add_argument("--out", default="", help="write the flights as JSON")
    a = p.parse_args(argv)
    r = building.fly(a.plan, a.pilot, flights=a.flights, seed=a.seed, lighting=a.lighting, quad=a.quad, drone=a.drone, log=_progress)
    n = len(r["episodes"])
    if n > 1 and all({**e, "seed": 0} == {**r["episodes"][0], "seed": 0} for e in r["episodes"]):
        _progress("note: every flight was identical, so this is one result and not a rate. Add --quad: each seed then draws its own sensor noise and dynamics.")
    print(f"{r['pilot']} in {r['building']}: flew {r['coverage'] * 100:.1f}% of the reachable air, its sensors swept {r['footprint'] * 100:.1f}% of the floor, {r['crashes']}/{n} crashed")
    if a.out:
        _write_json(a.out, r)
    return 0


def _check(argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="python -m frontierfly check", description="Read a floor plan and check every room can be reached.")
    _plan_args(p)
    p.add_argument("--json", action="store_true", help="print what was read as JSON")
    p.add_argument("--out", default="", help="write the plan as JSON, which every command reads back exactly")
    a = p.parse_args(argv)
    info = building.check(a.plan)
    if a.json:
        print(json.dumps({k: v for k, v in info.items() if k != "plan"}, indent=2))
    else:
        s = info.get("summary")
        name = (info.get("plan") or {}).get("id", a.plan[0])
        if s:
            start = "starts at the entrance" if s["entrance"] else "no entrance found, so it starts in the largest room"
            print(f"{name}: {s['rooms']} rooms, {s['doors']} doors, {s['planSize'][0]:.1f} x {s['planSize'][1]:.1f} m; {start}")
        for w in info["warnings"]:
            print(f"  note: {w}")
        for problem in info["problems"]:
            print(f"  problem: {problem}")
        print("It can be flown." if info["ok"] else "It cannot be flown yet: fix the problems above and check again.")
    if a.out and info.get("plan"):
        _write_json(a.out, info["plan"])
    return 0 if info["ok"] else _cli.FAILURE


def _drone(argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="python -m frontierfly drone", description="Check a drone, or write a drone file to start from.")
    p.add_argument("drone", nargs="?", default="frontier-ducted", help="a built-in id or a drone file (default: the default airframe)")
    p.add_argument("--new", default="", metavar="FILE", help="write that drone's file here, to edit into your own")
    a = p.parse_args(argv)
    if a.new and os.path.exists(a.new):
        raise ValueError(f"{a.new} already exists: name a new file")
    d = check_drone(a.drone)
    if a.drone.endswith(".json"):
        print(f"{a.drone} is a valid drone file.")
    print(d["description"])
    if a.new:
        _write_json(a.new, d["spec"])
    return 0


_COMMANDS = {"doctor": doctor.main, "check": _check, "drone": _drone, "fly": _fly, "crash-test": lab.main, "bench": bench.main}


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] in ("-h", "--help", "help"):
        print(__doc__)
        return 0 if args else _cli.USAGE
    command = _COMMANDS.get(args[0])
    if command is None:
        print(f"frontierfly: unknown command {args[0]!r}; commands: {', '.join(_COMMANDS)}\n  next: python -m frontierfly --help", file=sys.stderr)
        return _cli.USAGE
    hint = "python -m frontierfly drone --new my-drone.json writes a complete file to edit." if args[0] == "drone" else None
    return _cli.run(lambda: command(args[1:]), f"python -m frontierfly {args[0]}", hint)


if __name__ == "__main__":
    sys.exit(main())
