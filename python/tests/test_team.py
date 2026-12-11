import numpy as np
import pytest

import frontierfly


@pytest.fixture
def team():
    t = frontierfly.make_team("room", drones=3, launch_gap=10)
    yield t
    t.close()


def test_parallel_api_shape(team):
    obs, infos = team.reset(seed=2)
    assert team.agents == team.possible_agents == ["drone_0", "drone_1", "drone_2"]
    assert all(o.shape == (1088,) for o in obs.values())
    assert [infos[a]["launched"] for a in team.agents] == [True, False, False]
    assert team.observation_space("drone_1").shape == (1088,) and team.action_space("drone_1").shape == (4,)
    obs, rewards, term, trunc, infos = team.step({a: team.action_space(a).sample() for a in team.agents})
    assert set(obs) == set(rewards) == set(term) == set(trunc) == set(infos) == set(team.possible_agents)
    assert "team_coverage" in infos["drone_0"] and "team_new" in infos["drone_0"]


def test_launch_one_at_a_time(team):
    team.reset(seed=2)
    for _ in range(10):
        _, rewards, *_ , infos = team.step({})
        assert infos["drone_2"]["launched"] is False and rewards["drone_2"] == 0
    _, _, _, _, infos = team.step({})
    assert infos["drone_1"]["launched"] is True and infos["drone_2"]["launched"] is False


def test_one_drone_team_is_the_single_env():
    """Drone 0 flies the single env's building and noise: same observations step for step."""
    t = frontierfly.make_team("room", drones=1)
    e = frontierfly.make("room")
    try:
        rng = np.random.default_rng(3)
        obs, _ = t.reset(seed=11)
        o, _ = e.reset(seed=11)
        np.testing.assert_array_equal(obs["drone_0"], o)
        for _ in range(40):
            a = rng.uniform(-1, 1, 4).astype(np.float32)
            obs, *_ = t.step({"drone_0": a})
            o, *_ = e.step(a)
            np.testing.assert_array_equal(obs["drone_0"], o)
    finally:
        t.close()
        e.close()


def test_team_episode_runs_to_the_end(team):
    team.reset(seed=4)
    steps = 0
    while team.agents:
        team.step_pilot("planner-view")
        steps += 1
    state = team.state()
    assert state["over"] and 0 < state["team_coverage"] <= 1
    assert state["pos"].shape == (3, 3)
    with pytest.raises(RuntimeError, match="reset"):
        team.step({})


def test_bad_actions_are_refused(team):
    team.reset(seed=0)
    with pytest.raises(ValueError, match="4 values"):
        team.step({"drone_0": [0, 0]})
    with pytest.raises(ValueError, match="finite"):
        team.step({"drone_0": [np.nan, 0, 0, 0]})
    with pytest.raises(ValueError, match="not flying"):
        team.step({"drone_9": [0, 0, 0, 0]})
