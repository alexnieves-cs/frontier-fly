# Test pilot: reports what it can see through its action (the Python twin of echo.ts).
import os
import sys

from frontierfly.pilot import Pilot


class Echo(Pilot):
    name = "echo"

    def reset(self, ctx):
        self.speed = ctx.speed_h
        self.flags = (ctx.home, ctx.person, ctx.stairs, ctx.dynamic, ctx.dynamics)
        self.drone = ctx.drone

    def act(self, obs, frame):
        print("pilots may print; it goes to stderr")
        secret = 1 if "PILOT_TEST_SECRET" in os.environ else 0
        # sys.path[0] is the entry's folder; nothing else of the scorer's is reachable.
        first = float(len(self.flags[4]) if self.flags[0] else 0) + (len(self.drone.id) + self.drone.radius_m if self.drone else 0)
        return [first, secret, float(obs[0]) + frame.pos[2] + int(frame.seen[3]) + frame.lidar[1], self.speed]


def make_pilot():
    return Echo()
