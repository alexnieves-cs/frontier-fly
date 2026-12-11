"""Check this machine can run frontierfly: ``python -m frontierfly.doctor`` (``--json`` for a report).

One line per check, each failure with its fix. It ends by flying one published
FrontierBench flight and comparing it to the committed result, so a pass means
this machine flies the same flights as the leaderboard, not only that it starts.
Exits 0 when every check passes and 3 when one fails (the CLI's codes).
"""

from __future__ import annotations

import argparse
import json
import platform
import sys
from importlib import metadata
from pathlib import Path
from typing import Any, Callable

from . import _bridge

MIN_PYTHON = (3, 10)
EXIT_ENVIRONMENT = 3
ISSUES_URL = "https://github.com/alexnieves-cs/frontier-fly/issues/new"
REFERENCE_FLIGHT_FILE = "reference-flight.json"
#: The episode fields the leaderboard publishes and the reference flight must match exactly.
FLIGHT_KEYS = ("seed", "coverage", "collisions", "crashed", "steps", "energyWh", "halfS", "footprint", "area", "footprintHalfS")
REINSTALL = "Reinstall the package (pip install --force-reinstall frontierfly), or in a source checkout run `npm ci && npm run build:py` and install python/ again."


def _check(checks: list[dict[str, Any]], id: str, label: str, body: Callable[[], dict[str, Any]], fix: str) -> dict[str, Any] | None:
    try:
        result = body()
    except Exception as err:  # noqa: BLE001 - a doctor reports every failure, whatever it is
        checks.append({"id": id, "label": label, "status": "fail", "detail": str(err).strip().splitlines()[0] if str(err).strip() else type(err).__name__, "fix": fix})
        return None
    checks.append({"id": id, "label": label, **result})
    return result


def run() -> dict[str, Any]:
    """Run every check; returns ``{"frontierfly": version, "ok": bool, "checks": [...]}``."""
    from . import __version__

    checks: list[dict[str, Any]] = []
    py = sys.version_info
    if py[:2] >= MIN_PYTHON:
        checks.append({"id": "python", "label": "Python", "status": "ok", "detail": f"{platform.python_version()} (needs 3.10 or newer)"})
    else:
        checks.append({"id": "python", "label": "Python", "status": "fail", "detail": f"{platform.python_version()} is too old", "fix": "Use Python 3.10 or newer."})
    checks.append({"id": "platform", "label": "Machine", "status": "ok", "detail": f"{platform.system()} {platform.machine()}"})

    def packages() -> dict[str, Any]:
        found = {name: metadata.version(name) for name in ("numpy", "gymnasium")}
        return {"status": "ok", "detail": ", ".join(f"{k} {v}" for k, v in found.items())}

    _check(checks, "packages", "Packages", packages, "pip install frontierfly again; it brings numpy and gymnasium.")

    node = _check(
        checks,
        "node",
        "Node.js",
        lambda: {"status": "ok", "detail": _node_detail(_bridge._node_binary())},
        _node_fix(),
    )

    server = _bridge._server_dir()

    def bundle() -> dict[str, Any]:
        missing = [p for p in (server / "server.mjs", server / "assets" / "checkpoints" / "policy.bin", server / "assets" / "plans" / "swiss-dwellings.json") if not p.exists()]
        if missing:
            raise FileNotFoundError(f"missing {', '.join(str(p) for p in missing)}")
        return {"status": "ok", "detail": f"in {server}"}

    have_bundle = _check(checks, "bundle", "Simulator files", bundle, REINSTALL)

    if node and have_bundle:
        bridge_holder: list[_bridge.Bridge] = []

        def handshake() -> dict[str, Any]:
            bridge = _bridge.Bridge()
            bridge_holder.append(bridge)
            hello = bridge.hello
            return {"status": "ok", "detail": f"started; protocol {hello.get('protocol')}, FrontierBench v{hello.get('benchVersion')}, {len(hello.get('pilots', []))} built-in pilots"}

        started = _check(checks, "simulator", "Simulator", handshake, f"Run the check again; if it still fails, report it at {ISSUES_URL} with python -m frontierfly.doctor --json.")
        for b in bridge_holder:
            b.close()
        if started:
            _check(checks, "env", "Gymnasium env", _env_step, f"Report it at {ISSUES_URL} with python -m frontierfly.doctor --json.")
            _check(checks, "flight", "Reference flight", lambda: _reference_flight(server), f"Report it at {ISSUES_URL} with python -m frontierfly.doctor --json.")

    return {"frontierfly": __version__, "ok": all(c["status"] != "fail" for c in checks), "checks": checks}


