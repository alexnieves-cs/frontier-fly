# Standard outputs: CSV, JSON Lines, JUnit and MCAP

frontier-fly writes its results in formats other tools already read, so a flight or a score goes straight
into a notebook, a CI dashboard or a robotics log viewer without a converter of your own.

| You want | Format | Write it with | Schema |
| --- | --- | --- | --- |
| One row per flight in pandas, R, DuckDB or a spreadsheet | CSV | `bench --csv`, `convert --csv` | [flight.schema.json](../src/formats/flight.schema.json) (columns below) |
| The same rows, nesting kept | JSON Lines | `bench --jsonl`, `convert --jsonl` | [flight.schema.json](../src/formats/flight.schema.json) |
| A test report your CI shows (GitHub, GitLab, Jenkins, Azure, CircleCI, Buildkite) | JUnit XML | `bench --junit`, `convert --junit` | [junit.xsd](../src/formats/junit.xsd) |
| A whole run: summary, task table and every flight | JSON | `bench --out` | [bench-result.schema.json](../src/formats/bench-result.schema.json) |
| To watch a flight in Foxglove: pose, lidar, the building, the log | MCAP | `bench --mcap <dir>`, `mission --mcap <file>` | channels below |

Every format reads back to what was written. CI converts every committed result in `bench/results/`
(more than 230 files, over 31,000 flights) to CSV and JSON Lines and reads them back bit for bit, validates
each result and each flight against its schema, validates the JUnit reports against the XSD with `xmllint`,
and checks sample flight logs with the official MCAP tool (`mcap doctor`). The tests are in
[tests/unit/formats.test.ts](../tests/unit/formats.test.ts).

The CSV, JSON Lines, JUnit and result JSON formats are **stable** ([API.md](API.md)): their fields keep their
names and meanings for the whole major version, and new fields are only ever added as optional ones. The MCAP
channel layout is **experimental** while the ROS 2 bridge is built on it.

## Quick start

```bash
# Score a pilot and get every output at once.
frontier-fly bench --track hard --pilot planner-view --split test \
  --out run.json --csv flights.csv --jsonl flights.jsonl --junit report.xml

# Turn results you already have into one table (all of bench/results/hard, say).
frontier-fly convert --in bench/results/hard/planner-view.json,bench/results/hard/nbvp.json --csv hard.csv
frontier-fly convert --in run.json > flights.csv        # no output named: CSV on stdout

# Record the flights to open in Foxglove (one file per flight).
frontier-fly bench --track hard --pilot planner-view --split test --tasks large --limit 3 --mcap logs/
frontier-fly mission --scenario cabin-day --mcap cabin.mcap
```

```python
import pandas as pd
flights = pd.read_csv("flights.csv")                      # or pd.read_json("flights.jsonl", lines=True)
flights.groupby(["pilot", "task"])["camera.footprint"].mean()
```

From TypeScript the same functions are in the stable API: `flightRecords`, `flightsToCsv`, `parseFlightsCsv`,
`flightsToJsonl`, `parseFlightsJsonl`, `resultToJunit` and `parseJunit` from `frontier-fly`; the MCAP writer and
reader (`recordBenchFlight`, `missionFlightLog`, `writeFlightLog`, `readFlightLog`) from
`frontier-fly/experimental`.

## Flights as CSV and JSON Lines

One record per flight. The first five fields say where it came from; the rest are the flight's own fields
exactly as the result file's `episodes` array holds them.

