# Sweeps: many pilots, many drones, one report

A sweep answers a question like "does my planner keep its lead on a heavier drone?" with a few thousand
flights instead of one. One experiment file names the pilots, the configs and the seeds; every pilot flies
every config on every task and seed; and the result is one HTML file you can open anywhere, attach to an
issue or send to someone.

```bash
npm run sweep -- examples/sweeps/smoke.json            # 40 flights, under a minute on 4 cores
open sweeps/smoke/report.html
```

- **Parallel.** One flight per core at a time (`--jobs` to change it), each in its own worker thread.
- **Resumable.** Every flight is written to the journal the moment it lands. Stop a sweep any way you like
  (Ctrl-C, a killed CI job, a closed laptop) and run the same command again: it flies only what is missing.
- **Reproducible.** Every flight is deterministic, and the report depends only on the experiment and its
  flights: no clock, no machine name, no run time. A sweep that was killed and resumed writes the same
  report, byte for byte, as one that ran straight through.

The experiment file format is **experimental** ([API.md](API.md)): it may change in a minor release, and
the [API report](../api/frontier-fly.api.md) lists it field by field.

## The experiment file

```json
{
  "$schema": "../../src/sweep/experiment.schema.json",
  "schemaVersion": 1,
  "name": "pilots-by-drone",
  "title": "Five explorers on two airframes",
  "description": "Which explorers keep their lead when the drone gets bigger and slower to stop?",
  "track": "hard",
  "seeds": { "split": "dev" },
  "pilots": ["planner-view", "planner", "yamauchi", "nbvp", "info-gain"],
  "configs": [
    { "name": "default", "label": "Default (0.45 kg ducted)" },
    { "name": "heavy", "label": "Heavy inspector (1.4 kg)", "drone": "heavy-inspector" }
  ]
}
```

| Field | |
| --- | --- |
| `schemaVersion` | `1` |
| `name` | Lower-case letters, digits and hyphens. The output goes to `sweeps/<name>/` unless you pass `--out` |
| `title`, `description` | The report's heading and the question it answers |
| `track` | A scoreboard track (`hard`, `return`, `drift`, `sensor`, `drift-hard`, `overwatch`, `integrity`, `dynamic`) or `v3` for the legacy FrontierBench tasks. Default `hard`. Each track scores flights the way the [scoreboard](LEADERBOARD.md) does: the camera footprint, or the overwatch, integrity or (on `v3`) flown-coverage score |
| `tasks` | Only these tasks of the track (`frontier-fly list` names them). Default: all |
| `seeds` | `{ "split": "dev" }` or `"test"`, optionally with `"limit": n` for the first n seeds of each task; or a seed block of your own, `{ "base": 300001, "count": 20 }`, where task i flies `base + 100 i` onwards. On `v3`, a block's real-plan task flies the `dev` plans unless `"plans": "eval"` |
| `pilots` | Built-in pilot ids (`frontier-fly list`), or pilot files, `pilot.ts` or `pilot.py` ([PILOTS.md](PILOTS.md)), relative to the experiment file. Pilot files run in the bench's sandbox. The first pilot is the baseline the others are compared with |
| `configs` | What every pilot flies on. Each has a `name`, an optional `label`, an optional `drone` (a built-in id or a drone file relative to the experiment file, [DRONES.md](DRONES.md)) and an optional `set`: fields to change in that drone, as a partial drone file, for example `{ "world": { "windMps": 3 } }`. A config with no `drone` and no `set` flies the default airframe exactly as the leaderboard does. A changed drone flies under the config's name. The first config is the baseline. Default: one config, the default airframe |
| `gate` | Rules for the [CI gate](GATE.md): the pilot under test, what it is compared with, and the score drop and crashes it may not exceed. A plain sweep ignores it, and it is left out of the hash a resume checks |

Flights = pilots x configs x tasks x seeds. Editors that read JSON Schema complete and check the file
through its `$schema` line; `npm run sweep` checks it too and names every field that is wrong.

**Seeds.** Tune on `dev` or on a seed block of your own; report on `test` or on a fresh block. The runner
says so when you sweep the test split. In this repository, record a new block in the seed ledger before
any flight uses it.

## Running it

```text
npm run sweep -- <experiment.json> [--out <dir>] [--jobs <n>] [--fresh] [--report-only] [--stop-after <n>]
```

| Option | |
| --- | --- |
| `--out <dir>` | Where the journal, report and tables go. Default `sweeps/<name>/` (ignored by git) |
| `--jobs <n>` | Flights at once. Default: one per core |
| `--fresh` | Throw away the flights already in `--out` and start again |
| `--report-only` | Fly nothing; write the report from the flights already flown |
| `--stop-after <n>` | Stop after n new flights, as Ctrl-C would: a way to try resuming |

