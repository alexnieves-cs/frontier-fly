<!-- tutorial: needs=python timeout=900 -->
# Train a policy

Train a neural network to fly the drone, and score it on FrontierBench next to a planner and a random control.
You meet the Gymnasium environment, collect what an expert planner does, fit a small network to it with
DAgger (imitation that keeps asking the expert about the places the student actually flies to), wrap the network
as a pilot and score it on held-out buildings. The whole run takes a few minutes on a laptop, with numpy and
nothing else: no GPU, no deep learning framework.

The point is the loop, not the network: by the end you have every piece you need to plug in a real model. The
result is honest, and it is modest; the last section says what goes further.

## 1. Install

As in [Evaluate your planner](evaluate-your-planner.md) (skip this if you did that one, and work in the same
folder):

```bash
python3 -m venv .venv
. .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install frontierfly --extra-index-url https://alexnieves-cs.github.io/frontier-fly/pip/simple/
```

## 2. Meet the environment

Each FrontierBench task is a registered Gymnasium environment. `FrontierFly-room-v0` is one furnished room the
drone has to explore; every seed is a different room. Save this as `explore.py`:

```python file=explore.py
import gymnasium as gym

import frontierfly  # registers the FrontierFly-* environments

env = gym.make("FrontierFly-room-v0")
obs, info = env.reset(seed=0)
env.action_space.seed(0)
print("observation", obs.shape, obs.dtype)
print("action", env.action_space)

total = 0.0
for step in range(200):
    obs, reward, terminated, truncated, info = env.step(env.action_space.sample())
    total += reward
    if terminated or truncated:
        break
print(f"200 random steps: reward {total:.1f}, coverage {info['coverage']:.1%}, collisions {info['collisions']}")

obs, info = env.reset(seed=0)
for step in range(200):
    obs, reward, terminated, truncated, info = env.unwrapped.step_pilot("planner")
print(f"200 planner steps: coverage {info['coverage']:.1%}, collisions {info['collisions']}")
env.close()
```

```bash
python explore.py
```

```text output
observation (1088,) float32
action Box(-1.0, 1.0, (4,), float32)
200 random steps: reward -2.3, coverage 5.6%, collisions 0
200 planner steps: coverage 27.1%, collisions 0
```

The observation is 1088 numbers: 32 + 8 lidar rays, velocity, attitude, height, a navigation block that points
at the nearest unexplored space, and four 16 × 16 maps around the drone ([OBS_LAYOUT.md](../../src/sim/OBS_LAYOUT.md)).
The action is forward, left, up and yaw rate in [-1, 1], twenty times a second. The reward pays for new space
flown and new rooms, and charges for contact and jerky flying. `step_pilot` lets one of the built-in pilots fly
the step instead; `planner` is the sensor-only frontier planner, and it is the expert you will imitate.

## 3. Train by imitation

Behaviour cloning fits a network to the expert's actions. Its weakness is that the student drifts into places
the expert never went, and has no idea what to do there. DAgger fixes that: after the first round, the
*student* flies, the expert labels every state the student reached, and the network is refitted on everything
so far.

The vector env flies eight rooms at once in one process, and `pilot_actions` asks the expert for all eight
labels in one round trip. Save this as `train.py`:

```python file=train.py
"""Train a pilot by imitation (DAgger): fly, ask the planner what it would have done, fit, repeat."""

import numpy as np

import frontierfly

ROUNDS, STEPS, ENVS, HIDDEN = 4, 1000, 8, 64
rng = np.random.default_rng(0)


def init(n_in: int) -> dict[str, np.ndarray]:
    sizes = [n_in, HIDDEN, HIDDEN, 4]
    net = {f"w{i}": rng.normal(0, 1 / np.sqrt(a), (a, b)).astype(np.float32) for i, (a, b) in enumerate(zip(sizes, sizes[1:]))}
    net.update({f"b{i}": np.zeros(b, np.float32) for i, b in enumerate(sizes[1:])})
    net.update(mean=np.zeros(n_in, np.float32), std=np.ones(n_in, np.float32))
    return net


def forward(net: dict[str, np.ndarray], obs: np.ndarray) -> list[np.ndarray]:
    h = [(obs - net["mean"]) / net["std"]]
    for i in range(3):
        h.append(np.tanh(h[-1] @ net[f"w{i}"] + net[f"b{i}"]))
    return h


def fit(net: dict[str, np.ndarray], x: np.ndarray, y: np.ndarray, epochs: int = 15, lr: float = 1e-3) -> float:
    """Behaviour cloning: squared error to the expert's actions, minimised with Adam."""
    net["mean"], net["std"] = x.mean(0), x.std(0) + 1e-3
    params = [k for k in net if k[0] in "wb"]
    m = {k: np.zeros_like(net[k]) for k in params}
    v = {k: np.zeros_like(net[k]) for k in params}
    t = 0
    for _ in range(epochs):
        for idx in np.array_split(rng.permutation(len(x)), max(1, len(x) // 256)):
            h = forward(net, x[idx])
            err = h[-1] - y[idx]
            grad = 2 * err / err.size
            grads = {}
            for i in (2, 1, 0):
                grad = grad * (1 - h[i + 1] ** 2)
                grads[f"w{i}"], grads[f"b{i}"] = h[i].T @ grad, grad.sum(0)
                grad = grad @ net[f"w{i}"].T
            t += 1
            for k in params:
                m[k] = 0.9 * m[k] + 0.1 * grads[k]
                v[k] = 0.999 * v[k] + 0.001 * grads[k] ** 2
                net[k] -= lr * (m[k] / (1 - 0.9**t)) / (np.sqrt(v[k] / (1 - 0.999**t)) + 1e-8)
    return float((err**2).mean())


envs = frontierfly.make_vec("room", num_envs=ENVS)
net = init(envs.single_observation_space.shape[0])
xs, ys = [], []
for r in range(ROUNDS):
    obs, _ = envs.reset(seed=1000 + r * ENVS)  # training rooms; FrontierBench's own seeds start at 81001
    for _ in range(STEPS):
        label = envs.pilot_actions("planner")  # what the expert would do here, for all eight rooms at once
        xs.append(obs)
        ys.append(label)
        # Round 1 flies the expert itself; later rounds fly the student and label where *it* went.
        obs, *_ = envs.step(label if r == 0 else forward(net, obs)[-1])
    loss = fit(net, np.concatenate(xs), np.concatenate(ys))
    print(f"round {r + 1}/{ROUNDS}: {sum(map(len, xs))} labelled steps, loss {loss:.4f}")
envs.close()

np.savez("my_policy/weights.npz", **net)
print("saved my_policy/weights.npz")
```

