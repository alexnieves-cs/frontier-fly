# Same seed, same flight

A flight is a function of its seed. Fly the same task with the same pilot and seed on Linux, macOS or Windows, on
an Intel or an ARM processor, under Node 22, 24 or 26, and you get the same flight: every position, contact,
coverage figure and score, down to the last bit of every number. That is what lets anyone re-score the
[scoreboard](LEADERBOARD.md) on their own machine and get our numbers exactly, not approximately.

## How it is checked

CI's `cross-platform` job ([ci.yml](../.github/workflows/ci.yml)) runs `npm run determinism`
([scripts/determinism/check.ts](../scripts/determinism/check.ts)) on eighteen machines on every pull request and
every push to main:

| | x64 | ARM |
| --- | --- | --- |
| Linux | `ubuntu-latest` | `ubuntu-24.04-arm` |
| macOS | `macos-15-intel` | `macos-latest` (Apple silicon) |
| Windows | `windows-latest` | `windows-11-arm` |

each under Node 22, 24 and 26. On each one it checks four things:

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
4. **The simulator's math.** Fifteen functions of [src/shared/fdlibm.ts](../src/shared/fdlibm.ts) over 20,000
   fixed inputs each.

The job fails on any difference. Its step summary names the flight that moved and the first fields that differ.

It also hashes the engine's own `Math` functions over the same inputs. Those rows never fail the job: they show
where `Math` itself differs between machines, which is the reason the simulator does not use it (next section).

A full local check takes about two and a half minutes:

```sh
npm run determinism            # exits 1 on any difference
npm run determinism -- --quick # env traces and the planner's 39 flights, about a minute
npm run determinism -- --write # re-record the mission, trace and math hashes after an intended change
```

## Why it holds

Nothing a flight computes depends on the machine:

- **Our own transcendental functions.** `Math.sin` is not the same everywhere. V8, the engine in Node and Chrome,
  computes it with fdlibm compiled by each platform's C compiler, and the Linux and macOS builds for ARM fuse
  multiplies and adds into one instruction. That rounds the last bit of a few results differently: of 400 sample
  inputs, one `Math.cos`, one `Math.log1p` and four `Math.tan` results. Usually a planner snaps such a bit away,
  but a pose estimator integrates it, and a flight that branches on it never comes back. The first version of this
  check caught 17 of the 61 flights and 3 of the 9 missions coming out different on Linux ARM, every one of them
  flying on its own pose estimate except one NBVP flight, and one of them finishing with 7 points less sensor
  coverage. So the simulator calls [src/shared/fdlibm.ts](../src/shared/fdlibm.ts) instead: the same fdlibm, ported
  line for line to TypeScript. JavaScript arithmetic is plain IEEE 754 doubles with no fusing in every engine, so
  the port returns the same bits on every processor, and they are the bits V8 returns on x64
  ([tests/unit/fdlibm.test.ts](../tests/unit/fdlibm.test.ts) checks 60,000 inputs per function), so switching
  changed no committed result. It covers `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `tanh`, `exp`,
  `expm1`, `log`, `log1p`, `log10`, `atanh` and `pow` (and `**` with any power but 2). `Math.sqrt`, `Math.hypot`,
  `Math.abs`, `Math.floor`, `Math.min`, `Math.max` and basic arithmetic are exactly rounded, or measured identical,
  everywhere, and stay on `Math`.
- **Physics in WebAssembly.** Collisions and ray casts run in Rapier compiled to WebAssembly, whose floating
  point is IEEE 754 with no fused multiply-add and no extended precision, so x64 and ARM agree.
- **Network inference in fixed order.** The policy's matrix multiply is a hand-written WebAssembly SIMD kernel
  that uses only the exactly rounded f32 operations (no relaxed SIMD), and sums each output in a fixed order.
- **Seeded randomness only.** Every random draw comes from a seeded sfc32 generator (`src/shared/rng.ts`),
  which is integer arithmetic. No flight reads the clock or `Math.random`.

## Limits

- **Node, not browsers.** The check runs the simulator under Node. Since the simulator no longer calls the
  engine's math, a live flight in Chrome, Firefox or Safari should match too, but this job does not fly one in a
  browser. Every published number comes from Node.
- **Simulation code only.** The page code that only draws (`src/ui`, `src/film`, `src/viz`, `src/landing`) still
  calls `Math`, which can move a pixel but not a flight. A pilot submitted to the leaderboard that calls
  `Math.sin` itself is only as portable as `Math.sin`; `src/shared/fdlibm.ts` is there for it to use.
- **A sample, not every flight.** It re-flies 61 of the 16,700 committed test flights, one per task and
  pilot listed above, because flying them all on eighteen machines would take hours. They cover every task,
  airframe, sensor model, fault and hazard on the boards.
- **Node 22, 24 and 26 only.** Node 22 is the oldest version the project supports (`engines` in package.json), and 26 the newest long-term-support release ([SUPPORT.md](SUPPORT.md)).
- **Per flight.** The guarantee is about one flight from one seed. Wall-clock numbers (steps per second, training
  time) differ between machines, as they should.
- **The Python package** drives the same simulator through Node, so it inherits the guarantee wherever Node runs;
  its own tests check its flights against `bench/results` on Linux.