def _node_fix() -> str:
    if _bridge.node_source()[1] == "FRONTIERFLY_NODE":
        return f"Point FRONTIERFLY_NODE at Node.js {_bridge.MIN_NODE_MAJOR} or newer, or unset it to use the Node.js installed with the package."
    return (
        "Reinstall with pip so the bundled Node.js (the nodejs-wheel-binaries dependency) comes too. On a platform it has "
        f"no wheel for, install Node.js {_bridge.MIN_NODE_MAJOR} LTS from https://nodejs.org or set FRONTIERFLY_NODE to its path."
    )


def _node_detail(node: str) -> str:
    import subprocess

    version = subprocess.run([node, "--version"], capture_output=True, text=True, check=True).stdout.strip()
    _, source = _bridge.node_source()
    where = {"bundled": "installed with the package", "FRONTIERFLY_NODE": "from FRONTIERFLY_NODE", "PATH": "from PATH"}[source]
    return f"{version} at {node}, {where} (needs {_bridge.MIN_NODE_MAJOR} or newer)"


def _env_step() -> dict[str, Any]:
    import numpy as np

    from .env import FrontierFlyEnv

    env = FrontierFlyEnv("room")
    try:
        obs, _ = env.reset(seed=0)
        obs, reward, _, _, _ = env.step(np.zeros(env.action_space.shape, dtype=np.float32))
    finally:
        env.close()
    return {"status": "ok", "detail": f"FrontierFly-room-v0 reset and stepped ({obs.shape[0]} observations)"}


def _reference_flight(server: Path) -> dict[str, Any]:
    from .bench import evaluate

    path = server / "assets" / REFERENCE_FLIGHT_FILE
    if not path.exists():
        return {"status": "warn", "detail": f"no {REFERENCE_FLIGHT_FILE} in the simulator files, so nothing to compare a flight with", "fix": REINSTALL}
    ref = json.loads(path.read_text())
    got = evaluate(ref["pilot"], ref["split"], [ref["task"]], max_flights=ref["run"] + 1)["episodes"][ref["run"]]
    want = ref["episode"]
    what = f"{ref['pilot']} on {ref['task']}, seed {want['seed']}"
    if any(got.get(k) != want.get(k) for k in FLIGHT_KEYS):
        return {
            "status": "fail",
            "detail": f"{what} flew {got['coverage'] * 100:.1f}% in {got['steps']} steps; the published flight is {want['coverage'] * 100:.1f}% in {want['steps']}",
            "fix": f"This machine flies different flights from the leaderboard. Please report it at {ISSUES_URL} with python -m frontierfly.doctor --json.",
        }
    return {"status": "ok", "detail": f"{what}: {got['coverage'] * 100:.1f}% in {got['steps']} steps, identical to the published result"}


def text(report: dict[str, Any]) -> str:
    checks = report["checks"]
    width = max(len(c["label"]) for c in checks)
    lines = [f"frontierfly {report['frontierfly']} doctor", ""]
    for c in checks:
        lines.append(f"  {c['status']:<4}  {c['label']:<{width}}  {c['detail']}")
        if c.get("fix") and c["status"] != "ok":
            lines.append(f"  {'':<4}  {'':<{width}}  fix: {c['fix']}")
    fails = sum(c["status"] == "fail" for c in checks)
    warns = sum(c["status"] == "warn" for c in checks)
    lines.append("")
    if fails:
        lines.append(f"{fails} of {len(checks)} checks failed: fix the lines marked fail, then run python -m frontierfly.doctor again.")
    elif warns:
        lines.append(f"Ready, with {warns} warning{'s' if warns > 1 else ''}: see the lines marked warn.")
    else:
        lines.append(f"All {len(checks)} checks passed: this machine can run frontierfly.")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m frontierfly.doctor", description="Check this machine can run frontierfly.")
    parser.add_argument("--json", action="store_true", help="print the checks as JSON")
    args = parser.parse_args(argv)
    report = run()
    print(json.dumps(report, indent=2) if args.json else text(report))
    return 0 if report["ok"] else EXIT_ENVIRONMENT


if __name__ == "__main__":
    sys.exit(main())
