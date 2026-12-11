# Test pilot: sums the voxel grids it is handed, to check the changes-only encoding rebuilds them.
from frontierfly.pilot import Pilot


class Grids(Pilot):
    name = "grids"

    def act(self, obs, frame):
        occ = -1.0 if frame.occupied is None else float(frame.occupied.sum())
        weighted = float((frame.seen.astype("int64") * range(1, frame.seen.size + 1)).sum())
        return [float(frame.seen.sum()), float(frame.visited.sum()), occ, weighted]


def make_pilot():
    return Grids()
