"""PPO in plain PyTorch on the batched vector env.

Needs: `pip install torch`

`gym.make_vec` returns `FrontierFlyVectorEnv`: the whole batch lives in a few simulator processes and steps in one
message per process, about twice as fast as Gymnasium's async vector env. It resets the way Gymnasium's own vector
envs do: the step after an episode ends returns the new episode's first observation, and that step's action is
ignored. The rollout below masks those steps out of the loss.

Full run (300 updates, 307,200 steps): the batch's coverage climbs from 4% to between
35% and 63% of the room, noisily; the mean step reward from -0.01 to about 0.1.
"""

import os

import gymnasium as gym
import numpy as np
import torch
from torch import nn

import frontierfly  # noqa: F401

QUICK = os.environ.get("FRONTIERFLY_QUICK") == "1"
N_ENVS, N_STEPS, UPDATES = 8, 128, 2 if QUICK else 300
GAMMA, LAM, CLIP, EPOCHS, MINIBATCH = 0.99, 0.95, 0.2, 4, 256
torch.manual_seed(0)

envs = gym.make_vec("FrontierFly-room-v0", num_envs=N_ENVS)
obs_dim, act_dim = envs.single_observation_space.shape[0], envs.single_action_space.shape[0]


def mlp(n_out, std=1.0):
    layers = [nn.Linear(obs_dim, 256), nn.Tanh(), nn.Linear(256, 256), nn.Tanh(), nn.Linear(256, n_out)]
    nn.init.orthogonal_(layers[-1].weight, std)
    return nn.Sequential(*layers)


actor, critic, log_std = mlp(act_dim, 0.01), mlp(1), nn.Parameter(torch.full((act_dim,), -0.5))
opt = torch.optim.Adam([*actor.parameters(), *critic.parameters(), log_std], lr=3e-4)

obs, _ = envs.reset(seed=0)
obs = torch.as_tensor(obs)
was_done = torch.zeros(N_ENVS, dtype=torch.bool)  # True where this step only restarts the episode
for update in range(UPDATES):
    buf = {k: [] for k in ("obs", "act", "logp", "rew", "done", "value", "valid")}
    for _ in range(N_STEPS):
        with torch.no_grad():
            dist = torch.distributions.Normal(actor(obs), log_std.exp())
            act = dist.sample()
            value = critic(obs).squeeze(-1)
        next_obs, rew, term, trunc, info = envs.step(act.clamp(-1, 1).numpy())
        done = torch.as_tensor(term | trunc)
        for k, v in (("obs", obs), ("act", act), ("logp", dist.log_prob(act).sum(-1)), ("rew", torch.as_tensor(rew, dtype=torch.float32)),
                     ("done", done.float()), ("value", value), ("valid", (~was_done).float())):
            buf[k].append(v)
        obs, was_done = torch.as_tensor(next_obs), done
    b = {k: torch.stack(v) for k, v in buf.items()}  # (N_STEPS, N_ENVS)

    # Generalized advantage estimation; an ended episode does not bootstrap from the next one.
    with torch.no_grad():
        next_value = critic(obs).squeeze(-1)
    adv, last = torch.zeros_like(b["rew"]), torch.zeros(N_ENVS)
    for t in reversed(range(N_STEPS)):
        nv = next_value if t == N_STEPS - 1 else b["value"][t + 1]
        live = 1.0 - b["done"][t]
        delta = b["rew"][t] + GAMMA * nv * live - b["value"][t]
        last = delta + GAMMA * LAM * live * last
        adv[t] = last
    ret = adv + b["value"]

    flat = {k: v.reshape(N_STEPS * N_ENVS, *v.shape[2:]) for k, v in {**b, "adv": adv, "ret": ret}.items()}
    for _ in range(EPOCHS):
        for idx in torch.randperm(N_STEPS * N_ENVS).split(MINIBATCH):
            m = {k: v[idx] for k, v in flat.items()}
            a = (m["adv"] - m["adv"].mean()) / (m["adv"].std() + 1e-8)
            logp = torch.distributions.Normal(actor(m["obs"]), log_std.exp()).log_prob(m["act"]).sum(-1)
            ratio = (logp - m["logp"]).exp()
            pg = -torch.min(ratio * a, ratio.clamp(1 - CLIP, 1 + CLIP) * a)
            vf = 0.5 * (critic(m["obs"]).squeeze(-1) - m["ret"]) ** 2
            loss = ((pg + vf) * m["valid"]).sum() / m["valid"].sum().clamp(min=1)
            opt.zero_grad()
            loss.backward()
            nn.utils.clip_grad_norm_(opt.param_groups[0]["params"], 0.5)
            opt.step()
    if update % 10 == 0 or update == UPDATES - 1:
        print(f"update {update}: mean step reward {b['rew'].mean():.3f}, coverage now {np.mean(info['coverage']):.1%}")

envs.close()
torch.save({"actor": actor.state_dict(), "log_std": log_std}, "ppo_actor.pt")
