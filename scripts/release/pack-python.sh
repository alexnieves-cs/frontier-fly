#!/usr/bin/env bash
# Builds the frontierfly wheel and sdist with the bundled simulator, checks them, and writes both
# bills of materials beside them, named for the version: the Python dependencies as pip installs
# them (CycloneDX) and the simulator inside the wheel (SPDX). Needs Node 22+, Python 3.10+ and
# `npm ci`. Used by release-pr.yml; pypi.yml runs the same build and also tests the installed wheel.
#
#   scripts/release/pack-python.sh out
set -euo pipefail
out=${1:?usage: pack-python.sh <out-dir>}
version=$(node -p 'require("./package.json").version')
work=$(mktemp -d)
npm run build:py
python -m pip install --quiet build twine cyclonedx-bom==9.0.2
python -m build python --outdir "$work/dist"
python -m twine check --strict "$work"/dist/*
python -m venv "$work/env"
"$work/env/bin/pip" install --quiet "$work"/dist/*.whl
mkdir -p "$out"
cp "$work"/dist/* "$out/"
cyclonedx-py environment --pyproject python/pyproject.toml --of JSON -o "${out}/frontierfly-${version}-python.cdx.json" "$work/env/bin/python"
cp python/frontierfly/_server/sbom.spdx.json "${out}/frontierfly-${version}-simulator.spdx.json"
ls "$out"
