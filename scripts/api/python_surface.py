"""The Python half of the API report: the public names of the frontierfly package, read from the source
with ``ast`` (nothing is imported, so neither the simulator bundle nor Gymnasium is needed).

    python3 scripts/api/python_surface.py python/frontierfly   prints JSON: {"stable": [lines], "experimental": [lines]}

A module or name that starts with an underscore is internal. Every other module-level function, class and
constant in the modules below is public; EXPERIMENTAL lists the public names that may still change. The
command-line options of ``python -m frontierfly.<module>`` (argparse ``add_argument`` calls) are reported too.
scripts/api/report.ts runs this and writes the result into api/frontier-fly.api.md (docs/API.md).
"""

from __future__ import annotations

import ast
import json
import sys
from pathlib import Path

#: Public modules, in report order.
MODULES = ("frontierfly", "frontierfly.env", "frontierfly.vector", "frontierfly.team", "frontierfly.bench", "frontierfly.obs", "frontierfly.pilot", "frontierfly.lab", "frontierfly.doctor", "frontierfly.building", "frontierfly.drone", "frontierfly.__main__")

#: Public modules that are experimental as a whole: the batched vector env and the drone-team API are new
#: in plan item B7 and may still be reshaped by a minor release, and so may the bring-your-own helpers
#: (building, drone), the crash test (lab) and the `python -m frontierfly` command that drives them.
EXPERIMENTAL_MODULES = {"frontierfly.vector", "frontierfly.team", "frontierfly.lab", "frontierfly.building", "frontierfly.drone", "frontierfly.__main__"}

#: Public names that are not yet stable: the env-side hooks for Python pilots (the stable pilot interface is
#: frontierfly.pilot, docs/PILOTS.md), and the doctor's report dict, which is for people, not programs.
EXPERIMENTAL = {
    "frontierfly.__all__.lab",
    "frontierfly.__all__.FrontierFlyTeamEnv",
    "frontierfly.__all__.FrontierFlyVectorEnv",
    "frontierfly.__all__.make_team",
    "frontierfly.__all__.make_vec",
    "frontierfly.env.FrontierFlyEnv.bench_reset",
    "frontierfly.env.FrontierFlyEnv.pilot_action",
    "frontierfly.env.FrontierFlyEnv.pilot_frame",
    "frontierfly.env.FrontierFlyEnv.sensor_frame",
    "frontierfly.env.FrontierFlyEnv.step_pilot",
    "frontierfly.doctor.run",
    "frontierfly.doctor.text",
}


#: Public-looking constants that are message text or file plumbing, not something to program against.
INTERNAL = {
    "frontierfly.doctor.FLIGHT_KEYS",
    "frontierfly.doctor.ISSUES_URL",
    "frontierfly.doctor.REFERENCE_FLIGHT_FILE",
    "frontierfly.doctor.REINSTALL",
}


def unparse(node: ast.AST | None) -> str:
    return "" if node is None else ast.unparse(node)


def signature(fn: ast.FunctionDef | ast.AsyncFunctionDef, method: bool) -> str:
    a = fn.args
    parts: list[str] = []
    positional = a.posonlyargs + a.args
    defaults = [None] * (len(positional) - len(a.defaults)) + list(a.defaults)
    for i, (arg, default) in enumerate(zip(positional, defaults)):
        if method and i == 0 and arg.arg in ("self", "cls"):
            continue
        parts.append(param(arg, default))
        if a.posonlyargs and arg is a.posonlyargs[-1]:
            parts.append("/")
    if a.vararg:
        parts.append(f"*{param(a.vararg, None)}")
    elif a.kwonlyargs:
        parts.append("*")
    for arg, default in zip(a.kwonlyargs, a.kw_defaults):
        parts.append(param(arg, default))
    if a.kwarg:
        parts.append(f"**{param(a.kwarg, None)}")
    ret = f" -> {unparse(fn.returns)}" if fn.returns else ""
    prefix = "async def" if isinstance(fn, ast.AsyncFunctionDef) else "def"
    return f"{prefix} {fn.name}({', '.join(parts)}){ret}"


def param(arg: ast.arg, default: ast.AST | None) -> str:
    text = arg.arg + (f": {unparse(arg.annotation)}" if arg.annotation else "")
    if default is not None:
        text += f" = {unparse(default)}" if arg.annotation else f"={unparse(default)}"
    return text


