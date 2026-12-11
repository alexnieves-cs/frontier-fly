"""A drone team with PettingZoo and a shared reward.

Needs: `pip install pettingzoo`

`frontierfly.make_team` puts several drones in one building behind PettingZoo's parallel API, so PettingZoo's own
checker and wrappers work on it. Each drone gets its own reward for its own map; for a team that splits the
building, reward what the team gained instead: `infos[agent]["team_new"]` is the team's new coverage this step.
The loop below is where a multi-agent learner (MAPPO, IPPO, ...) plugs in; random actions stand in for it here.

Full run: three random drones cover 26% of the room; three built-in planners 95%, no more than one planner alone.
"""

import os

import numpy as np
from pettingzoo.test import parallel_api_test

import frontierfly

QUICK = os.environ.get("FRONTIERFLY_QUICK") == "1"
MAX_STEPS = 200 if QUICK else None  # None: fly until the team's episode ends

team = frontierfly.make_team("room", drones=3, max_steps=MAX_STEPS)
parallel_api_test(team, num_cycles=50)  # PettingZoo's own conformance test

obs, infos = team.reset(seed=0)
returns = dict.fromkeys(team.possible_agents, 0.0)
while team.agents:
    actions = {a: team.action_space(a).sample() for a in team.agents}  # your learner's actions go here
    obs, rewards, terminated, truncated, infos = team.step(actions)
    for a in infos:
        returns[a] += 100.0 * infos[a]["team_new"]  # one reward for everyone: what the team gained
state = team.state()
print(f"random team: {state['team_coverage']:.1%} of the room, shared returns {np.round(list(returns.values()), 2)}")

# For comparison: three built-in planners. They do not share maps, so they fly the same path from the entry.
team.reset(seed=0)
while team.agents:
    team.step_pilot("planner-view")
print(f"three planners: {team.state()['team_coverage']:.1%} of the room")
team.close()
