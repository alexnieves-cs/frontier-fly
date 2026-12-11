"""Gymnasium wrappers: a smaller observation, maps as an image, episode stats.

Needs: nothing beyond `frontierfly` (Gymnasium comes with it)

The observation is one flat 1,088-value vector. `frontierfly.obs` names every slice of it, so a wrapper can keep
only what your network should see, or split it into a `Dict` of a vector and a 4 x 16 x 16 image for a CNN
(Stable-Baselines3's `MultiInputPolicy` takes such a dict as is). Index by name, never by literal: the names
follow the layout if it ever changes, and the test suite checks them against the simulator's own table.
"""

import os

import gymnasium as gym
import numpy as np
from gymnasium import spaces
from gymnasium.wrappers import NormalizeObservation, RecordEpisodeStatistics, TransformObservation

import frontierfly  # noqa: F401
from frontierfly import obs as O

QUICK = os.environ.get("FRONTIERFLY_QUICK") == "1"
STEPS = 300 if QUICK else 3_000

# 1. Keep the 64 values before the maps (lidar, tilt, motion, attitude, the frontier block): a small MLP input.
small = spaces.Box(-np.inf, np.inf, shape=(O.LOCAL_VISITED.start,), dtype=np.float32)
env = TransformObservation(gym.make("FrontierFly-room-v0"), lambda o: o[: O.LOCAL_VISITED.start], small)

# 2. Running mean / std normalisation and per-episode return, length and time in info["episode"].
env = RecordEpisodeStatistics(NormalizeObservation(env))
obs, _ = env.reset(seed=0)
assert obs.shape == (64,)
for _ in range(STEPS):
    obs, reward, terminated, truncated, info = env.step(env.action_space.sample())
    if terminated or truncated:
        print(f"episode: return {info['episode']['r']:.2f} over {info['episode']['l']} steps, coverage {info['coverage']:.1%}")
        obs, _ = env.reset()
env.close()

# 3. A Dict observation: the vector part, and the four maps as a (4, 16, 16) image.
dict_space = spaces.Dict({
    "state": spaces.Box(-np.inf, np.inf, shape=(O.LOCAL_VISITED.start,), dtype=np.float32),
    "maps": spaces.Box(0.0, 1.0, shape=(4, O.MAP_SIZE, O.MAP_SIZE), dtype=np.float32),
})
env = TransformObservation(gym.make("FrontierFly-room-v0"), lambda o: {"state": o[: O.LOCAL_VISITED.start], "maps": O.maps(o)}, dict_space)
obs, _ = env.reset(seed=0)
assert dict_space.contains(obs), "the maps are 0/1 occupancy-style values"
print(f"dict observation: state {obs['state'].shape}, maps {obs['maps'].shape}, {int(obs['maps'][0].sum())} visited cells nearby")
env.close()

# 4. The same wrappers for a whole batch: gymnasium.wrappers.vector works on FrontierFlyVectorEnv.
envs = gym.wrappers.vector.RecordEpisodeStatistics(gym.make_vec("FrontierFly-room-v0", num_envs=4))
envs.reset(seed=0)
for _ in range(STEPS):
    _, _, _, _, infos = envs.step(envs.action_space.sample())
envs.close()
print(f"batch of 4: {STEPS * 4:,} steps, mean coverage at the end {np.mean(infos['coverage']):.1%}")
