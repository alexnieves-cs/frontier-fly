# Gate your CI: fail a pull request that makes your planner fly worse

The FrontierFly gate is a GitHub Action for teams that write their own drone planner. On every pull request it
flies your planner on FrontierBench, in simulation, as it is in the pull request and as it was at the base
commit, compares the two flight by flight, and fails the check when the planner got worse. The job summary
says by how much, on which flights, and how to fly them again.

```yaml
# .github/workflows/frontier-fly.yml in your repository
name: FrontierFly gate
on: [pull_request]
permissions:
  contents: read
jobs:
  gate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: alexnieves-cs/frontier-fly@v2
        with:
          experiment: frontier-fly/experiment.json
```

Pin `@v2` to a release tag (or its commit) so that the simulator only changes when you move the pin: a new
frontier-fly release can fly the same pilot differently. The Action and its inputs are **experimental**
([API.md](API.md)): the [API report](../api/frontier-fly.api.md) lists them, and a change to them is announced
in the changelog.

Simulation only, civilian use only ([INTENDED_USE.md](INTENDED_USE.md)). A green gate says your planner did not
get worse on these simulated buildings; it does not say it is safe to fly.

## What goes in your repository

[`tests/fixtures/gate-team/`](../tests/fixtures/gate-team) is a complete example, and frontier-fly's own CI runs
the Action on it end to end on every pull request:

```text
planner/pilot.ts                    your pilot (or pilot.py), written to docs/PILOTS.md
planner/tuning.ts                   whatever else your pilot imports
frontier-fly/experiment.json        what to fly, and the gate's rules
.github/workflows/frontier-fly.yml  the workflow above
```

**The pilot** is a [pilot file](PILOTS.md): `pilot.ts` default-exporting a factory, or `pilot.py` defining
`make_pilot()`. A TypeScript pilot imports frontier-fly by its package name, as the example does:

```ts
import { plannerPilot } from 'frontier-fly/experimental';
import type { BenchPilotFactory } from 'frontier-fly';
```

The Action resolves those imports against the frontier-fly it runs, so your repository does not need to install
frontier-fly itself (install the [SDK](SDK.md) if you want your editor to type-check them). A Python pilot gets
`frontierfly` the same way; the Action sets up Python, numpy and gymnasium when the experiment names a `.py`
pilot. Pilots run in the bench's sandbox, as leaderboard entries do.

**The experiment file** is a [sweep experiment](SWEEPS.md) with a `gate` block:

```json
{
  "$schema": "https://raw.githubusercontent.com/alexnieves-cs/frontier-fly/main/src/sweep/experiment.schema.json",
  "schemaVersion": 1,
  "name": "team-planner",
  "track": "hard",
  "seeds": { "split": "dev", "limit": 10 },
  "pilots": ["../planner/pilot.ts"],
  "configs": [
    { "name": "default" },
    { "name": "windy", "set": { "world": { "windMps": 3 } } }
  ],
  "gate": { "maxDrop": 0.02, "maxCrashRise": 0 }
}
```

Every config is gated on its own, so the example fails a change that holds up on the default airframe but falls
apart in wind. Paths are relative to the experiment file. Drone files ([DRONES.md](DRONES.md)) work as in any
sweep.

## How it decides

