"""A CNN that imitates the planner (PyTorch).

Needs: `pip install torch`

The observation ends in four 16 x 16 egocentric maps (visited and frontier cells, at 0.5 m and 2 m). `frontierfly.obs`
names every slice, so a network can read the maps as an image and the first 64 values (lidar, motion, the
frontier block) as a vector. The labels come from the view-first planner running inside the simulator: it flies a
batch of training buildings and `envs.pilot_actions()` returns what it does in every env at once.

Full run (19,200 planner steps, 24 epochs, about 30 seconds on 4 cores): 50.5% of the room over the 20 dev flights,
against about 14% for random actions and 95% for the planner. Letting the student fly and relabelling its own
states (DAgger) did worse with this network in our runs, 11% to 20%: worth trying on your task, not a sure gain.
"""

import os

import gymnasium as gym
import numpy as np
import torch
from torch import nn

import frontierfly  # noqa: F401
from frontierfly import obs as O
from frontierfly.bench import evaluate

QUICK = os.environ.get("FRONTIERFLY_QUICK") == "1"
BATCHES, STEPS, EPOCHS = (2, 50, 1) if QUICK else (6, 400, 24)
torch.manual_seed(0)


class MapPolicy(nn.Module):
    def __init__(self):
        super().__init__()
        self.cnn = nn.Sequential(
            nn.Conv2d(4, 16, 3, padding=1), nn.ReLU(), nn.MaxPool2d(2),  # 16x16 -> 8x8
            nn.Conv2d(16, 32, 3, padding=1), nn.ReLU(), nn.MaxPool2d(2),  # 8x8 -> 4x4
            nn.Flatten(),
        )
        self.head = nn.Sequential(nn.Linear(32 * 16 + 64, 256), nn.ReLU(), nn.Linear(256, 4), nn.Tanh())

    def forward(self, obs):
        maps = obs[:, O.LOCAL_VISITED.start :].reshape(-1, 4, O.MAP_SIZE, O.MAP_SIZE)
        return self.head(torch.cat([self.cnn(maps), obs[:, : O.LOCAL_VISITED.start]], dim=1))


# The planner flies; every step of every env is one (observation, action) pair.
envs = gym.make_vec("FrontierFly-room-v0", num_envs=8)
xs, ys = [], []
for batch in range(BATCHES):
    obs, _ = envs.reset(seed=1000 + batch * 8)  # training buildings; evaluate() flies other seeds
    for _ in range(STEPS):
        labels = envs.pilot_actions("planner-view")
        keep = np.abs(labels).sum(1) > 0  # an env that just ended gets zeros: no label there
        xs.append(obs[keep]), ys.append(labels[keep])
        obs, *_ = envs.step(labels)
envs.close()

x, y = torch.as_tensor(np.concatenate(xs)), torch.as_tensor(np.concatenate(ys))
net = MapPolicy()
opt = torch.optim.Adam(net.parameters(), lr=1e-3)
for epoch in range(EPOCHS):
    for idx in torch.randperm(len(x)).split(256):
        loss = ((net(x[idx]) - y[idx]) ** 2).mean()
        opt.zero_grad()
        loss.backward()
        opt.step()
    if epoch % 4 == 0 or epoch == EPOCHS - 1:
        print(f"epoch {epoch}: {len(x):,} planner steps, loss {loss.item():.4f}")


def policy(obs):
    with torch.no_grad():
        return net(torch.as_tensor(obs)[None])[0].numpy()


result = evaluate(policy, "dev", tasks=["room"], name="cnn-bc", max_flights=1 if QUICK else None)
print(f"CNN student: {result['score']:.1%} of the room on the dev split")
