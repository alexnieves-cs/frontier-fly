# The crash test

Bring your autopilot, your drone and your building. The crash test flies them through ten conditions in
simulation and writes a report: where it fails, why, a replay of each failure beside the same flight in calm
conditions, and a verdict.

It is a simulation. A pass is a reason to go on to careful real tests, and never a safety certificate. See
[what the verdict does not say](#what-the-verdict-does-not-say).

## Run it

**In your browser.** Open the [crash test page](https://alexnieves-cs.github.io/frontier-fly/lab.html), choose a
pilot, a drone and a building or drop in your own files, and press Run. A quick test takes about a minute on a
laptop and a standard one a few minutes. Everything runs in your browser and nothing you bring is uploaded.

**From the command line.** With Node.js 22 or later, in a clone of the repository:

```bash
npm ci
npm run crash-test -- --pilot my-pilot.ts
npm run crash-test -- office.geojson --pilot my-pilot.py --drone my-drone.json --compare planner-view
```

It writes `report.html`, `report.json` and `summary.md` into `crash-test-report/`, and exits 0 when the verdict is
better than not ready, 1 when it is not, and 2 when nothing could be flown. The [bundled command](CLI.md)
`frontier-fly crash-test` takes the same options. `--help` lists them.

A `pilot.py` runs in your own Python (3.10 or later) and needs `numpy`, `gymnasium` and whatever it imports. When
that is a virtual environment, name it: `FRONTIER_FLY_PYTHON=.venv/bin/python npm run crash-test -- --pilot pilot.py`.

**How much it takes.** The test flies each condition at one strength. Under a report, *Find its limit* turns one condition up
until the pilot crashes, for example "Weak motor: holds to about 14%", and puts the answer in the report. From the command line, add
`--breaking weak-motor,draught` or `--breaking all`; from Python, `breaking=["weak-motor", "draught"]`. It does not change the verdict. [BREAKING_POINTS.md](BREAKING_POINTS.md) says how a
limit is found and has the built-in pilots' limits.

**From Python.** With the [Python package](../python/README.md#crash-test), which needs no clone and no separate Node.js:

```python
from frontierfly import lab

report = lab.crash_test(MyPilot, drone="my-drone.json", building="office.geojson")
print(report)
report.save("report.html")
```

`python -m frontierfly crash-test office.geojson --pilot my-pilot.py` does the same from a shell.

**In GitHub Actions.** The report is an artifact of the run and the verdict is in its summary:

```yaml
name: crash test
on: pull_request
permissions:
  contents: read
jobs:
  crash-test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: alexnieves-cs/frontier-fly/crash-test@v2.0.0
        with:
          pilot: autopilot/pilot.ts
          building: plans/office.geojson
```

A Python pilot gets Python 3.12 with `numpy` and `gymnasium`. If it imports anything else, name the file that lists it
with `requirements: autopilot/requirements.txt`.

`breaking: weak-motor,draught` also reports [how much of a condition it takes](BREAKING_POINTS.md).

`require` sets what passes: `limits` (the default, anything but not ready), `passed`, or `none` to only report. The
outputs are `verdict`, `crashed`, `flights`, `report` and `out`. To compare a change with the commit before it, use
the [CI gate](GATE.md).

## What you bring

| | Your own | Built in |
| --- | --- | --- |
| Pilot | A TypeScript, JavaScript or Python file with the [pilot interface](PILOTS.md). In the browser, one TypeScript or JavaScript file, or write one on the page. Or [PX4, ArduPilot or a ROS 2 node](CRASH_TEST_AUTOPILOTS.md) in the loop | The hand-written planners and published methods of the scoreboard |
| Drone | A [drone file](DRONES.md): mass, thrust, size, sensors, battery | A ducted quad, a Crazyflie, a heavy inspector and others |
| Building | A [floor plan](BUILDINGS.md): GeoJSON, DXF or a robot's occupancy map | Generated, furnished floors, the same ones in every condition |

Your building is redrawn on a 1 m grid before it is flown: walls come out 1 m thick, and corridors and rooms keep
their clear width to the nearest metre ([what changes](BUILDINGS.md#how-your-plan-differs-from-what-is-flown)).
The report says so too.

A pilot sees what the drone senses and never the floor plan. It gets the published observation and sensor frame, 20
times a second.

## The ten conditions

Every condition flies the same seeds in the same buildings. All but the last change one thing from the calm flight,
so a flight that crashes in the draught and not in calm air was broken by the draught.

| Condition | What changes |
| --- | --- |
| Calm | Lights on, still air, every sensor healthy, exact position |
| Lights off | The lidar drops more returns |
| Draught | A steady 1.5 m/s draught |
| People walking | Three people walk through the rooms at 1.0 to 1.4 m/s |
| Doors closing | Up to three doors swing shut mid-flight |
| Own position | No outside positioning: it flies on its own estimate, which drifts |
| Lidar sector fails | A 90 degree sector goes blind 15 to 45 s in, on its own position |
| Flow sensor fails | Optical flow dies 15 to 45 s in, on its own position |
| Weak motor | One motor gives 75% of its thrust |
| Bad day | Lights off, draught, people and drift at once |

The first six are everyday conditions and the last four are faults. A flight is asked to see the building and come
back to take-off within 120 s, or longer above 400 m² of floor, up to 300 s. Depth is `quick` (3 flights per
condition), `standard` (10) or `thorough` (30).

## The verdict

A condition **fails** when more than 10% of its flights crash or more than 20% do not come back. When a door shuts
on the only way back, nobody could have returned, so that flight is shown and counts for neither.

| Verdict | When |
| --- | --- |
| Not ready | Any crash on a calm flight, any everyday condition failed, or less than half of the building seen on calm flights |
| Ready with limits | None of that, but something went wrong at least once. The report lists the limits an operator would have to respect |
| Passed | Every flight that could come back did, in all ten conditions, over at least 60 flights |
| Not proven | Nothing went wrong, in too few flights or conditions to say more |

The report also says in how many buildings it crashed. The conditions share their buildings, so 100 flights at the
standard depth are ten buildings, not 100 separate samples, and one hard building can decide a result. Our
view-first planner shows it: it crashed in 12 of 100 flights of the standard test, seven of them in one building,
one on a calm flight, which makes it not ready. In the 30 buildings of the first [blind round](BLIND_TEST.md) it crashed in 9 of 300, none
of them calm, which makes it ready with limits. Use `thorough` before relying on a close result.

## Why it fails

Each crash is put down to one likely cause, with the measurement behind it: something the lidar did not see or does not look at,
a position estimate that was off, a person or a door, a push from the air, braking too late, or steering into it.
The rules read the last two seconds of the flight and are tried in that order, so a cause is a lead to follow in the
replay, and not proof. A flight that did not come back says whether it came home to the wrong place, was still out
when time ran out, or was shut in.

## Check a report

Flights are [deterministic](DETERMINISM.md): the same version, pilot and seed give the same flight on any machine.
The page works the verdict out again from the flight list whenever it opens a report, and **Fly it again to check**
flies all of them. From the command line:

```bash
npm run crash-test -- --check report.html --pilot my-pilot.ts
```

A shared link holds the whole report but its replays, in the part of the address a browser never sends to a server.
It never holds your pilot's code.

## What the verdict does not say

- **How often your drone would crash in a real building.** The rates compare pilots, drones and conditions in this
  simulator. [Compared with public logs of real flights](FIDELITY.md), it is easier to fly than reality in several
  ways: thrust that does not fall with the battery, motors that answer sooner, range readings with no delay. The
  report names the ones your drone file could switch on and has not. The built-in `crazyflie-21` has all of them on. Real buildings have things this test has not: cables, curtains, smoke, pets, radio loss.
- **That a real flight is safe or allowed.** This is not a certification, and it covers civilian indoor flight only
  ([intended use](INTENDED_USE.md)).
- **How your drone's own firmware behaves.** The test flies your pilot's commands through the simulator's attitude
  control. [Crash-test PX4, ArduPilot or a ROS 2 node](CRASH_TEST_AUTOPILOTS.md) puts your own in the loop.
- **A full position failure.** On the conditions that fly on the drone's own estimate, the pose, the map and the
  distance home that a pilot reads in the sensor frame drift. The small local map and the waypoint inside the
  observation vector still come from the true position, so a pilot that steers only by those is tested more gently.

## Version and seeds

This is `crash-test@1`. Flight *j* of each condition flies seed 360001 + *j*, for every pilot, so two reports can be
compared. The severities and time budget were chosen on seeds 365001 and up and never on the test's own seeds. Do
the same with your pilot: tune it on other buildings, because a pilot tuned on the test's seeds tells you nothing.
The [blind test](BLIND_TEST.md) takes the choice away: it flies pilots in buildings drawn after their code is fixed.
Any change to a condition, a seed or a rule is a new version.

The report file's schema is
[`src/lab/report.schema.json`](https://github.com/alexnieves-cs/frontier-fly/blob/main/src/lab/report.schema.json).
The engine is in `frontier-fly/experimental`: `flyLabFlight`, `judge`, `buildLabReport`, `parseLabReport`,
`reportDocument`.
