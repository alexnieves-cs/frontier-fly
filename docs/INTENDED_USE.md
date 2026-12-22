# Intended use and limits

frontier-fly is a crash test for indoor drone autopilots, and the simulator and benchmark behind it. It flies a
pilot through a building it has never seen, in good conditions and bad, and reports where and why it fails. This page says what
it is for, what it is not for, and how far its numbers can be trusted. Read it before you build on the project.

**In one line:** simulation only, civilian use only, and not a certified tool.

## What it is for

| Use | What you get | Start with |
| --- | --- | --- |
| **Finding where an autopilot fails** | A [crash test](CRASH_TEST.md) of your pilot, drone and building in ten conditions, with replays, likely causes and a verdict about the simulated flights only | [CRASH_TEST.md](CRASH_TEST.md) |
| **Research on exploration and search** | A seeded simulator with lidar, range finders, a camera and two airframes, plus sensor faults, drifting pose, people who walk or hide, and doors that shut | [GUIDE.md](GUIDE.md) |
| **Benchmarking a pilot** | FrontierBench: eight scored tracks with public dev and held-out test seeds, five reimplemented published methods to compare against, and CI that re-scores every entry from its code | [LEADERBOARD.md](LEADERBOARD.md#submit-an-entry) |
| **Learning research** | A Gymnasium env and the FrontierBench scorer in Python, and PPO, behaviour cloning and DAgger in TypeScript | [python/README.md](../python/README.md) |
| **Teaching and demos** | Every page runs in a browser tab with nothing to install, and a seed in the link rebuilds the same flight | [the live site](https://alexnieves-cs.github.io/frontier-fly/) |
| **Regression testing a planner** | A headless CLI and a Docker image that score a pilot in CI, with the same result on Linux, macOS and Windows, x64 and ARM | [CLI.md](CLI.md), [DETERMINISM.md](DETERMINISM.md) |
| **Mission logic before SITL** | QGroundControl plan export, and PX4 in the loop on simulated physics | [PX4.md](PX4.md), [QGC_EXPORT.md](QGC_EXPORT.md) |

## What it is not for

- **Flying a real aircraft.** Nothing in this repository has flown on real hardware. The simulator has been
  compared with other people's logs of real flights ([FIDELITY.md](FIDELITY.md)), and it is kinder than they are
  in several ways. The PX4 path and the Crazyflie model are tested in simulation only. Do not
  load an exported plan or a trained policy onto a real drone and expect the simulated behaviour.
- **Decisions about real people or real buildings.** It is not an emergency-response tool and not decision
  support for one. A simulated "clear" says nothing about a real building.
- **Anything safety-critical.** A crash test verdict, "passed" included, is about simulated flights and is not a safety
  certificate. The project is not certified, qualified or approved by any aviation authority or standards
  body, and it was not developed to an assurance process such as a software safety standard. The
  [safety case](SAFETY_CASE.md) is an argument about the simulated autonomy stack, not an airworthiness argument.
  The code is provided as is, without warranty, under the [MIT licence](../LICENSE).
- **Military, policing or surveillance use.** The project is civilian and defensive only. Contributions that add
  pursuit, targeting, weapons, payload release, surveillance of real people or evasion of real-world detection
  are closed ([CONTRIBUTING.md](../CONTRIBUTING.md)). The drone searches, inspects and confirms clear; it never
  pursues anyone.

## How far the numbers go

Every number in the docs is a simulated result, measured on held-out seeds with a 95% interval, and regenerated
from its result file on every build. That makes the numbers reproducible; it does not make them true of real
flight. The gaps that matter most:

- **Two airframes, both modelled.** The kinematic airframe changes speed instantly; the quadrotor model does not,
  and every pilot covers less on it. The quadrotor was checked against PX4's own simulator and published rotor
  measurements, and it agrees at speed but stops differently ([PHYSICS_VALIDATION.md](PHYSICS_VALIDATION.md)).
- **Simplified sensors.** Lidar, range finders and the camera detector are models with noise and dropout, not
  recorded sensor data. By default they have no delay and lose no readings with distance; a real small range
  sensor does both ([FIDELITY.md](FIDELITY.md)). Darkness, for example, only adds lidar dropout.
- **Generated worlds.** Most buildings are generated. The real data is 60 apartment floor plans and 60
  multi-storey homes from Swiss Dwellings, and the real homes' stairs are flown as open shafts.
- **Realistic conditions are hard.** Over a realistic mix of wind, moving people and faults, fewer than half of
  missions end as expected, and the drone sometimes calls a building clear with a person inside. Both rates are
  measured and published, not hidden ([MISSION_MIX.md](MISSION_MIX.md), [ATLAS.md](ATLAS.md)).
- **Public test seeds.** FrontierBench's seeds are public, so the board relies on entrants not tuning on the test
  split.

The full list, with the numbers, is [Honest limits](GUIDE.md#honest-limits) in the guide.

## If you use it in your work

- Say which release or commit you used, and which seed split. A seed and a commit rebuild the same flight.
- Report test-split numbers only for a pilot you tuned on the dev split.
- Describe results as simulated, and keep the limits above next to them.
- Cite it with [CITATION.cff](../CITATION.cff) (DOI [10.5281/zenodo.23717793](https://doi.org/10.5281/zenodo.23717793)).
- Keep the attributions in [CREDITS.md](../CREDITS.md): some assets and the floor-plan data are CC BY 4.0.

Security problems go through [SECURITY.md](../SECURITY.md); everything else to the
[issue tracker](https://github.com/alexnieves-cs/frontier-fly/issues).
