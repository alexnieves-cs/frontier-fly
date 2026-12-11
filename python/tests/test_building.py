"""Bring your own building from Python: import, check, train on and fly the sample office."""

import numpy as np
import pytest

import frontierfly
from frontierfly import BridgeError, building


def test_check_every_format(repo):
    samples = repo / "public" / "buildings"
    for source in ["office.geojson", "office.dxf", "office-map.yaml", "office-map.png"]:
        info = building.check(samples / source)
        assert info["ok"], (source, info["problems"])
        assert info["summary"]["rooms"] == 7
        assert info["plan"]["areas"]


def test_env_flies_the_building(repo):
    env = frontierfly.make(None, building=repo / "public" / "buildings" / "office.geojson")
    try:
        assert env.building["summary"]["rooms"] == 7
        obs, info = env.reset(seed=3)
        assert obs.shape == env.observation_space.shape
        assert info["building"] == "mine-office" and info["rooms"] == 7
        total = 0.0
        for _ in range(40):
            obs, reward, terminated, truncated, info = env.step(np.array([1.0, 0.0, 0.0, 0.3], dtype=np.float32))
            total += reward
            if terminated or truncated:
                break
        assert info["coverage"] > 0
    finally:
        env.close()


def test_fly_scores_a_pilot(repo):
    result = building.fly(repo / "public" / "buildings" / "office-map.yaml", "planner", flights=1)
    assert len(result["episodes"]) == 1
    assert result["coverage"] > 0.3
    assert result["crashes"] == 0


def test_fly_your_drone_in_your_building(repo):
    result = building.fly(repo / "public" / "buildings" / "office.geojson", flights=1, drone="micro-whoop")
    assert result["episodes"][0]["drone"] == "micro-whoop"
    assert result["coverage"] > 0.2


def test_refusals(repo, tmp_path):
    with pytest.raises(ValueError, match="task=None"):
        frontierfly.make("hard", building=repo / "public" / "buildings" / "office.geojson")
    with pytest.raises(FileNotFoundError):
        building.check(tmp_path / "missing.dxf")
    bad = tmp_path / "bad.geojson"
    bad.write_text('{"type": "FeatureCollection", "features": []}')
    with pytest.raises(BridgeError, match="no features"):
        building.check(bad)
