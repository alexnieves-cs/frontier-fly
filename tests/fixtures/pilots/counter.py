# Test pilot: answers with the observation and how many steps it has been given (the Python twin of counter.ts).
from frontierfly.pilot import Pilot


class Counter(Pilot):
    name = "counter"

    def reset(self, ctx):
        self.steps = 0

    def act(self, obs, frame):
        self.steps += 1
        return [float(obs[0]), self.steps, 0, 0]


def make_pilot():
    return Counter()
