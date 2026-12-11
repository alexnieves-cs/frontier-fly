"""Run every cookbook recipe, notebook and example, the way CI does: each in a fresh directory, nothing shared.

    python python/cookbook/run.py                  # all of them, quick (FRONTIERFLY_QUICK=1: same code, fewer steps)
    python python/cookbook/run.py sb3_ppo          # the ones whose name contains any of these words
    python python/cookbook/run.py --full sb3_ppo   # full length, as a reader would run it

Exits 1 if any fails, printing its output. Needs the libraries in requirements.txt, and `ipykernel` and
`nbclient` for the notebooks. On GitHub Actions it also writes a table to the job summary.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]

# The examples in python/examples run too, with the arguments that make each a smoke run.
EXAMPLES = {
    "collect_demos.py": ["--task", "room", "--episodes", "1"],
    "fly_your_drone.py": [str(ROOT / "drones" / "micro-whoop.json")],
    "train_imitation.py": ["--quick"],
    "waypoint_pilot.py": ["--tasks", "room"],
}
FULL_ARGS = {"collect_demos.py": ["--task", "room", "--episodes", "3"], "train_imitation.py": [], "waypoint_pilot.py": []}

NOTEBOOK_RUNNER = """
import sys, nbformat, nbclient
nb = nbformat.read(sys.argv[1], as_version=4)
nbclient.NotebookClient(nb, timeout=1800, kernel_name="python3", resources={"metadata": {"path": "."}}).execute()
for cell in nb.cells:
    for out in cell.get("outputs", []):
        if out.get("name") == "stdout":
            sys.stdout.write(out["text"])
"""


def items() -> list[tuple[str, list[str]]]:
    """(name, command) for every recipe, notebook and example."""
    out = []
    for path in sorted(HERE.glob("*.py")):
        if path.name != "run.py":
            out.append((path.stem, [sys.executable, str(path)]))
    for path in sorted(HERE.glob("*.ipynb")):
        out.append((path.stem, [sys.executable, "-c", NOTEBOOK_RUNNER, str(path)]))
    for name, args in EXAMPLES.items():
        out.append((f"examples/{Path(name).stem}", [sys.executable, str(ROOT / "python" / "examples" / name), *args]))
    return out


def lint(path: Path) -> list[str]:
    """What every recipe must have: a title line, a Needs: line, and a quick mode CI can use."""
    text = path.read_text()
    problems = []
    if not text.startswith('"""'):
        problems.append("starts with a docstring whose first line is the title")
    if "\nNeeds: " not in text.split('"""')[1] if text.count('"""') >= 2 else True:
        problems.append("says what it needs on a 'Needs: ' line in its docstring")
    if "FRONTIERFLY_QUICK" not in text:
        problems.append("reads FRONTIERFLY_QUICK, so CI can run it short")
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("only", nargs="*", help="run only the items whose name contains one of these")
    parser.add_argument("--full", action="store_true", help="full length (no FRONTIERFLY_QUICK)")
    parser.add_argument("-v", "--verbose", action="store_true", help="print every item's output, not only failures")
    parser.add_argument("--timeout", type=float, default=None, help="seconds per item (default 900 quick, none full)")
    args = parser.parse_args(argv)

    todo = [(n, c) for n, c in items() if not args.only or any(w in n for w in args.only)]
    if args.full:
        todo = [(n, c[:3] + FULL_ARGS.get(Path(c[1]).name, c[3:]) if n.startswith("examples/") else c) for n, c in todo]
    timeout = args.timeout if args.timeout is not None else (None if args.full else 900)
    env = {**os.environ, "MPLBACKEND": "Agg", "PYTHONUNBUFFERED": "1"}
    if not args.full:
        env["FRONTIERFLY_QUICK"] = "1"
    else:
        env.pop("FRONTIERFLY_QUICK", None)

    rows, failed = [], []
    for path in [*sorted(HERE.glob("*.py")), *sorted(HERE.glob("*.ipynb"))]:
        if path.suffix == ".py" and path.name != "run.py" and (problems := lint(path)):
            failed.append(path.stem)
            print(f"FAIL {path.name}: a recipe {'; '.join(problems)}")
    for name, cmd in todo:
        with tempfile.TemporaryDirectory(prefix="cookbook-") as cwd:
            t0 = time.time()
            try:
                proc = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout)
                ok, output, stdout = proc.returncode == 0, proc.stdout + proc.stderr, proc.stdout
            except subprocess.TimeoutExpired as e:
                ok, output, stdout = False, f"timed out after {timeout} s\n{e.stdout or ''}{e.stderr or ''}", ""
            secs = time.time() - t0
        last = next((line for line in reversed(stdout.strip().splitlines()) if line.strip()), "")
        print(f"{'ok  ' if ok else 'FAIL'} {name} ({secs:.0f} s){'' if not ok else ': ' + last[:120]}", flush=True)
        if not ok:
            failed.append(name)
        if not ok or args.verbose:
            print(output if args.verbose else output[-6000:], flush=True)
        rows.append(f"| {'✅' if ok else '❌'} | `{name}` | {secs:.0f} s |")

    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a") as f:
            mode = "full length" if args.full else "quick mode"
            f.write(f"### Cookbook ({mode}): {len(rows) - len([r for r in rows if '❌' in r])} of {len(rows)} ran\n\n| | recipe | time |\n|---|---|---|\n")
            f.write("\n".join(rows) + "\n")
    if failed:
        print(f"\n{len(failed)} failed: {', '.join(failed)}")
        return 1
    print(f"\nall {len(rows)} ran")
    return 0


if __name__ == "__main__":
    sys.exit(main())
