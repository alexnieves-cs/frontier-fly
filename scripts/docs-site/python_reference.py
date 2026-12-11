"""The Python API reference for the docs site: the public names of the frontierfly package with their
signatures and docstrings, read from the source with ``ast`` (nothing is imported).

    python3 -I scripts/docs-site/python_reference.py python/frontierfly    prints JSON (run from the tree's root,
                                                                           so the file paths are relative to it)

Which modules and names are public, and which are experimental, comes from scripts/api/python_surface.py,
the same rules the API report (api/frontier-fly.api.md) uses. A module that does not exist in the tree
being read (an older release) is left out.
"""

from __future__ import annotations

import ast
import importlib.util
import json
import sys
from pathlib import Path

_surface_path = Path(__file__).resolve().parent.parent / "api" / "python_surface.py"
_spec = importlib.util.spec_from_file_location("python_surface", _surface_path)
assert _spec and _spec.loader
surface = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(surface)


def comment_doc(lines: list[str], lineno: int) -> str:
    """The ``#:`` comment lines right above line ``lineno`` (1-based): how the package documents a field."""
    out: list[str] = []
    i = lineno - 2
    while i >= 0 and lines[i].strip().startswith("#:"):
        out.insert(0, lines[i].strip()[2:].strip())
        i -= 1
    return " ".join(out)


def tier(qualified: str) -> str:
    return "experimental" if qualified in surface.EXPERIMENTAL else "stable"


def module_entries(module: str, path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    lines = text.splitlines()
    tree = ast.parse(text, filename=str(path))
    file = path.as_posix()
    items: list[dict] = []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and surface.public(node.name):
            q = f"{module}.{node.name}"
            if q in surface.INTERNAL:
                continue
            items.append({"kind": "function", "name": node.name, "signature": surface.signature(node, False), "doc": ast.get_docstring(node) or "", "line": node.lineno, "tier": tier(q), "members": []})
        elif isinstance(node, ast.ClassDef) and surface.public(node.name):
            q = f"{module}.{node.name}"
            bases = ", ".join(surface.unparse(b) for b in node.bases)
            members: list[dict] = []
            for item in node.body:
                if isinstance(item, ast.AnnAssign) and isinstance(item.target, ast.Name) and surface.public(item.target.id):
                    default = f" = {surface.unparse(item.value)}" if item.value is not None else ""
                    members.append({"kind": "field", "name": item.target.id, "signature": f"{item.target.id}: {surface.unparse(item.annotation)}{default}", "doc": comment_doc(lines, item.lineno), "tier": tier(f"{q}.{item.target.id}")})
                elif isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)) and (surface.public(item.name) or item.name == "__init__"):
                    members.append({"kind": "method", "name": item.name, "signature": surface.signature(item, True), "doc": ast.get_docstring(item) or "", "tier": tier(f"{q}.{item.name}")})
            items.append({"kind": "class", "name": node.name, "signature": f"class {node.name}({bases})" if bases else f"class {node.name}", "doc": ast.get_docstring(node) or "", "line": node.lineno, "tier": tier(q), "members": members})
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            for t in targets:
                if isinstance(t, ast.Name) and surface.public(t.id) and t.id.isupper() and node.value is not None:
                    q = f"{module}.{t.id}"
                    if q in surface.INTERNAL:
                        continue
                    items.append({"kind": "constant", "name": t.id, "signature": f"{t.id} = {surface.literal(node.value)}", "doc": comment_doc(lines, node.lineno), "line": node.lineno, "tier": tier(q), "members": []})
    return {"module": module, "file": file, "doc": ast.get_docstring(tree) or "", "items": items}


def reference(root: Path) -> list[dict]:
    out: list[dict] = []
    for module in surface.MODULES:
        parts = module.split(".")
        path = root / ("__init__.py" if len(parts) == 1 else f"{parts[1]}.py")
        if path.exists():
            out.append(module_entries(module, path))
    return out


def main(argv: list[str]) -> int:
    print(json.dumps(reference(Path(argv[1] if len(argv) > 1 else "python/frontierfly")), indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
