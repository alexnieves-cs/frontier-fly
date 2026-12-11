"""A curriculum with Stable-Baselines3.

Needs: `pip install stable-baselines3`

`FrontierFly-custom-v0` (or `frontierfly.make(None, ...)`) takes the episode settings directly: `stage` 0 is one
room, 1 and 2 add rooms, 3 has rooms, hallways and loops, 4 a second floor joined by shafts; `lighting`,
`dynamics="quad"`, `speed` and `dr` (domain randomization, 0 to 1) make each harder. The recipe trains in short
chunks and moves to the next stage once the mean coverage of recent episodes passes a bar, keeping the same
model: `model.set_env` swaps the environment under it.

Full run (40 chunks of 20,000 steps): the agent passed the bar on stage 0 after 80,000 steps (51% coverage), then
held between 10% and 30% on stage 1 for the remaining 720,000. Plain PPO on raw observations plateaus there; the bar,
the stages and the chunk size are the knobs, and a stronger learner (or the CNN recipe's pretraining) the next step.
"""

import os
from collections import deque

import gymnasium as gym
from stable_baselines3 import PPO
from stable_baselines3.common.callbacks import BaseCallback
from stable_baselines3.common.vec_env import DummyVecEnv

import frontierfly  # noqa: F401

QUICK = os.environ.get("FRONTIERFLY_QUICK") == "1"
STAGES = [dict(stage=0), dict(stage=1, dr=0.25), dict(stage=2, dr=0.5), dict(stage=3, dr=0.5, lighting="dusk")]
# Move on once the last 16 episodes average this much coverage (QUICK: after every chunk, to exercise the switch).
BAR, MIN_EPISODES = (0.0, 0) if QUICK else (0.5, 16)
CHUNK, CHUNKS = (512, 3) if QUICK else (20_000, 40)


class Coverage(BaseCallback):
    """Remembers the final coverage of every finished episode."""

    def __init__(self):
        super().__init__()
        self.recent = deque(maxlen=16)

    def _on_step(self):
        for done, info in zip(self.locals["dones"], self.locals["infos"]):
            if done:
                self.recent.append(info["coverage"])
        return True


def make(settings):
    return DummyVecEnv([lambda: gym.make("FrontierFly-custom-v0", **settings) for _ in range(4)])


level, coverage = 0, Coverage()
model = PPO("MlpPolicy", make(STAGES[0]), n_steps=128, batch_size=256, seed=0, verbose=0)
for chunk in range(CHUNKS):
    model.learn(CHUNK, callback=coverage, reset_num_timesteps=False)
    mean = sum(coverage.recent) / max(1, len(coverage.recent))
    print(f"chunk {chunk}: stage {STAGES[level]['stage']}, recent coverage {mean:.1%} over {len(coverage.recent)} episodes")
    if mean >= BAR and len(coverage.recent) >= MIN_EPISODES and level + 1 < len(STAGES):
        level += 1
        model.get_env().close()
        model.set_env(make(STAGES[level]))
        coverage.recent.clear()
        print(f"  -> moving to {STAGES[level]}")
model.get_env().close()
model.save("ppo_curriculum.zip")
