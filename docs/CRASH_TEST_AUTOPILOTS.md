# Crash-test PX4, ArduPilot or a ROS 2 node

The [crash test](CRASH_TEST.md) flies a pilot through the same buildings under ten conditions (calm, lights off, a draught,
people, closing doors, its own drifting position, a failed lidar sector, a failed flow sensor, a weak motor,
and a bad day) and reports where it fails and why. This page is for teams whose drone does not fly on a pilot
file but on **PX4**, **ArduPilot** or **ROS 2**. They fly the same conditions on the same seeds, and get the
same report as every other pilot.

```sh
npm run crash-test:autopilot -- px4 --build ~/PX4-Autopilot/build/px4_sitl_default
npm run crash-test:autopilot -- ardupilot --build ~/ardupilot/build/sitl --params my-drone.parm
npm run crash-test:autopilot -- ros2 --lockstep --name "my stack"
```

It runs from a clone of the repository (`npm ci` first) on Linux. Everything is simulated: it starts SITL builds
and talks to rosbridge, never to a vehicle, and nothing you bring leaves your computer. A pass here is a pass of
this test, not a safety certificate ([INTENDED_USE.md](INTENDED_USE.md)).

## What you get

The verdict, a table of the ten conditions, the causes and the limits print in the terminal. The folder
`crash-test-<system>` (`--out` changes it) holds `report.html`, one page with replays that opens in any browser and
needs no network, `report.json` and `summary.md`. The [lab page](https://alexnieves-cs.github.io/frontier-fly/lab.html)
opens them like any other crash-test report. The exit status is 1 when the verdict is *Not ready*, so a script or a CI job can stop on it.

A test is long: 30 (`--depth quick`), 100 (`standard`) or 300 flights (`thorough`) of two minutes each. Every
flight is saved as it lands. Stop it with Ctrl-C and run the same command again to carry on; `--fresh` starts over.
`--only calm,weak-motor` flies some of the conditions while you work on one.

`--drone` and `--building` take your own [drone file](DRONES.md) and [floor plan](BUILDINGS.md).

## PX4 and ArduPilot

An autopilot does not decide where to go in a building; something above it does. So two things fly:

- **A pilot picks the way.** By default that is the project's own view-first planner, the same for everyone, so
  a difference between two reports is a difference between two autopilots. `--pilot my_pilot.py` puts yours
  there ([PILOTS.md](PILOTS.md)).
- **Your autopilot flies it.** Its estimator, controllers and tuning get velocity setpoints (PX4 offboard,
  ArduPilot guided mode) and drive the four motors of the drone in the drone file, in lockstep with the simulator.

Each flight starts a fresh autopilot, takes off, and hands over at the same point the built-in pilots start from.

How the conditions reach the autopilot:

| Condition | What the autopilot feels |
| --- | --- |
| Draught | Moving air that pushes the airframe through its drag, so the accelerometers feel it. It pushes as hard as the draught the built-in pilots fly in. |
| Weak motor | The first motor gives 75% of the thrust it is commanded. |
| Own position, lidar sector, flow sensor | Indoors there is no GNSS. The autopilot fuses external vision: the position the pilot itself flies on, with 3 cm and 5 cm/s of noise. When that drifts, the autopilot drifts with it. |
| Lights, people, doors | These act on the pilot's sensors and the building. |

### Your tuning

`--params` takes the parameter file your ground station saves (`.params` from QGroundControl, `.param` or
`.parm` from Mission Planner or MAVProxy). The **controller and filter tuning** in it is used (`MC_*`, `MPC_*`
and the EKF2 noise and gate parameters; `ATC_*`, `PSC_*`, `WPNAV_*`, `GUID_*`, the EK3 noise and gate
parameters). Everything that describes the vehicle, its wiring or its failsafes is left out, because the vehicle
here is the drone file. The report says how many parameters were used. Without `--params` it flies the lab's
default tuning, which the drone file's mass, inertia and motors set.

### What we measured

The standard test (100 flights, the default drone) with the reference pilot, on the lab's default tuning. "Built-in" is
the same pilot in the ordinary crash test, on the simulator's own flight controller.

| | Built-in | PX4 1.15.4 | ArduCopter 4.5.7 |
| --- | --- | --- | --- |
| Crashed | 12 | 0 | 5 |
| Did not come back | 5 | 3 | 3 |
| Shut in by a door (not counted against it) | 2 | 2 | 3 |
| Failed conditions | lidar sector, flow sensor, weak motor | flow sensor | calm, people |
| Verdict | Not ready | Ready with limits | Not ready |

In four of its five crashes ArduPilot lost 17 to 23 cm of height in the last two seconds and clipped furniture just under
the level lidar rays, so check how a tuning holds height as well as how it steers. We tuned it on other buildings and stopped before flying these, so this is one reasonable
setup, not the best either autopilot can do. A difference of a few flights in 100 can be chance. Bring your own tuning
before you draw a conclusion about your drone.

### Building SITL

| | Version CI flies | Build |
| --- | --- | --- |
| PX4 | v1.15.4 | `make px4_sitl_default`, then `--build build/px4_sitl_default` |
| ArduPilot | ArduCopter 4.5.7 | `./waf configure --board sitl && ./waf copter`, then `--build build/sitl` |

`PX4_BUILD` and `ARDUPILOT_BUILD` work instead of `--build`. PX4 needs its work queues to run on time: on Linux as
an ordinary user, `sudo setcap cap_sys_nice+ep <build>/bin/px4` once. `--jobs` sets how many fly at once (default:
half the processor cores); every run takes simulator ports of its own, so two can run side by side.

Two runs of the same build differ a little: an autopilot is a separate program with threads of its own, so a flight
is not repeated to the last digit the way the built-in pilots' flights are. Judge a change on `standard` depth or more.

When the computer cannot keep the autopilot in step with the simulator, the flight says more about the computer
than the autopilot. Such a flight is flown again, up to three times, **whatever its result was**, and the report
says how many were.

## ROS 2

Your node is the pilot. It gets what a pilot may know and nothing else: no floor plan, no true position, and no hint
of which condition is being flown.

| Topic | Type | |
| --- | --- | --- |
| `/scan` | `sensor_msgs/LaserScan` | The lidar, 20 Hz of flight time, frame `laser`: 32 beams all the way round, unless you ask for more |
| `/odom` | `nav_msgs/Odometry` | The drone's own position estimate. It drifts when the condition says so |
| `/tf`, `/tf_static` | `tf2_msgs/TFMessage` | `odom` → `base_link` → `laser` |
| `/clock` | `rosgraph_msgs/Clock` | Flight time: set `use_sim_time` |
| `/frontier_fly/flight` | `std_msgs/String` | JSON when a flight starts and ends: its number, longest duration, speed limits, drone radius and lidar range. Forget the last building when the number changes |
| `/map` | `nav_msgs/OccupancyGrid` | Only with `--map built`: see below |
| `/cmd_vel` | `geometry_msgs/Twist` | **Your answer**: body-frame velocity (m/s) and yaw rate (rad/s) |

Start rosbridge and your node, then the test:

```sh
ros2 launch rosbridge_server rosbridge_websocket_launch.xml
python3 scripts/lab/autopilot/example_node.py        # or your own
npm run crash-test:autopilot -- ros2 --lockstep
```

[`example_node.py`](../scripts/lab/autopilot/example_node.py) is a small complete node to start from.

- **`--lockstep`** waits for one `/cmd_vel` after every `/scan`. The computer's speed then does not change the
  flight, and it runs as fast as the node answers. Use it when your node publishes once per scan.
- **Without it** the flight runs on the wall clock (`--rate 2` for twice as fast) and uses the latest command. After
  0.5 s of flight time without a new one the drone hovers. The report says how often that happened.
- **`--map built`** is for a node that needs a map, such as a frontier explorer, and brings no mapping of its own. Once
  a second of flight time it publishes `/map`, drawn from the same `/scan` and `/odom` your node gets, with 10 cm cells:
  0 free, 100 occupied, -1 not seen yet. It never holds the floor plan. It starts small and grows, so read its size and
  origin every time. It shows what stands at the drone's height, it smears when the position drifts, a person who walked by can stay on
  it until a ray crosses that spot again (they can seem to block the way home), and a ray that
  does not return leaves it unknown. TF then also has `map` → `odom`, which is fixed: nothing corrects the drift. The
  report says that the map was used. If your stack does its own mapping, leave this off and test that too.
- **`--scan-beams 360`** is for a node written for a 360-beam scanner, which may read beams by number. Each beam repeats
  the nearest of the lidar's 32 real rays, so the drone sees no more than with 32, a thin post between two rays stays
  unseen, and a dead ray becomes a dead sector. A wall looks like a row of short arcs. `/map` is still drawn from the
  32 real rays, and the report says how many beams were sent. Most code that finds its beams with `angle_min` and
  `angle_increment` does not need this.
- **`--node "<command>"`** starts your node before each flight and stops it after, for a stack that cannot reset.
- **`--namespace /drone1`** goes before every topic but `/clock` and TF.
- A flight's clock starts at the node's first command, so loading time costs nothing.

The drone's simulated flight controller flies the velocities; to test your PX4 or ArduPilot as well, test it on its
own as above. The [ROS 2 bridge](ROS2.md) also publishes a camera; the crash test does not, because its camera does
not draw the people and doors the conditions add.

## When it does not start

| It says | Usually |
| --- | --- |
| *no PX4 build*, *has no bin/px4* | `--build` points at the source tree; give the build directory |
| *did not get off the ground* | The autopilot's own messages follow. An arming check it names is often a parameter; try without `--params` |
| *this computer fell behind* on many flights | Lower `--jobs`; for PX4, the `setcap` above |
| *could not reach rosbridge* | rosbridge is not running, or `--url` is not where it listens |
| The node stops with an index error on `/scan` | It counts on 360 beams: add `--scan-beams 360` |
| *no /cmd_vel within 60 s* | The node is not running, waits for a topic this test does not publish (for `/map`, add `--map built`), or publishes in a namespace |

CI flies PX4, ArduPilot and the example node through part of the test on every pull request
([`px4.yml`](../.github/workflows/px4.yml), [`ros2.yml`](../.github/workflows/ros2.yml)).
