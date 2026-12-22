"""The crash test: fly your pilot, your drone and your building through ten conditions and read where it fails.

    from frontierfly import lab

    report = lab.crash_test(MyPilot, drone="my-drone.json", building="office.dxf")
    print(report)                    # the verdict, what breaks it, why, and what to fix first
    report.save("report.json")       # the report file the site, the command line and CI read

Ten conditions (calm, lights off, a draught, people walking, doors closing, its own drifting position, a lidar
sector failing, a dead flow sensor, a weak motor, and a bad day with several at once) are flown over the same
buildings on the same seeds, so a crash whose calm twin came home is the condition's doing. The flights, the
diagnosis, the verdict and the report come from the same engine as everywhere else in frontier-fly.

``pilot`` is what ``frontierfly.pilot`` describes: a :class:`~frontierfly.pilot.Pilot` class or a function that
makes one, a ``Pilot`` object, a plain ``policy(obs)``, the path of a ``pilot.py`` that defines ``make_pilot()``, or a built-in pilot's id.

    python -m frontierfly crash-test --pilot pilot.py --drone my-drone.json --building office.dxf --out report.json

exits 1 when the pilot is not ready or raises an error (no report is written then), 2 on a usage error, 3 when
this machine cannot run it, 0 otherwise. Everything is simulated: a verdict is about this test, not
about any real flight.
"""

from __future__ import annotations

import argparse
import hashlib
import inspect
import json
import os
import sys
import threading
import time
from datetime import date
from pathlib import Path
from typing import Any, Callable, Union

from . import _cli
from . import building as _building
from ._bridge import Bridge, BridgeError
from .drone import DroneSpec, load_drone
from .env import _decode_frame
from .pilot import Pilot, action_array, check_pilot, context_from, load_pilot

__all__ = ["DEPTHS", "Report", "crash_test", "load_report"]

#: Buildings (or repeat flights of your building) per condition; a test flies ten conditions.
DEPTHS = {"quick": 3, "standard": 10, "thorough": 30}

#: A pilot: a Pilot object, a class or function that makes one, a policy(obs), a pilot.py's path, or a built-in id.
PilotSpec = Union[Pilot, Callable[..., Any], str, "os.PathLike[str]"]


