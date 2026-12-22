# Autopilots in the loop: PX4 and ArduPilot

frontier-fly can be the simulator for a real autopilot running in software (SITL). The autopilot's own
estimator and controllers fly frontier-fly's motor-level quadrotor over the generated woods, and frontier-fly
records the true track. Two autopilots are supported, through one interface:

| Autopilot | Version CI flies | How it reaches frontier-fly | Start it with |
| --- | --- | --- | --- |
| PX4 | v1.15.4 | PX4's `simulator_mavlink` connects to TCP 4560 and runs in lockstep on MAVLink HIL messages | `PX4_SYS_AUTOSTART=10016 bin/px4` (the generic quad, which waits for an outside simulator) |
| ArduPilot | ArduCopter 4.5.7 | ArduPilot's JSON interface sends servo outputs to UDP 9002 and reads the vehicle state back, one frame at a time | `arducopter --model JSON` with [`frontier-iris.parm`](../scripts/ardupilot/frontier-iris.parm) |

Either way, the plan the mission editor exports ([QGC_EXPORT.md](QGC_EXPORT.md)) is uploaded by a
QGroundControl-style script, flown, and checked against the plan, on every pull request
([`px4.yml`](../.github/workflows/px4.yml)). The link is part of the stable API ([API.md](API.md)): the
`frontier-fly autopilot` command and `createAutopilotSim` keep working for the whole major version.

Everything here runs in software. Nothing in frontier-fly talks to a real aircraft, and nothing here makes a
mission fit to fly one ([INTENDED_USE.md](INTENDED_USE.md)). Fly a real aircraft only where and how your local
rules allow.

## Results

The latest run of every check. Every row is one plan flown on a fresh autopilot, at twice real time.