1. It flies the pilot under test on every config, task and seed of the experiment.
2. It checks out the base commit next to it (the pull request's base, or the previous commit on a push) and
   flies the experiment as it was there, with the pilot as it was there.
3. It pairs the flights (the same config, task, seed and plan) and applies the rules to each config.

Every flight is deterministic. A pull request that does not change how the drone flies (a refactor, a comment,
a faster implementation of the same thing) scores a difference of exactly zero, so the gate never fails on noise
between runs and never needs retries. What it cannot remove is the choice of seeds: ten seeds of each task are
a sample of the buildings your planner meets. That is why the summary shows a 95% bootstrap interval on the
difference, and why a change that only just passes or fails is worth flying on more seeds.

The score is the one the [scoreboard](LEADERBOARD.md) ranks by on that track: what the camera saw, or the
overwatch, integrity or (on `v3`) flown-coverage score, averaged over each task's flights and then over tasks.

| Rule (`gate` block) | Action input | Default | Fails when |
| --- | --- | --- | --- |
| `maxDrop` | `max-drop` | `0.02` | the paired score difference is below −maxDrop (0.02 = 2 points on a 0 to 100% score) |
| `maxTaskDrop` | `max-task-drop` | none | any one task's paired difference is below −maxTaskDrop |
| `maxCrashRise` | `max-crash-rise` | `0` | more of the paired flights crash than did at the baseline, by more than this |
| `minScore` | `min-score` | none | the pilot scores under this, whatever the baseline |
| `maxCrashRate` | `max-crash-rate` | none | more than this share of the pilot's flights crash, whatever the baseline |

An input overrides the `gate` block. The first two rows and `maxCrashRise` need a baseline; the last two apply
even without one.

## What it compares with

`against` (in the `gate` block, or the `against` input) picks the baseline:

| `against` | Baseline |
| --- | --- |
| `base` (default) | The same pilot at the base commit, flown by this run. |
| a pilot of the experiment, such as `planner` | That pilot, flown in the same run: a floor, such as "never more than 2 points behind frontier-fly's planner". Add it to `pilots` too. |
| a `flights.jsonl` file or sweep folder | Flights saved from an earlier `npm run sweep`, relative to the experiment file. |
| `none` | Nothing: only `minScore` and `maxCrashRate` apply. |

When the experiment file did not exist at the base commit (the pull request that adds the gate), there is
nothing to compare with yet: the gate passes with a note, and later pull requests are compared with it. When
the experiment itself changed (other seeds or tasks), only the flights both sides flew are compared, and the
summary says how many could not be. When the baseline cannot fly at all (a broken base commit), the gate says
so and applies only the rules on the pilot alone, so a pull request that fixes the break is not blocked.

## What it reports

- **The job summary**: pass or fail and why, a row per config (score, baseline, difference with its interval,
  flights better and worse, crashes), every rule, and the ten flights that changed most.
- **An artifact** (`frontier-fly-gate`): `gate.md`, `gate.json` (the whole verdict), `gate.junit.xml` (a test
  case per rule and config, for test-report actions), and the [sweep reports](SWEEPS.md) and flights of both
  sides (`candidate/`, `baseline/`).
- **Outputs** for later steps: `verdict` (`pass` or `fail`), `score`, `baseline-score` and `diff` (first config,
  0 to 1), `report` and `out` (paths).

The step fails when the gate fails, unless `fail: false` (report only). It exits 2 without flying when the
experiment file is wrong, and names the field.

## Every input

| Input | Default | |
| --- | --- | --- |
| `experiment` | (required) | The experiment file, relative to `working-directory` |
| `against` | the `gate` block's, else `base` | See above |
| `base-ref` | the pull request's base, or the commit before a push | The commit `base` means; fetched if the checkout does not have it |
| `pilot` | the `gate` block's, else the first pilot file | The pilot under test, as `pilots` lists it |
| `max-drop`, `max-task-drop`, `max-crash-rise`, `min-score`, `max-crash-rate` | the `gate` block's | The rules above |
| `jobs` | one per core | Flights at once |
| `working-directory` | the workspace | Your repository's root |
| `python` | `auto` | Set up Python for `pilot.py` files: `auto`, `true` or `false` |
| `upload-artifact`, `artifact-name` | `true`, `frontier-fly-gate` | The artifact |
| `fail` | `true` | Fail the step when the gate fails |

The default checkout (`actions/checkout`, depth 1) is enough: the gate fetches the base commit itself.

## The reusable workflow

If you would rather not write the job, call the reusable workflow; it checks out your repository and
frontier-fly and runs the Action:

```yaml
jobs:
  frontier-fly:
    uses: alexnieves-cs/frontier-fly/.github/workflows/gate.yml@v2
    with:
      experiment: frontier-fly/experiment.json
      frontier-fly-ref: v2   # keep it the same as the tag in `uses:`
```

It takes the Action's inputs plus `frontier-fly-ref`, `runs-on` and `timeout-minutes`, and gives the `verdict`
and `diff` outputs.

## Run it on your machine

From a frontier-fly checkout (`npm ci` once):

```bash
npm run gate -- ../my-planner/frontier-fly/experiment.json --base-ref origin/main
npm run gate -- ../my-planner/frontier-fly/experiment.json --against planner --min-score 0.5
```

It takes the same rules as options (`--max-drop`, `--against`, `--pilot`, ...; `--help` lists them), writes the
same files to `sweeps/<name>-gate/` (or `--out`), prints PASS or FAIL, and exits 0 when the gate passes, 1 when
it fails and 2 on a usage problem. Flights already flown in the output folder are reused when nothing about
them changed, so a second run after a small edit only flies one side.

## How long it takes

The gate flies every flight twice, once for each side. The 1,000-flight sweep in [SWEEPS.md](SWEEPS.md) took
305 s on four cores, about 1.2 CPU seconds a flight, so one config with ten dev seeds of each Hard task (50
flights a side) flies in about a minute on a standard four-core runner, after about a minute of setup. The
example (three sprint flights a side) gates in under 10 seconds. Tune on `dev` seeds or a seed block of your own, as for any
sweep.
