"""Licence gate for the frontierfly wheel's Python dependencies (CI job supply-chain / licenses).

Walks the installed `frontierfly` distribution's runtime requirements (extras left out), reads each
one's licence from its metadata (License-Expression, else a short License field, else the trove
classifiers) and checks it against .github/license-policy.json's `allow` list, the same policy as the
npm side (scripts/security/licenses.mjs, whose SPDX expression rules this mirrors). Exits 1 on any
package outside the policy or with no readable licence.

    python scripts/security/py-licenses.py [--root frontierfly]
"""

from __future__ import annotations

import json
import os
import re
import sys
from importlib import metadata
from pathlib import Path

CLASSIFIERS = {
    "MIT License": "MIT",
    "MIT No Attribution License (MIT-0)": "MIT-0",
    "ISC License (ISCL)": "ISC",
    "Apache Software License": "Apache-2.0",
    "BSD License": "BSD-3-Clause",
    "Python Software Foundation License": "PSF-2.0",
    "zlib/libpng License": "Zlib",
    "The Unlicense (Unlicense)": "Unlicense",
    "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
}
# Common non-SPDX spellings in the free-text License field.
ALIASES = {
    "MIT License": "MIT",
    "BSD": "BSD-3-Clause",
    "BSD License": "BSD-3-Clause",
    "Apache 2.0": "Apache-2.0",
    "Apache License 2.0": "Apache-2.0",
    "Apache Software License": "Apache-2.0",
    "PSF": "PSF-2.0",
}


def allowed(expression: str, allow: set[str]) -> bool:
    """SPDX expression check: every term of an AND, at least one of an OR; X WITH e counts as X."""
    tokens = re.findall(r"\(|\)|[^\s()]+", expression)
    pos = 0

    def peek() -> str | None:
        return tokens[pos] if pos < len(tokens) else None

    def atom() -> bool:
        nonlocal pos
        tok = peek()
        pos += 1
        if tok == "(":
            value = either()
            if peek() != ")":
                raise ValueError("unbalanced")
            pos += 1
            return value
        if tok is None or tok == ")" or tok.upper() in ("AND", "OR", "WITH"):
            raise ValueError(f"unexpected {tok}")
        if (peek() or "").upper() == "WITH":
            pos += 2
        return tok.rstrip("+") in allow

    def both() -> bool:
        nonlocal pos
        value = atom()
        while (peek() or "").upper() == "AND":
            pos += 1
            value = atom() and value
        return value

    def either() -> bool:
        nonlocal pos
        value = both()
        while (peek() or "").upper() == "OR":
            pos += 1
            value = both() or value
        return value

    try:
        value = either()
        return pos == len(tokens) and value
    except ValueError:
        return False


def license_of(dist: metadata.Distribution) -> str | None:
    meta = dist.metadata
    if meta.get("License-Expression"):
        return meta["License-Expression"].strip()
    text = (meta.get("License") or "").strip()
    if text and "\n" not in text and len(text) < 80:
        return ALIASES.get(text, text)
    found = []
    for c in meta.get_all("Classifier") or []:
        if c.startswith("License :: "):
            label = c.split(" :: ")[-1]
            if label in CLASSIFIERS:
                found.append(CLASSIFIERS[label])
    return " OR ".join(sorted(set(found))) or None


def requirement_names(dist: metadata.Distribution) -> list[str]:
    names = []
    for req in dist.requires or []:
        if "extra ==" in req.replace("extra==", "extra =="):
            continue
        m = re.match(r"\s*([A-Za-z0-9][A-Za-z0-9._-]*)", req)
        if m:
            names.append(m.group(1))
    return names


def main() -> int:
    root = sys.argv[sys.argv.index("--root") + 1] if "--root" in sys.argv else "frontierfly"
    policy = json.loads(Path(".github/license-policy.json").read_text())
    allow = set(policy["allow"])
    seen: dict[str, tuple[str, str | None]] = {}
    queue = list(requirement_names(metadata.distribution(root)))
    while queue:
        name = queue.pop()
        key = re.sub(r"[-_.]+", "-", name).lower()
        if key in seen:
            continue
        try:
            dist = metadata.distribution(name)
        except metadata.PackageNotFoundError:
            continue  # an environment marker kept it out of this install
        seen[key] = (dist.version, license_of(dist))
        queue.extend(requirement_names(dist))

    failures = [(k, v, lic) for k, (v, lic) in sorted(seen.items()) if not lic or not allowed(lic, allow)]
    lines = [f"### Python licences: {len(seen)} runtime packages under {root}, {len(failures)} outside the policy", "",
             "| Package | Version | Licence |", "|---|---|---|"]
    lines += [f"| {k} | {v} | {lic or '(none)'} |" for k, (v, lic) in sorted(seen.items())]
    if failures:
        lines += ["", "Outside .github/license-policy.json:", ""] + [f"- {k} {v}: {lic or '(none)'}" for k, v, lic in failures]
    report = "\n".join(lines) + "\n"
    print(report)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
            f.write(report)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