<!-- autopilot-results:start -->
| Simulator | Plan | Result | Waypoints | Off route, max / p95 (m) | Height error (m) | Fence margin (m) | Landed from target (m) | Flight (s, plan estimate) | Autopilot estimate vs truth, p95 / max (m) | Closest tree (m) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PX4 on PX4's own simulator (SIH) | Practice site, land at the pad | pass | 25/25 | 1.15 / 0.80 | 0.25 | 0.89 | 0.36 | 361 (286) | – | – |
| PX4 on PX4's own simulator (SIH) | Woods seed 11, video on, land at the pad | pass | 10/10 | 1.32 / 0.66 | 0.32 | 2.16 | 0.29 | 113 (61) | – | – |
| PX4 on PX4's own simulator (SIH) | Woods seed 11, return to launch | pass | 9/9 | 1.51 / 0.69 | 0.31 | 2.16 | 1.70 | 142 (61) | – | – |
| PX4 on PX4's own simulator (SIH) | Woods seed 4242, return to launch | pass | 12/12 | 1.56 / 1.07 | 0.47 | 2.26 | 2.21 | 144 (61) | – | – |
| PX4 on PX4's own simulator (SIH) | Woods seed 5150, return to launch | pass | 12/12 | 1.38 / 0.87 | 0.37 | 2.14 | 1.12 | 145 (60) | – | – |
| PX4 on frontier-fly physics, headless | Practice site, land at the pad | pass | 25/25 | 0.79 / 0.58 | 0.13 | 1.45 | 0.01 | 323 (286) | 0.21 / 0.33 | – |
| PX4 on frontier-fly physics, headless | Woods seed 11, video on, land at the pad | pass | 10/10 | 0.92 / 0.59 | 0.29 | 3.12 | 0.02 | 102 (61) | 0.25 / 0.33 | 5.7 |
| PX4 on frontier-fly physics, headless | Woods seed 11, return to launch | pass | 9/9 | 1.41 / 0.63 | 0.29 | 3.13 | 0.01 | 124 (61) | 0.15 / 0.20 | 5.7 |
| PX4 on frontier-fly physics, headless | Woods seed 4242, return to launch | pass | 12/12 | 1.37 / 0.63 | 0.47 | 3.33 | 0.01 | 129 (61) | 0.13 / 0.17 | 3.7 |
| PX4 on frontier-fly physics, headless | Woods seed 5150, return to launch | pass | 12/12 | 1.31 / 0.57 | 0.30 | 3.14 | 0.02 | 125 (60) | 0.28 / 0.39 | 5.9 |
| PX4 on the frontier-fly page in Chromium | Woods seed 4242, return to launch | pass | 12/12 | 1.38 / 0.63 | 0.47 | 3.33 | 0.01 | 129 (61) | – | – |
| ArduPilot on ArduPilot's own simulator | Practice site, land at the pad | pass | 25/25 | 1.24 / 0.29 | 0.01 | 1.20 | 0.02 | 321 (286) | – | – |
| ArduPilot on ArduPilot's own simulator | Woods seed 11, video on, land at the pad | pass | 10/10 | 0.84 / 0.35 | 0.19 | 2.39 | 0.02 | 103 (61) | – | – |
| ArduPilot on ArduPilot's own simulator | Woods seed 11, return to launch | pass | 9/9 | 0.86 / 0.37 | 0.19 | 2.40 | 0.03 | 114 (61) | – | – |
| ArduPilot on ArduPilot's own simulator | Woods seed 4242, return to launch | pass | 12/12 | 0.79 / 0.35 | 0.18 | 2.57 | 0.04 | 121 (61) | – | – |
| ArduPilot on ArduPilot's own simulator | Woods seed 5150, return to launch | pass | 12/12 | 0.64 / 0.32 | 0.11 | 2.68 | 0.04 | 121 (60) | – | – |
| ArduPilot on frontier-fly physics, headless | Practice site, land at the pad | pass | 25/25 | 1.28 / 0.29 | 0.01 | 1.18 | 0.01 | 322 (286) | 0.16 / 0.27 | – |
| ArduPilot on frontier-fly physics, headless | Woods seed 11, video on, land at the pad | pass | 10/10 | 0.95 / 0.28 | 0.18 | 2.74 | 0.02 | 105 (61) | 0.20 / 0.39 | 5.7 |
| ArduPilot on frontier-fly physics, headless | Woods seed 11, return to launch | pass | 9/9 | 0.94 / 0.22 | 0.17 | 2.73 | 0.03 | 115 (61) | 0.21 / 0.37 | 5.6 |
| ArduPilot on frontier-fly physics, headless | Woods seed 4242, return to launch | pass | 12/12 | 0.75 / 0.19 | 0.18 | 2.90 | 0.02 | 122 (61) | 0.21 / 0.36 | 3.7 |
| ArduPilot on frontier-fly physics, headless | Woods seed 5150, return to launch | pass | 12/12 | 0.64 / 0.18 | 0.11 | 2.89 | 0.02 | 122 (60) | 0.23 / 0.36 | 5.4 |
<!-- autopilot-results:end -->

How to read the table:

- **Off route** is the horizontal distance from each airborne position sample to the planned path (pad, every
  waypoint, then back to the pad for a return). A multicopter rounds each corner inside its 2 m acceptance
  radius, so a meter or so is normal.
- **Height error** is the gap between the height when the autopilot reached a waypoint and the height in the plan.
- **Fence margin** is the smallest distance from any airborne sample to an edge of the geofence or a no-fly
  zone, on the allowed side. Negative would mean a breach.
- **Flight time** is longer than the plan's estimate because a return to launch first climbs to the autopilot's
  return height (PX4 `RTL_RETURN_ALT` 30 m, ArduPilot `RTL_ALT` 15 m) and then descends at landing speed.
- **Autopilot estimate vs truth** is only measured on frontier-fly's physics, because only there do we know the
  true position. It compares the autopilot's own position estimate, as it reports it over MAVLink, with the
  simulated true position at the same moment.
