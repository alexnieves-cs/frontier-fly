"""Pilot interface v1: the Python host the TypeScript scorer drives, and local scoring of a pilot.py entry."""

import io
import json
import math
import struct

import numpy as np
import pytest

from frontierfly import _host
from frontierfly.bench import evaluate
from frontierfly.pilot import Context, DroneInfo, Pilot, SensorFrame, action_array, check_pilot, load_pilot, protection_level_of

# The scorer's layout (scripts/bench/sandbox.ts META); tests/unit/pilotPlugin.test.ts checks the TypeScript side.
META = {"speedH": 0, "maxSteps": 1, "dynamics": 2, "cells": 3, "hasOccupied": 4, "vw": 5, "vd": 6, "floors": 7, "floorHeight": 8, "pos": 9, "yaw": 12, "lidarLen": 13, "alt": 14, "hasVel": 15, "vel": 16, "obsLen": 18, "hasPerson": 19, "person": 20, "personRange": 23, "personBearing": 24, "hasHealth": 25, "healthOk": 26, "sigmaM": 27, "sigmaMapM": 28, "sigmaYaw": 29, "healthState": 30, "home": 31, "personTask": 32, "stairs": 33, "dynamicTask": 34, "hasDrone": 35, "droneRadius": 36, "droneLidar": 37, "droneSpeedV": 38, "droneYawRate": 39, "droneIdLen": 40}
LAYOUT = {"wire": _host.WIRE_VERSION, "meta": META, "metaLen": 48, "healthStates": ["tracking", "degraded", "lost"]}


def msg(kind: int, body: bytes = b"") -> bytes:
    return struct.pack("<IB", len(body) + 1, kind) + body


def read_all(buf: bytes):
    out, at = [], 0
    while at < len(buf):
        (n,) = struct.unpack_from("<I", buf, at)
        out.append((buf[at + 4], buf[at + 5 : at + 4 + n]))
        at += 4 + n
    return out


class Spy(Pilot):
    name = "spy"

    def __init__(self):
        self.ctx = None
        self.frames = []

    def reset(self, ctx):
        self.ctx = ctx

    def act(self, obs, frame):
        self.frames.append((obs.copy(), frame.seen.copy(), frame.pos, frame.person, frame.has_person, frame.health))
        return [obs[0], 0.25, -0.5, 1.0]

    def protection_level(self):
        return math.inf


def step_body(obs, seen_part, person=None, health=None):
    meta = np.zeros(48)
    meta[META["cells"]] = 6
    meta[META["vw"]], meta[META["vd"]], meta[META["floors"]] = 3, 2, 1
    meta[META["floorHeight"]] = 3.0
    meta[META["pos"] : META["pos"] + 3] = (1.25, 2.5, 0.1 + 0.2)
    meta[META["yaw"]] = -math.pi / 7
    meta[META["lidarLen"]] = 2
    meta[META["obsLen"]] = len(obs)
    meta[META["alt"]] = 1.0
    if person is not None:
        meta[META["hasPerson"]] = 2 if person else 1
        if person:
            meta[META["person"] : META["person"] + 3] = (4.0, 5.0, 0.0)
            meta[META["personRange"]], meta[META["personBearing"]] = 3.0, 0.5
    if health:
        meta[META["hasHealth"]], meta[META["healthOk"]], meta[META["sigmaM"]], meta[META["healthState"]] = 1, 1, math.inf, 1
    visited = bytes([_host.GRID_SAME])
    return meta.astype("<f8").tobytes() + np.asarray(obs, "<f4").tobytes() + np.array([7.5, 8.0], "<f8").tobytes() + seen_part + visited


def test_host_rebuilds_frames_from_changes(tmp_path, monkeypatch):
    spy = Spy()
    monkeypatch.setattr(_host, "load_pilot", lambda _file: spy)
    reset = np.zeros(48)
    reset[META["speedH"]], reset[META["maxSteps"]], reset[META["dynamics"]], reset[META["home"]] = 2.0, 2400, 1, 1
    reset[META["hasDrone"]], reset[META["droneRadius"]], reset[META["droneLidar"]], reset[META["droneSpeedV"]], reset[META["droneYawRate"]], reset[META["droneIdLen"]] = 1, 0.2, 4.0, 1.5, 2.0, 6
    full = bytes([_host.GRID_FULL]) + bytes([0, 1, 0, 0, 1, 0])
    delta = bytes([_host.GRID_DELTA]) + struct.pack("<I", 2) + struct.pack("<II", 0, 5) + bytes([1, 1])
    # The visited grid arrives in full on the first step, then unchanged.
    first = step_body([0.5, 0.0], full, person=True, health=True)
    first = first[:-1] + bytes([_host.GRID_FULL]) + bytes(6)
    src = io.BytesIO(
        msg(_host.INIT, json.dumps(LAYOUT).encode())
        + msg(_host.RESET, reset.astype("<f8").tobytes() + b"tiny\u00e9".decode("unicode_escape").encode("utf8"))
        + msg(_host.ACT, first)
        + msg(_host.ACT, step_body([-0.25, 0.0], delta, person=False))
        + msg(_host.QUIT)
    )
    dst = io.BytesIO()
    assert _host.serve(str(tmp_path / "pilot.py"), src, dst) == 0
    replies = read_all(dst.getvalue())
    assert [k for k, _ in replies] == [_host.READY, _host.DONE, _host.ACTION, _host.ACTION]
    assert json.loads(replies[0][1]) == {"wire": _host.WIRE_VERSION, "pilotApi": 1, "name": "spy"}
    assert spy.ctx == Context(speed_h=2.0, max_steps=2400, dynamics="quad", home=True, drone=DroneInfo(id="tiny\u00e9", radius_m=0.2, lidar_range_m=4.0, speed_v=1.5, yaw_rate=2.0))
    a = np.frombuffer(replies[3][1][:16], "<f4")
    assert a.tolist() == [-0.25, 0.25, -0.5, 1.0]
    assert struct.unpack("<d", replies[3][1][16:])[0] == math.inf
    (o1, s1, pos, person, has, health), (o2, s2, _, person2, has2, health2) = spy.frames
    assert s1.tolist() == [0, 1, 0, 0, 1, 0] and s2.tolist() == [1, 1, 0, 0, 1, 1]
    # Floats cross bit for bit.
    assert pos == (1.25, 2.5, 0.1 + 0.2)
    assert person.pos == (4.0, 5.0, 0.0) and person.bearing == 0.5 and has
    assert person2 is None and has2
    assert health.state == "degraded" and health.sigma_m == math.inf and health2 is None