class Report:
    """A crash-test report. ``data`` is the whole report as the JSON file holds it."""

    def __init__(self, data: dict[str, Any], exit_code: int) -> None:
        self.data = data
        #: 1 when the verdict is ``not-ready``, else 0: what a command that ran the test exits with.
        self.exit_code = exit_code

    @property
    def verdict(self) -> str:
        """``not-ready``, ``limits`` (ready with limits), ``passed`` or ``unproven`` (too few flights to say)."""
        return str(self.data["verdict"]["verdict"])

    @property
    def title(self) -> str:
        """The verdict in words."""
        return str(self.data["verdict"]["title"])

    @property
    def summary(self) -> str:
        """The reason for the verdict, in a sentence or two."""
        return str(self.data["verdict"]["summary"])

    @property
    def conditions(self) -> list[dict[str, Any]]:
        """What each condition did: ``flights``, ``crashed``, ``lost``, ``seen``, ``grade``, ``onlyHere``."""
        return list(self.data["verdict"]["conditions"])

    @property
    def causes(self) -> list[dict[str, Any]]:
        """Why it crashed, most common first: ``title``, ``crashes``, ``fix``, ``conditions``."""
        return list(self.data["verdict"]["causes"])

    @property
    def limits(self) -> list[str]:
        """What an operator would have to respect."""
        return list(self.data["verdict"]["limits"])

    @property
    def flights(self) -> list[dict[str, Any]]:
        """Every flight: ``condition``, ``seed``, ``crashed``, ``returned``, ``seen``, ``seconds``, ``crash``."""
        return list(self.data["flights"])

    def save(self, path: str | os.PathLike[str]) -> Path:
        """Write the report file (JSON). :func:`load_report` and the rest of frontier-fly open it."""
        out = Path(path)
        if out.suffix.lower() != ".json":
            raise ValueError(f"a report is saved as .json, not {out.suffix or 'a file without an extension'}")
        out.write_text(json.dumps(self.data, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n", encoding="utf8")
        return out

    def __repr__(self) -> str:
        v = self.data["verdict"]
        return f"<Report {self.verdict}: {v['crashed']} of {v['flights']} flights crashed>"

    def __str__(self) -> str:
        v = self.data["verdict"]
        low, high = v["crashInterval"]
        lines = [
            f"{self.data['subject']['name']}: {self.title}",
            self.summary,
            "",
            f"{v['crashed']} of {v['flights']} flights crashed ({100 * v['crashRate']:.0f}%, 95% interval {100 * low:.0f} to {100 * high:.0f}%); {v['lost']} more did not come back.",
            "",
            f"{'Condition':<20}{'Crashed':>9}{'Lost':>7}{'Seen':>7}  Result",
        ]
        for c in self.conditions:
            lines.append(f"{c['label']:<20}{c['crashed']:>4} of {c['flights']:<2}{c['lost']:>6}{100 * c['seen']:>6.0f}%  {c['grade']}")
        if self.causes:
            lines += ["", "Why it crashed"]
            lines += [f"  {c['crashes']}x {c['title']}. {c['fix']}" for c in self.causes]
        if self.limits:
            lines += ["", "Limits"] + [f"  {limit}" for limit in self.limits]
        lines += ["", "Every flight here is simulated: this is not a safety certificate."]
        return "\n".join(lines)


def load_report(path: str | os.PathLike[str]) -> Report:
    """Open a report file from Python, the site or CI. It is checked, and its verdict worked out again from its flights."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf8"))
    except ValueError as err:
        raise ValueError(f"{os.fspath(path)} is not JSON: {err}") from None
    bridge = Bridge("--lab")
    try:
        reply, _ = bridge.call("read", report=data)
    except BridgeError as err:
        raise ValueError(f"{os.fspath(path)}: {err}") from None
    finally:
        bridge.close()
    return Report(reply["report"], int(reply["exitCode"]))


class _PolicyPilot(Pilot):
    """A plain ``policy(obs)`` as a pilot."""

    def __init__(self, policy: Callable[[Any], Any]) -> None:
        self.policy = policy
        self.name = str(getattr(policy, "name", None) or getattr(policy, "__name__", None) or type(policy).__name__)

    def act(self, obs: Any, frame: Any) -> Any:
        return self.policy(obs)


def _needs_argument(fn: Callable[..., Any]) -> bool:
    """True for a policy(obs), False for a function that makes a pilot."""
    try:
        params = inspect.signature(fn).parameters.values()
    except ValueError:
        return False
    return any(p.default is p.empty and p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD) for p in params)


def _source(pilot: Pilot, path: str | None) -> dict[str, Any]:
    """Which code flew: the pilot file (``path`` when one was named, else where the class is defined) and its hash."""
    code: Any = pilot.policy if isinstance(pilot, _PolicyPilot) else type(pilot)
    subject: dict[str, Any] = {"kind": "file", "id": getattr(code, "__name__", pilot.name)[:120], "name": (pilot.name or type(pilot).__name__)[:160]}
    file = path
    if file is None:
        try:
            file = inspect.getsourcefile(code)
        except (TypeError, OSError):
            pass
    if file and os.path.isfile(file):  # not a class typed into a prompt or a notebook
        subject.update(id=os.path.basename(file)[:120], sha256=hashlib.sha256(Path(file).read_bytes()).hexdigest())
    return subject


def _resolve(pilot: Any, built_in: list[str]) -> tuple[str | None, Callable[[], Pilot], bool]:
    """A built-in id or None, how to get a pilot to fly, and whether several can fly at once."""
    if isinstance(pilot, str) and pilot in built_in:
        return pilot, Pilot, True
    if isinstance(pilot, (str, os.PathLike)):
        path = os.fspath(pilot)
        if not os.path.isfile(path):
            raise ValueError(f"no pilot {path!r}: it is neither a file nor a built-in pilot ({', '.join(built_in)})")
        return None, lambda: load_pilot(path), True
    if isinstance(pilot, type) or (callable(pilot) and not hasattr(pilot, "act")):
        if not isinstance(pilot, type) and _needs_argument(pilot):
            return None, lambda: _PolicyPilot(pilot), False

        def make() -> Pilot:
            made = pilot()
            check_pilot(made)
            return made  # type: ignore[no-any-return]

        return None, make, True
    check_pilot(pilot)
    return None, lambda: pilot, False


def _fly(bridge: Bridge, unit: dict[str, Any], pilot: Pilot | str) -> dict[str, Any]:
    """One flight: the engine flies it and asks ``pilot`` for each action."""
    where = {"condition": unit["condition"], "seed": unit["seed"]}
    if isinstance(pilot, str):
        reply, _ = bridge.call("fly", pilot=pilot, **where)
        return reply
    bridge.send("fly", **where)
    while True:
        head, payload = bridge.recv()
        if head.get("done"):
            return head
        try:
            if head["ask"] == "reset":
                pilot.reset(context_from(head["context"]))
                answer = b""
            else:
                n = int(head["obsLen"]) * 4
                answer = action_array(pilot.act(Bridge.floats(payload[:n]), _decode_frame(head, payload[n:]))).astype("<f4").tobytes()
        except Exception:
            # End the flight on the other side too, so the simulator is not left waiting, then show the pilot's own error.
            bridge.send("answer", abort=True)
            try:
                bridge.recv()
            except BridgeError:
                pass
            raise
        bridge.send("answer", answer)


def crash_test(
    pilot: PilotSpec,
    *,
    drone: DroneSpec | None = None,
    building: Any = None,
    depth: str | int = "standard",
    compare: str | None = None,
    workers: int | None = None,
    log: Callable[[str], None] | None = None,
) -> Report:
    """Fly the crash test and return its :class:`Report`.

    Args:
        pilot: your pilot. A class (or a function that makes one) gives every worker its own; a ``Pilot`` object
            flies every flight itself, one after another, and is ``reset`` before each.
        drone: a built-in drone's id, a drone file's path or its JSON (docs/DRONES.md). Default: ``frontier-ducted``.
        building: your floor plan's path (docs/BUILDINGS.md), or a map's ``.yaml`` and image as a list. Left out,
            each seed flies a building of its own.
        depth: ``quick`` (3), ``standard`` (10) or ``thorough`` (30) seeds per condition, or a number of your own.
            A pass needs at least 60 flights, so ``quick`` can find problems but never pass a pilot.
        compare: a built-in pilot to fly the same flights, to tell a hard building from a weak pilot.
        workers: flights in the air at once, each in its own process. Default: 1 for a ``Pilot`` object
            or a policy, else one
            per CPU, at most 8. It changes how long the test takes, not what it finds.
        log: called with a line of progress after each flight, e.g. ``print``.

    An exception your pilot raises ends the test and reaches you unchanged.
    """
    count = DEPTHS.get(depth) if isinstance(depth, str) else int(depth)
    if count is None:
        raise ValueError(f"depth must be {', '.join(DEPTHS)} or a number of seeds, not {depth!r}")
    if workers is not None and workers < 1:
        raise ValueError("workers must be at least 1")
    test: dict[str, Any] = {"count": count}
    spec = load_drone(drone)
    if spec is not None:
        test["drone"] = spec
    name = None
    if building is not None:
        info = _building.check(building)
        if not info["ok"]:
            raise ValueError(f"the building cannot be flown: {'; '.join(info['problems'])}")
        test["plan"] = info["plan"]
        first = building[0] if isinstance(building, (list, tuple)) else building
        name = os.path.basename(os.fspath(first))

    bridges = [Bridge("--lab")]
    try:
        known = bridges[0].hello["pilots"]
        if compare is not None and compare not in known:
            raise ValueError(f"unknown pilot to compare with, {compare!r}; built-in: {', '.join(known)}")
        built_in, make, many = _resolve(pilot, known)
        opened, _ = bridges[0].call("open", **test)
        jobs = [(u, False) for u in opened["units"]] + ([(u, True) for u in opened["units"]] if compare else [])
        if not many:
            if workers is not None and workers > 1:
                raise ValueError("one Pilot object or policy cannot fly several flights at once: pass a Pilot class, or a function that makes one, to use workers")
            workers = 1
        workers = min(workers or min(8, os.cpu_count() or 1), len(jobs))
        flyer: Pilot | str = built_in or make()
        subject = {"kind": "built-in", "id": built_in, "name": built_in} if built_in else _source(flyer, os.fspath(pilot) if isinstance(pilot, (str, os.PathLike)) else None)  # type: ignore[arg-type]

        flown: list[dict[str, Any]] = []
        compared: list[dict[str, Any]] = []
        errors: list[BaseException] = []
        todo = iter(jobs)
        lock = threading.Lock()
        started = time.time()

        def work(bridge: Bridge, mine: Pilot | str) -> None:
            try:
                while True:
                    with lock:
                        job = None if errors else next(todo, None)
                    if job is None:
                        return
                    unit, is_reference = job
                    done = _fly(bridge, unit, compare if is_reference and compare else mine)
                    f = done["flight"]
                    with lock:
                        (compared if is_reference else flown).append({k: done[k] for k in ("flight", "trace", "scene")})
                        if log:
                            end = "crashed" if f["crashed"] else "came back" if f["returned"] else "did not come back"
                            who = f"{compare}, " if is_reference else ""
                            log(f"{len(flown) + len(compared)}/{len(jobs)} {who}{f['condition']}, seed {f['seed']}: {end} ({time.time() - started:.0f} s)")
            except BaseException as err:  # noqa: BLE001 - raised again on the caller's thread
                with lock:
                    errors.append(err)

        def helper() -> None:
            try:
                bridge = Bridge("--lab")
                with lock:
                    bridges.append(bridge)
                bridge.call("open", **test)
                mine: Pilot | str = built_in or make()
            except BaseException as err:  # noqa: BLE001 - raised again on the caller's thread
                with lock:
                    errors.append(err)
                return
            work(bridge, mine)

        # The caller's thread flies too, so a single Pilot object stays on the thread that made it.
        threads = [threading.Thread(target=helper, daemon=True) for _ in range(workers - 1)]
        for t in threads:
            t.start()
        work(bridges[0], flyer)
        for t in threads:
            t.join()
        if errors:
            raise errors[0]

        from . import __version__

        fields: dict[str, Any] = {"version": __version__, "date": date.today().isoformat(), "subject": subject, "flown": flown}
        if name:
            fields["building"] = name
        if compare:
            fields["reference"] = {"subject": {"kind": "built-in", "id": compare, "name": compare}, "flights": [f["flight"] for f in compared]}
        reply, _ = bridges[0].call("report", b"", **fields)
        return Report(reply["report"], int(reply["exitCode"]))
    finally:
        for b in bridges:
            b.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m frontierfly crash-test", description="Crash-test an indoor drone pilot in simulation: ten conditions, one verdict. Exits 1 when it is not ready.")
    parser.add_argument("--pilot", required=True, help="your pilot.py (make_pilot() returning a frontierfly.pilot.Pilot), or a built-in pilot's id")
    parser.add_argument("--drone", default=None, help="a built-in drone's id or a drone file (default: frontier-ducted)")
    parser.add_argument("--building", default=None, nargs="+", help="your floor plan: GeoJSON, DXF, a ROS map .yaml or a plan .json (default: generated buildings)")
    parser.add_argument("--depth", default="standard", help="quick (3), standard (10), thorough (30) or a number of seeds per condition")
    parser.add_argument("--compare", default=None, help="a built-in pilot to fly the same flights, for comparison")
    parser.add_argument("--workers", type=int, default=None, help="flights in the air at once (default: one per CPU, at most 8)")
    parser.add_argument("--out", default="", help="write the report here (.json)")
    args = parser.parse_args(argv)
    if args.out and not args.out.lower().endswith(".json"):
        parser.error("--out must end in .json")
    report = crash_test(
        args.pilot,
        drone=args.drone,
        building=args.building,
        depth=int(args.depth) if args.depth.isdigit() else args.depth,
        compare=args.compare,
        workers=args.workers,
        log=lambda line: print(line, file=sys.stderr, flush=True),
    )
    print(report)
    if args.out:
        print(f"\nReport: {report.save(args.out)}")
    return report.exit_code


if __name__ == "__main__":
    sys.exit(_cli.run(main, "python -m frontierfly crash-test"))