def public(name: str) -> bool:
    return not name.startswith("_")


def module_all(tree: ast.Module) -> list[str] | None:
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "__all__" for t in node.targets):
            return [ast.literal_eval(e) for e in node.value.elts]  # type: ignore[attr-defined]
    return None


def literal(node: ast.AST) -> str:
    """A constant's value when it is a literal (a version, a tuple of ids), else its expression."""
    try:
        return repr(ast.literal_eval(node))
    except ValueError:
        return unparse(node)


def describe(module: str, tree: ast.Module) -> list[tuple[str, str, str | None]]:
    """(qualified name, report line, owning entry line) for every public thing in one module.

    An entry line is ``<kind> <qualified name> ...``; a member line (a method, an exported name, an option)
    is indented by two spaces and belongs to the entry line given with it.
    """
    out: list[tuple[str, str, str | None]] = []
    exported = module_all(tree)
    if exported is not None:
        head = f"module {module}"
        for name in sorted(exported):
            out.append((f"{module}.__all__.{name}", f"  export {name}", head))
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and public(node.name):
            out.append((f"{module}.{node.name}", signature(node, False).replace(f"def {node.name}(", f"def {module}.{node.name}(", 1), None))
        elif isinstance(node, ast.ClassDef) and public(node.name):
            bases = ", ".join(unparse(b) for b in node.bases)
            head = f"class {module}.{node.name}({bases})" if bases else f"class {module}.{node.name}"
            out.append((f"{module}.{node.name}", head, None))
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)) and (public(item.name) or item.name == "__init__"):
                    out.append((f"{module}.{node.name}.{item.name}", f"  {signature(item, True)}", head))
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            for t in targets:
                if isinstance(t, ast.Name) and public(t.id) and t.id.isupper() and node.value is not None:
                    out.append((f"{module}.{t.id}", f"const {module}.{t.id} = {literal(node.value)}", None))
    # Gymnasium env ids registered at import (register(id=f"FrontierFly-{_task}-v0") over TASKS).
    tasks = next((n.value for n in tree.body if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "TASKS" for t in n.targets)), None)
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and unparse(node.func) == "register":
            env_id = next((k.value for k in node.keywords if k.arg == "id"), None)
            ids: list[str] = []
            if isinstance(env_id, ast.Constant):
                ids.append(str(env_id.value))
            elif isinstance(env_id, ast.JoinedStr) and tasks is not None:
                for task in ast.literal_eval(tasks):
                    ids.append("".join(str(v.value) if isinstance(v, ast.Constant) else task for v in env_id.values))
            out.extend((f"{module}.env-id.{i}", f"env-id {i}", None) for i in ids)
    # Command-line options of `python -m <module>`.
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "add_argument" and node.args:
            flag = literal(node.args[0]).strip("'")
            kw = {k.arg: k.value for k in node.keywords}
            bits = [f"{k}={unparse(kw[k])}" for k in ("action", "type", "choices") if k in kw]
            out.append((f"{module}.cli.{flag}", f"  {flag}" + (f" ({', '.join(bits)})" if bits else ""), f"cli {module}"))
    return out


def surface(root: Path) -> dict[str, list[str]]:
    report: dict[str, list[str]] = {"stable": [], "experimental": []}
    seen: set[str] = set()
    for module in MODULES:
        parts = module.split(".")
        path = root / ("__init__.py" if len(parts) == 1 else f"{parts[1]}.py")
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for qualified, line, head in describe(module, tree):
            seen.add(qualified)
            if qualified in INTERNAL:
                continue
            lines = report["experimental" if qualified in EXPERIMENTAL or module in EXPERIMENTAL_MODULES else "stable"]
            if head is not None and head not in lines:
                lines.append(head)
            lines.append(line)
    unknown = (EXPERIMENTAL | INTERNAL) - seen
    if unknown:
        raise SystemExit(f"python_surface.py: EXPERIMENTAL or INTERNAL names that do not exist: {', '.join(sorted(unknown))}")
    return report


def main(argv: list[str]) -> int:
    print(json.dumps(surface(Path(argv[1] if len(argv) > 1 else "python/frontierfly")), indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
