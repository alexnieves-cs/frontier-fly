# Same seed, same flight

A flight is a function of its seed. Fly the same task with the same pilot and seed on Linux, macOS or Windows, on
an Intel or an ARM processor, under Node 22 or Node 24, and you get the same flight: every position, contact,
coverage figure and score, down to the last bit of every number. That is what lets anyone re-score the
[scoreboard](LEADERBOARD.md) on their own machine and get our numbers exactly, not approximately.

## How it is checked

CI's `cross-platform` job ([ci.yml](../.github/workflows/ci.yml)) runs `npm run determinism`
([scripts/determinism/check.ts](../scripts/determinism/check.ts)) on twelve machines on every pull request and
every push to main:

| | x64 | ARM |
| --- | --- | --- |
| Linux | `ubuntu-latest` | `ubuntu-24.04-arm` |
| macOS | `macos-15-intel` | `macos-latest` (Apple silicon) |
| Windows | `windows-latest` | `windows-11-arm` |

each under Node 22 and Node 24. On each one it checks three things:

1. **Scoreboard flights.** The first test flight of every task is flown again and compared field by field with
   its record in `bench/results`, the files the scoreboard is built from. That is 61 flights: the view-first
   planner on every task of the main board and of all eight FrontierBench Hard tracks, the shipped neural policy on
   the main board, and the learned explorer, NBVP and greedy information gain on the Hard track. Numbers must be
   the same double, not merely close. These records were written on Linux when each result was scored, and are
   never re-recorded by this check: if one moves, the scoreboard moved.
2. **Whole missions.** Each of the three mission scenarios is flown with the neural policy, the planner, and the
   planner on the quadrotor on its own pose estimate, and the full run record (track, log, contacts, outcome) is
   hashed. Nine hashes, compared with [tests/fixtures/platform-fingerprints.json](../tests/fixtures/platform-fingerprints.json).
3. **Raw simulator steps.** Five seeded action streams through the training env (observations, rewards, episode
   ends, coverage), from one room to multi-floor buildings and the quadrotor with sensor noise and latency.

The job fails on any difference. Its step summary names the flight that moved and the first fields that differ.

It also hashes 22 `Math` functions over 20,000 fixed inputs each. Those rows never fail the job; they are there
so that if a flight ever moves on one platform, the summary already says which function behaves differently there.

A full local check takes about two and a half minutes:

```sh
npm run determinism            # exits 1 on any difference
npm run determinism -- --quick # env traces and the planner's 39 flights, about a minute
npm run determinism -- --write # re-record the mission and trace hashes after an intended change
```

## Why it holds

Nothing a flight computes depends on the machine:

- **No system math library.** V8, the JavaScript engine in Node, carries its own port of fdlibm for `Math.sin`,
  `Math.exp`, `Math.pow` and the rest, and uses it on every operating system and processor. Basic arithmetic and
  `Math.sqrt` are exactly rounded IEEE 754 everywhere.
- **Physics in WebAssembly.** Collisions and ray casts run in Rapier compiled to WebAssembly, whose floating
  point is IEEE 754 with no fused multiply-add and no extended precision, so x64 and ARM agree.
- **Network inference in fixed order.** The policy's matrix multiply is a hand-written WebAssembly SIMD kernel
  that uses only the exactly rounded f32 operations (no relaxed SIMD), and sums each output in a fixed order.
- **Seeded randomness only.** Every random draw comes from a seeded sfc32 generator (`src/shared/rng.ts`),
  which is integer arithmetic. No flight reads the clock or `Math.random`.

## Limits

- **Node, not browsers.** The check runs the simulator under Node. Chrome and Edge use the same V8 engine and
  should agree, but this job does not run them. Firefox and Safari have their own engines and their own `Math`
  implementations, so a live flight on the site in those browsers can differ in the last bits and then diverge.
  Every published number comes from Node, so the scoreboard is unaffected.
- **A sample, not every flight.** It re-flies 61 of the 16,700 committed test flights, one per task and
  pilot listed above, because flying them all on twelve machines would take hours. They cover every task,
  airframe, sensor model, fault and hazard on the boards.
- **Node 22 and 24 only.** Node 22 is the oldest version the project supports (`engines` in package.json). A
  future V8 could change a `Math` function; the math rows are there to catch that the day it happens.
- **Per flight.** The guarantee is about one flight from one seed. Wall-clock numbers (steps per second, training
  time) differ between machines, as they should.
- **The Python package** drives the same simulator through Node, so it inherits the guarantee wherever Node runs;
  its own tests check its flights against `bench/results` on Linux.