- **Closest tree** is the true track's closest approach to any trunk or canopy in the sim world. The autopilot
  knows nothing about the trees; the planner's sweep height keeps the route above them.

## Try it

You need an autopilot built for SITL. Then one terminal runs frontier-fly, one runs the autopilot, and any
ground station (QGroundControl, MAVProxy, or the flight check below) flies it.

### PX4

```bash
# once, in PX4-Autopilot (v1.15)
make px4_sitl_default

# terminal 1: frontier-fly waits for PX4 on TCP 4560, over the woods of seed 4242
frontier-fly autopilot --firmware px4 --seed 4242

# terminal 2: PX4's generic quad, which connects to an outside simulator
cd PX4-Autopilot/build/px4_sitl_default && mkdir -p rootfs && cd rootfs
PX4_SYS_AUTOSTART=10016 ../bin/px4 -d ../etc   # PX4 1.15: type "gyro_calibration stop" in this console before arming (docs/PX4.md)
```

### ArduPilot

```bash
# once, in ardupilot (Copter-4.5)
./waf configure --board sitl && ./waf copter

# terminal 1: frontier-fly waits for ArduPilot on UDP 9002
frontier-fly autopilot --firmware ardupilot --seed 4242

# terminal 2: ArduCopter with frontier-fly's vehicle; it sends MAVLink to a ground station on UDP 14550
build/sitl/bin/arducopter --model JSON --speedup 1 -I0 \
  --defaults Tools/autotest/default_params/copter.parm,/path/to/frontier-fly/scripts/ardupilot/frontier-iris.parm \
  --home -35.363261,149.165230,584,0 --serial0 udpclient:127.0.0.1:14550
```

ArduPilot's `--home` must be where the plan's pad is: the `ardupilot-sitl` home above for
`frontier-fly plan --home ardupilot-sitl`. Then fly a plan:

```bash
frontier-fly plan --seed 4242 --home ardupilot-sitl --out woods.plan     # or --home px4-sitl for PX4
pip install pymavlink
python3 scripts/px4/flight_check.py woods.plan --autopilot ardupilot      # or --autopilot px4
```

or load `woods.plan` in QGroundControl, upload it and start the mission.

### The command

```text
frontier-fly autopilot [--firmware px4|ardupilot] [--seed <n>] [--home <id>] [--plan <file>]
                       [--port <n>] [--speed <x>] [--duration <s>] [--truth <file>] [--json <file>]
```

