# Add a sensor

A pilot sees two things each step: the 1088-float observation and the sensor frame ([PILOTS.md](PILOTS.md#the-contract)).
A new sensor reaches pilots as a new **optional field of the sensor frame**, filled in on the tasks that have
the sensor. That route never touches the observation, so the shipped checkpoints, every committed score and
every existing pilot keep working, and it is an addition, not a breaking change, under the
[API contract](API.md#what-counts-as-breaking).

The worked example to copy is the overwatch camera's `person` field: absent on every task but the overwatch
ones, where it carries the camera's sighting of the lost person (or `null` when nobody is in view).

Before you start, open an issue that says what the sensor measures, which real part it stands for and which
track will score it. The [benchmark rule](../CONTRIBUTING.md#the-benchmark-rule) applies: a sensor lands with
a scored track that shows what it is worth.

## 1. Model the sensor

The simulator code is headless: no DOM and no Three.js under `src/sim`, `src/gen`, `src/shared` and `src/rl`
(ESLint enforces it). Put the model beside the ones it resembles:

| Like | Where |
| --- | --- |
| A range sensor (lidar rays, range finders, smoke and mirror returns) | [`src/sim/sensors.ts`](../src/sim/sensors.ts) |
| Noise, dropout and latency on a sensor | [`src/sim/dynamics/noise.ts`](../src/sim/dynamics/noise.ts) |
| A camera detection | [`src/perception/`](../src/perception) and [`src/bench/overwatch.ts`](../src/bench/overwatch.ts) |
| A pose estimate and its health | [`src/loc/`](../src/loc) and [`src/bench/drift.ts`](../src/bench/drift.ts) |

Two rules keep every flight reproducible ([DETERMINISM.md](DETERMINISM.md)):

- Draw randomness only from `RNG` in [`src/shared/rng.ts`](../src/shared/rng.ts), seeded from the flight's seed
  with a label of your own (`new RNG(seed, 'my-sensor')`), so it does not shift any other sensor's draws.
- Use `src/shared/fdlibm.ts` for `sin`, `cos`, `atan2`, `exp`, `log` and `pow`, never `Math`: those differ in
  the last bit between processors, and CI's same-flight check runs on six of them.

A sensor must never read the floor plan or the true pose unless the real part would measure it. The frame's
doc comment says so: "nothing here comes from the building's floor plan".

## 2. Add the field to the frame

| What | File |
| --- | --- |
| The TypeScript field, optional, with a doc comment saying which tasks fill it | `SensorFrame` in [`src/sim/sensorPlanner.ts`](../src/sim/sensorPlanner.ts) |
| Filling it in on the tasks that have the sensor | `decorate()` in [`src/bench/run.ts`](../src/bench/run.ts) (as `person` is), or the task's own frame builder (as `health` is, in `src/bench/drift.ts`) |
| The task flag, if only some tasks have it | `BenchTask` in [`src/bench/tasks.ts`](../src/bench/tasks.ts) |

## 3. Carry it to sandboxed and Python pilots

Leaderboard pilots run in a sandbox and Python pilots in their own process, so the field also has to cross that
boundary. Follow `person` through each of these:

| What | File |
| --- | --- |
| Slots in the shared metadata block (`META`; keep `META_LEN` big enough) and the copy each step | [`scripts/bench/sandbox.ts`](../scripts/bench/sandbox.ts) |
| Reading it back in a TypeScript pilot's worker | [`scripts/bench/pilot-worker.mjs`](../scripts/bench/pilot-worker.mjs) |
| Reading it back for a Python pilot | `_host.py` in [`python/frontierfly/`](../python/frontierfly) |
| The Python field on `SensorFrame`, defaulting to `None` | [`python/frontierfly/pilot.py`](../python/frontierfly/pilot.py) |
| The Gymnasium env's frame (`env.pilot_frame()`) | [`scripts/py/server.ts`](../scripts/py/server.ts) and [`python/frontierfly/env.py`](../python/frontierfly/env.py) |
| The table of frame fields, and the wire format | [PILOTS.md](PILOTS.md) |

`tests/unit/benchSandbox*.test.ts` and `python/tests/test_pilot.py` check that a pilot in the sandbox and in
Python sees the same frame as one in the scorer's process. Add your field to those checks.

## 4. Update the API report

```bash
npm run api:report    # adds your field to api/frontier-fly.api.md
npm run api:check
```

A new optional field shows up as an added line, which CI's `api` job passes. If you made any existing field
required or changed its type, that is a breaking change: see [API.md](API.md#changing-the-api).

## 5. Score it

Show what the sensor is worth on a track that needs it: a pilot that reads the new field against the same pilot
without it, on the track's dev split first and the test split once ([LEADERBOARD.md](LEADERBOARD.md)). A new
track gets its own dev and test seed blocks; ask for free blocks in your issue, because the project keeps a
ledger of which seeds have been used and test seeds are never reused. Put both numbers in the pull request,
including when the sensor does not help.

Then run the checks in [your first contribution](FIRST_CONTRIBUTION.md#4-run-the-checks) and open the pull
request.