def test_host_reports_pilot_errors(tmp_path, monkeypatch):
    class Broken(Pilot):
        name = "broken"

        def act(self, obs, frame):
            return [1, 2, 3]

    monkeypatch.setattr(_host, "load_pilot", lambda _file: Broken())
    reset = np.zeros(48).astype("<f8").tobytes()
    full = bytes([_host.GRID_FULL]) + bytes(6)
    body = step_body([0.0], full)[:-1] + full
    src = io.BytesIO(msg(_host.INIT, json.dumps(LAYOUT).encode()) + msg(_host.RESET, reset) + msg(_host.ACT, body))
    dst = io.BytesIO()
    assert _host.serve(str(tmp_path / "pilot.py"), src, dst) == 1
    kind, text = read_all(dst.getvalue())[-1]
    assert kind == _host.ERROR and b"four numbers" in text


def test_host_refuses_another_wire_version(tmp_path):
    dst = io.BytesIO()
    assert _host.serve(str(tmp_path / "pilot.py"), io.BytesIO(msg(_host.INIT, json.dumps({**LAYOUT, "wire": 99}).encode())), dst) == 1
    assert b"wire format 99" in read_all(dst.getvalue())[0][1]


def test_load_pilot_and_checks(repo, tmp_path):
    pilot = load_pilot(repo / "bench" / "entries" / "example-python" / "pilot.py")
    assert pilot.name.startswith("Example (Python)")
    (tmp_path / "pilot.py").write_text("def nothing(): pass\n")
    with pytest.raises(TypeError, match="make_pilot"):
        load_pilot(tmp_path / "pilot.py")
    with pytest.raises(TypeError):
        check_pilot(object())
    with pytest.raises(ValueError):
        action_array([0, 0, 0])
    assert action_array([1, 2, 3, 0.1]).tolist() == [1, 2, 3, np.float32(0.1)]
    assert math.isnan(protection_level_of(object()))
    assert protection_level_of(Pilot()) == 0.0
    f = SensorFrame(seen=np.arange(12, dtype=np.uint8), visited=np.zeros(12, np.uint8), vw=3, vd=2, floors=2, floor_height=3.0, pos=(0, 0, 0), yaw=0, lidar=np.zeros(32), alt=1)
    assert f.grid("seen")[1, 0, 2] == 8
    with pytest.raises(ValueError):
        f.grid("occupied")


def test_entry_scores_like_its_typescript_twin_flight_for_flight(repo):
    """The Python example entry, scored through the env, flies the committed TypeScript waypoint baseline's test flights."""
    path = repo / "bench" / "results" / "waypoint.json"
    ref = json.loads(path.read_text())
    pilot = load_pilot(repo / "bench" / "entries" / "example-python" / "pilot.py")
    got = evaluate(pilot, "test", ["room", "hard", "quad", "apartments"], max_flights=2)
    for e in got["episodes"]:
        r = next(x for x in ref["episodes"] if x["task"] == e["task"] and x["seed"] == e["seed"])
        for key in ("coverage", "collisions", "steps", "energyWh", "halfS", "footprint", "crashed"):
            assert e[key] == r[key], (e["task"], e["seed"], key)


class FrameReader(Pilot):
    name = "frame reader"

    def __init__(self):
        self.ctxs = []
        self.seen = []

    def reset(self, ctx):
        self.ctxs.append(ctx)

    def act(self, obs, frame):
        assert frame.lidar.dtype == np.float64 and frame.lidar.shape == (32,)
        assert frame.seen.size == frame.floors * frame.vd * frame.vw and not frame.seen.flags.writeable
        assert frame.vel is not None  # occupied is only on tasks that provide it
        self.seen.append(int(frame.seen.sum()))
        return [0, 0, 0, 0]


def test_v1_pilot_gets_context_and_frames():
    p = FrameReader()
    res = evaluate(p, "dev", ["quad"], max_flights=1)
    assert p.ctxs == [Context(speed_h=2.0, max_steps=p.ctxs[0].max_steps, dynamics="quad")]
    assert p.seen and p.seen[-1] > 0 and res["source"] == "python"
