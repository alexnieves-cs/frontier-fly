"""Maps what the lidar sees, flies to the nearest edge of the unknown, and never turns for home."""

import math

import numpy as np
from scipy import ndimage
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra

from frontierfly.pilot import Context, Pilot, SensorFrame

RES = 0.2


class GridPilot(Pilot):
    name = "Grid pilot"

    def reset(self, ctx: Context) -> None:
        d = ctx.drone
        self.speed_h, self.radius = ctx.speed_h, d.radius_m if d else 0.15
        self.reach, self.speed_v, self.yaw_rate = (d.lidar_range_m, d.speed_v, d.yaw_rate) if d else (8.0, 1.0, math.pi / 2)
        self.cruise = min(1.0, ctx.speed_h)
        self.hits = None
        self.k = 0
        self.path: list[tuple[float, float]] = []

    def _map(self, f: SensorFrame) -> None:
        if self.hits is None:
            self.shape = (int(f.vd * 0.5 / RES) + 1, int(f.vw * 0.5 / RES) + 1)
            self.hits, self.free = np.zeros(self.shape), np.zeros(self.shape)
        a = f.yaw + np.arange(len(f.lidar)) * 2 * math.pi / len(f.lidar)
        r = np.arange(0, self.reach, RES / 2)[None]
        ok = r < f.lidar[:, None] - RES
        self._add(self.free, (f.pos[0] + r * np.cos(a)[:, None])[ok], (f.pos[1] + r * np.sin(a)[:, None])[ok])
        h = f.lidar < self.reach - 0.05
        self._add(self.hits, f.pos[0] + f.lidar[h] * np.cos(a[h]), f.pos[1] + f.lidar[h] * np.sin(a[h]))

    def _add(self, g, x, y) -> None:
        c, r = (x / RES).astype(int), (y / RES).astype(int)
        ok = (c >= 0) & (r >= 0) & (c < self.shape[1]) & (r < self.shape[0])
        g.flat[np.unique(r[ok] * self.shape[1] + c[ok])] += 1

    def _plan(self, x: float, y: float) -> None:
        wall = self.hits > 0.2 * self.free
        wall &= self.hits > 0
        free = (self.free > 0) & ~wall
        clear = ndimage.distance_transform_edt(~wall) * RES
        go = free & (clear > self.radius + 0.15)
        s = (int(y / RES), int(x / RES))
        go[max(0, s[0] - 1) : s[0] + 2, max(0, s[1] - 1) : s[1] + 2] = True
        idx = np.arange(go.size).reshape(go.shape)
        rows, cols, w = [], [], []
        for dr, dc in ((0, 1), (1, 0), (1, 1), (1, -1)):
            a = (slice(0, go.shape[0] - dr), slice(max(0, -dc), go.shape[1] - max(0, dc)))
            b = (slice(dr, None), slice(max(0, dc), go.shape[1] + min(0, dc)))
            m = go[a] & go[b]
            rows.append(idx[a][m]); cols.append(idx[b][m])
            w.append(math.hypot(dr, dc) * (1 + 0.3 / np.maximum(clear[b][m], 0.2)))
        g = csr_matrix((np.concatenate(w), (np.concatenate(rows), np.concatenate(cols))), shape=(go.size, go.size))
        dist, prev = dijkstra(g, directed=False, indices=int(idx[s]), return_predecessors=True)
        unknown = (self.free == 0) & ~wall
        edge = ndimage.binary_dilation(unknown, iterations=2) & go & np.isfinite(dist.reshape(go.shape))
        label, n = ndimage.label(edge, np.ones((3, 3)))
        best, cost = None, math.inf
        d2 = dist.reshape(go.shape)
        for i in range(1, n + 1):
            cells = np.argwhere(label == i)
            if len(cells) < 3:
                continue
            dd = d2[cells[:, 0], cells[:, 1]]
            c = dd.min() - 0.3 * min(len(cells), 30)
            if dd.min() * RES > 0.6 and c < cost:
                best, cost = cells[dd.argmin()], c
        self.path = []
        if best is not None:
            j = int(idx[tuple(best)])
            while j >= 0:
                r, c = divmod(j, go.shape[1])
                self.path.append(((c + 0.5) * RES, (r + 0.5) * RES))
                j = int(prev[j])
            self.path.reverse()

    def act(self, obs, frame: SensorFrame):
        self._map(frame)
        x, y, _ = frame.pos
        if self.k % 20 == 0:
            self._plan(x, y)
        self.k += 1
        up = float(np.clip((1.0 - frame.alt) * 1.5 / self.speed_v, -0.6, 0.6))
        if not self.path:
            return [0, 0, up, 0.4]
        while len(self.path) > 1 and math.hypot(self.path[0][0] - x, self.path[0][1] - y) < 0.4:
            self.path.pop(0)
        dx, dy = self.path[0][0] - x, self.path[0][1] - y
        v = min(self.cruise, 1.5 * math.hypot(dx, dy), max(0.15, 1.2 * (float(frame.lidar.min()) - self.radius)))
        b = math.atan2(dy, dx) - frame.yaw
        b = math.atan2(math.sin(b), math.cos(b))
        return [v * math.cos(b) / self.speed_h, v * math.sin(b) / self.speed_h, up, float(np.clip(b / self.yaw_rate, -1, 1))]


def make_pilot() -> Pilot:
    return GridPilot()
