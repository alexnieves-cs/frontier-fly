"""Your own building, from a robot's SLAM map.

Needs: nothing beyond `frontierfly`

`building=` takes a floor plan as GeoJSON, ASCII DXF, or the `map.yaml` + image pair that ROS `map_saver`
writes (so slam_toolbox, Cartographer and GMapping maps work as they are); docs/BUILDINGS.md has the rules. The
recipe uses the sample office's occupancy map, checks it, collects planner demonstrations in it for fine-tuning,
and scores a policy in it with the same flight rules as the benchmark's real apartments.

Full run: 4,000 planner steps saved; over 5 scored quadrotor flights random actions cover 1.8% of the office and the
view-first planner 34.4%.
"""

import os
import urllib.request
from pathlib import Path

import gymnasium as gym
import numpy as np

import frontierfly
from frontierfly import building

QUICK = os.environ.get("FRONTIERFLY_QUICK") == "1"

# The sample office's ROS map: from the local checkout if there is one, else from GitHub.
here = Path(__file__).resolve().parents[2] / "public" / "buildings"
for name in ("office-map.yaml", "office-map.pgm"):
    if not Path(name).exists():
        src = here / name
        Path(name).write_bytes(src.read_bytes() if src.exists() else urllib.request.urlopen(
            f"https://raw.githubusercontent.com/alexnieves-cs/frontier-fly/main/public/buildings/{name}").read())

info = building.check("office-map.yaml")  # the .yaml brings its image along
print(f"{info['id']}: ok={info['ok']}, {info['summary']['rooms']} rooms, {info['summary']['planSize']} m")
for note in info["warnings"]:
    print(f"  {note}")

# Training envs: a seed draws lighting, sensor noise and (with dynamics="quad") the quad's dynamics.
envs = gym.vector.SyncVectorEnv([lambda: frontierfly.make(None, building="office-map.yaml", dynamics="quad")] * 4)
obs, _ = envs.reset(seed=0)
demos_obs, demos_act = [], []
for _ in range(50 if QUICK else 1_000):
    labels = np.stack([e.unwrapped.pilot_action("planner-view") for e in envs.envs])
    demos_obs.append(obs), demos_act.append(labels)
    obs, *_ = envs.step(labels)
envs.close()
np.savez_compressed("office_demos.npz", obs=np.concatenate(demos_obs), act=np.concatenate(demos_act))
print(f"office_demos.npz: {sum(len(o) for o in demos_obs):,} planner steps to fine-tune on")


def score(policy, flights):
    """Scored flights in the building (the apartments task's rules), as building.fly() does for built-in pilots."""
    env = frontierfly.make(None, building="office-map.yaml", dynamics="quad")
    coverage = []
    for seed in range(1, flights + 1):
        obs, _ = env.building_reset(seed=seed)
        while True:
            obs, _, terminated, truncated, info = env.step(policy(obs))
            if "episode" in info:
                coverage.append(info["episode"]["coverage"])
                break
    env.close()
    return float(np.mean(coverage))


rng = np.random.default_rng(0)
print(f"random actions: {score(lambda o: rng.uniform(-1, 1, 4), 1 if QUICK else 5):.1%} of the office")
print(f"planner-view:   {building.fly('office-map.yaml', 'planner-view', flights=1 if QUICK else 5, quad=True)['coverage']:.1%}")
