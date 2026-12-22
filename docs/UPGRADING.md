# Upgrading from 1.x to 2.x

**Short version: you have nothing to change.** Every mission file, share link, exported flight plan, result
file, replay and checkpoint that frontier-fly 1.4.0 saved loads in 2.x unchanged and means the same thing, and
the same commands write the same files. No file needs converting, and there is no migration step. The rest of this
page lists every change since 1.4.0 that someone upgrading could notice, each with a before and after, and how
CI keeps all of this true.

1.4.0 is the reference because it is the last 1.x release that was published; 1.5.0 changed no file format
either. [API.md](API.md) is the contract from 2.0.0 on: within 2.x a file that loads keeps loading, and a format
change is a major release, announced under "Breaking" in the [changelog](../CHANGELOG.md).

## What still loads

| What you saved with 1.4.0 | In 2.x | Checked by |
| --- | --- | --- |
| Mission files (`schemaVersion` 1), from the planner page or your own tools | Load unchanged: same validation messages, same canonical form | `tests/unit/upgrade.test.ts` |
| Mission share links (`mission.html#m=...`) | Open to the same mission; 2.x writes the same link for it | same |
| Unfinished mission drafts in the browser (`sessionStorage`) | Still found under the same key | same |
| QGroundControl `.plan` files exported by the planner page or `frontier-fly plan` | Import into the planner as before; the export panel still writes the same `.plan`, `.waypoints` and MAVLink JSON for the same mission | same, and `npm run upgrade:check` |
| Result JSON from `frontier-fly bench --out`, `python -m frontierfly.bench --out` or `bench/results/` | Valid against [the result schema](../src/formats/bench-result.schema.json), and `frontier-fly convert` turns it into CSV, JSON Lines and JUnit | same |
| Mission reports (`mission --json`, `--report`, `--track`) | Unchanged: the same command writes the same report | `npm run upgrade:check` |
| Swarm replays (`public/swarm/*.json`, schema 1) | Load in the swarm player; 2.x writes schema 2 (see below) | `tests/unit/upgrade.test.ts` |
| Checkpoints (`.json` and packed `.bin`; actor-only; with a GRU memory; old files without `obsVersion`) | Parse to the same numbers. The shipped `policy.bin`, `pretrained.bin` and `quad-student.bin` are byte for byte the 1.4.0 files | same |
| Checkpoints saved in the browser (IndexedDB `frontier-fly` / `checkpoints`) | Still found: same database, store and version | same |
| Leaderboard entries (`bench/entries/<name>/pilot.ts`) | Re-score to the same result | CI's `bench-verify` job |
| Every committed score | Re-flies bit for bit | CI's `bench-verify` and `same flight` jobs |

## How it is checked

[tests/fixtures/v1.4.0/](../tests/fixtures/v1.4.0/manifest.json) holds files saved by 1.4.0 itself, made in a
checkout of the `v1.4.0` tag:

- `missions/`, `exports/`, `checkpoints/` and `replays/` by [scripts/upgrade/capture.ts](../scripts/upgrade/capture.ts),
  together with `expected/`: what 1.4.0 read back from each file. Every mission type, an edited mission, the
  woods mission, an unfinished draft and their share links; `.plan`, `.waypoints` and MAVLink exports for PX4 and
  ArduPilot; a checkpoint in each form the trainer writes; and the first 120 frames of a swarm replay.
- `results/` by 1.4.0's CLI and Python package, with the commands listed in `manifest.json`: a mission report,
  one flight on each scoreboard track and on the legacy board, two exported plans, and a Python result.

`tests/unit/upgrade.test.ts` (part of `npm test`) loads every file through the stable `frontier-fly` entry point
and requires 1.4.0's reading exactly. `npm run upgrade:check` (CI job `upgrade`) runs every command in the manifest
again on today's code and requires the same output, field for field, then reads all the old result files with
`convert`. Today both pass with no exceptions: no file needed a migration.

## Every change since 1.4.0

None of these needs action unless you relied on the "before". They are listed so nothing surprises you.

### Files

**Swarm replays are written as schema 2.** The frames are stored one array per column, each value the change
since the frame before in thousandths, about 45% smaller. Schema 1 files still load, and both decode to the same
numbers.