```bash
mkdir -p my_policy
python train.py
```

```text output
round 1/4: 8000 labelled steps, loss ...
round 4/4: 32000 labelled steps, loss ...
saved my_policy/weights.npz
```

It takes about 15 seconds on four cores. The training rooms are seeds 1000 to 1031, which FrontierBench never
flies, so the score below is on rooms the network has not seen.

## 4. Wrap the network as a pilot

A FrontierBench pilot is a class with `reset` and `act` ([PILOTS.md](../PILOTS.md)). This one loads the weights
saved next to it and runs the same forward pass. Save it as `my_policy/pilot.py`:

```python file=my_policy/pilot.py
"""The policy trained by train.py, as a FrontierBench pilot."""

from pathlib import Path

import numpy as np

from frontierfly.pilot import Context, Pilot, SensorFrame

WEIGHTS = Path(__file__).with_name("weights.npz")


class LearnedPilot(Pilot):
    name = "My learned pilot"

    def __init__(self) -> None:
        self.net = dict(np.load(WEIGHTS))

    def reset(self, ctx: Context) -> None:
        pass  # the network keeps no memory between steps

    def act(self, obs: np.ndarray, frame: SensorFrame) -> list[float]:
        h = (obs - self.net["mean"]) / self.net["std"]
        for i in range(3):
            h = np.tanh(h @ self.net[f"w{i}"] + self.net[f"b{i}"])
        return h.tolist()


def make_pilot() -> Pilot:
    return LearnedPilot()
```

The folder is a complete [leaderboard entry](../LEADERBOARD.md#submit-an-entry): `pilot.py` with its weights
beside it. The scorer runs it in a sandbox, so anything the pilot needs has to be in that folder.

## 5. Score it

Score the student on the 20 dev rooms of the `room` task, then two controls on the same rooms: random actions
(did training teach it anything?) and the expert (how much is left to learn?). A policy can also be a plain
function; save this as `baselines.py`:

```python file=baselines.py
import numpy as np

rng = np.random.default_rng(0)


def random_actions(obs):
    return rng.uniform(-1, 1, size=4)
```

```bash
python -m frontierfly.bench --entry my_policy/pilot.py --split dev --tasks room
python -m frontierfly.bench --policy baselines:random_actions --split dev --tasks room
python -m frontierfly.bench --pilot planner --split dev --tasks room
```

```text output
My learned pilot: score 26.6%, 90% of flights touched nothing
random_actions: score 11.6%, 20% of flights touched nothing
planner: score 95.1%, 100% of flights touched nothing
```

The student flies more than twice as much of the room as random actions, and touches walls far less often. It
also flies under a third of what its expert does. Three reasons, each a thing to change:

- **It has no memory.** The expert keeps a map of everything it has seen; the network sees one observation at
  a time. The observation's local maps help, but a network that remembers (a recurrent one, or one fed the
  sensor frame's voxel grids) can learn more of what the expert knows.
- **It is small and the data is small.** 32,000 labelled steps and two layers of 64. More rounds, more rooms
  (`ENVS`) and a wider network all help, and cost minutes, not hours.
- **Imitation only copies.** It can never fly better than its expert, and errors still compound. Reinforcement
  learning on the env's reward, started from these weights, is how the project's own learned pilots got
  further ([QUAD_STUDENT.md](../QUAD_STUDENT.md), [LEARNED_EXPLORER.md](../LEARNED_EXPLORER.md)).

One more caution, about the benchmark rather than the network: the built-in `random-walk` pilot, which only
bounces off walls, flies 72% of these rooms. One room rewards anything that keeps moving. Score on `hard`
(rooms, hallways and loops) before you believe a number.

## What to do next

- **Use a real framework.** The env is a standard Gymnasium env and the vector env a standard vector env, so
  PPO from Stable-Baselines3 or CleanRL, or a PyTorch network trained the way `train.py` trains this one, plug
  straight in. The cookbook has each as a tested recipe: [PPO with Stable-Baselines3](../COOKBOOK.md#ppo-with-stable-baselines3-scored-on-frontierbench),
  [PPO in plain PyTorch](../COOKBOOK.md#ppo-in-plain-pytorch-on-the-batched-vector-env) and
  [a CNN that imitates the planner](../COOKBOOK.md#a-cnn-that-imitates-the-planner-pytorch).
  [python/examples/train_imitation.py](../../python/examples/train_imitation.py) is this
  tutorial's script with a held-out evaluation built in.
- **Train on harder tasks.** `frontierfly.make_vec("hard", 16)`, or any task of a scoreboard track; the
  [Python README](../../python/README.md) lists the env ids and settings.
- **Compare flight by flight.** The `compare.py` of [Evaluate your planner](evaluate-your-planner.md) works on
  any two result files: add `--out student.json` to the scoring commands.
- **Score the test split once, then enter the leaderboard** with the `my_policy/` folder.
