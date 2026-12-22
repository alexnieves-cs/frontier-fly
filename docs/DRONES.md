# Bring your own drone

Every published score was flown on one airframe: a 0.45 kg ducted indoor quad. A drone file lets you swap it
for yours. It describes the airframe, the battery, the speed limits, the sensors, any standing faults, and
optional changes to the task's world, in plain SI units, and the simulator checks it before anything flies.
The same file works from the command line, from TypeScript and from Python.

The format is [drones/drone.schema.json](../drones/drone.schema.json). Three drones ship with frontier-fly:

| Drone | File | What it is |
| --- | --- | --- |
| `frontier-ducted` (default) | [drones/frontier-ducted.json](../drones/frontier-ducted.json) | The airframe every score was flown with. The simulator reads its own constants from this file |
| `micro-whoop` | [drones/micro-whoop.json](../drones/micro-whoop.json) | A 45 g, 75 mm ducted micro quad on one cell, with a 4 m range ring instead of an 8 m lidar |
| `heavy-inspector` | [drones/heavy-inspector.json](../drones/heavy-inspector.json) | A 1.4 kg prop-guarded inspection quad with 5-inch props, 0.24 m from centre to guard |
| `crazyflie-21` | [drones/crazyflie-21.json](../drones/crazyflie-21.json) | A 41 g open-frame Crazyflie 2.1 whose thrust, motor lag, drag, battery sag and range sensors were fitted to public real flights ([FIDELITY.md](FIDELITY.md)) |

The two examples are generic airframe classes, not models of any product.

Simulation only, civilian use only ([INTENDED_USE.md](INTENDED_USE.md)). A drone file makes the simulated drone
behave more like yours; it does not make frontier-fly fit to fly it.

## Fly one

Start from the default file, change what differs, and check it:

```bash
python -m frontierfly drone --new my-drone.json   # with pip; in a checkout: cp drones/frontier-ducted.json my-drone.json
# edit id, name and the numbers, then check it:
python -m frontierfly drone my-drone.json      # with pip: every problem, with the field it is about
frontier-fly drone --check my-drone.json       # the same from the CLI
frontier-fly drone                             # the built-in drones
```

**Command line.** `--drone` takes a built-in id or a file:

```bash
frontier-fly crash-test --pilot my-pilot.ts --drone my-drone.json
frontier-fly bench --track hard --pilot planner-view --drone micro-whoop --limit 5
frontier-fly bench --track return --pilot planner-view --drone my-drone.json --out mine.json
```

**Python.** `drone=` takes an id, a path or the file loaded as a dict:

```python
import frontierfly
from frontierfly.bench import evaluate

env = frontierfly.make("hard", drone="my-drone.json")   # a Gymnasium env on your airframe
result = evaluate("planner-view", "dev", ["sprint"], track="hard", drone="micro-whoop")
```

```bash
python -m frontierfly.bench --track hard --pilot planner-view --drone my-drone.json --max-flights 5
python python/examples/fly_your_drone.py drones/heavy-inspector.json
```

**TypeScript.** A drone rides on the flight (`BenchRun.drone`); the loaders are in `frontier-fly/experimental`:

```ts
import { readFileSync } from 'node:fs';
import { BASELINES, createEnv, parseDrone, runBenchEpisode, trackRuns, trackTasks } from 'frontier-fly/experimental';

const drone = parseDrone(readFileSync('my-drone.json', 'utf8'), 'my-drone.json'); // throws, listing every issue
const env = await createEnv();
const task = trackTasks('hard')[2]!;
const episode = runBenchEpisode(env, task, { ...trackRuns('hard', 'dev', 2)[0]!, drone }, BASELINES['planner-view']!());
console.log(episode.drone, episode.camera?.footprint, episode.crashed);
```

`npm run drone:compare -- --drones frontier-ducted,my-drone.json --track hard` flies the same flights on each
drone and prints a table ([scripts/drone/compare.ts](../scripts/drone/compare.ts)).

