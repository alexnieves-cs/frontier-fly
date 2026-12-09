import json
import math
import sys

import numpy as np
import pytest

import frontierfly
from frontierfly.bench import evaluate, main, track_score


@pytest.mark.parametrize("pilot", ["planner", "policy"])
def test_matches_the_committed_leaderboard(repo, pilot):
    """Python scores bit-identical flights to `npm run bench:score` (bench/results/*.json)."""
    path = repo / "bench" / "results" / f"{pilot}.json"
    if not path.exists():
        pytest.skip("needs the repository checkout")
    ref = json.loads(path.read_text())
    tasks = ["hard", "floors", "quad", "apartments"]
    got = evaluate(pilot, ref["split"], tasks, max_flights=2)
    assert got["bench"] == ref["bench"]
    for e in got["episodes"]:
        r = next(x for x in ref["episodes"] if x["task"] == e["task"] and x["seed"] == e["seed"])
        for key in ("coverage", "collisions", "steps", "energyWh", "halfS", "footprint", "area", "footprintHalfS"):
            assert e[key] == r[key], (e["task"], e["seed"], key)


def test_python_pilot_scores_like_its_typescript_twin(repo):
    sys.path.insert(0, str(repo / "python" / "examples"))
    from waypoint_pilot import waypoint_pilot

    ours = evaluate(waypoint_pilot, "dev", ["room", "hard", "quad"], max_flights=3)
    theirs = evaluate("waypoint", "dev", ["room", "hard", "quad"], max_flights=3)
    assert [e["coverage"] for e in ours["episodes"]] == [e["coverage"] for e in theirs["episodes"]]
    assert ours["score"] == theirs["score"]


class Recorder:
    name = "recorder"

    def __init__(self):
        self.resets = 0

    def reset(self, info, env):
        self.resets += 1
        assert info["split"] == "dev"

    def act(self, obs, env):
        frame = env.sensor_frame()
        assert frame["seen"].ndim == 3
        return np.zeros(4, dtype=np.float32)


def test_policy_object_and_summary():
    p = Recorder()
    res = evaluate(p, "dev", ["room"], max_flights=2)
    assert p.resets == 2 and res["name"] == "recorder" and res["source"] == "python"
    assert set(res["tasks"]) == {"room"} and res["tasks"]["room"]["episodes"] == 2
    assert 0 <= res["score"] < 0.1 and res["safeShare"] == 1


def test_rejects_bad_input():
    with pytest.raises(ValueError):
        evaluate("planner", "train")
    with pytest.raises(ValueError):
        evaluate("nope", "dev", ["room"])
    with pytest.raises(ValueError):
        evaluate("planner", "dev", ["nope"])


def test_cli(tmp_path, capsys):
    out = tmp_path / "r.json"
    assert main(["--pilot", "heuristic", "--tasks", "room", "--max-flights", "1", "--out", str(out)]) == 0
    assert "score" in capsys.readouterr().out
    assert json.loads(out.read_text())["episodes"][0]["task"] == "room"


# One short task per scoreboard track: the fast ones, so CI stays quick. Every track's flights
# must match the TypeScript scorer's (`frontier-fly bench --track`, `npm run bench:hard`) to the bit.
TRACK_TASKS = [
    ("hard", "hard", "sprint"),
    ("return", "hard-return", "return-sprint"),
    ("drift", "hard-drift", "drift-dark-quad"),
    ("sensor", "hard-sensor", "flowless-dark-quad"),
    ("drift-hard", "hard-drift-hard", "tof-dark-quad"),
    ("overwatch", "hard-overwatch", "watch-rooms"),
    ("integrity", "hard-integrity", "pl-tof-dark-quad"),
    ("dynamic", "hard-dynamic", "people-sprint"),
]


