"""The crash test: fly your pilot, your drone and your building through ten conditions and read where it fails.

    from frontierfly import lab

    report = lab.crash_test(MyPilot, drone="my-drone.json", building="office.dxf")
    print(report)                    # the verdict, what breaks it, why, and what to fix first
    report.save("report.html")       # one file to share, with replays; .json for CI

Ten conditions (calm, lights off, a draught, people walking, doors closing, its own drifting position, a lidar
sector failing, a dead flow sensor, a weak motor, and a bad day with several at once) are flown over the same
buildings on the same seeds, so a crash whose calm twin came home is the condition's doing. The flights, the
diagnosis, the verdict and the report come from the same engine as everywhere else in frontier-fly.

``breaking=["draught", "weak-motor"]`` also turns those conditions up until the pilot crashes, and
``report.breaking`` says how much of each it takes (docs/BREAKING_POINTS.md).

``pilot`` is what ``frontierfly.pilot`` describes: a :class:`~frontierfly.pilot.Pilot` class or a function that
makes one, a ``Pilot`` object, a plain ``policy(obs)``, the path of a ``pilot.py`` that defines ``make_pilot()``, or a built-in pilot's id.

    python -m frontierfly crash-test office.dxf --pilot pilot.py --drone my-drone.json

exits 1 when the pilot is not ready or raises an error (no report is written then), 2 on a usage error, 3 when
this machine cannot run it, 0 otherwise. Everything is simulated: a verdict is about this test, not
about any real flight. ``docs/CRASH_TEST.md`` explains the conditions, the verdict and the report.
"""

from __future__ import annotations