What that looks like for the built-in view-first planner on the `hard` track (`npm run drone:compare -- --drones
frontier-ducted,micro-whoop,heavy-inspector --track hard --pilot planner-view --limit 10`, dev split, the first
10 flights of each of its five tasks; a comparison, not a score):

| Drone | Flights | Camera score | Crashes | Energy per flight |
| --- | --- | --- | --- | --- |
| `frontier-ducted` | 50 | 90.5% | 0 | 3.24 Wh |
| `micro-whoop` | 50 | 62.4% | 0 | 0.22 Wh |
| `heavy-inspector` | 50 | 77.6% | 14 | 9.56 Wh |

The micro whoop never crashes but its 1.5 m/s and 4 m range ring cover less in the time. The heavy inspector
sees most of the building but crashes on 14 of 50 flights: its braking model and turn rates are still the
default airframe's. A pilot tuned for it is what this table is for. Its flight controller is also
tuned for the default drone, which leaves it leaning back and forth in a hover: with `tunedController` on, the
same drone scores 82.1% with 10 crashes. The file leaves that off so results published on it stay reproducible.

`crazyflie-21` flies the same table at 31.1% with 9 crashes on 0.12 Wh. It is 1 m/s fast, sees late and not far,
and has little thrust to spare, and these pilots were not made for it.

**Scores.** A flight on any drone but the default is a comparison, not a leaderboard score. Results and every
episode carry the drone's `id`, and the CLI says so on its last line. The leaderboard stays on the default
airframe so that every entry is flown on the same one.

## The fields

All values are SI: kilograms, metres, seconds, watts. The schema gives every field's allowed range.

### `airframe`

| Field | Default | What it does |
| --- | --- | --- |
| `massKg` | 0.45 | All-up mass. Sets hover thrust, and hover power in the energy model |
| `inertiaKgM2` | 0.0022, 0.0024, 0.0036 | Body inertia about x, y, z. Scale it roughly with mass times arm squared |
| `armM` | 0.1 | Motor axis to frame centre (X frame) |
| `propDiameterM` | 0.0762 | Prop diameter. Bigger props hover on less power |
| `ductWallM` | 0.006 | Duct or guard plus clearance. Documentation only |
| `collisionRadiusM` | 0.15 | The sphere every collision check uses. It must cover `armM + propDiameterM / 2`, and stay under 0.45 m so the drone fits a 1 m doorway |
| `motorTauS` | 0.03 | First-order motor lag. Slower motors brake and turn later |
| `thrustToWeight` | 2.469... | Full-throttle thrust over weight. The default's odd value is (1100 / 700)²: the model's rotors hover at 700 rad/s and top out at 1100 |
| `dragLinear`, `dragQuadratic` | 0.12, 0.12, 0.18 and 0.05, 0.05, 0.06 | Body drag, N per m/s and N per (m/s)², body x, y, z |
| `inducedDrag` | 0.02 | Rotor drag in hover, N per m/s of sideways speed, on top of body drag. It does not shrink with the drone: a real 41 g quad measured 0.016 for rotors and body together |
| `tunedController` | false | Tunes the flight controller to this drone: rate gains scaled to its inertia, and a tenth of full thrust kept for staying level. Set it for any drone much lighter or heavier than the default; without it the drone flies with the default's tuning and may wobble or tumble |
| `dragAreaM2` | 0.015 | Drag coefficient times frontal area. Prices forward flight in the energy model |
| `crashSpeedMps` | 0.5 | A contact faster than this ends the flight as a crash. 0.5 m/s suits ducts; open props would want less |

### `battery`

`cells`, `mAh`, `nominalV` and `capacityWh` describe the pack (`capacityWh` must be within 10% of
mAh × V / 1000). `usableFraction` (0.85) is the share a flight may use, and `avionicsW` (8 W) the constant draw
of the computer, sensors and radios. Energy per flight is priced on these, the mass, the props and the drag
area (`mission/autonomy/battery.ts`). `thrustLossAtEmpty` (0) is the share of full thrust gone when the usable
battery is spent; real single-cell quads lose about a fifth, because thrust follows the square of the voltage.

