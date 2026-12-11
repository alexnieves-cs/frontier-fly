# The ROS 2 side of the frontier-fly bridge (docs/ROS2.md): ROS 2 Jazzy with rosbridge_server, which
# frontier-fly connects to over a WebSocket, and the bridge check (check_bridge.py).
#
#   docker build -t frontier-fly-ros2 scripts/ros
#   docker run --rm --network host frontier-fly-ros2        # rosbridge on ws://localhost:9090
#   npx vite-node scripts/cli/bin.ts ros                    # or: docker run --rm --network host ghcr.io/alexnieves-cs/frontier-fly ros
#
# Simulation only. The base image is pinned by digest; Dependabot proposes updates.
FROM ros:jazzy-ros-base@sha256:c7f97b40c5f31c00622bad14535a1fda6cc4d650f3c4c1b21e898cb68e68f75c
RUN apt-get update \
  && apt-get install -y --no-install-recommends ros-jazzy-rosbridge-server \
  && rm -rf /var/lib/apt/lists/*
COPY check_bridge.py /opt/frontier-fly/check_bridge.py
EXPOSE 9090
CMD ["ros2", "launch", "rosbridge_server", "rosbridge_websocket_launch.xml"]
