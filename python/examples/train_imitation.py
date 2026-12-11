"""Train a pilot from scratch with nothing but numpy: imitation learning (DAgger) on a vector env.

    pip install frontierfly --extra-index-url https://alexnieves-cs.github.io/frontier-fly/pip/simple/
    python train_imitation.py            # about a minute on a laptop; --quick for a smoke run

The expert is the view-first planner that runs inside the simulator. Each round flies the current
student in a batch of envs, asks the planner what it would have done at every step (one round trip
for the whole batch), adds those labels to the data set and refits a small numpy network to all of
it. Then the student flies held-out buildings on its own, next to random actions and the planner.
"""

from __future__ import annotations

import argparse
import time

import numpy as np
from numpy.typing import NDArray

import frontierfly

Array = NDArray[np.float32]


class MLP:
    """obs -> tanh(64) -> tanh(64) -> 4 actions in [-1, 1], trained with Adam on squared error."""

    def __init__(self, n_in: int, n_out: int, hidden: int, rng: np.random.Generator) -> None:
        sizes = [n_in, hidden, hidden, n_out]
        self.w = [rng.normal(0, 1 / np.sqrt(a), size=(a, b)).astype(np.float32) for a, b in zip(sizes, sizes[1:])]
        self.b = [np.zeros(b, dtype=np.float32) for b in sizes[1:]]
        self.m = [np.zeros_like(p) for p in self.w + self.b]
        self.v = [np.zeros_like(p) for p in self.w + self.b]
        self.t = 0
        self.mean = np.zeros(n_in, dtype=np.float32)
        self.std = np.ones(n_in, dtype=np.float32)

    def __call__(self, obs: Array) -> Array:
        return self._forward(obs)[-1]

    def _forward(self, obs: Array) -> list[Array]:
        h = [(obs - self.mean) / self.std]
        for k, (w, b) in enumerate(zip(self.w, self.b)):
            h.append(np.tanh(h[-1] @ w + b))
        return h

    def fit(self, x: Array, y: Array, epochs: int, rng: np.random.Generator, lr: float = 1e-3, batch: int = 256) -> float:
        self.mean = x.mean(0)
        self.std = x.std(0) + 1e-3
        loss = 0.0
        for _ in range(epochs):
            order = rng.permutation(len(x))
            for start in range(0, len(x), batch):
                idx = order[start : start + batch]
                h = self._forward(x[idx])
                err = h[-1] - y[idx]
                loss = float((err**2).mean())
                grad = 2 * err / err.size
                gw, gb = [], []
                for k in range(len(self.w) - 1, -1, -1):
                    grad = grad * (1 - h[k + 1] ** 2)
                    gw.insert(0, h[k].T @ grad)
                    gb.insert(0, grad.sum(0))
                    grad = grad @ self.w[k].T
                self._adam(gw + gb, lr)
        return loss

    def _adam(self, grads: list[Array], lr: float) -> None:
        self.t += 1
        params = self.w + self.b
        for p, g, m, v in zip(params, grads, self.m, self.v):
            m *= 0.9
            m += 0.1 * g
            v *= 0.999
            v += 0.001 * g * g
            p -= lr * (m / (1 - 0.9**self.t)) / (np.sqrt(v / (1 - 0.999**self.t)) + 1e-8)


def fly(envs: frontierfly.FrontierFlyVectorEnv, pilot: str | MLP | None, seed: int, steps: int, rng: np.random.Generator) -> float:
    """Mean coverage after `steps` steps (or at the end of the episode) over the batch's buildings."""
    obs, _ = envs.reset(seed=seed)
    final = np.full(envs.num_envs, np.nan)
    for _ in range(steps):
        if isinstance(pilot, str):
            obs, _, term, trunc, info = envs.step_pilot(pilot)
        else:
            action = pilot(obs) if pilot is not None else rng.uniform(-1, 1, size=(envs.num_envs, 4)).astype(np.float32)
            obs, _, term, trunc, info = envs.step(action)
        done = (term | trunc) & np.isnan(final)
        final[done] = info["coverage"][done]
        if not np.isnan(final).any():
            break
    still = np.isnan(final)
    final[still] = info["coverage"][still]
    return float(final.mean())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--task", default="room", help="FrontierBench task to train on (default: room)")
    parser.add_argument("--envs", type=int, default=8, help="envs in the batch")
    parser.add_argument("--rounds", type=int, default=4, help="DAgger rounds")
    parser.add_argument("--steps", type=int, default=400, help="steps per env per round")
    parser.add_argument("--quick", action="store_true", help="a smoke run: 2 rounds of 100 steps, short evaluation")
    args = parser.parse_args()
    if args.quick:
        args.rounds, args.steps = 2, 100
    eval_steps = 200 if args.quick else 1000
    rng = np.random.default_rng(0)
    t0 = time.time()
    envs = frontierfly.make_vec(args.task, num_envs=args.envs)
    try:
        net = MLP(envs.single_observation_space.shape[0], 4, 64, rng)
        xs: list[Array] = []
        ys: list[Array] = []
        for r in range(args.rounds):
            # Round 0 flies the expert itself; later rounds fly the student and label where it went (DAgger).
            obs, _ = envs.reset(seed=1000 + r * args.envs)
            for _ in range(args.steps):
                label = envs.pilot_actions("planner-view")
                xs.append(obs)
                ys.append(label)
                obs, *_ = envs.step(label if r == 0 else net(obs))
            loss = net.fit(np.concatenate(xs), np.concatenate(ys), epochs=8 if args.quick else 15, rng=rng)
            print(f"round {r + 1}/{args.rounds}: {sum(len(x) for x in xs)} labelled steps, fit loss {loss:.4f} ({time.time() - t0:.0f} s)")
        # Held-out buildings (seeds 9000+), never flown in training.
        print(f"\ncoverage on {args.envs} held-out {args.task} buildings after {eval_steps} steps:")
        random_cov = fly(envs, None, 9000, eval_steps, rng)
        student_cov = fly(envs, net, 9000, eval_steps, rng)
        expert_cov = fly(envs, "planner-view", 9000, eval_steps, rng)
        print(f"  random actions  {random_cov * 100:5.1f}%")
        print(f"  trained student {student_cov * 100:5.1f}%")
        print(f"  expert planner  {expert_cov * 100:5.1f}%")
        print(f"done in {time.time() - t0:.0f} s")
    finally:
        envs.close()


if __name__ == "__main__":
    main()
