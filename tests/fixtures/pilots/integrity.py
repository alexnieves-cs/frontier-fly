# Test pilot: echoes the overwatch sighting and the pose health it is handed, and reports a protection level.
from frontierfly.pilot import Pilot


class Integrity(Pilot):
    name = "integrity"
    level = 0.0

    def act(self, obs, frame):
        self.level = 4 * frame.health.sigma_m if frame.health else 0.0
        person = -1.0 if not frame.has_person else 0.0 if frame.person is None else frame.person.range
        return [person, 1.0 if frame.health and frame.health.state == "degraded" else 0.0, frame.health.sigma_m if frame.health else -1.0, 0.0]

    def protection_level(self):
        return self.level


def make_pilot():
    return Integrity()