import argparse
import hashlib
import inspect
import json
import os
import shlex
import sys
import threading
import time
from collections import deque
from datetime import date
from pathlib import Path
from typing import Any, Callable, Sequence, Union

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
    """A crash-test report. ``data`` is the whole report as the JSON file holds it; ``print`` shows its summary."""

    def __init__(self, reply: dict[str, Any]) -> None:
        self.data: dict[str, Any] = reply["report"]
        #: The report as one HTML page that needs nothing else.
        self.html = str(reply["html"])
        #: The report's summary as Markdown, e.g. for a pull request.
        self.markdown = str(reply["markdown"])
        #: 1 when the verdict is ``not-ready``, else 0: what a command that ran the test exits with.
        self.exit_code = int(reply["exitCode"])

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
        """What each condition did: ``flights``, ``crashed``, ``lost``, ``shutIn``, ``seen``, ``grade``, ``onlyHere``."""
        return list(self.data["verdict"]["conditions"])

    @property
    def causes(self) -> list[dict[str, Any]]:
        """Why it crashed or did not come back: ``title``, ``outcome``, ``flights``, ``fix``, ``conditions``."""
        return list(self.data["verdict"]["causes"])

    @property
    def limits(self) -> list[str]:
        """What an operator would have to respect."""
        return list(self.data["verdict"]["limits"])

    @property
    def breaking(self) -> list[dict[str, Any]]:
        """How much of a condition it takes before it crashes, for the ones ``crash_test(breaking=...)`` named.

        Each has ``id``, ``unit``, ``status``, ``holdsTo`` and ``breaksBy`` (the strongest level shown to hold, the
        weakest shown to break), ``estimate``, a ``summary`` in words and the measured ``levels``. The verdict does not use them.
        """
        return list(self.data.get("breaking", []))

    @property
    def flights(self) -> list[dict[str, Any]]:
        """Every flight: ``condition``, ``seed``, ``crashed``, ``returned``, ``seen``, ``seconds``, and ``crash`` or ``missed`` for why it failed."""
        return list(self.data["flights"])

    def save(self, path: str | os.PathLike[str]) -> Path:
        """Write the report: ``.html`` (one page with replays, to read and share), ``.json`` (for CI) or ``.md`` (the summary).

        :func:`load_report` and the crash-test page open the HTML and the JSON.
        """
        out = Path(path)
        kind = out.suffix.lower()
        if kind == ".html":
            text = self.html
        elif kind == ".json":
            text = json.dumps(self.data, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n"
        elif kind == ".md":
            text = self.markdown
        else:
            raise ValueError(f"a report is saved as .html, .json or .md, not {kind or 'a file without an extension'}")
        out.write_text(text, encoding="utf8")
        return out

    def __repr__(self) -> str:
        v = self.data["verdict"]
        return f"<Report {self.verdict}: {v['crashed']} of {v['flights']} flights crashed>"

    def __str__(self) -> str:
        return self.markdown


def load_report(path: str | os.PathLike[str]) -> Report:
    """Open a report's ``.html`` or ``.json``, from Python, the site or CI. It is checked, and its verdict worked out again from its flights."""
    text = Path(path).read_bytes()
    bridge = Bridge("--lab")
    try:
        reply, _ = bridge.call("read", text)
    except BridgeError as err:
        raise ValueError(f"{os.fspath(path)}: {err}") from None
    finally:
        bridge.close()
    return Report(reply)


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
    where = {k: unit[k] for k in ("condition", "level", "seed") if k in unit}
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


def _dials(breaking: str | Sequence[str] | None, known: list[dict[str, Any]]) -> list[str]:
    """The conditions to find the breaking points of: "all", ids in a list, or ids with commas between."""
    if breaking is None:
        return []
    ids = [d["id"] for d in known]
    if breaking == "all":
        return ids
    named = [n.strip() for n in breaking.split(",")] if isinstance(breaking, str) else list(breaking)
    for n in named:
        if n not in ids:
            raise ValueError(f"breaking has no condition {n!r}; known: all, {', '.join(ids)}")
    return list(dict.fromkeys(named))


def crash_test(
    pilot: PilotSpec,
    *,
    drone: DroneSpec | None = None,
    building: Any = None,
    depth: str | int = "standard",
    compare: str | None = None,
    jobs: int | None = None,
    replays: int | None = None,
    breaking: str | Sequence[str] | None = None,
    breaking_flights: int | None = None,
    command: str | None = None,
    log: Callable[[str], None] | None = None,
) -> Report:
    """Fly the crash test and return its :class:`Report`.

    Args:
        pilot: your pilot. A class (or a function that makes one) gives every process its own; a ``Pilot`` object
            flies every flight itself, one after another, and is ``reset`` before each.
        drone: a built-in drone's id, a drone file's path or its JSON (docs/DRONES.md). Default: ``frontier-ducted``.
        building: your floor plan's path (docs/BUILDINGS.md), or a map's ``.yaml`` and image as a list. Left out,
            each seed flies a building of its own.
        depth: ``quick`` (3), ``standard`` (10) or ``thorough`` (30) seeds per condition, or a number of your own.
            A pass needs at least 60 flights, so ``quick`` can find problems but never pass a pilot.
        compare: a built-in pilot to fly the same flights, to tell a hard building from a weak pilot.
        jobs: flights in the air at once, each in its own process. Default: 1 for a ``Pilot`` object
            or a policy, else one
            per CPU, at most 8. It changes how long the test takes, not what it finds.
        replays: failed flights to keep replays of (default 24).
        breaking: conditions to also turn up until the pilot crashes: ``"all"``, or ids such as
            ``["draught", "weak-motor"]``. Up to 800 more flights each. The verdict does not use them.
        breaking_flights: flights at each strength, 30 to 899 (default 100). More give a sharper answer.
        command: the command that repeats this test, shown in the HTML report.
        log: called with a line of progress after each flight, e.g. ``print``.

    An exception your pilot raises ends the test and reaches you unchanged.
    """
    if replays is not None and not 0 <= replays <= 100:
        raise ValueError("replays must be from 0 to 100")
    if breaking_flights is not None:
        if not breaking:
            raise ValueError("breaking_flights goes with breaking")
        if not 30 <= breaking_flights <= 899:
            raise ValueError("breaking_flights must be from 30 to 899")
    count = DEPTHS.get(depth) if isinstance(depth, str) else int(depth)
    if count is None:
        raise ValueError(f"depth must be {', '.join(DEPTHS)} or a number of seeds, not {depth!r}")
    if jobs is not None and jobs < 1:
        raise ValueError("jobs must be at least 1")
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
        dials = _dials(breaking, bridges[0].hello["dials"])
        dial_unit = {d["id"]: d["unit"] for d in bridges[0].hello["dials"]}
        built_in, make, many = _resolve(pilot, known)
        opened, _ = bridges[0].call("open", **test)
        units = [(u, False) for u in opened["units"]] + ([(u, True) for u in opened["units"]] if compare else [])
        if not many:
            if jobs is not None and jobs > 1:
                raise ValueError("one Pilot object or policy cannot fly several flights at once: pass a Pilot class, or a function that makes one, to use jobs")
            jobs = 1
        jobs = jobs or min(8, os.cpu_count() or 1)
        if not dials:
            jobs = min(jobs, len(units))
        flyer: Pilot | str = built_in or make()
        subject = {"kind": "built-in", "id": built_in, "name": built_in} if built_in else _source(flyer, os.fspath(pilot) if isinstance(pilot, (str, os.PathLike)) else None)  # type: ignore[arg-type]

        flown: list[dict[str, Any]] = []
        compared: list[dict[str, Any]] = []
        errors: list[BaseException] = []
        turned_up: list[dict[str, Any]] = []  # breaking-point flights the engine has not been told of yet
        todo = deque(units)
        total = len(units)
        landed = 0
        searching = over = False
        cond = threading.Condition()
        started = time.time()

        def more() -> list[tuple[dict[str, Any], bool]]:
            """The breaking points' next flights, which depend on how the last ones went. Only called with nothing in the air, so the first bridge is free."""
            nonlocal searching
            if not dials:
                return []
            if searching:
                reply, _ = bridges[0].call("limits", b"", flown=turned_up)
                turned_up.clear()
            else:
                searching = True
                if log:
                    log(f"finding how much it takes before it crashes: {', '.join(dials)}")
                reply, _ = bridges[0].call("limits", b"", dials=dials, flights=breaking_flights or 100)
            return [(u, False) for u in reply["units"]]

        def take() -> tuple[dict[str, Any], bool] | None:
            """The next flight, waiting while others in the air may lead to more; None when there is nothing left to fly."""
            nonlocal total, over
            with cond:
                while not (errors or over):
                    if todo:
                        return todo.popleft()
                    if landed < total:
                        cond.wait()
                        continue
                    todo.extend(more())
                    total += len(todo)
                    over = not todo
                    cond.notify_all()
                return None

        def fail(err: BaseException) -> None:
            with cond:
                errors.append(err)
                cond.notify_all()

        def work(bridge: Bridge, mine: Pilot | str) -> None:
            nonlocal landed
            try:
                while (job := take()) is not None:
                    unit, is_reference = job
                    done = _fly(bridge, unit, compare if is_reference and compare else mine)
                    f = done["flight"]
                    with cond:
                        landed += 1
                        strength = ""
                        if "level" in unit:
                            turned_up.append({**unit, "flight": f})
                            strength = f" at {unit['level']:.3g} {dial_unit[unit['condition']]}"
                        else:
                            (compared if is_reference else flown).append({k: done[k] for k in ("flight", "trace", "scene")})
                        if log:
                            end = "crashed" if f["crashed"] else "came back" if f["returned"] else "did not come back"
                            who = f"{compare}, " if is_reference else ""
                            log(f"{landed}/{total} {who}{unit['condition']}{strength}, seed {f['seed']}: {end} ({time.time() - started:.0f} s)")
                        cond.notify_all()
            except BaseException as err:  # noqa: BLE001 - raised again on the caller's thread
                fail(err)

        def helper() -> None:
            try:
                bridge = Bridge("--lab")
                with cond:
                    bridges.append(bridge)
                bridge.call("open", **test)
                mine: Pilot | str = built_in or make()
            except BaseException as err:  # noqa: BLE001 - raised again on the caller's thread
                fail(err)
                return
            work(bridge, mine)

        # The caller's thread flies too, so a single Pilot object stays on the thread that made it.
        threads = [threading.Thread(target=helper, daemon=True) for _ in range(jobs - 1)]
        for t in threads:
            t.start()
        work(bridges[0], flyer)
        for t in threads:
            t.join()
        if errors:
            raise errors[0]

        from . import __version__

        fields: dict[str, Any] = {"version": __version__, "date": date.today().isoformat(), "subject": subject, "flown": flown}
        if replays is not None:
            fields["replays"] = int(replays)
        if command:
            fields["command"] = command
        if name:
            fields["building"] = name
        if compare:
            fields["reference"] = {"subject": {"kind": "built-in", "id": compare, "name": compare}, "flights": [f["flight"] for f in compared]}
        reply, _ = bridges[0].call("report", b"", **fields)
        return Report(reply)
    finally:
        for b in bridges:
            b.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m frontierfly crash-test", description="Crash-test an indoor drone pilot in simulation: ten conditions, one verdict. Exits 1 when it is not ready.")
    parser.add_argument("building", nargs="*", help="your floor plan: GeoJSON, ASCII DXF, a ROS map .yaml or a plan .json (default: generated buildings)")
    parser.add_argument("--pilot", required=True, help="your pilot.py (make_pilot() returning a frontierfly.Pilot), or a built-in pilot's id")
    parser.add_argument("--drone", default=None, help="a built-in drone's id or a drone file (default: frontier-ducted)")
    parser.add_argument("--depth", default="standard", choices=list(DEPTHS), help="flights per condition: quick 3, standard 10, thorough 30 (default: standard)")
    parser.add_argument("--compare", default=None, help="a built-in pilot to fly on the same flights too")
    parser.add_argument("--breaking", default=None, metavar="IDS", help="also turn these conditions up until it crashes, and report how much it takes: all, or ids such as draught,weak-motor (up to 800 flights each)")
    parser.add_argument("--breaking-flights", type=int, default=None, help="flights at each strength, 30 to 899 (default: 100)")
    parser.add_argument("--out", default="crash-test-report", help="write report.html, report.json and summary.md in this folder (default: crash-test-report)")
    parser.add_argument("--require", default="limits", choices=["limits", "passed", "none"], help="what exits 0: limits (default: anything but not ready), passed, or none (always)")
    parser.add_argument("--replays", type=int, default=None, help="failed flights to keep replays of (default: 24)")
    parser.add_argument("--jobs", type=int, default=None, help="flights at once (default: one per CPU, at most 8)")
    args = parser.parse_args(argv)
    # Before the flights, not after them.
    folder = Path(args.out)
    folder.mkdir(parents=True, exist_ok=True)
    again = ["python -m frontierfly crash-test", *map(shlex.quote, args.building), "--pilot", shlex.quote(args.pilot)]
    if args.drone:
        again += ["--drone", shlex.quote(args.drone)]
    again += ["--depth", args.depth]
    if args.breaking:
        again += ["--breaking", shlex.quote(args.breaking)]
    if args.breaking_flights is not None:
        again += ["--breaking-flights", str(args.breaking_flights)]
    report = crash_test(
        args.pilot,
        drone=args.drone,
        building=args.building or None,
        depth=args.depth,
        compare=args.compare,
        jobs=args.jobs,
        replays=args.replays,
        breaking=args.breaking,
        breaking_flights=args.breaking_flights,
        command=" ".join(again),
        log=lambda line: print(line, file=sys.stderr, flush=True),
    )
    print(report)
    for file in ("report.html", "report.json", "summary.md"):
        report.save(folder / file)
    print(f"wrote {folder / 'report.html'} (open it in a browser), report.json and summary.md", file=sys.stderr)
    if args.require == "none":
        return 0
    if args.require == "passed":
        return 0 if report.verdict == "passed" else 1
    return report.exit_code


if __name__ == "__main__":
    sys.exit(_cli.run(main, "python -m frontierfly crash-test"))
