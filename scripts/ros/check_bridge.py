#!/usr/bin/env python3
"""Check the frontier-fly ROS 2 bridge from inside ROS 2 (docs/ROS2.md).

Run it in a ROS 2 environment (Jazzy) while `frontier-fly ros` is connected to a rosbridge server on the
same ROS graph. It listens to every topic the bridge publishes and checks their contents, looks up the TF
tree, then flies the drone with /cmd_vel (sideways toward open space, a turn, a climb, a stop) and checks
that odometry followed, and finally calls /frontier_fly/reset. It prints one JSON report and exits 1 if
any check failed.

    python3 scripts/ros/check_bridge.py --out ros-bridge-check.json
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time

import rclpy
from rclpy.duration import Duration
from rclpy.time import Time
from geometry_msgs.msg import Twist
from nav_msgs.msg import OccupancyGrid, Odometry
from rclpy.node import Node
from rclpy.parameter import Parameter
from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy
from rosgraph_msgs.msg import Clock
from sensor_msgs.msg import CameraInfo, Image, LaserScan
from std_msgs.msg import String
from std_srvs.srv import Trigger
from tf2_msgs.msg import TFMessage
import tf2_ros

LIDAR_RAYS = 32


def yaw_of(q) -> float:
    return math.atan2(2.0 * (q.w * q.z + q.x * q.y), 1.0 - 2.0 * (q.y * q.y + q.z * q.z))


def wrap(a: float) -> float:
    return (a + math.pi) % (2.0 * math.pi) - math.pi


class Checker(Node):
    def __init__(self, ns: str) -> None:
        super().__init__("frontier_fly_check", parameter_overrides=[Parameter("use_sim_time", Parameter.Type.BOOL, True)])
        self.ns = ns
        self.checks: list[dict] = []
        self.counts: dict[str, int] = {}
        self.last: dict[str, object] = {}
        self.first_clock: float | None = None
        self.clock_back = False
        self.static: dict[tuple[str, str], object] = {}
        latched = QoSProfile(depth=10, durability=DurabilityPolicy.TRANSIENT_LOCAL, reliability=ReliabilityPolicy.RELIABLE)
        topic = lambda name: f"{ns}{name}"  # noqa: E731
        self.sub("/clock", Clock, 10, self.on_clock)
        self.sub(topic("/odom"), Odometry, 10)
        self.sub("/tf", TFMessage, 50)
        self.sub("/tf_static", TFMessage, latched, self.on_static)
        self.sub(topic("/scan"), LaserScan, 10)
        self.sub(topic("/camera/image_raw"), Image, 5)
        self.sub(topic("/camera/depth/image_raw"), Image, 5)
        self.sub(topic("/camera/camera_info"), CameraInfo, 5)
        self.sub(topic("/map"), OccupancyGrid, latched)
        self.sub(topic("/frontier_fly/status"), String, latched)
        self.cmd = self.create_publisher(Twist, topic("/cmd_vel"), 10)
        self.reset_client = self.create_client(Trigger, topic("/frontier_fly/reset"))
        self.tf_buffer = tf2_ros.Buffer()
        self.tf_listener = tf2_ros.TransformListener(self.tf_buffer, self)

    def sub(self, name, kind, qos, extra=None) -> None:
        def callback(msg, name=name):
            self.counts[name] = self.counts.get(name, 0) + 1
            self.last[name] = msg
            if extra:
                extra(msg)

        self.create_subscription(kind, name, callback, qos)

    def on_clock(self, msg: Clock) -> None:
        t = msg.clock.sec + msg.clock.nanosec * 1e-9
        prev = getattr(self, "_prev_clock", None)
        if prev is not None and t < prev:
            self.clock_back = True
        self._prev_clock = t
        if self.first_clock is None:
            self.first_clock = t

    def on_static(self, msg: TFMessage) -> None:
        for tr in msg.transforms:
            self.static[(tr.header.frame_id, tr.child_frame_id)] = tr

    def sim_now(self) -> float:
        return getattr(self, "_prev_clock", 0.0)

    def check(self, name: str, ok: bool, detail: object = None) -> bool:
        self.checks.append({"check": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})
        mark = "ok  " if ok else "FAIL"
        print(f"{mark} {name}{'' if detail is None else f': {detail}'}", file=sys.stderr, flush=True)
        return ok

    def spin_for(self, wall_s: float) -> None:
        end = time.monotonic() + wall_s
        while time.monotonic() < end:
            rclpy.spin_once(self, timeout_sec=0.02)

    def spin_until(self, cond, wall_s: float) -> bool:
        end = time.monotonic() + wall_s
        while time.monotonic() < end:
            if cond():
                return True
            rclpy.spin_once(self, timeout_sec=0.02)
        return cond()

    def fly(self, twist: Twist, sim_s: float, wall_limit: float = 60.0) -> None:
        """Send `twist` at 20 Hz (wall) until `sim_s` simulated seconds have passed."""
        start = self.sim_now()
        end_wall = time.monotonic() + wall_limit
        next_send = 0.0
        while self.sim_now() - start < sim_s and time.monotonic() < end_wall:
            if time.monotonic() >= next_send:
                self.cmd.publish(twist)
                next_send = time.monotonic() + 0.05
            rclpy.spin_once(self, timeout_sec=0.01)

    def odom(self) -> Odometry:
        return self.last[f"{self.ns}/odom"]  # type: ignore[return-value]

    def status(self) -> dict:
        msg = self.last.get(f"{self.ns}/frontier_fly/status")
        return json.loads(msg.data) if msg else {}


def twist(vx=0.0, vy=0.0, vz=0.0, wz=0.0) -> Twist:
    t = Twist()
    t.linear.x, t.linear.y, t.linear.z, t.angular.z = vx, vy, vz, wz
    return t


def run(node: Checker, wait_s: float, pilot: bool) -> None:
    ns = node.ns
    topics = ["/clock", f"{ns}/odom", "/tf", "/tf_static", f"{ns}/scan", f"{ns}/camera/image_raw", f"{ns}/camera/depth/image_raw", f"{ns}/camera/camera_info", f"{ns}/map", f"{ns}/frontier_fly/status"]
    got = node.spin_until(lambda: all(node.counts.get(t, 0) >= (1 if t in ("/tf_static", f"{ns}/map", f"{ns}/frontier_fly/status") else 3) for t in topics), wait_s)
    node.check("every topic arrives", got, {t: node.counts.get(t, 0) for t in topics})
    if not got:
        return

    # Rates, measured on the sim clock over 2 simulated seconds.
    c0 = dict(node.counts)
    s0 = node.sim_now()
    node.spin_until(lambda: node.sim_now() - s0 >= 2.0, 30.0)
    span = node.sim_now() - s0
    rates = {t: round((node.counts.get(t, 0) - c0.get(t, 0)) / span, 1) for t in ("/clock", f"{ns}/odom", f"{ns}/scan", f"{ns}/camera/image_raw")} if span > 0 else {}
    node.check("odometry and lidar at 20 Hz, camera at 5 Hz (sim time)", span > 0 and 15 <= rates[f"{ns}/odom"] <= 25 and 15 <= rates[f"{ns}/scan"] <= 25 and 3 <= rates[f"{ns}/camera/image_raw"] <= 7, rates)

    scan: LaserScan = node.last[f"{ns}/scan"]
    valid = [r for r in scan.ranges if scan.range_min <= r <= scan.range_max]
    node.check(
        "scan: 32 beams around the drone in the laser frame",
        scan.header.frame_id == "laser" and len(scan.ranges) == LIDAR_RAYS and abs(scan.angle_increment - 2 * math.pi / LIDAR_RAYS) < 1e-6 and len(valid) > 0,
        {"frame": scan.header.frame_id, "beams": len(scan.ranges), "returns": len(valid), "range_max": scan.range_max},
    )
    img: Image = node.last[f"{ns}/camera/image_raw"]
    pixels = list(img.data[: img.step * img.height])
    node.check(
        "colour image: rgb8 in the optical frame, not blank",
        img.encoding == "rgb8" and img.width > 0 and len(img.data) == img.width * img.height * 3 and img.header.frame_id == "camera_optical_frame" and max(pixels) - min(pixels) > 8,
        {"size": [img.width, img.height], "encoding": img.encoding, "bytes": len(img.data), "range": [min(pixels), max(pixels)]},
    )
    depth: Image = node.last[f"{ns}/camera/depth/image_raw"]
    import array

    d = array.array("f")
    d.frombytes(bytes(depth.data))
    finite = [v for v in d if math.isfinite(v)]
    node.check(
        "depth image: 32FC1 metres, mostly hits within 30 m",
        depth.encoding == "32FC1" and len(d) == depth.width * depth.height and len(finite) > 0.5 * len(d) and 0.05 < min(finite) and max(finite) < 30,
        {"size": [depth.width, depth.height], "hits": len(finite), "nearest": round(min(finite), 2) if finite else None},
    )
    info: CameraInfo = node.last[f"{ns}/camera/camera_info"]
    node.check("camera info: pinhole matches the image", info.width == img.width and info.height == img.height and info.k[0] > 0 and abs(info.k[2] - img.width / 2) < 1, {"fx": round(info.k[0], 2), "cx": info.k[2]})
    grid: OccupancyGrid = node.last[f"{ns}/map"]
    walls = sum(1 for v in grid.data if v == 100)
    node.check("map: the floor plan with walls, in the map frame", grid.header.frame_id == "map" and grid.info.width > 0 and walls > 0 and len(grid.data) == grid.info.width * grid.info.height, {"size": [grid.info.width, grid.info.height], "resolution": grid.info.resolution, "walls": walls})
    odom = node.odom()
    node.check("odometry: odom to base_link", odom.header.frame_id == "odom" and odom.child_frame_id == "base_link", {"frame": odom.header.frame_id, "child": odom.child_frame_id})
    need = [("map", "odom"), ("base_link", "laser"), ("base_link", "camera_link"), ("camera_link", "camera_optical_frame")]
    node.check("static TF: map, laser and camera frames", all(k in node.static for k in need), sorted(f"{a}->{b}" for a, b in node.static))
    try:
        tr = node.tf_buffer.lookup_transform("map", "camera_optical_frame", Time(), timeout=Duration(seconds=2.0))
        p = odom.pose.pose.position
        gap = math.dist((tr.transform.translation.x, tr.transform.translation.y, tr.transform.translation.z), (p.x, p.y, p.z))
        node.check("TF tree: map to camera_optical_frame resolves next to the drone", gap < 0.3, {"camera_from_drone_m": round(gap, 3)})
    except Exception as e:  # noqa: BLE001
        node.check("TF tree: map to camera_optical_frame resolves next to the drone", False, str(e))

    # Take control and stop first (an onboard pilot may be flying), then fly toward the most open beam,
    # so the move does not run into a wall.
    node.fly(twist(), 1.0)
    scan = node.last[f"{ns}/scan"]
    best = max(range(len(scan.ranges)), key=lambda i: scan.ranges[i] if math.isfinite(scan.ranges[i]) else 0)
    angle = scan.angle_min + best * scan.angle_increment
    start = node.odom().pose.pose
    yaw0 = yaw_of(start.orientation)
    speed, secs = 0.5, 2.0
    node.fly(twist(vx=speed * math.cos(angle), vy=speed * math.sin(angle)), secs)
    node.fly(twist(), 0.6)
    end = node.odom().pose.pose
    dx, dy = end.position.x - start.position.x, end.position.y - start.position.y
    world = yaw0 + angle
    along = dx * math.cos(world) + dy * math.sin(world)
    across = -dx * math.sin(world) + dy * math.cos(world)
    node.check("cmd_vel linear x/y moves the drone that way in its body frame", 0.6 <= along <= 1.3 and abs(across) < 0.15, {"beam_deg": round(math.degrees(angle), 1), "along_m": round(along, 3), "across_m": round(across, 3)})
    st = node.status()
    node.check("status says ROS is steering and counts commands", st.get("commands", 0) > 10 and st.get("crashed") is False, {k: st.get(k) for k in ("control", "commands", "collisions", "crashed")})

    yaw_a = yaw_of(node.odom().pose.pose.orientation)
    node.fly(twist(wz=0.6), 2.0)
    node.fly(twist(), 0.6)
    turned = wrap(yaw_of(node.odom().pose.pose.orientation) - yaw_a)
    node.check("cmd_vel angular z turns the drone counter-clockwise", 0.9 <= turned <= 1.4, {"turned_rad": round(turned, 3)})

    z0 = node.odom().pose.pose.position.z
    node.fly(twist(vz=0.3), 1.0)
    node.fly(twist(), 0.6)
    climbed = node.odom().pose.pose.position.z - z0
    node.check("cmd_vel linear z climbs", 0.15 <= climbed <= 0.45, {"climbed_m": round(climbed, 3)})

    node.fly(twist(), 1.0)
    t = node.odom().twist.twist
    still = math.sqrt(t.linear.x**2 + t.linear.y**2 + t.linear.z**2)
    node.check("zero cmd_vel stops the drone", still < 0.05, {"speed": round(still, 4)})

    # Stop sending: after the command timeout the drone hovers in place, or the onboard pilot takes over.
    idle = "pilot" if pilot else "hover"
    p1 = node.odom().pose.pose.position
    node.spin_until(lambda: node.status().get("control") == idle, 10.0)
    s1 = node.sim_now()
    node.spin_until(lambda: node.sim_now() - s1 >= 2.0, 30.0)
    p2 = node.odom().pose.pose.position
    moved = math.dist((p1.x, p1.y, p1.z), (p2.x, p2.y, p2.z))
    if pilot:
        node.check("no cmd_vel: the onboard pilot flies", node.status().get("control") == "pilot" and moved > 0.2, {"control": node.status().get("control"), "moved_m": round(moved, 3)})
    else:
        node.check("no cmd_vel: the drone hovers", node.status().get("control") == "hover" and moved < 0.05, {"control": node.status().get("control"), "moved_m": round(moved, 3)})

    if not node.reset_client.wait_for_service(timeout_sec=5.0):
        node.check("reset service answers", False, "service not offered")
        return
    # Hold the drone with zero commands through the reset, so an onboard pilot does not fly off at once.
    hold = node.create_timer(0.05, lambda: node.cmd.publish(twist()))
    future = node.reset_client.call_async(Trigger.Request())
    node.spin_until(lambda: future.done(), 10.0)
    res = future.result() if future.done() else None
    node.check("reset service answers", res is not None and res.success, res.message if res else "no answer")
    clock_at_reset = node.sim_now()
    node.spin_until(lambda: node.status().get("resets", 0) >= 1 and node.sim_now() > clock_at_reset + 0.3, 10.0)
    back = node.odom().pose.pose.position
    home = node.status().get("home") or [math.nan] * 3
    gap = math.dist((back.x, back.y, back.z), home)
    node.check("reset puts the drone back at take-off", gap < 0.05 and node.status().get("resets") == 1 and node.status().get("t", 99) < 2.0, {"from_takeoff_m": round(gap, 4), "flight_t": node.status().get("t")})
    hold.cancel()
    node.check("the ROS clock never ran backwards", not node.clock_back, {"clock_s": round(node.sim_now(), 2)})


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--namespace", default="", help="the bridge's --namespace, e.g. /drone1")
    parser.add_argument("--wait", type=float, default=60.0, help="wall seconds to wait for the topics")
    parser.add_argument("--pilot", action="store_true", help="the bridge runs an onboard pilot (--pilot): it should fly when /cmd_vel is quiet")
    parser.add_argument("--out", help="write the JSON report here too")
    args = parser.parse_args()
    rclpy.init()
    node = Checker(args.namespace.rstrip("/"))
    try:
        run(node, args.wait, args.pilot)
    finally:
        node.cmd.publish(twist())
        report = {"ok": all(c["ok"] for c in node.checks) and len(node.checks) > 0, "passed": sum(c["ok"] for c in node.checks), "checks": node.checks, "status": node.status()}
        text = json.dumps(report, indent=2)
        print(text)
        if args.out:
            with open(args.out, "w", encoding="utf-8") as f:
                f.write(text + "\n")
        node.destroy_node()
        rclpy.shutdown()
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
