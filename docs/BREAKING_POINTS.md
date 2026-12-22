# Breaking points: how much a pilot takes before it crashes

The [crash test](CRASH_TEST.md) flies each condition at one strength. Breaking points turn each condition up until the pilot starts
to crash, and report where that is and how sure we are.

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
<!-- generated:breaking:end -->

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
