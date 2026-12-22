#!/usr/bin/env bash
# Download the public flight logs that docs/FIDELITY.md is computed from, at the exact revisions it names
# (scripts/fidelity/sources.ts). About 1 GB. Nothing here is committed: each set keeps its own licence.
#
#   npm run fidelity:fetch -- --data ../flight-logs
set -euo pipefail
[ "${1:-}" = "--data" ] && [ -n "${2:-}" ] || { echo "usage: fetch.sh --data DIR" >&2; exit 2; }
mkdir -p "$2"
cd "$2"

clone() { # folder, repository, commit
  if [ ! -d "$1/.git" ]; then
    git init -q "$1"
    git -C "$1" remote add origin "$2"
  fi
  git -C "$1" fetch -q --depth 1 origin "$3"
  git -C "$1" -c advice.detachedHead=false checkout -q "$3"
  echo "$1 at $3"
}
clone nanobench https://github.com/syediu/nanobench-iros2026 934a1ab92c458cad99c9278a5cb63bf68af6e56c &
clone eth-tof https://github.com/ETH-PBL/matrix_tof_drones 3924acda6ff1ea6f6f2730d3aa755b2b6e4f1067 &
clone crazypad https://github.com/AerialRoboticsUUST/CrazyPAD 5448265fa1bbb3ce983a73a9336cc6e887886360 &
wait

mkdir -p uav-sead
curl -fsSL -o uav-sead/mapping.json \
  https://huggingface.co/datasets/aykutkabaoglu/UAV-SEAD_State_Estimation_Anomaly_Dataset/resolve/3a975f593001e57fb0d8349bdc91c384ce12bf24/mapping.json
echo "afb1e2abbff684d6860ed0939655bca3124bf4463ab963349c4936a94377800a  uav-sead/mapping.json" | sha256sum -c -
