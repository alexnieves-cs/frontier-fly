#!/usr/bin/env bash
# Crash-test the example ROS 2 node (example_node.py) against rosbridge in a ROS 2 container, and check that
# every flight was really flown by the node. Used by .github/workflows/ros2.yml; runs anywhere with Docker and jq.
#
#   scripts/lab/autopilot/ros-check.sh <out-dir> [crash-test options...]
#
# ROS_IMAGE: an image with rosbridge (default frontier-fly-ros2, built from scripts/ros). ROS_SETUP: the setup file
# to source in it. Without options it flies every condition on three buildings. The example is not a good pilot, so
# a Not ready verdict is a result here, not a failure.
set -euo pipefail
out=${1:?usage: ros-check.sh <out-dir> [crash-test options...]}
shift
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
image=${ROS_IMAGE:-frontier-fly-ros2}
setup=${ROS_SETUP:-/opt/ros/jazzy/setup.sh}
name=frontier-fly-crash-test-$$
mkdir -p "$out"
docker image inspect "$image" >/dev/null 2>&1 || docker build -t "$image" "$root/scripts/ros" >&2
cleanup() {
  docker logs "$name" >"$out/ros.log" 2>&1 || true
  docker rm -f "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT
# Host networking: rosbridge listens on localhost:9090; the node's DDS traffic stays inside the container.
docker run -d --name "$name" --network host -v "$here:/lab:ro" "$image" \
  bash -c ". $setup && (python3 /lab/example_node.py &) && exec ros2 launch rosbridge_server rosbridge_websocket_launch.xml" >/dev/null
[ $# -gt 0 ] || set -- --depth quick
dir=$(cd "$out" && pwd)
status=0
(cd "$root" && npm run -s crash-test:autopilot -- ros2 --lockstep --name "Example ROS 2 node" --fresh --out "$dir" "$@") || status=$?
[ "$status" -le 1 ] || exit "$status"
jq -e '(.flights | length) > 0 and (.subject.note | contains("kept up with every flight"))' "$dir/report.json" >/dev/null || { echo "the node did not answer every scan" >&2; exit 1; }
if [[ " $* " == *" --map built "* ]]; then
  # The node says what map it had at the end of each flight.
  flights=$(jq '.flights | length' "$dir/report.json")
  maps=$(docker logs "$name" 2>&1 | grep -c '/map is .* in frame map, [1-9][0-9]* m2 known' || true)
  if [[ " $* " =~ \ --scan-beams\ ([0-9]+)\  ]]; then
    docker logs "$name" 2>&1 | grep -q "/scan has ${BASH_REMATCH[1]} beams" || { echo "the node was not sent ${BASH_REMATCH[1]} beams" >&2; exit 1; }
  fi
  [ "$maps" -ge "$flights" ] || { echo "the node had a map at the end of $maps of $flights flights" >&2; exit 1; }
fi
