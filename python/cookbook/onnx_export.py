"""Export a policy to ONNX and fly it without PyTorch.

Needs: `pip install torch onnx onnxruntime onnxscript`

A trained network rarely ships with its training stack. Export it once with `torch.onnx.export`, then any runtime
can fly it: here ONNX Runtime, as the policy `frontierfly.bench.evaluate` scores. The recipe first fits a small
network to the planner for a few seconds so there is something to export, then checks that ONNX Runtime and
PyTorch agree on the same observations.

Full run (400 steps of 8 envs, 500 gradient steps, under a minute): a 551 KiB file that matches PyTorch to 4e-7 and
flies 49.9% of the room on the dev split, from a network trained for seconds.
"""

import os

import gymnasium as gym
import numpy as np
import onnxruntime as ort
import torch
from torch import nn

import frontierfly  # noqa: F401
from frontierfly.bench import evaluate

QUICK = os.environ.get("FRONTIERFLY_QUICK") == "1"
torch.manual_seed(0)

# A quick policy to export: one batch of planner labels, a few hundred gradient steps.
envs = gym.make_vec("FrontierFly-room-v0", num_envs=8)
obs, _ = envs.reset(seed=500)
xs, ys = [], []
for _ in range(40 if QUICK else 400):
    labels = envs.pilot_actions("planner-view")
    xs.append(obs), ys.append(labels)
    obs, *_ = envs.step(labels)
envs.close()
x, y = torch.as_tensor(np.concatenate(xs)), torch.as_tensor(np.concatenate(ys))
net = nn.Sequential(nn.Linear(x.shape[1], 128), nn.Tanh(), nn.Linear(128, 4), nn.Tanh())
opt = torch.optim.Adam(net.parameters(), lr=1e-3)
for _ in range(50 if QUICK else 500):
    loss = ((net(x) - y) ** 2).mean()
    opt.zero_grad()
    loss.backward()
    opt.step()

# Export with a dynamic batch dimension, so one file serves one observation or a batch.
net.eval()
torch.onnx.export(net, (x[:1],), "policy.onnx", input_names=["obs"], output_names=["action"],
                  dynamic_shapes=({0: torch.export.Dim("batch")},),
                  external_data=False, verbose=False)  # one self-contained file

session = ort.InferenceSession("policy.onnx", providers=["CPUExecutionProvider"])
with torch.no_grad():
    expected = net(x[:64]).numpy()
got = session.run(None, {"obs": x[:64].numpy()})[0]
assert np.allclose(got, expected, atol=1e-5), "ONNX Runtime and PyTorch disagree"
print(f"policy.onnx: {os.path.getsize('policy.onnx') / 1024:.0f} KiB, matches PyTorch to {np.abs(got - expected).max():.1e}")


def policy(obs):
    return session.run(None, {"obs": obs[None].astype(np.float32)})[0][0]


result = evaluate(policy, "dev", tasks=["room"], name="onnx", max_flights=1 if QUICK else None)
print(f"flown by ONNX Runtime: {result['score']:.1%} of the room on the dev split")