Progress, with flights per second and the time left, goes to stderr. Exit codes: 0 done (or stopped by
`--stop-after`), 1 a flight failed (the flights that landed are kept), 2 a problem with the experiment, its
drone files or its pilot files (nothing flew; the message says what to fix), 130 stopped by Ctrl-C or
SIGTERM.

**Resuming.** The output folder's `sweep.json` holds a hash of the experiment, every drone file and pilot
file it reads, and the frontier-fly version. A resume checks it: flights of a different experiment, or of a
drone or pilot file that has changed since, are never mixed in. Change the experiment and the runner asks
for `--fresh` or a new `--out`. A line the journal was writing when the process was killed is dropped and
that flight flies again.

## What it writes

| File | |
| --- | --- |
| `report.html` | The report: self-contained (styles, charts and data inside, no network), light and dark |
| `summary.json` | Every number in the report, for scripts: per-cell scores with intervals, crashes, per-task means, and the paired comparisons |
| `flights.csv` | One row per flight in [the standard flight table](FORMATS.md#flights-as-csv-and-json-lines), with a `config` column, in a fixed order |
| `flights.jsonl` | The journal: one standard flight record per line, in the order flights landed. `frontier-fly convert` and `parseFlightsJsonl` read it |
| `sweep.json` | The experiment's hash and size, which a resume checks |

The report has:

- **Scores**: a pilots x configs grid. Each cell is the track's score (the mean over tasks of each task's
  mean flight, as the scoreboard scores a pilot), its 95% bootstrap interval (2,000 resamples within each
  task, fixed seed) and how many flights crashed.
- **Pilots against the baseline pilot** and **configs against the baseline config**: paired differences,
  the same task and seed flown both ways, with a 95% interval and how many pairs got better or worse.
  Green when the interval is above zero, red when it is below.
- **By task**: each cell's mean per task.
- **Every flight**: a dot per flight on a 0 to 100% axis, crashes ringed in red, and the median.
- **Crashed flights**: pilot, config, task and seed of each, so any one can be flown again.
- **Reproduce**: the command, the experiment hash and the experiment file itself.

## The 1,000-flight check

The plan's test for this runner: a 1,000-flight sweep resumes after being killed and reproduces the same
report. [examples/sweeps/pilots-by-drone.json](../examples/sweeps/pilots-by-drone.json) is that sweep:
five explorers x two airframes x the five Hard tasks x 20 dev seeds.

Run on a 4-core cloud container (2026-12-11, frontier-fly 1.5.0):

1. Straight through: 1,000 flights in 305 s (3.3 flights a second).
2. Again into a new folder, killed with SIGKILL (every process at once) at 665 flights. The journal's last
   line was cut off mid-record; the resume dropped it and flew that flight again.
3. Resumed with the same command: the remaining 335 flights, then the report.

`report.html`, `summary.json` and `flights.csv` of the two folders were identical, byte for byte
(report sha256 `39af5fce...`). A separate run stopped with Ctrl-C exited 130 with a partial report, and
its resume matched an uninterrupted run too. The sweep's flights also equal `frontier-fly bench`'s, flight
for flight, on both airframes (checked on the smoke sweep).

What it found, on dev seeds: the view-first planner leads every other explorer on both airframes, and its
lead grows on the heavy inspector (13.5 points over greedy information gain on the default airframe, 27.8 on
the heavy one), because the heavy drone costs it 12.1 points and the others 22 to 30. The heavy drone
crashes far more for everyone (25 to 60 of 100 flights against 0 to 30): the braking model is not tuned for
heavy airframes ([DRONES.md](DRONES.md)).

CI runs the same check on every pull request on the 40-flight smoke sweep (job `sweep`:
`node scripts/sweep/check-resume.mjs examples/sweeps/smoke.json --kill-at 15`), and
`tests/unit/sweep.test.ts` stops and resumes a sweep that includes a sandboxed pilot file.

## Limits

- Flights run in worker threads on one machine. Sharding a sweep across machines is not built in; give
  each machine its own experiment (a pilot or a config each) and its own `--out`.
- One sweep at a time per output folder: a second run on a folder a live sweep holds stops with a message
  (`sweep.lock`; a lock left by a killed sweep is taken over).
- Missions (`frontier-fly mission`) are not swept: a sweep flies FrontierBench tasks.
- The built-in pilots and pilot files run as the bench runs them. A pilot file that imports other files is
  hashed by its own contents only; change a file it imports and use `--fresh`.
- Simulation only, like everything in frontier-fly.

## Gate a pull request on a sweep

Add a `gate` block to an experiment file and the [FrontierFly gate](GATE.md) flies it on every pull request,
against the same pilot at the base commit, and fails the build when the pilot got worse. A plain sweep ignores
the block, and changing it never invalidates flights already flown.
