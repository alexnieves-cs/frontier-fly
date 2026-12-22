"""Runs one Python pilot for the TypeScript scorer: the child end of scripts/bench/pilot-worker-py.mjs.

The scorer flies the simulator; this process only holds the pilot. Each step it
receives the observation and the sensor frame and answers with the action, over
stdin and stdout (docs/PILOTS.md, "Wire format"). The pilot cannot reach the
scorer, the simulator or the building it flies: they live in another process.

Every message is a little-endian u32 byte count, then that many bytes: a u8 kind
and its body. Anything the pilot prints goes to stderr, so it cannot corrupt the
channel.
"""

from __future__ import annotations

import json
import os
import struct
import sys
import traceback
from typing import Any, BinaryIO

import numpy as np
from numpy.typing import NDArray

from .pilot import PILOT_API_VERSION, Context, DroneInfo, PersonSighting, PoseHealth, SensorFrame, action_array, load_pilot, protection_level_of

#: Bumped when the wire format changes; scripts/bench/pilot-worker-py.mjs checks it.
WIRE_VERSION = 1

# Scorer -> pilot
INIT, RESET, ACT, QUIT = 1, 2, 3, 4
# Pilot -> scorer
READY, ERROR, DONE, ACTION = 10, 11, 12, 13

GRID_SAME, GRID_FULL, GRID_DELTA = 0, 1, 2


