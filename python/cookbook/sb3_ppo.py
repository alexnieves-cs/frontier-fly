"""PPO with Stable-Baselines3, scored on FrontierBench.

Needs: `pip install stable-baselines3`

Stable-Baselines3 wants its own vector env, so `DummyVecEnv` wraps four single envs (one simulator process
each; `SubprocVecEnv` buys nothing, the simulators already run in their own processes). Training, saving, loading and scoring are plain SB3; `frontierfly.bench.evaluate` takes any
`policy(obs) -> action` callable and flies the benchmark's fixed buildings.

Full run (300,000 steps): 54.9% of the room over the 20 dev flights, against about
14% for random actions and 95% for the view-first planner.
"""

import os

import gymnasium as gym
from stable_baselines3 import PPO
from stable_baselines3.common.monitor import Monitor
from stable_baselines3.common.vec_env import DummyVecEnv

import frontierfly  # noqa: F401  (registers the FrontierFly-* ids)
from frontierfly.bench import evaluate

QUICK = os.environ.get("FRONTIERFLY_QUICK") == "1"  # CI runs every recipe with this set: same code, fewer steps

envs = DummyVecEnv([lambda: Monitor(gym.make("FrontierFly-room-v0")) for _ in range(4)])
envs.seed(0)
model = PPO("MlpPolicy", envs, n_steps=256, batch_size=256, learning_rate=3e-4, seed=0, verbose=0)
model.learn(total_timesteps=2_048 if QUICK else 300_000)
model.save("ppo_room.zip")
envs.close()

model = PPO.load("ppo_room.zip", device="cpu")


def policy(obs):
    action, _ = model.predict(obs, deterministic=True)
    return action


# The dev split is for tuning; score the test split once, at the end. max_flights makes it a smoke run.
result = evaluate(policy, "dev", tasks=["room"], name="sb3-ppo", max_flights=1 if QUICK else None)
print(f"PPO flew {result['score']:.1%} of the room on the dev split, over {len(result['episodes'])} flight(s)")
