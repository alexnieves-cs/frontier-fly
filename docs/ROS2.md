# ROS 2 bridge

**Simulation only.** `frontier-fly ros` flies one simulated drone and connects it to ROS 2: lidar, odometry,
transforms, a camera and the floor plan come out as ROS 2 topics on the simulator's clock, and velocity commands
and a reset go in. Your ROS 2 nodes (a planner, SLAM, RViz, a recorder) see a drone in a building and steer it,
with no robot and no Gazebo. Nothing here has flown on real hardware; see [INTENDED_USE.md](INTENDED_USE.md).

The bridge speaks the [rosbridge](https://github.com/RobotWebTools/rosbridge_suite) protocol over a WebSocket, so
frontier-fly needs no ROS install of its own: ROS 2 runs `rosbridge_server`, and frontier-fly connects to it.
It is tested against ROS 2 Jazzy in CI on every pull request (see [How it is tested](#how-it-is-tested)).

## Quick start

Three terminals, or two and Docker. First, ROS 2 with rosbridge:

```bash
# Either your own ROS 2 Jazzy install:
sudo apt install ros-jazzy-rosbridge-server
ros2 launch rosbridge_server rosbridge_websocket_launch.xml       # listens on ws://localhost:9090

# or the image this repository builds (ROS 2 Jazzy + rosbridge + the bridge check):
docker build -t frontier-fly-ros2 scripts/ros
docker run --rm --network host frontier-fly-ros2
```

Then the drone, from a checkout (Node 22):

```bash
npm ci
npm run cli -- ros                                   # a FrontierBench room; hovers until /cmd_vel
npm run cli -- ros --task hard --pilot planner       # a bigger building; the planner flies when ROS is quiet
npm run cli -- ros public/buildings/office-map.yaml  # your own building: any file `import` reads
npm run cli -- ros my-building.dxf --map built       # testing an explorer: /map starts unknown and fills in
```

Then drive it from ROS 2:

```bash
ros2 topic echo /odom --once
ros2 topic pub -r 20 /cmd_vel geometry_msgs/msg/Twist "{linear: {x: 0.5}}"     # forward at 0.5 m/s
ros2 service call /frontier_fly/reset std_srvs/srv/Trigger                       # back to take-off
rviz2                                                                            # fixed frame: map
```

**Testing an explorer or a planner? Use `--map built`.** By default `/map` is the whole floor plan, so a frontier
explorer finds nothing unknown and never moves. With `--map built`, `/map` holds only what `/scan` has seen since
take-off, at 0.1 m a cell with everything else unknown (-1), and `/scan` has 360 beams instead of 32.

Set `use_sim_time:=true` on your nodes: every stamp is simulated time, and `/clock` carries it.

## Options

`frontier-fly ros [building file] [options]`. Every option is in `frontier-fly --help` and [CLI.md](CLI.md).

| Option | What it does |
| --- | --- |
| `--url <ws://...>` | The rosbridge server (default `ws://localhost:9090`) |
| `--task <id>` | A FrontierBench task's building and conditions: `room`, `hard`, `dark`, `fast`, `floors`, `quad` (default `room`) |
| `--seed <n>` | The building and noise seed (default: the task's first dev seed; 1 with a building file) |
| building file | Fly your own building instead: GeoJSON, DXF, a ROS map `.yaml` or plan JSON ([BUILDINGS.md](BUILDINGS.md)); `--lighting` and `--quad` as for `fly` |
| `--drone <drone>` | Fly another drone: a built-in id or a drone file ([DRONES.md](DRONES.md)) |
| `--pilot <pilot>` | A FrontierBench pilot, or a pilot file of yours ([PILOTS.md](PILOTS.md)), flies whenever `/cmd_vel` has been quiet for 0.5 s; ROS takes over the moment a command arrives (default: hover) |
| `--rate <x>` | Simulated seconds per wall second: 1 is real time, 2 twice as fast, 0 as fast as the machine goes |
| `--duration <s>` | Stop after this many simulated seconds (default: run until Ctrl-C) |
| `--namespace <ns>` | Put the drone's topics and service under a name, such as `/drone1` (`/clock` and TF stay global) |
| `--map <which>` | `true` (default): `/map` is the whole floor plan. `built`: only what the scan has seen so far, unknown elsewhere |
| `--scan-beams <n>` | Beams in `/scan`, 8 to 1440 (default 32, the simulator's own ring; 360 with `--map built`) |
| `--no-camera` | Publish no camera topics |

When it stops it prints the last status as one JSON line. Exit codes are the CLI's: 2 for a bad option, 3 when no
rosbridge answers at `--url` (the message says how to start one).

## Topics

Each bridge step is one step of the simulator: 20 per simulated second.

| Topic | Type | Rate | What |
| --- | --- | --- | --- |
| `/clock` | `rosgraph_msgs/msg/Clock` | 20 Hz | Simulated time. It keeps counting through resets, so ROS time never runs backwards |
| `/odom` | `nav_msgs/msg/Odometry` | 20 Hz | The drone's true pose in `odom` and its velocity in `base_link` |
| `/tf` | `tf2_msgs/msg/TFMessage` | 20 Hz | `odom` to `base_link` |
| `/tf_static` | `tf2_msgs/msg/TFMessage` | latched | `map` to `odom` (identity), `base_link` to `laser`, `base_link` to `camera_link`, `camera_link` to `camera_optical_frame` |
| `/scan` | `sensor_msgs/msg/LaserScan` | 20 Hz | The horizontal lidar ring: 32 beams (`--scan-beams` for more), counter-clockwise from the nose, range 8 m (or the drone file's). A beam with no return reads beyond `range_max` |
| `/camera/image_raw` | `sensor_msgs/msg/Image` | 5 Hz | 160 × 120 `rgb8`, forward camera, 90° horizontal field of view |
| `/camera/depth/image_raw` | `sensor_msgs/msg/Image` | 5 Hz | 160 × 120 `32FC1`, depth in metres along the optical axis (REP 118); NaN where nothing is within 30 m |
| `/camera/camera_info` | `sensor_msgs/msg/CameraInfo` | 5 Hz | The ideal pinhole both images share (no distortion) |
| `/map` | `nav_msgs/msg/OccupancyGrid` | latched, on a floor change | The true floor plan of the floor the drone is on: walls 100, the rest 0. With `--map built`, once a second: what the scan has seen, 0 free, 100 occupied, -1 unknown |
| `/frontier_fly/status` | `std_msgs/msg/String` | 1 Hz and on change | JSON: flight time, ROS clock, who is flying (`ros`, `pilot`, `hover`), pose, take-off point, `coverage` (share of the air flown through), `footprint` (share seen from within 3 m), contacts, crashed, resets, commands received |
| `/cmd_vel` (in) | `geometry_msgs/msg/Twist` | any | Body frame: `linear.x` forward, `linear.y` left, `linear.z` up (m/s), `angular.z` counter-clockwise (rad/s) |
| `/frontier_fly/reset` (service) | `std_srvs/srv/Trigger` | | Back to take-off with a fresh flight; the clock carries on |

Frames follow REP 103 and REP 105: `map` is the building's frame (x east, y north, z up, metres, the simulator's
own), and the drone's frames are x forward, y left, z up. The optical frame is x right, y down, z forward.

**Commands.** Each `/cmd_vel` is divided by what a full command asks for (2 m/s across, 1 m/s up, 90° a second
on the default drone; a drone file sets its own) and clipped there, then flown exactly as the simulator flies a
pilot's action, through the same dynamics, collisions and crash rule. A command older than 0.5 simulated seconds
stops steering: the drone hovers, or the `--pilot` flies.

**Which number says how much was explored.** `footprint` in the status, *saw* in the terminal: the share of the
building that came within 3 m and in view. `coverage`, *flew*, counts only the air the drone passed through, so an
explorer that looks into a room from its door scores low on it.

**When a flight ends.** A bridged flight never ends on coverage or a time budget: whoever steers decides when it
is over. A contact faster than the crash speed (0.5 m/s) ends it, as on the scoreboard; the drone then stays where
it hit, the status says `crashed`, and `/frontier_fly/reset` starts again.

## From TypeScript

The same bridge is in `frontier-fly/experimental` ([SDK.md](SDK.md)), for a page or a Node program of your own.
`RosbridgeClient` works with the browser's WebSocket as well as Node's.

```ts
import { BENCH_TASKS, RosSimBridge, RosbridgeClient, benchEpisodeSetup, createEnv } from 'frontier-fly/experimental';

const client = await RosbridgeClient.connect('ws://localhost:9090');
const env = await createEnv();
const setup = benchEpisodeSetup(BENCH_TASKS[1]!, { seed: 81001 });
const bridge = new RosSimBridge(env, client, setup, { namespace: '/drone1' });
await bridge.run({ rate: 1, durationS: 60 }); // or call bridge.step() yourself, once per 50 ms of sim time
client.close();
env.dispose();
```

## How it is tested

[`.github/workflows/ros2.yml`](../.github/workflows/ros2.yml) runs on every pull request. It builds the ROS 2
Jazzy image in [`scripts/ros/Dockerfile`](../scripts/ros/Dockerfile), starts rosbridge in it, connects
`frontier-fly ros`, and runs [`scripts/ros/check_bridge.py`](../scripts/ros/check_bridge.py), a ROS 2 node in the
container (`scripts/ros/run-check.sh` does all of this on any machine with Docker). The check:

- waits for every topic, measures the rates on the sim clock, and checks each message's frames, sizes and
  encodings (32 beams, a non-blank image, depth mostly within range, intrinsics that match the image, walls on
  the map);
- resolves `map` to `camera_optical_frame` through tf2 and finds it 0.1 m from the drone;
- flies the drone with `/cmd_vel`: 0.5 m/s for 2 s toward the most open beam (it must move about a metre that way
  in its body frame and drift under 15 cm across), a turn, a climb, a stop, and silence (the drone hovers, or the
  pilot takes over);
- calls the reset service (the drone is back at take-off) and checks that the clock never ran backwards.

Three cases must pass all 19 checks: a FrontierBench room hovering until ROS steers; the sample ROS map
`public/buildings/office-map.yaml` with the planner flying when ROS is quiet, every topic under `/drone1`, at
twice real time; and the quadrotor task with randomized dynamics and sensor noise. The job summary lists every
check. `tests/unit/ros.test.ts` covers the protocol, the messages, the camera (its centre pixel's depth matches
the lidar beam it looks along) and the bridge without ROS.

We have also flown one explorer we did not write, once and unchanged: the turtle-robot frontier explorer
[abdulkadrtr/ROS2-FrontierBaseExplorationForAutonomousRobot](https://github.com/abdulkadrtr/ROS2-FrontierBaseExplorationForAutonomousRobot)
(MIT), with `--map built --quad`, in our sample clinic (`tests/fixtures/crash-team/plans/clinic.geojson`).
In 7 minutes at its own 0.18 m/s it entered every room and touched nothing: it had seen about 80% of the building and flown through 13%
of its air.
This was our own test. Its author had no part in it.

To put a node through the crash test's ten conditions instead, see
[CRASH_TEST_AUTOPILOTS.md](CRASH_TEST_AUTOPILOTS.md#ros-2). It has a `--map built` too, drawn on the drone's own drifting
position.

## Limits

- **True pose.** `/odom` and TF are the simulator's truth, not an estimate: add your own noise or localisation
  if you are testing one. `--map built` maps with that true pose, so it draws no drift: it is not a SLAM test.
- **One drone per ROS graph.** Every bridge publishes `/clock`. Run two drones with two `ROS_DOMAIN_ID`s and two
  rosbridge servers.
- **Sensors.** The simulator's own lidar is a 32-beam ring. Any other `--scan-beams` is cast against the same walls
  and furniture but carries no sensor noise, smoke, glass or mirror effects and ignores a drone file's dead rays;
  keep 32 beams to test against those. The camera draws the building's
  walls, doors, glass and furniture flat-shaded, with no people or textures: good for geometry and depth, not
  for training a detector on photographs ([COMPARISON.md](COMPARISON.md) names tools that render those).
- **Transport.** Messages travel as JSON through rosbridge: fine for these sizes (about 1 MB/s with the camera
  on), not for high-resolution images. A camera frame is skipped while the socket has more than 4 MB queued.
  rosbridge's default QoS applies (reliable; latched topics are transient local).
- **Scores.** Nothing flown through the bridge is a FrontierBench score; the scoreboard is flown by
  `frontier-fly bench` and is unchanged by the bridge.
