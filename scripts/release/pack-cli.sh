#!/usr/bin/env bash
# Packages the headless CLI (run `npm run build:cli` first) as a reproducible tarball: sorted names,
# the commit's time, no owners, no gzip timestamp, so the same commit gives the same bytes.
# Writes <out>/frontier-fly-cli-<version>.tar.gz and its SPDX bill of materials, prints the name.
# Used by release.yml and release-pr.yml.
#
#   scripts/release/pack-cli.sh out
set -euo pipefail
out=${1:?usage: pack-cli.sh <out-dir>}
version=$(node -p 'require("./package.json").version')
name="frontier-fly-cli-${version}"
epoch=$(git log -1 --format=%ct)
mkdir -p "$out"
tar --sort=name --mtime="@${epoch}" --owner=0 --group=0 --numeric-owner \
  --transform "s,^dist-cli,${name}," -cf - dist-cli | gzip -n9 > "${out}/${name}.tar.gz"
cp dist-cli/sbom.spdx.json "${out}/${name}.spdx.json"
echo "$name"