@pytest.mark.parametrize("track,folder,task", TRACK_TASKS)
def test_tracks_match_the_committed_scoreboard(repo, track, folder, task):
    """Python flies a scoreboard track's flights bit-identical to bench/results/hard*."""
    path = repo / "bench" / "results" / folder / "planner-view.json"
    if not path.exists():
        pytest.skip("needs the repository checkout")
    ref = json.loads(path.read_text())
    got = evaluate("planner-view", ref["split"], [task], track=track, max_flights=1)
    assert got["hard"] == ref["hard"] and got.get("track") == ref.get("track") and got["partial"]
    assert [t["id"] for t in got["taskDefs"]] == [task]
    (e,) = got["episodes"]
    r = next(x for x in ref["episodes"] if x["task"] == e["task"] and x["seed"] == e["seed"])
    # Every column, including the track's own: camera, returned, drift, watch, integrity, dynamic.
    assert e == r


def test_track_scores_name_the_ranking_column():
    res = evaluate("waypoint", "dev", ["pl-tof-dark-quad"], track="integrity", max_flights=1)
    assert track_score(res)[0] == "integrity score" and "integrityScore" in res and "cameraScore" in res
    assert set(res["tasks"]) == {"pl-tof-dark-quad"}


def test_drift_estimator_runs_for_a_pilot_that_never_reads_its_frame(repo):
    """A Python policy that only reads the observation flies the same drift flight as its TS twin."""
    sys.path.insert(0, str(repo / "python" / "examples"))
    from waypoint_pilot import waypoint_pilot

    ours = evaluate(waypoint_pilot, "dev", ["drift-dark-quad"], track="drift", max_flights=1)
    theirs = evaluate("waypoint", "dev", ["drift-dark-quad"], track="drift", max_flights=1)
    # Same flight, and the same estimator error: the estimator took its sensor update on every step.
    assert ours["episodes"] == theirs["episodes"]
    assert ours["episodes"][0]["drift"]["mean"] > 0


class Doubter:
    """An integrity pilot that never trusts its pose: zero availability, never misleading."""

    name = "doubter"

    def reset(self, info, env):
        assert info["track"] == "integrity"

    def act(self, obs, env):
        frame = env.sensor_frame()
        assert frame["estimated"] and "health" in frame
        return np.zeros(4, dtype=np.float32)

    def protection_level(self):
        return math.inf


def test_python_protection_levels_reach_the_meter():
    res = evaluate(Doubter(), "dev", ["pl-tof-dark-quad"], track="integrity", max_flights=1)
    integrity = res["episodes"][0]["integrity"]
    assert integrity["availability"] == 0 and integrity["hmiRate"] == 0 and integrity["misleadShare"] == 0


def test_overwatch_frame_carries_the_sighting():
    seen = []

    class Watcher:
        def act(self, obs, env):
            seen.append(env.sensor_frame()["person"])
            return np.array([0, 0, 0, 1], dtype=np.float32)

    evaluate(Watcher(), "dev", ["watch-rooms"], track="overwatch", max_flights=1)
    assert len(seen) == 2400 and all(p is None or {"pos", "range", "bearing"} <= set(p) for p in seen)


def test_track_input_checks(capsys):
    with pytest.raises(ValueError):
        evaluate("planner-view", "dev", ["sprint"], track="nope")
    with pytest.raises(ValueError):
        evaluate("planner-view", "dev", ["room"], track="hard")
    env = frontierfly.make()
    try:
        with pytest.raises(ValueError):
            env.step(np.zeros(4), protection_level=-1)
    finally:
        env.close()
    assert main(["--list-tracks"]) == 0
    assert "people-sprint" in capsys.readouterr().out


def test_track_cli(tmp_path, capsys):
    out = tmp_path / "r.json"
    assert main(["--track", "dynamic", "--pilot", "planner-view", "--tasks", "people-sprint", "--max-flights", "1", "--out", str(out)]) == 0
    assert "dynamic track camera score" in capsys.readouterr().out
    res = json.loads(out.read_text())
    assert res["track"] == "dynamic" and res["episodes"][0]["dynamic"]