```jsonc
// before (1.4.0)
{ "schema": 1, "frames": [[0, 0.003, 0, 10.484, ...], [0.1, 0.003, 0, 10.485, ...], ...], ... }   // one row per frame
// after (2.x)
{ "schema": 2, "framesDelta": [[0, 100, 100, ...], [3, 0, 0, ...], [0, 0, 0, ...], [10484, 1, ...], ...], ... }   // one array per column
```

If you read swarm files with your own code, decode schema 2 with `unpackFrames` from `src/swarm/film.ts` (it
reverses `packFrames`), or keep reading `frames` from schema 1 files.

**A damaged checkpoint is refused when it is read.** A checkpoint whose arrays do not fit the network it
declares, or whose weights or statistics are absurd, used to parse and then fail inside the network (or fly on
NaN). It is now refused with the reason. Every checkpoint 1.4.0 wrote parses as before.

```text
before: parseCheckpoint(file) returned a checkpoint; flying it threw a RangeError or produced NaN actions
after:  Error: invalid checkpoint: weights[0] has 10 values, expected 30
```

**A share link with a number that only rounding made valid is refused.** A link carrying, say, a battery budget
of `1e-320` % used to open as a mission that failed validation; it is now refused like any other invalid link.
Links the site writes open unchanged, and so do all links in the golden set.

**Site links with impossible numbers are clamped.** `?seed=1e400`, `?tod=-5`, `?drones=2.5` and the like now fall
back to a sensible value instead of reaching the simulator. Links the site writes are unchanged.

**Result files have a schema and are stable.** [bench-result.schema.json](../src/formats/bench-result.schema.json)
and [flight.schema.json](../src/formats/flight.schema.json) describe them. Its required fields are ones every
result has always had. A flight on a drone other than the default records the drone's id (`drone`); default
flights, the only ones 1.4.0 could fly, do not, so their files are unchanged.

**The PX4 flight check's results moved.** `docs/px4-flight-check.json` is now `docs/autopilot-flight-check.json`,
with ArduPilot runs beside the PX4 ones ([AUTOPILOTS.md](AUTOPILOTS.md)).

### Command line

Every 1.4.0 command, option and value is still accepted, with the same defaults and the same output. Additions
only: `bench --drone/--pilot/--csv/--jsonl/--junit/--mcap/--fail-below`, `mission --mcap`, and the commands
`crash-test`, `convert`, `doctor`, `drone`, `import`, `fly`, `autopilot` and `ros` ([CLI.md](CLI.md)).

**Exit codes mean one thing each.** Usage errors were already 2. What changed is the failures that are the
machine's, not the program's: they now exit 3 instead of 1, with a next step.

```text
before: $ frontier-fly bench ... --out /nonexistent/x.json
        frontier-fly: Error: ENOENT: no such file or directory, open '/nonexistent/x.json'     (exit 1)
after:  frontier-fly: cannot write /nonexistent/x.json: the folder /nonexistent does not exist.
          next: Create it first (mkdir -p /nonexistent) or write somewhere else.                (exit 3)
```

0 is done, 1 a bug (with where to report it), 2 a usage error, 3 this machine cannot run it (Node older than 22,
no WebAssembly, a missing or damaged data file, an output it cannot write). A script that only tests for non-zero
needs no change. `--json-errors` (or `FRONTIER_FLY_ERRORS=json`) prints the error as one JSON line.

**Closing the output early is not an error.** When a reader stops early (`frontier-fly plan | head`), a broken
pipe no longer ends the command with an error.

### Python

Every 1.4.0 name, argument and default is still there; the changes are additions and type annotations.

**Install with pip, no Node.js needed.**

```bash
# before (1.4.0): from a checkout, with Node.js 22+ on PATH
npm ci && npm run build:py && pip install -e python
# after (2.x)
pip install frontierfly --extra-index-url https://alexnieves-cs.github.io/frontier-fly/pip/simple/
```

A checkout install still works as before.

**New keyword arguments, all optional:** `drone=` and `building=` on `FrontierFlyEnv` and `make`, `drone=` on
`evaluate`, `--drone` and `--entry` on `python -m frontierfly.bench`; new `frontierfly.load_drone`,
`frontierfly.building`, `frontierfly.pilot` and `frontierfly.doctor`, a `frontierfly` command, and (experimental)
`frontierfly.lab` (the crash test), `make_vec`, `make_team` and their vector and team envs.