def _read_exact(src: BinaryIO, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = src.read(n - len(buf))
        if not chunk:
            raise EOFError("the scorer closed the channel")
        buf += chunk
    return bytes(buf)


def _read(src: BinaryIO) -> tuple[int, bytes]:
    (n,) = struct.unpack("<I", _read_exact(src, 4))
    body = _read_exact(src, n)
    return body[0], body[1:]


def _send(dst: BinaryIO, kind: int, body: bytes = b"") -> None:
    dst.write(struct.pack("<IB", len(body) + 1, kind) + body)
    dst.flush()


class _Frames:
    """Rebuilds the sensor frame from the scorer's messages; the voxel grids arrive as changes since the last step."""

    def __init__(self, layout: dict[str, Any]) -> None:
        self.m: dict[str, int] = layout["meta"]
        self.meta_len = int(layout["metaLen"])
        self.states: list[str] = layout["healthStates"]
        self.grids: list[NDArray[np.uint8] | None] = [None, None, None]

    def reset(self) -> None:
        self.grids = [None, None, None]

    def context(self, body: bytes) -> Context:
        meta = np.frombuffer(body, dtype="<f8", count=self.meta_len)
        m = self.m
        return Context(
            speed_h=float(meta[m["speedH"]]),
            max_steps=int(meta[m["maxSteps"]]),
            dynamics="quad" if meta[m["dynamics"]] else "kinematic",
            home=bool(meta[m["home"]]),
            person=bool(meta[m["personTask"]]),
            stairs=bool(meta[m["stairs"]]),
            dynamic=bool(meta[m["dynamicTask"]]),
            drone=self._drone(meta, body) if meta[m["hasDrone"]] else None,
        )

    def _drone(self, meta: NDArray[np.float64], body: bytes) -> DroneInfo:
        m = self.m
        n = int(meta[m["droneIdLen"]])
        at = 8 * self.meta_len
        return DroneInfo(
            id=body[at : at + n].decode("utf8"),
            radius_m=float(meta[m["droneRadius"]]),
            lidar_range_m=float(meta[m["droneLidar"]]),
            speed_v=float(meta[m["droneSpeedV"]]),
            yaw_rate=float(meta[m["droneYawRate"]]),
        )

    def step(self, body: bytes) -> tuple[NDArray[np.float32], SensorFrame]:
        m = self.m
        meta = np.frombuffer(body, dtype="<f8", count=self.meta_len)
        at = 8 * self.meta_len
        n_obs = int(meta[m["obsLen"]])
        obs = np.frombuffer(body, dtype="<f4", count=n_obs, offset=at).copy()
        at += 4 * n_obs
        n_lidar = int(meta[m["lidarLen"]])
        lidar = np.frombuffer(body, dtype="<f8", count=n_lidar, offset=at).copy()
        at += 8 * n_lidar
        cells = int(meta[m["cells"]])
        slots = 3 if meta[m["hasOccupied"]] else 2
        for slot in range(slots):
            mode = body[at]
            at += 1
            g = self.grids[slot]
            if mode == GRID_FULL:
                self.grids[slot] = np.frombuffer(body, dtype=np.uint8, count=cells, offset=at).copy()
                at += cells
            elif mode == GRID_DELTA:
                (k,) = struct.unpack_from("<I", body, at)
                at += 4
                idx = np.frombuffer(body, dtype="<u4", count=k, offset=at)
                at += 4 * k
                vals = np.frombuffer(body, dtype=np.uint8, count=k, offset=at)
                at += k
                if g is None:
                    raise ValueError("grid change before the full grid")
                g.flags.writeable = True
                g[idx] = vals
            elif g is None:
                raise ValueError("grid reused before the full grid")
        if slots == 2:
            self.grids[2] = None
        for g in self.grids[:slots]:
            # A pilot that writes to a grid would desync it from the scorer's copy.
            g.flags.writeable = False  # type: ignore[union-attr]
        has_person = int(meta[m["hasPerson"]])
        person = None
        if has_person == 2:
            p = m["person"]
            person = PersonSighting(pos=(float(meta[p]), float(meta[p + 1]), float(meta[p + 2])), range=float(meta[m["personRange"]]), bearing=float(meta[m["personBearing"]]))
        health = None
        if meta[m["hasHealth"]]:
            s = int(meta[m["healthState"]])
            health = PoseHealth(
                ok=bool(meta[m["healthOk"]] == 1),
                sigma_m=float(meta[m["sigmaM"]]),
                sigma_map_m=float(meta[m["sigmaMapM"]]),
                sigma_yaw_rad=float(meta[m["sigmaYaw"]]),
                state=self.states[s] if 0 <= s < len(self.states) else "lost",  # type: ignore[arg-type]
            )
        pos = m["pos"]
        vel = m["vel"]
        frame = SensorFrame(
            seen=self.grids[0],  # type: ignore[arg-type]
            visited=self.grids[1],  # type: ignore[arg-type]
            occupied=self.grids[2],
            vw=int(meta[m["vw"]]),
            vd=int(meta[m["vd"]]),
            floors=int(meta[m["floors"]]),
            floor_height=float(meta[m["floorHeight"]]),
            pos=(float(meta[pos]), float(meta[pos + 1]), float(meta[pos + 2])),
            yaw=float(meta[m["yaw"]]),
            lidar=lidar,
            alt=float(meta[m["alt"]]),
            vel=(float(meta[vel]), float(meta[vel + 1])) if meta[m["hasVel"]] else None,
            person=person,
            has_person=has_person != 0,
            health=health,
        )
        return obs, frame


def serve(file: str, src: BinaryIO, dst: BinaryIO) -> int:
    try:
        kind, body = _read(src)
        if kind != INIT:
            raise ValueError(f"expected INIT, got message kind {kind}")
        layout = json.loads(body)
        if layout.get("wire") != WIRE_VERSION:
            raise ValueError(f"wire format {layout.get('wire')} from the scorer, this host speaks {WIRE_VERSION}")
        frames = _Frames(layout)
        pilot = load_pilot(file)
    except Exception:  # noqa: BLE001 - every load failure goes back to the scorer as text
        _send(dst, ERROR, traceback.format_exc().encode())
        return 1
    _send(dst, READY, json.dumps({"wire": WIRE_VERSION, "pilotApi": PILOT_API_VERSION, "name": pilot.name}).encode())
    while True:
        try:
            kind, body = _read(src)
        except EOFError:
            return 0
        if kind == QUIT:
            return 0
        try:
            if kind == RESET:
                frames.reset()
                pilot.reset(frames.context(body))
                _send(dst, DONE)
            elif kind == ACT:
                obs, frame = frames.step(body)
                a = action_array(pilot.act(obs, frame))
                level = protection_level_of(pilot)
                _send(dst, ACTION, a.astype("<f4").tobytes() + struct.pack("<d", level))
            else:
                raise ValueError(f"unknown message kind {kind}")
        except Exception:  # noqa: BLE001
            _send(dst, ERROR, traceback.format_exc().encode())
            return 1


def _limit_memory(mb: int) -> None:
    try:
        import resource

        limit = mb * 1024 * 1024
        resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
    except (ImportError, ValueError, OSError):
        pass  # not on this platform; the scorer's step timeout still applies


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        print("usage: python -m frontierfly._host <pilot.py>", file=sys.stderr)
        return 2
    _limit_memory(int(os.environ.get("FRONTIER_FLY_PILOT_MB", "4096")))
    # The channel is the original stdout; print() from here on goes to stderr.
    channel = os.fdopen(os.dup(sys.stdout.fileno()), "wb")
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    src = sys.stdin.buffer
    try:
        return serve(args[0], src, channel)
    except BrokenPipeError:
        return 0  # the scorer stopped first; there is nobody left to tell


if __name__ == "__main__":
    sys.exit(main())
