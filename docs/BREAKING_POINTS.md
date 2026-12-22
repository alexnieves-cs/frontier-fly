# Breaking points: how much a pilot takes before it crashes

The [crash test](CRASH_TEST.md) flies each condition at one strength. Breaking points turn each condition up until the pilot starts
to crash, and report where that is and how sure we are.

On the [crash test page](https://alexnieves-cs.github.io/frontier-fly/lab.html), run a test, then choose a condition under *How much it takes
before it crashes*. The limit goes into the report, its link and its file. The command line and the GitHub Action do the same:

```bash
npm run crash-test -- --pilot my-pilot.ts --breaking weak-motor,draught   # a crash test report with two limits in it
```

From Python, `lab.crash_test(MyPilot, breaking=["weak-motor", "draught"])` finds the same limits and `report.breaking` holds them
([python/README.md](../python/README.md#crash-test)).

To find limits on their own, without a crash test:

```bash
npm run breaking -- planner-view                                  # a built-in pilot, all nine conditions
npm run breaking -- my-pilot.py --only draught,people             # your own pilot, two of them
npm run breaking -- my-pilot.ts --drone my-drone.json --flights 100
```

A pilot is a built-in one or a `pilot.ts` or `pilot.py` file ([PILOTS.md](PILOTS.md)). The command writes
`breaking.json`, and picks up where it left off if it is stopped. All nine conditions take up to 7,000 flights,
about an hour on four cores; `--only` and `--flights` cut that down.

Simulation only. A limit here is a limit on generated buildings with this drone model, not a wind or fault rating for
a real aircraft ([INTENDED_USE.md](INTENDED_USE.md)).

## The built-in pilots

"About" is the best guess of where more than 10% of flights crash. The range runs from the strongest level shown to
hold to the weakest level shown to break. The standard column is where the crash test itself flies.

<!-- generated:breaking:start -->
| Condition | Standard | Sensor-only planner, view first | Greedy information gain (Gonzalez-Banos & Latombe 2002) | Nearest frontier (Yamauchi 1997) | Lidar wall-follower |
| --- | --- | --- | --- | --- | --- |
| Lights off | 5% | **about 76.8%** (holds at 75, breaks by 85) | **about 7%** (not shown to hold, breaks by 15) | **about 5%** (not shown to hold, breaks by 10) | **about 54.7%** (holds at 40, breaks by 65) |
| Draught | 1.5 m/s | **about 4.5 m/s** (holds at 2.8, breaks by 6.5) | **about 1.6 m/s** (holds at 1, breaks by 3.5) | at the limit without it (11 of 100), breaks by 2.8 m/s | **about 10.3 m/s** (holds at 7.5, breaks by 12) |
| People walking | 3 people | (holds at 5, not shown to break) | **about 7.1 people** (holds at 3, breaks by 16) | at the limit without it (11 of 100) | (holds at 7, not shown to break) |
| Doors closing | 3 doors | none found up to 8 doors | not shown either way | at the limit without it (11 of 100) | none found up to 8 doors |
| Own position | 1x | **about 3.2x** (holds at 1, breaks by 4.5) | **about 0.9x** (not shown to hold, breaks by 3.5) | at the limit without it (11 of 100), breaks by 3.5x | none found up to 10x |
| Lidar sector fails | 90 deg | **about 115 deg** (holds at 90, breaks by 140) | at the limit without it (12 of 100), breaks by 35 deg | at the limit without it (11 of 100), breaks by 80 deg | **about 50 deg** (not shown to hold, breaks by 90) |
| Flow sensor fails | 90 s | none found up to 120 s | at the limit without it (12 of 100), breaks by 120 s | at the limit without it (11 of 100) | none found up to 120 s |
| Weak motor | 25% | **about 14.2%** (holds at 7.5, breaks by 25) | **about 4.7%** (not shown to hold, breaks by 15) | at the limit without it (11 of 100), breaks by 20% | **about 22.8%** (holds at 15, breaks by 32.5) |
| Bad day | 1x | **about 2.4x** (holds at 1, breaks by 3.3) | crashes without it (17 of 100) | at the limit without it (13 of 100), breaks by 0.3x | **about 3.4x** (holds at 1, breaks by 4) |
<!-- generated:breaking:end -->

How to read it:

- The view-first planner holds at the standard strength everywhere except the weak motor. It breaks at about 14% of one motor's
  thrust lost, well short of the test's 25%.
- "None found" is about crashes only. After optical flow is lost the view-first planner does not crash, but more than 20% of its
  flights end away from take-off.
- The wall-follower rarely crashes because it does little: it fails to come back from 96 of 100 flights with nothing wrong. A high
  limit means nothing for a pilot that does not do the job, so read the limits beside the [crash test](CRASH_TEST.md) report.
- Greedy information gain and nearest frontier already crash in 5% and 11% of flights with nothing wrong, so most of their limits
  sit at or near zero.

## How a limit is found

1. **Scout.** Six flights at each step of the scale, upwards, until half of them crash. This only picks which levels
   are worth measuring for this pilot.
2. **Measure.** 100 flights at six levels across that range, at zero and at the crash test's own strength, on the same
   100 buildings every time. These buildings are not the scout's, so choosing the levels cannot flatter the answer.
3. **Decide.** A level *holds* when its flights show, at 95%, that fewer than 10% crash: at most 4 of 100. It *breaks*
   when they show that more than 10% do: at least 16 of 100. In between, the flights do not say. A claim also needs every
   measured level below it to hold, or every level above it to break, which keeps each end of the range at 95% however
   many levels are tried.

10% is the crash share at which the crash test fails a condition. The method assumes that more of a condition never
helps a pilot. Fewer than 29 flights per level can never show that a level holds, even with no crash.

A pilot can also avoid crashing by no longer doing its job. The report says when more than 20% of flights do not come
back, or less than half the building is seen. A flight that a door shut in, with no way home, counts against nothing,
as in the [crash test](CRASH_TEST.md).

## What each scale means

| Condition | What is turned up |
| --- | --- |
| Lights off | Lidar returns lost at random in the dark. The standard test loses 5% |
| Draught | Steady wind, from a direction drawn per building |
| People walking | People on loops through the rooms, at 1.0 to 1.4 m/s. They stop for the drone |
| Doors closing | Doors that may swing shut. A building with fewer doors that can close shuts fewer |
| Own position | Every noise, bias and scale error of the position sensors, multiplied together |
| Lidar sector fails | Width of the blind sector, from 15 to 45 s into the flight |
| Flow sensor fails | Seconds flown after optical flow is lost, to the end of a 120 s flight |
| Weak motor | Thrust lost on one motor for the whole flight |
| Bad day | The draught and the people scaled together, always in the dark on the drone's own position |

The engine is `src/lab/breaking.ts`, plain data in and out. The file format is `src/lab/breaking.schema.json`; opening
a file works every limit out again from its flight counts. The table above comes from
[breaking-points.json](breaking-points.json), made by `scripts/study/breaking-study.ts`.
