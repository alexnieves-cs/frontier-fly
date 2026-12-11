#!/usr/bin/env bash
# Start rosbridge in a ROS 2 container, connect `frontier-fly ros` to it, and run the bridge check from
# inside ROS 2 (scripts/ros/check_bridge.py). Used by .github/workflows/ros2.yml; runs anywhere with Docker.
#
#   scripts/ros/run-check.sh <out-dir> [frontier-fly ros options...]
#   scripts/ros/run-check.sh test-results/ros2/room --task room
#   ROS_CHECK_ARGS="--pilot --namespace /drone1" scripts/ros/run-check.sh out public/buildings/office-map.yaml --pilot planner --namespace /drone1
#
# ROS_IMAGE: the image with rosbridge and the check (default frontier-fly-ros2, built from scripts/ros).
# ROS_CHECK_ARGS: options for check_bridge.py (--pilot, --namespace). ROS_SETUP: the setup file to source in
# the image (default /opt/ros/jazzy/setup.sh; a source-built rosbridge's install/setup.sh). Exit status: the check's.
set -euo pipefail
out=${1:?usage: run-check.sh <out-dir> [frontier-fly ros options...]}
shift
image=${ROS_IMAGE:-frontier-fly-ros2}
name=frontier-fly-ros2-check-$$
setup=${ROS_SETUP:-/opt/ros/jazzy/setup.sh}
mkdir -p "$out"
here=$(cd "$(dirname "$0")" && pwd)

if ! docker image inspect "$image" >/dev/null 2>&1; then
  docker build -t "$image" "$here"
fi

bridge_pid=
cleanup() {
  [ -n "$bridge_pid" ] && kill "$bridge_pid" 2>/dev/null || true
  docker logs "$name" >"$out/rosbridge.log" 2>&1 || true
  docker rm -f "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# Host networking: rosbridge listens on localhost:9090 and the check's DDS traffic stays inside the container.
docker run -d --name "$name" --network host -v "$here:/check:ro" "$image" \
  bash -c ". $setup && exec ros2 launch rosbridge_server rosbridge_websocket_launch.xml" >/dev/null
for _ in $(seq 1 60); do
  if (echo >/dev/tcp/127.0.0.1/9090) 2>/dev/null; then break; fi
  sleep 1
done
(echo >/dev/tcp/127.0.0.1/9090) 2>/dev/null || { echo "rosbridge did not start" >&2; exit 3; }

# The caller's arguments go first: a building file is positional and must come before any option.
npx vite-node "$here/../cli/bin.ts" ros "$@" --duration 600 >"$out/bridge.json" 2>"$out/bridge.log" &
bridge_pid=$!

status=0
# shellcheck disable=SC2086
docker exec "$name" bash -c ". $setup && timeout 300 python3 /check/check_bridge.py --wait 90 --out /tmp/check.json ${ROS_CHECK_ARGS:-}" \
  >"$out/check-stdout.json" 2>"$out/check.log" || status=$?
docker cp "$name:/tmp/check.json" "$out/check.json" >/dev/null 2>&1 || true
grep -E '^(ok|FAIL)' "$out/check.log" || cat "$out/check.log"
if ! kill -0 "$bridge_pid" 2>/dev/null; then
  # The bridge quit before the check ended: show why, and fail even if the check somehow passed.
  echo "frontier-fly ros exited early:" >&2
  tail -20 "$out/bridge.log" >&2
  [ "$status" -ne 0 ] || status=1
fi
exit "$status"