**Typed.** The package ships `py.typed`. `FrontierFlyEnv` now subclasses `gym.Env[Obs, NDArray[np.float32]]` (it
subclassed bare `gym.Env`), and `reset`, `step`, `make` and `obs.maps` carry return types. They return what they
did before; `mypy --strict` may now find mistakes in code that calls them.

**The bridge protocol is 5 (it was 2).** The package talks to its own bundled simulator, so this only matters if
you point a 2.x package at a 1.x server or the reverse: it stops at once with "simulator speaks protocol 2, this
package speaks 5". Install both from the same release.

### TypeScript

**Import from the entry points, not from `src/`.** 1.x had no supported import path: code that used the
simulator reached into the repository's `src/` folder. 2.x has four entry points, installed from the release
tarball ([SDK.md](SDK.md)), and only those are covered by the contract ([API.md](API.md)).

```ts
// before (1.4.0): a path into a checkout, which any commit could move
import { validateMission } from '../frontier-fly/src/mission/validate';
import { parseCheckpoint } from '../frontier-fly/src/rl/checkpoint';
// after (2.x)
import { validateMission, parseCheckpoint } from 'frontier-fly';
```

Paths into `src/` still resolve inside a checkout, but they are internal. Look a name up in
[api/frontier-fly.api.md](../api/frontier-fly.api.md): `frontier-fly` (stable), `frontier-fly/experimental`,
`frontier-fly/viewer` and `frontier-fly/embed`.

**`runBenchEpisode`'s `beforeAct` also receives the observation.** A callback written for 1.4.0 ignores the
extra argument and works unchanged.

```ts
// before
beforeAct?: (step: number, rec: BenchEpisodeRecorder) => void
// after
beforeAct?: (step: number, rec: BenchEpisodeRecorder, obs: Float32Array) => void
```

**The default airframe lives in a file.** Its constants moved from code to
[drones/frontier-ducted.json](../drones/frontier-ducted.json); `src/shared/airframe.ts` exports the same names
with the same values, read from that file. A fork that edited the constants in code should edit the drone file,
or fly its own with `--drone` ([DRONES.md](DRONES.md)); changing the default file changes every score.

### Pilots

**Sandboxed pilots see the whole `BenchContext`.** A leaderboard entry used to receive the task without the
`home`, `person`, `stairs` and `dynamic` flags; it now gets them, and `drone` on a non-default airframe. No
leaderboard task sets them, so every entry re-scores unchanged. Python pilots (`pilot.py`) can now enter the
leaderboard too ([PILOTS.md](PILOTS.md)).

### Flights on ARM machines

**A flight is now the same on every processor.** On ARM (Apple silicon, Linux ARM), 1.4.0's `Math.sin`, `log`,
`pow` and friends differed from x64 in the last bit, and flights that fly on their own pose estimate could come
out differently. 2.x computes them itself ([DETERMINISM.md](DETERMINISM.md)), and every machine now flies what x64
flew in 1.4.0. So a result you made **on an ARM machine with 1.4.0** may not re-fly bit for bit in 2.x; one made on
x64 does, and every committed score does.

## For maintainers: adding a release's golden files

Before a release whose files people will keep (the next major, or any release that touches a format), capture its
files the same way, so the next upgrade is checked against them too:

```bash
git worktree add /tmp/old v2.0.0
mkdir -p /tmp/old/scripts/upgrade && cp scripts/upgrade/capture.ts /tmp/old/scripts/upgrade/
(cd /tmp/old && npm ci --ignore-scripts && npx vite-node scripts/upgrade/capture.ts -- "$OLDPWD/tests/fixtures/v2.0.0")
```

Then run the manifest's commands with that release's CLI into `tests/fixtures/v2.0.0/results/`, copy
`manifest.json` with the new release and commit, and add the folder to `tests/unit/upgrade.test.ts`.
`npm run upgrade:check` picks up every `tests/fixtures/v*/manifest.json` on its own.

When a change does make an old file load differently, that is a breaking change: add a loader that reads the old
form (as `unpackSwarm` reads schema 1), list it here with a before and after, and name it under `### Breaking` in
the changelog.
