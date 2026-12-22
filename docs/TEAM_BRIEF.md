# frontier-fly: a one-page brief for teams

**What it is.** A crash test for indoor drone autopilots. Bring your pilot, your drone and your floor plan; it flies
them through ten conditions in simulation and reports where they fail, why, and whether they are ready to go on to
real tests. It runs in a browser tab, a terminal or GitHub Actions. MIT licence.

**Who it is for.** Teams building indoor drone autonomy who want to find failures before a real flight; research groups working on exploration, search or learned navigation; course instructors who
want a robotics lab with nothing to install; engineering teams who want a regression test for a planner in CI.

## What it has shown so far

All simulated, on held-out seeds, regenerated from the result files on every build:

<!-- generated:proof:start -->
- **Leads 6 of 8 benchmark tracks.** The learned explorer flies held-out test buildings against five published exploration methods and a random walk; Information gain and BA* coverage win the other two ([scoreboard](../README.md#frontierbench-scoreboard)).
- **0.25% of flights** call a building clear with someone inside, measured by a failure atlas over 2,000 sampled flights ([safety numbers](https://alexnieves-cs.github.io/frontier-fly/atlas.html)).
- **95.0% of unseen buildings searched** by four drones, each flown by its own PX4 autopilot, with no crashes in 120 drone flights ([swarm replay](https://alexnieves-cs.github.io/frontier-fly/swarm.html)).
<!-- generated:proof:end -->

## What your team gets

| You want to | Use | Needs |
| --- | --- | --- |
| Find out where your autopilot fails | The [crash test](CRASH_TEST.md): your pilot, drone and building, and a report you can share | A browser, or Node 22 |
| Show the problem to someone in five minutes | The [live site](https://alexnieves-cs.github.io/frontier-fly/): film, missions, race, drone team, safety numbers | A browser |
| Score a planner against published methods | FrontierBench, eight tracks with dev and test seeds ([LEADERBOARD.md](LEADERBOARD.md)) | Node 22 or Docker |
| Train or evaluate a learned policy | A Gymnasium env, vector env, drone-team env and the scorer in Python ([python/README.md](../python/README.md)) | Python 3.10+ (pip brings Node.js) |
| Gate a planner change in CI | The headless CLI or Docker image; a seed gives the same flight on every OS and processor ([CLI.md](CLI.md)) | Docker |
| Take mission logic toward an autopilot | QGroundControl plan export and PX4 SITL in the loop ([PX4.md](PX4.md)) | PX4 SITL |

## Evaluate it in 30 minutes

1. **5 minutes:** run a quick [crash test](https://alexnieves-cs.github.io/frontier-fly/lab.html) on a built-in pilot and read its report.
2. **10 minutes:** score the built-in planner on the dev split of the Hard track:
   `docker run --rm ghcr.io/alexnieves-cs/frontier-fly bench --track hard --pilot planner-view --split dev`
3. **15 minutes:** read [INTENDED_USE.md](INTENDED_USE.md) and [COMPARISON.md](COMPARISON.md), and decide
   whether its limits fit your question.

## What it is not

Simulation only: nothing here has flown on real hardware. Civilian use only. Not a certified tool and not
decision support for real emergencies. Over a realistic mix of conditions fewer than half of missions end as
expected, and that is published, not hidden. If you need photorealistic images, full-rate ROS 2 sensors or thousands of
drones on a GPU, [COMPARISON.md](COMPARISON.md) names better-suited tools.

## Cost and risk

Free and MIT licensed; assets are CC0, MIT, Apache-2.0 or CC BY 4.0 ([CREDITS.md](../CREDITS.md)). Releases carry
bills of materials and signed build attestations ([SECURITY.md](../SECURITY.md)). One maintainer and no support
promise yet, so plan to pin a release. Questions: the [FAQ](FAQ.md) or the
[issue tracker](https://github.com/alexnieves-cs/frontier-fly/issues). Cite with [CITATION.cff](../CITATION.cff).
