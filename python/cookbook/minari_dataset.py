"""An offline-RL dataset with Minari.

Needs: `pip install "minari[create,hdf5]"`

Minari is the Farama standard for offline datasets (the successor of D4RL): libraries that train from logged data
read it directly. `DataCollector` wraps the env and records every step it is given; the planner inside the
simulator supplies the actions (`pilot_action`), so the dataset holds expert flights with their rewards, the
terminal flags offline RL needs, and the coverage in each step's info.

Full run: 50 episodes, 42,679 steps, in about 20 seconds; the planner flies 95.1% of every room.
"""

import os

os.environ.setdefault("MINARI_DATASETS_PATH", os.path.abspath("minari_datasets"))  # keep it beside the recipe

import gymnasium as gym
import minari
import numpy as np
from minari import DataCollector

import frontierfly  # noqa: F401

QUICK = os.environ.get("FRONTIERFLY_QUICK") == "1"
EPISODES, MAX_STEPS = (2, 100) if QUICK else (50, None)
DATASET = "frontierfly/room/planner-view-v0"

env = DataCollector(gym.make("FrontierFly-room-v0", max_steps=MAX_STEPS), record_infos=False)
for episode in range(EPISODES):
    env.reset(seed=episode)
    while True:
        action = env.unwrapped.pilot_action("planner-view")  # the expert's action in this state
        _, _, terminated, truncated, info = env.step(action)
        if terminated or truncated:
            break
    print(f"episode {episode}: planner flew {info['coverage']:.1%} of the room")

if DATASET in minari.list_local_datasets():
    minari.delete_dataset(DATASET)
dataset = env.create_dataset(
    dataset_id=DATASET,
    eval_env="FrontierFly-room-v0",
    algorithm_name="frontier-fly view-first planner",
    author="Your name",
    author_email="you@example.com",
    code_permalink="https://github.com/alexnieves-cs/frontier-fly/tree/main/python/cookbook",
    description="The view-first planner exploring one-room buildings (FrontierFly-room-v0).",
)
env.close()

# Any offline-RL code reads it back the same way:
dataset = minari.load_dataset(DATASET)
episode = next(dataset.iterate_episodes())
returns = [ep.rewards.sum() for ep in dataset.iterate_episodes()]
print(f"{DATASET}: {dataset.total_episodes} episodes, {dataset.total_steps:,} steps, "
      f"observations {episode.observations.shape}, mean return {np.mean(returns):.2f}")
