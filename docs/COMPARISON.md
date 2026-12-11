# How frontier-fly compares with other drone simulators

An honest comparison, so you can pick the right tool. frontier-fly is narrow on purpose: indoor search, measured.
Most of the simulators below are broader, more photorealistic or faster at scale, and for many projects one of
them is the better choice.

Every claim about another project comes from a source listed at the bottom, read on the date given there.
Projects change; check the source before you rely on a cell. If a cell is wrong or out of date, please
[open an issue](https://github.com/alexnieves-cs/frontier-fly/issues) and it will be fixed.

## At a glance

"Not stated" means the sources read did not say, not that the feature is missing.

| Simulator | Built on | Autopilots and robotics middleware | Learning interface and ready-made tasks | Licence | Status when checked |
| --- | --- | --- | --- | --- | --- |
| **frontier-fly** | TypeScript, Rapier physics, Three.js rendering; runs in a browser tab, or headless in Node 22 or Docker | PX4 and ArduPilot SITL ([AUTOPILOTS.md](AUTOPILOTS.md)); QGroundControl plan export; ROS 2 through rosbridge ([ROS2.md](ROS2.md)) | Gymnasium env, vector env and PettingZoo-style team env in Python (pip-installable, Node.js included); PPO, behaviour cloning and DAgger in TypeScript. FrontierBench: eight scored indoor-search tracks with held-out test seeds and five reimplemented published baselines ([LEADERBOARD.md](LEADERBOARD.md)) | MIT | Maintained, one maintainer |
| **Gazebo** (gz sim) | OGRE 2 rendering and several physics engines through Gazebo Physics [S1]; multicopter motor model and multicopter control systems [S2] | Supported by the PX4 core team [S3]; ArduPilot SITL supports Gazebo Garden and Harmonic [S4] | Not stated | Apache-2.0 [S1] | Maintained. PX4 is moving Gazebo Classic to community support [S3] |
| **AirSim** | Unreal Engine, with an experimental Unity release [S5] | PX4 and ArduPilot software in the loop; a ROS 2 wrapper [S5] | A reinforcement learning tutorial [S5]; no task list stated | MIT [S5] | Archived: "no further updates will be made" [S6] |
| **Pegasus Simulator** | NVIDIA Omniverse and Isaac Sim [S7]; Isaac Sim lists an RTX 4080 as its minimum desktop GPU, on Windows 11 or Ubuntu 22.04/24.04 [S8] | PX4 and ArduPilot [S7] | Not stated; multirotors only [S7] | BSD-3-Clause [S7]; Isaac Sim has its own terms | Maintained; v5.1.0 for Isaac Sim 5.1.0 released 2025-10-26 [S7] |
| **Aerial Gym Simulator** | NVIDIA Isaac Gym, with a GPU renderer built on NVIDIA Warp; controllers run on the GPU [S9] | Not stated | Scripts to train control and vision-based navigation policies with RL; custom tasks, environments and sensors (lidar, depth camera) [S9] | BSD-3-Clause [S9] | Maintained; second release [S9] |
| **Isaac Lab** | Isaac Sim and other GPU-accelerated backends [S10] | Not stated | More than 30 ready-to-train environments, for RSL RL, SKRL, RL Games or Stable Baselines [S10]; a general robot-learning framework, not drone-specific | BSD-3-Clause; some Isaac Sim workflows have proprietary terms [S10] | Maintained; Isaac Lab 3.1.0 [S10] |
| **gym-pybullet-drones** | PyBullet [S11] | Betaflight SITL [S11] | Gymnasium environments with Stable Baselines3 examples; single- and two-drone hover tasks; a PettingZoo wrapper [S11] | MIT [S12] | Maintained [S11] |
| **Flightmare** | Unity rendering and a separate physics engine [S13] | Not stated | An RL API that "can simulate hundreds of quadrotors in parallel" [S13] | MIT [S14] | Last listed update is the CoRL 2020 talk [S13] |
| **Webots** | Desktop simulator for Linux, Windows and macOS [S15]; ships a DJI Mavic model [S16] | ROS 2 through webots_ros2 [S17] | Not stated | Apache-2.0 [S15] | Maintained [S15] |

## When to pick something else

- **You need photorealistic camera images** for perception work: AirSim (Unreal) or the Isaac Sim based tools.
  frontier-fly renders with Three.js in a browser, and its default camera detector is geometric: it models misses
  with distance, occlusion, darkness and motion instead of looking at photographic images.
- **You need ROS 2 with full-rate sensors:** Gazebo, AirSim, Pegasus or Webots. frontier-fly's ROS 2 bridge passes
  JSON through rosbridge: a 32-beam lidar and a 160 × 120 camera,
  not dense scans or high-resolution images ([ROS2.md](ROS2.md)).
- **You train on thousands of drones at once on a GPU:** Aerial Gym, Isaac Lab or Flightmare. frontier-fly runs
  on the CPU, about ten thousand environment steps a second on four worker threads ([BENCHMARKS.md](BENCHMARKS.md)).
- **You fly fixed-wing, VTOL or rovers:** Gazebo or Webots. frontier-fly models one small quadrotor and a
  kinematic airframe.
- **You need a mature, widely used toolchain with a large community:** Gazebo with PX4 or ArduPilot. frontier-fly
  has one maintainer and no support promise yet.
- **You are going to real hardware:** use the simulator your autopilot's developers support. frontier-fly has
  never flown a real drone ([INTENDED_USE.md](INTENDED_USE.md)).

## When frontier-fly is the right choice

- **You want to measure an indoor exploration or search pilot**, not build a simulation from parts. FrontierBench
  gives tasks, held-out seeds, published baselines to beat, scoring code and CI that re-scores entries. None of
  the sources above describe an indoor search benchmark of this kind.
- **You need nothing installed.** A link opens a working simulator on a laptop, a school computer or a phone, with
  no GPU and no game engine. That suits teaching, demos and reviewers.
- **You need exact reproducibility.** The same seed gives the same flight, to the last bit, on Linux, macOS and
  Windows, x64 and ARM, and CI checks it on every change ([DETERMINISM.md](DETERMINISM.md)).
- **You care about rare failures.** Missions report false clears, collisions and fault recovery, and a failure
  atlas measures how often the drone calls a building clear with someone inside ([ATLAS.md](ATLAS.md)).

The two approaches also combine: frontier-fly exports QGroundControl plans and can be PX4's simulator, so mission
logic can move to PX4 SITL in Gazebo when it needs a full toolchain.

## Sources

All checked on 2026-12-10. Quotes in the table are from these pages.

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

frontier-fly's own cells link to the page that backs them.
