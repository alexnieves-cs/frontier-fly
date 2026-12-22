# The crash test and its alternatives

You have a drone that flies itself indoors, and you want to know where it fails before you fly it for real. The
[crash test](CRASH_TEST.md) is one way to find out. This page sets it beside the others a team would consider, and says
when each of them is the better choice. Often the best answer is two of them.

Every claim about another project comes from a source listed at the bottom, read on the date given there.
Projects change; check the source before you rely on a cell. If a cell is wrong or out of date, please
[open an issue](https://github.com/alexnieves-cs/frontier-fly/issues) and it will be fixed. We compared open tools whose
documentation we could read; commercial simulation services are not covered.

## What the crash test does

You bring a pilot, a drone file and a floor plan, or start with the built-in ones. It flies them through ten conditions:
calm, lights off, a draught, people walking, doors closing, the drone's own drifting position, a failed lidar sector,
a failed flow sensor, a weak motor, and several at once. All but the last change one thing from the calm flight on the
same seeds, so a crash can be put down to the change. You get one report: a verdict, the likely cause of each crash
with the measurement behind it, and a replay beside the same flight in calm conditions.

It runs in a browser tab with nothing to install, from a terminal, from Python or in GitHub Actions.
[PX4, ArduPilot and ROS 2 nodes](CRASH_TEST_AUTOPILOTS.md) can fly it too.

## At a glance

"Not stated" means the sources read did not say, not that the feature is missing.

| Way to find failures | What it works on | What it changes | What you get back | Better than the crash test when |
| --- | --- | --- | --- | --- |
| **frontier-fly** crash test | A whole indoor flight: your pilot, or PX4, ArduPilot or ROS 2 under one, with your drone file and floor plan | Ten fixed conditions at one strength; [breaking points](BREAKING_POINTS.md) turn one up until it crashes | A verdict, causes, replays, and an exit code for CI | |
| **PX4 failure injection**, in your own tests | PX4, in simulation and on real hardware [S18] | Gyro, accelerometer, magnetometer, barometer, distance sensor, GPS, airspeed, battery, motors, speed controllers and more: off, stuck, wrong, garbage or drifting, as each supports; optical flow is not supported [S18] | What your test checks. PX4's own tests are pytest functions flown over MAVSDK in a simulator, and run in its CI [S19] | You are testing PX4's failsafes, or want the same failure on the bench and in simulation |
| **ArduPilot SITL and autotest** | ArduPilot, fully in software [S20] | Wind, vibration, GPS loss, radio-control failsafe and others, through simulation parameters [S21] | Repeatable tests that "help prevent regressions", run on most commits to its main branch [S20] | You change ArduPilot itself, or fly planes, rovers or submarines [S20] |
| **Aerialist** | PX4, simulated or real [S22] | What your YAML test describes: parameters, obstacles, wind, lighting, commands [S22] | The flight log and a plot of the path [S22]; a verdict is not stated | You want to write your own scenarios for PX4, or run many copies at once on Kubernetes [S22] |
| **Surrealist** | PX4, through Aerialist [S23] | Starts from the log of a real flight, rebuilds it in simulation, then searches nearby for harder versions [S23] | New test cases that are "challenging or trigger misbehaviors" [S23] | You have real flight logs and want tests close to them |
| **PGFuzz** | ArduPilot, PX4 and Paparazzi [S24] | Inputs, mutated to break a rule you write as a formula in temporal logic [S24] | Bug cases that break the rule [S24] | You are looking for logic bugs in the autopilot's code |
| **Gazebo, with your own scripts** | Whatever you connect; the PX4 core team supports it [S3], and ArduPilot SITL runs with it [S4] | Whatever you build | Whatever you record | You need a mature, general simulator, or a vehicle or sensor the crash test does not have |

## When to pick something else

- **Your question is about the autopilot, not the flight through the building.** Failsafes, estimator faults, GPS loss and
  mission modes belong in the autopilot's own tests: PX4 failure injection [S18] or ArduPilot autotest [S20]. The crash
  test has no GPS and no radio link.
- **You want failures nobody thought of.** The crash test flies ten conditions somebody chose. Surrealist [S23] and
  PGFuzz [S24] search for new ones.
- **You need your own scenario.** A test that starts "the drone is told to turn left at 12 seconds" is a few lines of
  YAML in Aerialist [S22]. The crash test's conditions are fixed, so that two reports can be compared.
- **Your drone sees with cameras.** The crash test renders no photographs. Use a simulator with photorealistic images,
  [listed below](#if-you-need-a-simulator-to-build-on).
- **You fly outdoors, or not with a quadrotor.** Use Gazebo, or ArduPilot's SITL.
- **You need the numbers to match your drone.** Fly it, behind a net and with someone ready to stop it. The simulator is
  [easier to fly than reality](FIDELITY.md) in several known ways, and frontier-fly has never flown a real drone
  ([INTENDED_USE.md](INTENDED_USE.md)).
- **You need a large community behind the tool.** frontier-fly has one maintainer, and [modest promises](SUPPORT.md).

## When the crash test is the better choice

- **You want an answer today, and have no test rig.** The others start from an autopilot or a simulator you set
  up, and tests, rules or flight logs you supply. Here a pilot file and a browser are enough, and a quick test takes about a minute.
- **The thing you wrote is the pilot.** Planners, explorers and learned policies fail in rooms, doorways and corridors. The
  crash test is about those flights: did it see the building, and did it get back.
- **You need to know why it crashed.** Each failure plays beside the calm flight on the same seed, with a likely cause.
  The cause is a lead to follow in the replay, and not proof.
- **You need someone else to be able to check it.** The same version, pilot and seed give
  [the same flight on any machine](DETERMINISM.md), and `--check` flies a report again. The
  [blind test](BLIND_TEST.md) flies pilots in buildings drawn after their code is fixed.

## Use them together

1. Crash-test the pilot alone. It is the quickest loop, and it runs [on every pull request](CRASH_TEST.md#run-it).
2. Put your PX4 or ArduPilot build [under the pilot](CRASH_TEST_AUTOPILOTS.md) and fly the same ten conditions.
3. Test the autopilot's failsafes with its own tools [S18] [S21].
4. Fly for real, carefully, and turn those logs into new simulated tests with Surrealist [S23].

## If you need a simulator to build on

The crash test is not a kit for building your own simulation. These are, and most are broader, more photorealistic or
faster at scale than the simulator behind the crash test.

| Simulator | Built on | Autopilots and robotics middleware | Learning interface and ready-made tasks | Licence | Status when checked |
| --- | --- | --- | --- | --- | --- |
| Gazebo (gz sim) | OGRE 2 rendering and several physics engines through Gazebo Physics [S1]; multicopter motor model and multicopter control systems [S2] | Supported by the PX4 core team [S3]; ArduPilot SITL supports Gazebo Garden and Harmonic [S4] | Not stated | Apache-2.0 [S1] | Maintained. PX4 is moving Gazebo Classic to community support [S3] |
| AirSim | Unreal Engine, with an experimental Unity release [S5] | PX4 and ArduPilot software in the loop; a ROS 2 wrapper [S5] | A reinforcement learning tutorial [S5]; no task list stated | MIT [S5] | Archived: "no further updates will be made" [S6] |
| Pegasus Simulator | NVIDIA Omniverse and Isaac Sim [S7]; Isaac Sim lists an RTX 4080 as its minimum desktop GPU, on Windows 11 or Ubuntu 22.04/24.04 [S8] | PX4 and ArduPilot [S7] | Not stated; multirotors only [S7] | BSD-3-Clause [S7]; Isaac Sim has its own terms | Maintained; v5.1.0 for Isaac Sim 5.1.0 released 2025-10-26 [S7] |
| Aerial Gym Simulator | NVIDIA Isaac Gym, with a GPU renderer built on NVIDIA Warp; controllers run on the GPU [S9] | Not stated | Scripts to train control and vision-based navigation policies with RL; custom tasks, environments and sensors (lidar, depth camera) [S9] | BSD-3-Clause [S9] | Maintained; second release [S9] |
| Isaac Lab | Isaac Sim and other GPU-accelerated backends [S10] | Not stated | More than 30 ready-to-train environments, for RSL RL, SKRL, RL Games or Stable Baselines [S10]; a general robot-learning framework, not drone-specific | BSD-3-Clause; some Isaac Sim workflows have proprietary terms [S10] | Maintained; Isaac Lab 3.1.0 [S10] |
| gym-pybullet-drones | PyBullet [S11] | Betaflight SITL [S11] | Gymnasium environments with Stable Baselines3 examples; single- and two-drone hover tasks; a PettingZoo wrapper [S11] | MIT [S12] | Maintained [S11] |
| Flightmare | Unity rendering and a separate physics engine [S13] | Not stated | An RL API that "can simulate hundreds of quadrotors in parallel" [S13] | MIT [S14] | Last listed update is the CoRL 2020 talk [S13] |
| Webots | Desktop simulator for Linux, Windows and macOS [S15]; ships a DJI Mavic model [S16] | ROS 2 through webots_ros2 [S17] | Not stated | Apache-2.0 [S15] | Maintained [S15] |

- **Photorealistic camera images:** AirSim (Unreal) or the Isaac Sim based tools.
- **ROS 2 with full-rate sensors:** Gazebo, AirSim or Webots. frontier-fly's [ROS 2 bridge](ROS2.md) passes JSON through
  rosbridge: a 32-beam lidar and a 160 × 120 camera.
- **Thousands of drones at once on a GPU, for training:** Aerial Gym or Isaac Lab. frontier-fly runs on the CPU, about
  ten thousand environment steps a second on four worker threads ([BENCHMARKS.md](BENCHMARKS.md)).

To score an exploration or search pilot against published methods, frontier-fly also has a benchmark:
[FrontierBench](LEADERBOARD.md), eight tracks with held-out test seeds and five reimplemented baselines.

## Sources

S1 to S17 were checked on 2026-12-10, and S18 to S24 on 2026-12-22. Quotes are from these pages.

| | Source | Checked | Supports |
| --- | --- | --- | --- |
| S1 | [gazebosim/gz-sim README](https://github.com/gazebosim/gz-sim) | 2026-12-10 | Apache 2.0; OGRE 2; Gazebo Physics engines |
| S2 | [gz-sim systems folder, gz-sim8 branch](https://github.com/gazebosim/gz-sim/tree/gz-sim8/src/systems) | 2026-12-10 | `multicopter_motor_model` and `multicopter_control` systems |
| S3 | [PX4 docs: simulation](https://github.com/PX4/PX4-Autopilot/blob/main/docs/en/simulation/index.md) | 2026-12-10 | Gazebo, SIH and Gazebo Classic supported by the core team; Gazebo Classic "being downgraded to community supported" |
| S4 | [ArduPilot wiki: SITL with Gazebo](https://github.com/ArduPilot/ardupilot_wiki/blob/master/dev/source/docs/sitl-with-gazebo.rst) | 2026-12-10 | "We currently support Gazebo Garden and Gazebo Harmonic" |
| S5 | [microsoft/AirSim README](https://github.com/microsoft/AirSim) | 2026-12-10 | Unreal Engine, experimental Unity; PX4 and ArduPilot SITL; ROS 2 wrapper; RL tutorial; MIT |
| S6 | [Microsoft Research: AirSim project page](https://www.microsoft.com/en-us/research/project/aerial-informatics-robotics-platform/) | 2026-12-10 | "now archived"; "no further updates will be made" |
| S7 | [PegasusSimulator README](https://github.com/PegasusSimulator/PegasusSimulator) | 2026-12-10 | Omniverse and Isaac Sim; PX4 and ArduPilot; multirotors only; BSD-3; v5.1.0 on 2025-10-26 |
| S8 | [isaac-sim/IsaacSim README](https://github.com/isaac-sim/IsaacSim) | 2026-12-10 | GPU table "Min: RTX 4080"; Windows 11 or Ubuntu 22.04/24.04 |
| S9 | [ntnu-arl/aerial_gym_simulator README](https://github.com/ntnu-arl/aerial_gym_simulator) | 2026-12-10 | Isaac Gym; Warp renderer; GPU controllers; RL control and navigation; BSD-3-Clause; second release |
| S10 | [isaac-sim/IsaacLab README](https://github.com/isaac-sim/IsaacLab) | 2026-12-10 | Backends; more than 30 environments; RL libraries; BSD-3 and proprietary Isaac Sim terms; 3.1.0 |
| S11 | [utiasDSL/gym-pybullet-drones README](https://github.com/utiasDSL/gym-pybullet-drones) | 2026-12-10 | PyBullet; Gymnasium and SB3; hover tasks; PettingZoo; Betaflight SITL; Maintainer Spotlight 2026 |
| S12 | [gym-pybullet-drones LICENSE](https://github.com/utiasDSL/gym-pybullet-drones/blob/main/LICENSE) | 2026-12-10 | MIT |
| S13 | [uzh-rpg/flightmare README](https://github.com/uzh-rpg/flightmare) | 2026-12-10 | Unity rendering and physics engine; RL API; updates end at CoRL 2020 |
| S14 | [Flightmare LICENSE](https://github.com/uzh-rpg/flightmare/blob/master/LICENSE) | 2026-12-10 | MIT |
| S15 | [cyberbotics/webots README](https://github.com/cyberbotics/webots) | 2026-12-10 | Apache-2.0; install guides for Linux, Windows and macOS |
| S16 | [Webots DJI Mavic model](https://github.com/cyberbotics/webots/tree/master/projects/robots/dji/mavic) | 2026-12-10 | Mavic controllers, protos and worlds |
| S17 | [cyberbotics/webots_ros2 README](https://github.com/cyberbotics/webots_ros2) | 2026-12-10 | ROS 2 interface for Webots; Apache-2.0 |
| S18 | [PX4 docs: system failure injection](https://github.com/PX4/PX4-Autopilot/blob/main/docs/en/debug/failure_injection.md) | 2026-12-22 | Simulation and hardware; table of failures by component; `optical_flow` listed as rejected everywhere |
| S19 | [PX4 docs: integration testing using MAVSDK](https://github.com/PX4/PX4-Autopilot/blob/main/docs/en/test_and_ci/integration_testing_mavsdk.md) | 2026-12-22 | pytest functions; SITL; run in CI; failure injection among the building blocks |
| S20 | [ArduPilot wiki: autotest framework](https://github.com/ArduPilot/ardupilot_wiki/blob/master/dev/source/docs/the-ardupilot-autotest-framework.rst) | 2026-12-22 | "fully-software-based"; "help prevent regressions"; run on most commits to master; Copter, Plane, Rover and Sub tests |
| S21 | [ArduPilot wiki: simulation parameters](https://github.com/ArduPilot/ardupilot_wiki/blob/master/dev/source/docs/SITL_simulation_parameters.rst) | 2026-12-22 | Wind, vibration, GPS failure, RC failsafe |
| S22 | [skhatiri/Aerialist README](https://github.com/skhatiri/Aerialist) | 2026-12-22 | PX4; simulated and real; YAML tests; obstacles, wind, lighting; logs and plots; Docker and Kubernetes |
| S23 | [skhatiri/Surrealist README](https://github.com/skhatiri/Surrealist) | 2026-12-22 | Replicates logged flights and searches near them; uses Aerialist |
| S24 | [purseclab/PGFuzz README](https://github.com/purseclab/PGFuzz) | 2026-12-22 | Policy-guided fuzzing; metric temporal logic; ArduPilot, PX4 and Paparazzi |

frontier-fly's own cells link to the page that backs them.
