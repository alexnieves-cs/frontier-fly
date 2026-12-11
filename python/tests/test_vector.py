import gymnasium as gym
import numpy as np
import pytest

import frontierfly
from frontierfly.vector import FrontierFlyVectorEnv


@pytest.fixture
def venv():
    v = frontierfly.make_vec("room", num_envs=5, workers=2)
    yield v
    v.close()


def test_make_vec_uses_the_batched_env():
    v = gym.make_vec("FrontierFly-room-v0", num_envs=3, workers=1)
    try:
        assert isinstance(v.unwrapped, FrontierFlyVectorEnv)
        assert v.observation_space.shape == (3, 1088) and v.action_space.shape == (3, 4)
        assert v.single_observation_space.shape == (1088,)
    finally:
        v.close()


def test_each_env_flies_the_single_envs_flight(venv):
    """Env i of a batch reset with seed s flies exactly FrontierFlyEnv's building s + i."""
    rng = np.random.default_rng(1)
    actions = rng.uniform(-1, 1, size=(60, 5, 4)).astype(np.float32)
    obs, infos = venv.reset(seed=100)
    assert list(infos["seed"]) == [100, 101, 102, 103, 104]
    batch = [obs]
    for a in actions:
        obs, *_ = venv.step(a)
        batch.append(obs)
    single = frontierfly.make("room")
    try:
        for i in (0, 3, 4):
            o, _ = single.reset(seed=100 + i)
            np.testing.assert_array_equal(o, batch[0][i])
            for t, a in enumerate(actions):
                o, *_ = single.step(a[i])
                np.testing.assert_array_equal(o, batch[t + 1][i])
    finally:
        single.close()


def test_next_step_autoreset():
    v = frontierfly.make_vec("room", num_envs=2, workers=2, max_steps=5)
    try:
        v.reset(seed=0)
        zero = np.zeros((2, 4), dtype=np.float32)
        for _ in range(4):
            _, _, term, trunc, _ = v.step(zero)
            assert not (term | trunc).any()
        _, _, term, trunc, _ = v.step(zero)
        assert (term | trunc).all()
        obs, rewards, term, trunc, infos = v.step(zero)
        assert (rewards == 0).all() and not (term | trunc).any()
        assert infos["reset"].all() and infos["_reset"].all()
    finally:
        v.close()


def test_pilots_in_one_round_trip(venv):
    venv.reset(seed=3)
    labels = venv.pilot_actions("planner-view")
    assert labels.shape == (5, 4) and np.abs(labels).max() <= 1
    _, _, _, _, infos = venv.step_pilot("planner-view")
    np.testing.assert_array_equal(infos["action"], labels)


def test_reset_with_a_seed_list_and_unseeded(venv):
    _, infos = venv.reset(seed=[9, 8, 7, 6, 5])
    assert list(infos["seed"]) == [9, 8, 7, 6, 5]
    venv.reset(seed=1)
    _, a = venv.reset()
    venv.reset(seed=1)
    _, b = venv.reset()
    assert list(a["seed"]) == list(b["seed"])
