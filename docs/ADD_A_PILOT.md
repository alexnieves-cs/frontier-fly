# Add a pilot

A pilot is the code that flies the drone: each step it gets the observation and the sensor frame and answers
with four numbers. You can write one in TypeScript or Python, score it on your machine exactly as CI will, and
put it on the [scoreboard](LEADERBOARD.md) with a pull request. The full contract is [PILOTS.md](PILOTS.md); this
page is the path from nothing to an entry. To try a planner without a pull request at all, the tutorial
[Evaluate your planner in 10 minutes](tutorials/evaluate-your-planner.md) does it from `pip install`.

## 1. Copy an example

```bash
cp -r bench/entries/example bench/entries/<your-name>                 # TypeScript
cp -r bench/entries/example-python bench/entries/<your-name>          # or Python
rm bench/entries/<your-name>/result.json
```

The TypeScript example is the sensor-only planner at a slower cruise, three lines long. The Python one is the
waypoint baseline ported line by line, and flies bit for bit like its TypeScript twin. Use a short lowercase
name with hyphens: it becomes the entry's id.

## 2. Make it yours

Change `pilot.ts` (its default export returns a `BenchPilot`, and it may import anything under `src/`) or
`pilot.py` (`make_pilot()` returns a `frontierfly.pilot.Pilot`). Good starting points:

- `plannerPilot` and the other built-in pilots in [`src/bench/baselines.ts`](../src/bench/baselines.ts), with
  their options;
- the sensor frame's maps (`seen`, `visited`, `occupied`) for your own frontier logic;
- the observation by name: `OBS` in TypeScript, `frontierfly.obs` in Python.

A pilot never sees the floor plan, and it runs in a sandbox with no environment variables, files or network.

## 3. Tune on dev

```bash
npm run bench:score -- --pilot bench/entries/<your-name>/pilot.ts --split dev
```

(`pilot.py` the same way; it needs Python 3.10+ with numpy and gymnasium.) Run it as often as you like: the dev
split is for tuning. A few tasks are quicker while you iterate: `--tasks <id>,<id>`, with the ids in
[LEADERBOARD.md](LEADERBOARD.md#tasks).

## 4. Score test once

When you are done tuning, score the test split once and keep the result:

```bash
npm run bench:score -- --pilot bench/entries/<your-name>/pilot.ts --split test --out bench/entries/<your-name>/result.json
npm run docs
```

`npm run docs` puts the entry on the generated board in [LEADERBOARD.md](LEADERBOARD.md). Scoring test again
after looking at its numbers turns it into a dev split; say so in the pull request if you did.

## 5. Open the pull request

Follow [your first contribution](FIRST_CONTRIBUTION.md#4-run-the-checks) for the checks. CI re-scores your entry
from its code in the sandbox and fails if any number differs from `result.json`. A maintainer reads the pilot's
code before merging: the test seeds are public, so an entry built around answers worked out offline is refused.

Want a harder test? The FrontierBench Hard tracks (`npm run bench:hard`, or `--track` in Python) are where the
built-in pilots are weakest; the [scoreboard](../README.md#frontierbench-scoreboard) shows where.
