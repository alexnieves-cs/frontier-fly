from frontierfly.pilot import Pilot


class Throws(Pilot):
    name = "throws"

    def act(self, obs, frame):
        raise RuntimeError("pilot blew up")


def make_pilot():
    return Throws()
