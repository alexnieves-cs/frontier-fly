from frontierfly.pilot import Pilot


class Hangs(Pilot):
    name = "hangs"

    def act(self, obs, frame):
        while True:
            pass


def make_pilot():
    return Hangs()