| Field | What |
| --- | --- |
| `pilot` | The result's `source`: `baseline:planner-view`, `entry:<your id>`, or a study's own tag |
| `track` | `hard`, `return`, `drift`, `sensor`, `drift-hard`, `overwatch`, `integrity` or `dynamic` (the scoreboard tracks); `v3` or `v2` for the legacy tasks; `team` for the drone-team bench |
| `split` | `dev` or `test` (or a study's own split) |
| `task`, `seed` | The task id (`frontier-fly list` names them) and the world seed: together they name the flight |
| `plan`, `drone` | The real floor plan flown (legacy `apartments`), and the drone when it was not the default airframe |
| `coverage`, `collisions`, `crashed`, `energyWh`, `halfS`, `steps` | Flown coverage (0 to 1), contact steps, whether the crash rule ended the flight, energy in Wh, seconds to half coverage (or null), steps flown at 20 per second |
| `footprint`, `area.flown`, `area.footprint`, `footprintHalfS` | The 3 m sensor-footprint coverage, the areas under the two coverage curves, seconds to half footprint |
| `camera.*` | Scoreboard tracks: what the forward camera saw (`camera.footprint` is the score the board ranks), its curve area and half time |
| `returned` | Return tasks: the drone ended within 1.5 m of take-off without a crash |
| `drift.*` | Drift tasks: horizontal pose-estimate error in metres (mean, max, final), lost ticks, loop-closure counts |
| `watch.*` | Overwatch tasks: share of the flight with the person in view (`watch.score`), time to find, losses |
| `integrity.*` | Integrity tasks: the integrity score, availability, hazardously misleading rate |
| `dynamic.*` | Dynamic-hazard tasks: people, doors and close passes |

A field a task does not measure is absent. Every field's type and range is in
[flight.schema.json](../src/formats/flight.schema.json).

**JSON Lines** writes one JSON object per line, nesting kept (`"camera": {"footprint": 0.88, ...}`), keys in
the result file's order.

**CSV** follows RFC 4180: comma-separated, a header row, `\n` line ends, double quotes around a cell that holds
a comma, a quote or a line break. Nested fields become dotted column names (`camera.footprint`,
`drift.loop.closures`). Columns come in a fixed order (`FLIGHT_COLUMNS` in
[src/formats/flights.ts](../src/formats/flights.ts), also in the API report): the five tags, `plan`, `drone`,
then the flight's fields as in the table above; a file has only the columns its flights use, and a field added
in a later release goes after the known ones. Cells:

- an **empty** cell is a field the flight does not have; the word **`null`** is a field that is null (a half time
  never reached). pandas reads both as NaN.
- numbers are written in the shortest form that reads back to the same double, so nothing is rounded.
- `true` and `false` are booleans. Text that would read as a number, a boolean or null is quoted, and the text
  columns (`pilot`, `track`, `split`, `task`, `plan`, `drone`) always read back as text.

## Results as JSON

The result file is what `frontier-fly bench --out`, `npm run bench:hard` and `npm run bench:score` write and
what `bench/results/` holds: the benchmark and its version (`hard` with an optional `track`, `bench`, or
`teamBench`), the pilot's `name` and `source`, the `split`, the `commit` it was flown at, the `taskDefs`, the
run's summary (`score`, `cameraScore`, `safeShare`, `crashShare`, per-task `tasks` with 95% intervals) and the
`episodes`. [bench-result.schema.json](../src/formats/bench-result.schema.json) specifies it, and every committed
result validates against it. Results saved by any earlier release still load and convert.

## Test reports as JUnit XML

`--junit report.xml` writes one test suite per pilot, track and task, and one test case per flight:

From `frontier-fly convert --in bench/results/hard-return/nbvp.json --junit report.xml` (first flight shown):

```xml
<testsuites name="FrontierBench return" tests="120" failures="22" errors="0" skipped="0" time="7738.85">
  <testsuite name="baseline:nbvp / return / return-large-quad" tests="30" failures="10" errors="0" skipped="0" time="2886.35">
    <properties>
      <property name="pilot" value="baseline:nbvp"/>
      <property name="track" value="return"/>
      <property name="split" value="test"/>
      <property name="task" value="return-large-quad"/>
      <property name="meanScore" value="0.3137106938333771"/>
      <property name="frontierFly" value="1.5.0"/>
    </properties>
    <testcase name="seed 97001" classname="frontierbench.return.return-large-quad" time="32.55">
      <failure type="crash no-return" message="crashed (a contact faster than the crash speed ended the flight); did not end within the home radius"/>
      <system-out>score 0, coverage 0.039739884393063585, collisions 1, energyWh 1.0801199271985087, steps 651</system-out>
    </testcase>
    ...
  </testsuite>
  ...
</testsuites>
```

- A flight **fails** when it crashed (`crash`), when a return task's drone did not get home (`no-return`), and,
  with `--fail-below <x>`, when its score is under `x` (`below-threshold`). The failure's `type` lists every
  reason that applies.
- A flight's **score** is what its track ranks: `watch.score` on overwatch, `integrity.score` on integrity,
  `camera.footprint` on the other scoreboard tracks, flown coverage on the legacy and team benches.
- `time` is the flight's simulated duration in seconds (steps / 20), not wall time.
- The exit code does not change with failures: the report is for your CI's test view. Gating a build on a
  score is the job of the coming GitHub Action.

[junit.xsd](../src/formats/junit.xsd) specifies the exact elements and attributes; it is the subset every CI
system above reads.

## Flight logs as MCAP

[MCAP](https://mcap.dev) is the log container Foxglove and the ROS 2 tooling read. `bench --mcap <dir>` records
every flight of the run (one file each, `<track>-<task>-<seed>.mcap`, about 2 MB per two-minute flight) and
`mission --mcap <file>` records a whole woods-to-building mission. Open a file in Foxglove (app or
[app.foxglove.dev](https://app.foxglove.dev)) with *Open local file*; the 3D panel shows the building, the drone
and its lidar scan with no setup.

Every channel is JSON with a JSON Schema. The robot-facing ones use Foxglove's well-known schemas:

| Topic | Schema | Rate | What |
| --- | --- | --- | --- |
| `/tf` | `foxglove.FrameTransform` | 10 Hz bench, 2 Hz mission | `world` to `base_link`: the drone's pose |
| `/pose` | `foxglove.PoseInFrame` | same | The same pose, in `world` |
| `/path` | `foxglove.PosesInFrame` | once, at take-off | The whole flown path |
| `/scan` | `foxglove.LaserScan` | 10 Hz, bench flights | The 32-ray horizontal lidar in `base_link`, metres; 8 m is a miss or dropout |
| `/scene` | `foxglove.SceneUpdate` | once, at take-off | The building: wall runs as boxes (glass translucent, shut doors brown, mirrors pale) and furniture |
| `/state` | `frontierfly.FlightState` | with the pose | Position, velocity, horizontal speed, heading, the mission phase or the task's running score: plot-friendly numbers |
| `/log` | `foxglove.Log` | events | The mission log; contacts as warnings; a crash as an error; the verdict at the end |

- **Frames** are ROS-style. `world` is the simulator frame: x east, y north, z up, metres, origin at the
  building's corner on bench flights and at the map origin on missions. `base_link` is the drone, x forward.
- **Time** is simulated seconds since take-off: log time 0 is take-off (Foxglove shows it as 1970-01-01).
- Mission logs hold positions only: the mission runner records no attitude, so `base_link` keeps the world's
  orientation there.
- **Metadata**: a record named `frontier-fly` with the flight log version, the kind (`bench-flight` or
  `mission`), track, task, seed, pilot, split and frontier-fly version; bench flights add `episode`, the
  flight's scored fields, so a log carries its own verdict.
- The file is chunked and indexed, and its bytes are deterministic: the same flight writes the same file on any
  machine.
- Recording reads the drone's state before each step and changes nothing about a flight: a recorded flight's
  episode equals the published one (tested).

To check a file with the official tool: `mcap doctor flight.mcap` and `mcap info flight.mcap`
([mcap CLI](https://mcap.dev/guides/cli)).