| Option | What it does |
| --- | --- |
| `--firmware` | `px4` (default) listens on TCP 4560; `ardupilot` listens on UDP 9002 |
| `--seed` | The woods under the route: terrain and trees from this seed, with the pad where `frontier-fly plan --seed` puts it (default 4242) |
| `--home` | Where the pad is on the globe: `px4-sitl` or `ardupilot-sitl` (default: the firmware's own SITL home). PX4's GNSS and compass come from it; ArduPilot takes its home from its own `--home` |
| `--plan` | Take the home from a `.plan`, and the woods from the `.meta.json` beside it when there is one (`scripts/px4/export-plans.ts` writes both). Without one the ground is flat |
| `--port` | Listen on another port, for two sessions side by side |
| `--speed` | PX4 only: times real time, `0` = as fast as PX4 answers (default 1). ArduPilot paces itself: give it `--speedup` |
| `--duration` | Stop after this many simulated seconds |
| `--truth` | Write the true track at 1 Hz (east, north, up from the pad, armed), the closest approach to any tree, and the touchdown speed, as JSON |
| `--json` | Write the session summary as JSON |

The command listens on loopback only, takes one autopilot per session, and exits with a one-line summary when
the autopilot goes away: PX4 closes its connection, or ArduPilot sends nothing for 5 seconds. Exit codes are the
CLI's ([CLI.md](CLI.md)); a port already in use exits 3 with a hint.

## From TypeScript

`createAutopilotSim` is the link without a transport. Feed it the autopilot's bytes, call `step` in a loop, and
it hands bytes for the autopilot to the `send` you give it, so it runs over any socket, a WebSocket or a worker
message channel:

```ts
import { createSocket } from 'node:dgram';
import { createAutopilotSim, AUTOPILOT_PORTS, GEO_ORIGINS } from 'frontier-fly';

const socket = createSocket('udp4');
let peer: { address: string; port: number } | null = null;
const sim = createAutopilotSim('ardupilot', (bytes) => peer && socket.send(bytes, peer.port, peer.address), {
  home: GEO_ORIGINS['ardupilot-sitl'],
});
socket.on('message', (msg, from) => ((peer = from), sim.receive(msg)));
socket.bind(AUTOPILOT_PORTS.ardupilot, '127.0.0.1');
for (;;) {
  await sim.step(); // true when ArduPilot answered
  if (sim.armed) console.log(sim.simTimeSec, sim.state.pos);
}
```

| Name | What it is |
| --- | --- |
| `createAutopilotSim(autopilot, send, options)` | The simulator for `'px4'` or `'ardupilot'`. Options: `home` (required), `seed` for sensor noise, `lockstepTimeoutMs`, `groundDown(north, east)` for terrain |
| `AutopilotSim` | `receive(bytes)`, `step()`, `abort()`, `simTimeSec`, `armed`, `motors` (0..1, the autopilot's rotor order), `state` (true position, velocity, attitude and rates, NED and FRD), `geodetic()`, `stats` |
| `AUTOPILOTS`, `AUTOPILOT_PORTS`, `AUTOPILOT_TRANSPORTS`, `AUTOPILOT_STEP_US` | The two autopilots, the port and transport each SITL expects, and the physics step each link uses |

The wire formats underneath (ArduPilot's servo packet and JSON state, `ArduPilotSimSession`) are in
`frontier-fly/experimental`; PX4's MAVLink messages are in `src/px4/mavlink.ts`.

## How each link works

### PX4: MAVLink HIL, lockstep on frontier-fly's clock

frontier-fly sends `HIL_SENSOR` (IMU at 250 Hz, compass and barometer at 50 Hz), `HIL_GPS` at 10 Hz and a
heartbeat, stamped with its own clock. PX4 advances to that time, runs EKF2 and its controllers, and answers with
`HIL_ACTUATOR_CONTROLS`; then frontier-fly steps the physics. The compass uses Earth's field from PX4's own World
Magnetic Model tables, so heading checks pass. [PX4.md](PX4.md) has the details, the browser version and a team
of PX4 drones.

### ArduPilot: the JSON interface, lockstep on ArduPilot's frames

ArduPilot simulates its own sensors (IMU, GNSS, compass, barometer) from the vehicle state it is given. Each
frame it sends one UDP datagram: a magic number, its frame rate, a frame counter and 16 PWM values. frontier-fly
turns servos 1 to 4 into motor outputs over `MOT_PWM_MIN`..`MOT_PWM_MAX` (1000..2000 us), steps the physics 1 ms,
and answers with one line of JSON: time, body rates and specific force, position, attitude quaternion and
velocity. ArduPilot's reader finds each key by text search and reads vectors with `sscanf("[%f, %f, %f]")`, so
the exact spacing is part of the protocol, and a unit test reads the line the way ArduPilot does. A frame
ArduPilot sends again (it waited a second for an answer) gets the same answer, without a second step.

The vehicle is the same motor-level Iris both autopilots fly (`src/px4/quad.ts`): 1.5 kg, first-order rotors,
thrust and drag torque per rotor, rigid-body rotation, linear drag and ground contact. Its rotor order is PX4's
and ArduPilot's quad X order alike, so servo n drives rotor n. [`frontier-iris.parm`](../scripts/ardupilot/frontier-iris.parm)
sets the frame and the PWM range; ArduPilot learns the hover throttle (about 0.69) in flight.

## What the flight check does

[`scripts/px4/flight_check.py`](../scripts/px4/flight_check.py) talks to the autopilot over MAVLink with
pymavlink, the way QGroundControl does:

1. It waits for a 3D GNSS fix, a home position and passing preflight checks.
2. It uploads the plan's geofence (the inclusion polygon and every no-fly zone) and then its mission items. For
   ArduPilot it puts the planned home in as item 0, as QGroundControl does, and turns the fence on
   (`FENCE_ENABLE`, with `FENCE_TYPE` set to polygon and maximum height by [`sitl.parm`](../scripts/ardupilot/sitl.parm)).
3. PX4: Mission mode, then arm. ArduPilot: Guided, arm, then `MAV_CMD_MISSION_START`, which switches to Auto and
   takes off. It records the flight until the vehicle lands and disarms.
4. It checks the flight against the plan and writes a JSON report.

| Check | Passes when |
| --- | --- |
| Mission and fence upload | The autopilot accepts both uploads (`MAV_MISSION_ACCEPTED`) |
| Takeoff | The vehicle climbs to at least 80% of the takeoff height |
| Waypoints | Every waypoint is reached, in order (`MISSION_ITEM_REACHED`, or the track passing within the acceptance radius at the right height, because PX4 reports only the last item reached) |
| Route | No airborne sample is more than 6 m from the planned path |
| Height | Within 2 m of the planned height at each reached waypoint |
| Fence | No airborne sample outside the geofence or inside a no-fly zone |
| Landing | Landed and disarmed within 5 m of the land point (home for a return to launch) |
| No failsafe | The autopilot sent no failsafe or fence warning |

## Run the checks

```bash
npx vite-node scripts/px4/export-plans.ts -- --set full --out test-results/px4/plans
npx vite-node scripts/px4/export-plans.ts -- --set full --firmware ardupilot --out test-results/ardupilot/plans

export PX4_BUILD=/path/to/PX4-Autopilot/build/px4_sitl_default
export ARDUPILOT_BUILD=/path/to/folder   # holds bin/arducopter and ArduPilot's copter.parm
export PX4_SIM_SPEED_FACTOR=2            # both autopilots run at twice real time

scripts/px4/run-check.sh test-results/px4/plans test-results/px4/sih sih
scripts/px4/run-check.sh test-results/px4/plans test-results/px4/bridge bridge
scripts/px4/run-check.sh test-results/ardupilot/plans test-results/ardupilot/sitl ardupilot
scripts/px4/run-check.sh test-results/ardupilot/plans test-results/ardupilot/bridge ardupilot-bridge
npx vite-node scripts/px4/report.ts -- --sih test-results/px4/sih --bridge test-results/px4/bridge \
  --ardupilot test-results/ardupilot/sitl --ardupilot-bridge test-results/ardupilot/bridge --write
```

`report.ts --write` replaces the rows of the runs it is given and keeps the rest. CI builds both autopilots once
(cached by version) and runs the four modes in parallel; like the rest of `px4.yml`, it informs and does not
gate a merge.

## Limits

- The vehicle is a rigid body with first-order motors and linear drag: no blade flapping, no ground effect, no
  battery model, no wind gusts ([PHYSICS_VALIDATION.md](PHYSICS_VALIDATION.md) compares it with PX4's own
  simulator).
- ArduPilot's sensors are ArduPilot's own SITL models fed from frontier-fly's true state, so its estimator has an
  easy time; PX4's are frontier-fly's, with small fixed noise and no GNSS multipath or dropouts.
- Only the pre-planned part of a mission is a plan. Confirming a contact, entering a building and searching
  indoors are decided in flight by frontier-fly's own autonomy, not by the autopilot.
- CI pins PX4 v1.15.4 and ArduCopter 4.5.7. A newer release may change defaults such as the return height.
- The flight checks run PX4 and ArduPilot multicopters only; planes, rovers and VTOLs are not covered.