### `limits`

| Field | Default | What it does |
| --- | --- | --- |
| `maxSpeedH` | 4 | Top horizontal speed. Each task asks for its own speed (2 m/s, or 4 on `fast`); the drone flies the lower of the two |
| `maxSpeedV` | 1 | Vertical speed a full up or down action asks for |
| `maxYawRate` | 1.5708 (π / 2) | Yaw rate a full yaw action asks for, rad/s |

A full action means the drone's own limits, so a policy trained on the default airframe flies a different drone
at different speeds. The built-in planners read the limits from `BenchContext.drone` and command in m/s.

### `sensors`

`lidarRangeM` (8) is the range of the 32-ray ring and its 8 tilted rays. A wall farther than this reads as no
return, the way a short-range sensor reports it. It can be shorter than 8 m, not longer: the observation scales
ranges by 8 m (`LIDAR_MAX`), and the ray count is part of the observation layout, so it is fixed.

`noise` (optional) sets fixed sensor noise on every task: lidar range noise and dropout, gyro, accelerometer and
barometer noise, and command latency. Two more describe small time-of-flight sensors: `lidarFalloff` (`fromM`,
`perM`) loses more readings with distance, and `lidarLagTicks` delivers readings that many 50 ms steps late. Left out, each task keeps its own (none, or randomized on the quadrotor
tasks).

### `faults` (optional)

`motorThrust` gives each motor's thrust authority, 0.3 to 1 (front-right, rear-right, rear-left, front-left):
a damaged prop or a weak motor, on the quadrotor tasks. `deadLidarRays` lists ring rays that never return, 0
straight ahead and counting counter-clockwise in 11.25° steps. The sensor track's faults that start mid-flight
(`frontier-fly list`) are separate and stay part of those tasks.

### `world` (optional)

`windMps` replaces the task's steady wind (its direction comes from the flight's seed) and `lighting` replaces
the task's lighting (`day`, `dusk`, `night-lit`, `night-dark`, `ir`). Leave `world` empty to fly each task as
published.

## What a drone changes, and what it does not

On every task the drone sets the collision sphere, the speed limits, the crash speed, the lidar range and dead
rays, any fixed noise, and the energy priced per flight. On the quadrotor tasks (`*-quad`, `quad`) it also sets
the rigid-body physics: mass, inertia, arm, motor lag, thrust and drag. Tasks that randomize the airframe draw
around your airframe instead of the default. The kinematic tasks fly a velocity-tracking model, so mass and drag
do not change how they fly there, only what the flight costs in energy.

The built-in planners keep their lidar safety margins from the drone's own surface, so a bigger drone stays
just as far from walls. Their other settings (the braking model, the turn rates) were tuned on the default
airframe and are not retuned for yours; how they cope is what a comparison shows.

What stays the same: the buildings and the coverage each one counts (the reachable volume is defined for the
default airframe, so a bigger drone may not fit everywhere), the observation layout, the missions on the site and
`frontier-fly mission` (they fly the default airframe), and the scoreboard.

## How the default stays bit for bit

The simulator's airframe constants (`shared/airframe.ts`, `sim/dynamics/dr.ts`, the energy model) are read
from `drones/frontier-ducted.json`, so the file is the single place they live. Every value it sets is the value
the code used before, to the last bit: rotor speed in hover comes out at exactly 700 rad/s, and π / 2 is
written with all 17 digits. A unit test flies flights with and without the default file and requires the
episodes to be equal, and the determinism check and the scoreboard replay run unchanged.

## For pilot authors

A pilot learns about the drone from `BenchContext.drone` in `reset`: its `id`, `radiusM`, `lidarRangeM`,
`speedV` and `yawRate` (`speedH` is already the drone's). It is left out on the default airframe, so existing
pilots see exactly what they saw before.

The drone file format and the loaders are **experimental** ([API.md](API.md)): a minor release may still change
them, and the changelog will say how. The `--drone` option and Python's `drone=` argument are stable.
