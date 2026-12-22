# Frequently asked questions

Short answers, each with the page that has the long one. For what the project is for and not for, read
[INTENDED_USE.md](INTENDED_USE.md) first.

## Getting started

**What is frontier-fly, in one sentence?**
A crash test for indoor drone autopilots: bring your pilot, drone and building, and it flies them through ten
conditions in simulation and reports where and why they fail ([CRASH_TEST.md](CRASH_TEST.md)).

**Do I need to install anything?**
No, to look around: the [live site](https://alexnieves-cs.github.io/frontier-fly/) runs every page in the tab. To
benchmark or train, you need Node 22 or newer, or Docker, or just Python 3.10 or newer for the Python package (pip
brings Node.js with it). A [Codespace](https://codespaces.new/alexnieves-cs/frontier-fly?quickstart=1) has everything set up
([README: Run it](../README.md#run-it)).

**Do I need a GPU?**
No. The site renders with WebGL2, which any recent laptop or phone browser has, and the benchmark, the CLI, the
Docker image and the Python package run on the CPU.

**What is the fastest way to see if it is useful to me?**
Run a quick [crash test](https://alexnieves-cs.github.io/frontier-fly/lab.html) in your browser; it takes about a
minute. To score a pilot on the benchmark from a terminal:
`docker run --rm ghcr.io/alexnieves-cs/frontier-fly bench --track hard --pilot planner-view --split dev`.
The [team brief](TEAM_BRIEF.md) has a 30-minute evaluation plan.

## Using it in your work

**How do I score my own pilot?**
Write a pilot module, tune it on the dev split, then run the test split once:
`npm run bench:hard -- --pilot bench/entries/<you>/pilot.ts --track <track> --split dev`.
[LEADERBOARD.md](LEADERBOARD.md#submit-an-entry) has the pilot interface, the rules and how to get onto the board.

**Can I use it from Python and my usual RL library?**
Yes: `gym.make("FrontierFly-hard-v0")` gives a Gymnasium env, and `frontierfly.bench.evaluate` scores a pilot on any
track; `gym.make_vec` batches envs and `frontierfly.make_team` flies drone teams with the PettingZoo API. One pip
command installs it from the project site's own index; it is not on PyPI yet ([python/README.md](../python/README.md#install)).

**Does it work with PX4, ArduPilot or ROS?**
PX4 and ArduPilot: yes, in simulation. Both fly the plans the mission editor exports in CI, on their own simulators
and on frontier-fly's physics, which `frontier-fly autopilot` serves to either one ([AUTOPILOTS.md](AUTOPILOTS.md)).
ROS 2: yes, in simulation: `frontier-fly ros` publishes lidar, odometry, TF, a camera and the floor plan and
takes `/cmd_vel` ([ROS2.md](ROS2.md)). Plans export in the QGroundControl format ([QGC_EXPORT.md](QGC_EXPORT.md)).

**Can I bring my own building?**
The real-plan track reads Swiss Dwellings floor plans, and the indoor sim opens one with `sim.html?plan=`
([REAL_PLANS.md](REAL_PLANS.md)). Other floor-plan formats need a converter.

**Can I run it in CI?**
Yes. The CLI and the Docker image score a pilot without a browser and exit non-zero on a usage error
([CLI.md](CLI.md)), and a seed gives the same flight on every operating system and processor CI uses.

## Trusting the results

**Are the results reproducible?**
Exactly. The same pilot, task and seed give the same flight, bit for bit, on Linux, macOS and Windows, x64 and ARM,
under Node 22, 24 and 26, and CI checks it on every change ([DETERMINISM.md](DETERMINISM.md)).

**Which numbers should I trust?**
Test-split numbers with their 95% intervals. Every number in the docs is regenerated from a committed result file on
each build, and CI fails if a page drifts from its data. The scoreboard's test seeds are public, so a number is only
as honest as the tuning behind it ([LEADERBOARD.md](LEADERBOARD.md)).

**How realistic is the physics?**
The quadrotor model was flown against PX4's own simulator and published rotor measurements. It agrees at cruise
speed and in climbs, and stops later than PX4's simulator, which the page explains
([PHYSICS_VALIDATION.md](PHYSICS_VALIDATION.md)). It was also compared with public logs of real 41 g drones,
which shows where the simulator is too kind: sensor delay, lost range readings and a sagging battery
([FIDELITY.md](FIDELITY.md)).

**Does the learned pilot beat the hand-written one?**
On most scoreboard tracks the learned explorer leads by a small margin, and it steers the hand-written planner
rather than replacing it. Two tracks are led by published methods. On the quadrotor, the original learned policy
loses to the planner ([scoreboard](LEADERBOARD.md#scoreboard), [GUIDE.md](GUIDE.md#honest-limits)).

**What does it get wrong?**
Over a realistic mix of conditions fewer than half of missions end as expected, and the drone sometimes calls a
building clear with a person inside. Both are measured and published ([MISSION_MIX.md](MISSION_MIX.md),
[ATLAS.md](ATLAS.md)).

## Rules and licences

**Can I fly a real drone with it?**
No. Nothing here has flown on real hardware, and it is not certified for any real use
([INTENDED_USE.md](INTENDED_USE.md)).

**Can I use it commercially?**
The code is MIT. Assets and data are CC0, MIT, Apache-2.0 or CC BY 4.0; the CC BY ones, including the floor-plan
data, need attribution ([CREDITS.md](../CREDITS.md)). It is still simulation only and civilian only.

**Can I use it for military or policing work?**
No. The project is civilian and defensive only, and contributions that add pursuit, targeting, weapons or
surveillance of real people are closed ([CONTRIBUTING.md](../CONTRIBUTING.md)).

**How do I cite it?**
With [CITATION.cff](../CITATION.cff), DOI [10.5281/zenodo.23717793](https://doi.org/10.5281/zenodo.23717793). Name the
release and the seed split you used.

**Why not write my own tests in Gazebo, or use PX4's failure injection?**
Do, when your question is about the autopilot's failsafes or needs your own scenario. The crash test is for the flight
through the building: ten fixed conditions, a verdict, causes and replays, with nothing to install.
[COMPARISON.md](COMPARISON.md) sets it beside the alternatives, with sources, and says when to pick each.

**How does it compare with Gazebo, AirSim or Isaac Sim?**
Those are simulators to build on: broader, some more photorealistic, some much faster on a GPU. This is a finished
test. The same page [lists them](COMPARISON.md#if-you-need-a-simulator-to-build-on).

**Who maintains it, and where do I get help?**
One maintainer, [Alex Nieves](https://github.com/alexnieves-cs). Ask on the
[issue tracker](https://github.com/alexnieves-cs/frontier-fly/issues); report security problems privately as
[SECURITY.md](../SECURITY.md) describes. [SUPPORT.md](SUPPORT.md) says what to expect.
