"""Bring your own drone from Python: ids, files and dicts reach the simulator, and the default changes nothing."""

import json

import pytest

import frontierfly
from frontierfly import load_drone
from frontierfly.bench import evaluate


def test_load_drone_reads_ids_files_and_dicts(repo, tmp_path):
    assert load_drone(None) is None
    assert load_drone("micro-whoop") == "micro-whoop"
    d = load_drone(repo / "drones" / "heavy-inspector.json")
    assert isinstance(d, dict) and d["id"] == "heavy-inspector"
    assert load_drone(d) is d
    with pytest.raises(ValueError, match="not found"):
        load_drone(tmp_path / "missing.json")
    bad = tmp_path / "bad.json"
    bad.write_text("{nope")
    with pytest.raises(ValueError, match="not JSON"):
        load_drone(bad)


def test_env_flies_a_drone_and_reports_it(repo):
    env = frontierfly.make("hard", drone=repo / "drones" / "micro-whoop.json")
    try:
        assert "micro-whoop" in env.drones
        _, info = env.reset(seed=4242)
        assert info["drone"] == "micro-whoop"
        assert info["speed_h"] == 1.5
    finally:
        env.close()


def test_a_bad_drone_names_the_field(repo):
    d = json.loads((repo / "drones" / "frontier-ducted.json").read_text())
    d["airframe"]["massKg"] = 0
    env = frontierfly.make("hard", drone=d)
    try:
        with pytest.raises(frontierfly.BridgeError, match="airframe.massKg"):
            env.reset(seed=1)
    finally:
        env.close()
    env = frontierfly.make("hard", drone="blimp")
    try:
        with pytest.raises(frontierfly.BridgeError, match='unknown drone "blimp"'):
            env.reset(seed=1)
    finally:
        env.close()


def test_default_drone_scores_the_same_flights(repo):
    plain = evaluate("planner-view", "dev", ["sprint"], track="hard", max_flights=1)
    default = evaluate("planner-view", "dev", ["sprint"], track="hard", max_flights=1, drone="frontier-ducted")
    assert default["drone"] == "frontier-ducted"
    a, b = plain["episodes"][0], dict(default["episodes"][0])
    assert b.pop("drone") == "frontier-ducted"
    assert a == b
    micro = evaluate("planner-view", "dev", ["sprint"], track="hard", max_flights=1, drone="micro-whoop")
    assert micro["episodes"][0]["drone"] == "micro-whoop"
    assert micro["episodes"][0]["energyWh"] < a["energyWh"] / 5
