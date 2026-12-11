<!-- tutorial: needs=checkout timeout=900 -->
# Gate your CI

Make your repository refuse a pull request that makes your drone planner fly worse. You set up a small planner
repository with an experiment file, run the gate on your machine twice (once on a change that flies the same,
once on one that does not) and read its verdict, then add the GitHub Actions workflow that runs the same gate on
every pull request.

You need git, Node.js 22 or newer and a frontier-fly checkout to run the gate locally; on GitHub, the Action
brings its own. [GATE.md](../GATE.md) is the reference for every rule and input. Simulation only: a green gate
says your planner did not get worse on these simulated buildings, not that it is safe to fly
([INTENDED_USE.md](../INTENDED_USE.md)).

## 1. Get frontier-fly

The gate runs from a frontier-fly checkout, next to the repository it gates. In an empty folder:

```bash skip
git clone https://github.com/alexnieves-cs/frontier-fly
(cd frontier-fly && npm ci)
```

(In CI, this tutorial runs with a copy of the commit under test in `frontier-fly/` instead.)

## 2. Make a planner repository

Your planner, as FrontierBench flies it, is a [pilot](../PILOTS.md): a file that default-exports a factory
(`pilot.ts`) or defines `make_pilot()` (`pilot.py`). Here it is frontier-fly's own frontier planner with your
cruise speed, which stands in for the code your team works on. It imports frontier-fly by its package name, as
code outside the frontier-fly repository does; the gate resolves that import to the checkout that runs it.

```bash
mkdir -p my-planner/planner my-planner/frontier-fly
cd my-planner
git init -q -b main
```

```ts file=planner/tuning.ts
// The number a pull request is most likely to change.
export const CRUISE_MPS = 1.6;
```

```ts file=planner/pilot.ts
import { plannerPilot } from 'frontier-fly/experimental';
import type { BenchPilotFactory } from 'frontier-fly';
import { CRUISE_MPS } from './tuning';

const factory: BenchPilotFactory = () => plannerPilot(`Our planner (${CRUISE_MPS} m/s)`, { speed: CRUISE_MPS });
export default factory;
```

The **experiment file** says what to fly and what counts as worse. This one flies four dev seeds of two tasks
of the [Hard track](../LEADERBOARD.md#frontierbench-hard) (`large`, 40 × 40 m buildings in 120 s, and `sprint`,
30 s to see as much as possible) and fails a change whose score drops by more than 2 points or that crashes on
a flight that did not crash before. Save it as `frontier-fly/experiment.json` in your repository:

```json file=frontier-fly/experiment.json
{
  "$schema": "https://raw.githubusercontent.com/alexnieves-cs/frontier-fly/main/src/sweep/experiment.schema.json",
  "schemaVersion": 1,
  "name": "our-planner",
  "track": "hard",
  "tasks": ["sprint", "large"],
  "seeds": { "split": "dev", "limit": 4 },
  "pilots": ["../planner/pilot.ts"],
  "gate": { "against": "base", "maxDrop": 0.02, "maxCrashRise": 0 }
}
```

The `$schema` line gives your editor completion and checks for every field ([SWEEPS.md](../SWEEPS.md) explains
them). `"against": "base"` means: compare with the same experiment flown at the commit the pull request is
based on. Commit it all:

```bash
git add -A
git commit -qm "Our planner, gated by FrontierFly"
```

## 3. A change that flies the same passes

Make a change that does not change how the drone flies, such as tidying a comment, and gate it against `main`
from the frontier-fly checkout:

```bash
echo "// Tidied." >> planner/pilot.ts
cd ../frontier-fly
npm run gate -- ../my-planner/frontier-fly/experiment.json --base-ref main
```

```text output
Gate: ../planner/pilot.ts against main
PASS: every rule held
Verdict: sweeps/our-planner-gate/gate.md
```

The gate flew your working tree, then checked `main` out next to it and flew that, and paired the 8 flights of
each side. Every flight is deterministic, so a change that does not touch the flying scores a difference of
exactly zero: the gate never fails on noise and never needs a retry. It took under a minute, most of it flying.

## 4. A change that flies worse fails

Now a change that matters: on a branch, cruise at half the speed.

```bash
cd ../my-planner
git checkout -q -- planner/pilot.ts
git checkout -q -b slower
sed -i.bak 's/1.6/0.8/' planner/tuning.ts && rm planner/tuning.ts.bak
git commit -qam "Cruise slower, to be safe"
cd ../frontier-fly
```

```bash exit=1
npm run gate -- ../my-planner/frontier-fly/experiment.json --base-ref main
```

```text output
FAIL: default score −7.9 pts against the baseline (95% interval −9.3 to −6.3); allowed down to −2.0
Verdict: sweeps/our-planner-gate/gate.md
```

It exits 1, which is what fails a CI job. Slower is safer in one sense, but in 30 s and 120 s flights it sees
less of every building, and the gate says by how much: 7.9 points down, with a 95% bootstrap interval that is
nowhere near zero. The verdict file says which flights lost the most:

```bash
head -n 30 sweeps/our-planner-gate/gate.md
```

```text output
## ❌ FrontierFly gate failed: ../planner/pilot.ts
| Config | Score | Baseline | Difference | 95% interval | Better / worse | Crashed |
| default | 27.7% | 35.6% | −7.9 pts | −9.3 to −6.3 | 0 / 8 of 8 | 0/8 (was 0) |
```

The same file becomes the job summary on GitHub, and `sweeps/our-planner-gate/` also holds a JUnit report and an
HTML report of every flight of both sides. A second run after a small edit only flies the side that changed.

## 5. Run it on every pull request

Back on `main` in your repository, add the workflow. The Action checks out frontier-fly at the tag you pin,
flies both sides and fails the check when the gate fails:

```bash
cd ../my-planner
git checkout -q main
```

Save this as `.github/workflows/frontier-fly.yml`:

```yaml file=.github/workflows/frontier-fly.yml
name: FrontierFly gate
on: [pull_request]
permissions:
  contents: read
jobs:
  gate:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: alexnieves-cs/frontier-fly@v2
        with:
          experiment: frontier-fly/experiment.json
```

```bash skip
git add .github && git commit -m "Gate the planner on FrontierBench"
git push
```

Pin `@v2` to a release tag, or its commit, so the simulator changes only when you move the pin: a new
frontier-fly release can fly the same pilot differently. The pull request that adds the experiment has nothing
to compare with yet, so it passes with a note; every pull request after it is compared with its base. The
default checkout is enough: the gate fetches the base commit itself.

## What to do next

- **Gate on more than speed.** Add configs, such as `{ "name": "windy", "set": { "world": { "windMps": 3 } } }`,
  and each one is gated on its own, so a change that holds up in still air but falls apart in wind fails.
  Your own drone file works too ([DRONES.md](../DRONES.md)).
- **Set a floor, not just "no worse".** `"against": "planner"` (with `"planner"` added to `pilots`) compares with
  frontier-fly's planner on the same flights, and `minScore` and `maxCrashRate` hold whatever the baseline.
- **Use more seeds before a big merge.** Four seeds of two tasks take a minute; a change that only just passes
  or fails is worth flying on more (`"limit": 20`). Tune on `dev` seeds, never on `test`.
- **Write the planner in Python.** Point `pilots` at a `pilot.py`; the Action sets up Python for it. The
  [evaluate tutorial](evaluate-your-planner.md) writes one.
