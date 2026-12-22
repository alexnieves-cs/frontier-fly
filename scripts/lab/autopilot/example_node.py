#!/usr/bin/env python3
"""A small ROS 2 pilot for the crash test: a starting point for your own node, and what CI flies.

It reads its lidar (/scan) and its own position (/odom), answers every scan with a velocity (/cmd_vel),
and starts afresh when /frontier_fly/flight announces a flight. It heads for the longest open direction it
has not been to, and halfway through turns back along its own track.

    ros2 launch rosbridge_server rosbridge_websocket_launch.xml     # in one terminal
    python3 scripts/lab/autopilot/example_node.py                   # in another
    npm run crash-test:autopilot -- ros2 --lockstep --depth quick   # on the frontier-fly side

Simulation only. It is an example, not a good pilot: the report shows where it fails.
"""
import json
import math

import rclpy
from geometry_msgs.msg import Twist
from nav_msgs.msg import OccupancyGrid, Odometry
from rclpy.node import Node
from sensor_msgs.msg import LaserScan
from std_msgs.msg import String

CRUMB_M = 0.5
MARGIN_M = 0.45  # kept from the drone's centre to a wall
CLIMB_M = 0.25  # flies this far above take-off: the flat lidar cannot see a table top just below it
BRAKE = 1.2  # m/s^2 it counts on for stopping


def wrap(a):
    return math.atan2(math.sin(a), math.cos(a))


class ExamplePilot(Node):
    def __init__(self):
        super().__init__("crash_test_example")
        self.cmd = self.create_publisher(Twist, "cmd_vel", 10)
        self.create_subscription(String, "/frontier_fly/flight", self.on_flight, 10)
        self.create_subscription(Odometry, "odom", self.on_odom, 10)
        self.create_subscription(LaserScan, "scan", self.on_scan, 10)
        # Only with --map built. This pilot does not steer by it: it shows how to read one.
        self.create_subscription(OccupancyGrid, "map", self.on_map, 10)
        self.map = None
        self.scan_beams = 0
        self.flight = None
        self.reset(120.0, 1.0)

    def reset(self, duration, speed):
        self.duration = duration
        self.speed = speed
        self.start = None
        self.pose = None
        self.height = None
        self.heading = 0.0
        self.crumbs = []

    def on_flight(self, msg):
        notice = json.loads(msg.data)
        if notice["state"] == "start" and notice["flight"] != self.flight:
            self.flight = notice["flight"]
            self.reset(notice["durationS"], min(1.0, notice["maxSpeedH"]))
            self.map = None
        elif notice["state"] == "end" and self.map is not None:
            self.get_logger().info(f"flight {notice['flight']}: /scan has {self.scan_beams} beams")
            m = self.map
            known = sum(1 for c in m.data if c >= 0) * m.info.resolution**2
            self.get_logger().info(f"flight {notice['flight']}: /map is {m.info.width} x {m.info.height} cells in frame {m.header.frame_id}, {known:.0f} m2 known")

    def on_map(self, msg):
        self.map = msg

    def on_odom(self, msg):
        p, q = msg.pose.pose.position, msg.pose.pose.orientation
        yaw = math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z))
        self.pose = (p.x, p.y, p.z, yaw)
        if self.height is None:
            self.height = p.z + CLIMB_M
        if not self.crumbs or math.dist(self.crumbs[-1], (p.x, p.y)) > CRUMB_M:
            self.crumbs.append((p.x, p.y))

    def on_scan(self, scan):
        self.scan_beams = len(scan.ranges)
        out = Twist()
        if self.pose is not None:
            t = scan.header.stamp.sec + scan.header.stamp.nanosec * 1e-9
            if self.start is None:
                self.start = t
            out = self.steer(scan, t - self.start)
        self.cmd.publish(out)  # always: with --lockstep the simulator waits for this

    def steer(self, scan, elapsed):
        x, y, z, yaw = self.pose
        # Beams as (world direction, free distance). No return means nothing within range.
        beams = [
            (wrap(yaw + scan.angle_min + i * scan.angle_increment), r if math.isfinite(r) else scan.range_max)
            for i, r in enumerate(scan.ranges)
        ]

        def free(direction):
            """How far the drone's own width can go in a direction."""
            reach = scan.range_max
            for a, r in beams:
                off = abs(wrap(a - direction))
                if off < math.pi / 2 and r * math.sin(off) < MARGIN_M:
                    reach = min(reach, r * math.cos(off))
            return reach

        if elapsed < self.duration * 0.5:

            def score(a):
                reach = min(free(a), 4.0)
                px, py = x + reach * math.cos(a), y + reach * math.sin(a)
                new = min((math.dist(c, (px, py)) for c in self.crumbs), default=4.0)
                return reach + 1.5 * min(new, 3.0) - 0.8 * abs(wrap(a - self.heading))

            # A scan of 360 beams needs no more directions to choose from than one of 32.
            goal, distance = max((a for a, _ in beams[:: max(1, len(beams) // 36)]), key=score), math.inf
        else:
            goal, distance = self.heading, 0.0
            for cx, cy in self.crumbs:  # the oldest point of the track it can fly straight to
                d, a = math.hypot(cx - x, cy - y), math.atan2(cy - y, cx - x)
                if d < 0.3 or free(a) > d:
                    goal, distance = a, d
                    break
        self.heading = goal
        ahead = max(0.0, min(free(goal) - MARGIN_M, distance))
        v = min(self.speed, math.sqrt(2 * BRAKE * ahead), 1.5 * distance)
        vx, vy = v * math.cos(goal), v * math.sin(goal)
        for a, r in beams:  # lean away from anything close
            if r < MARGIN_M:
                vx -= 0.4 * (MARGIN_M - r) * math.cos(a)
                vy -= 0.4 * (MARGIN_M - r) * math.sin(a)
        out = Twist()
        out.linear.x = vx * math.cos(yaw) + vy * math.sin(yaw)
        out.linear.y = -vx * math.sin(yaw) + vy * math.cos(yaw)
        out.linear.z = max(-0.5, min(0.5, self.height - z))
        out.angular.z = max(-1.0, min(1.0, wrap(goal - yaw)))  # look where it goes: the camera faces forward
        return out


def main():
    rclpy.init()
    node = ExamplePilot()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == "__main__":
    main()
