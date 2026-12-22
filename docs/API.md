# The public API and its stability rules

What frontier-fly promises to keep working when you build on it, how versions are numbered, and how a name is
deprecated and removed. The exact list of what is covered is generated:
[`api/frontier-fly.api.md`](../api/frontier-fly.api.md). CI compares it with `main` on every pull request and
fails when a stable line disappears or changes without an announcement in [CHANGELOG.md](../CHANGELOG.md).

## Three tiers

| Tier | What it means | Where it is |
| --- | --- | --- |
| **Stable** | Keeps working for the whole major version. A breaking change waits for the next major, and a name is deprecated for at least one minor release before it goes | The stable sections of the API report |
| **Experimental** | Real, tested and used by the CLI, the Python package and the site, but still being reshaped. Any minor release may change it; the changelog says what changed | The experimental sections of the API report |
| **Internal** | Everything else. No promise: it can change in any release, including a patch | Not in the report |

If something you need is experimental or internal, open an issue saying what you use it for. That is how a name
graduates.

## What each surface covers

| Surface | Stable | Experimental | Internal |
| --- | --- | --- | --- |
| **TypeScript** | Every export of `frontier-fly` ([`src/api/index.ts`](../src/api/index.ts)): the FrontierBench pilot contract (`BenchPilot`, `BenchContext`, `SensorFrame`), track ids, versions and seeds, the observation layout (`OBS`, `OBS_DIM`, `OBS_VERSION`), the mission file and its validator and share links, flight-plan export and import, checkpoint parsing, and the standard outputs (`flightRecords`, `flightsToCsv`, `parseFlightsCsv`, `flightsToJsonl`, `resultToJunit`, `parseJunit`) | Every export of `frontier-fly/experimental` ([`src/api/experimental.ts`](../src/api/experimental.ts)): the env, the bench episode runner, the built-in pilots, the task tables, the headless mission runner, building generation and real floor plans, drone files (`parseDrone`, `validateDrone`, `DRONES`, `applyDrone`), building import (`importBuilding`, `checkBuilding`, `planToGeoJson`, `buildingTask`, `buildingRuns`), MCAP flight logs (`recordBenchFlight`, `writeFlightLog`, `readFlightLog`); of `frontier-fly/viewer` ([`src/api/viewer.ts`](../src/api/viewer.ts)): recording a flight's path and drawing it; and of `frontier-fly/embed` ([`src/api/embed.ts`](../src/api/embed.ts)): the `<frontier-fly-player>` element, the player's postMessage API and its flight-log reader ([EMBED.md](EMBED.md)) | Any import from a path under `src/` other than those four files |
| **Command line** | Every command, option and accepted value of `frontier-fly`, the exit codes, the environment variables, and the fields of a `--json-errors` line | | The wording of messages, progress lines and `list` output (read the JSON, not the text) |
| **Python** | `frontierfly`'s exported names and env ids, `FrontierFlyEnv`'s constructor, `reset`, `step` and `close`, `frontierfly.bench.evaluate`, `track_score` and `TRACKS`, `frontierfly.obs`, the pilot interface `frontierfly.pilot` (`Pilot`, `Context`, `SensorFrame`, `load_pilot`; [PILOTS.md](PILOTS.md)), `python -m frontierfly.bench` and `python -m frontierfly.doctor` options | The `frontierfly` command (`python -m frontierfly`: `fly`, `crash-test`, `check`, `drone`), `frontierfly.drone`, the pilot hooks on `FrontierFlyEnv` (`sensor_frame`, `pilot_frame`, `pilot_action`, `step_pilot`, `bench_reset`, `building_reset`), the `building=` keyword and `frontierfly.building`, the vector env (`frontierfly.vector`, `make_vec`), the team API (`frontierfly.team`, `make_team`), the crash test (`frontierfly.lab`), and the doctor's report dict | Modules and names that start with an underscore, including the bridge protocol to the bundled simulator |
| **File formats** | Mission files ([`mission.schema.json`](../src/mission/mission.schema.json), `schemaVersion` 1) and mission share links, QGroundControl `.plan` export ([`qgc-plan.schema.json`](../src/mission/export/qgc-plan.schema.json)), checkpoint files (observation v2, 1088 floats in, 4 actions out), the benchmark versions (`BENCH_VERSION` 3, `HARD_VERSION` 1), bench result JSON ([`bench-result.schema.json`](../src/formats/bench-result.schema.json)), flight tables as CSV and JSON Lines ([`flight.schema.json`](../src/formats/flight.schema.json)) and JUnit reports ([`junit.xsd`](../src/formats/junit.xsd); see [FORMATS.md](FORMATS.md)), and a leaderboard entry's pilot file (`pilot.ts` default-exporting a `BenchPilotFactory`, or `pilot.py` defining `make_pilot()`; pilot interface version 1, [PILOTS.md](PILOTS.md)) | Drone files ([`drone.schema.json`](../drones/drone.schema.json), `schemaVersion` 1, [DRONES.md](DRONES.md)); how floor plans are read from GeoJSON, DXF and ROS maps, and the plan JSON `import --out` writes ([BUILDINGS.md](BUILDINGS.md)); MCAP flight logs' channels ([FORMATS.md](FORMATS.md#flight-logs-as-mcap)); sweep experiment files and their `gate` block ([SWEEPS.md](SWEEPS.md)); the GitHub Action's inputs and outputs and the reusable gate workflow ([GATE.md](GATE.md)); scenario pack files and the shipped packs' contents ([`pack.schema.json`](../src/packs/pack.schema.json), [PACKS.md](PACKS.md)); mission report JSON | Swarm replays, the floor-plan set's layout, caches, and anything under `public/` not named here |

Every type a stable export names is exported from `frontier-fly` too, so you can always name it in your own
code. `npm run api:report` fails if one is not.

### Scores are part of the contract

A score is only worth something if it means the same thing next year. Within a major version, the committed
flights in `bench/results/` re-fly bit for bit from the default settings (CI's `bench-verify` job and its
`same flight` matrix on Linux, macOS and Windows, x64 and ARM, check it), and a track never changes what it
measures. A change that would
move any committed score is a new track version (`HARD_VERSION` or `BENCH_VERSION`), which is a breaking change,
and the old version's results stay published. See [DETERMINISM.md](DETERMINISM.md) for what "the same flight"
covers and where it stops.

## Version numbers

frontier-fly follows [Semantic Versioning](https://semver.org/). One version number covers everything: the
npm package, the CLI and Docker image, the Python package and the file formats (`npm run release:prepare` writes
it into each).

- **Major** (3.0.0): may remove or change stable names, CLI options, Python calls or file formats, and may change
  scores. Each one is listed under "Breaking" in the release notes with what to do instead.
- **Minor** (2.1.0): adds things and may change experimental ones. Existing code, scripts, files and scores keep
  working.
- **Patch** (2.0.1): fixes only. No new names, and no score moves.

The contract applies from **2.0.0**. Until then (the 1.x releases and the run-up to 2.0.0) the stable list is
already enforced by CI, so nothing changes by accident, but announced breaking changes may still land in the
2.0.0 release. Upgrading from 1.x needs no change to saved files: [UPGRADING.md](UPGRADING.md) lists every change
since 1.4.0 with a before and after, and CI loads files saved by 1.4.0 on every change.

## What counts as breaking

For anything stable:

- **TypeScript**: removing or renaming an export or a member; changing a parameter, return or property type in a
  way that rejects code that compiled before; making an optional parameter or property required; adding a required
  member to an interface a caller implements or builds (`BenchPilot`, `Mission`, `ExportOptions`); changing what
  a function returns for the same input in a way callers can see (a mission share link that no longer decodes).
- **Command line**: removing a command, option or accepted value; changing an exit code's meaning or a JSON
  error field; changing a default that changes the result of an existing command.
- **Python**: removing a public name or env id; removing or reordering a positional parameter, or making one
  required; changing what `evaluate` returns for the same pilot.
- **File formats**: a file written by an older release no longer loads, or loads with a different meaning; a
  new required field; a narrowed range or enum; a new `schemaVersion`.
- **Scores**: any change to a committed flight on default settings.

Not breaking: adding an export, an optional parameter or property, a CLI option or value, a Python keyword
argument with a default, an optional file field, or a new track or task (with its own seeds); widening an
accepted type; faster code that flies the same flights; better error messages.

## Deprecating and removing

1. Mark it: a `/** @deprecated Use X instead. */` tag in TypeScript, a `DeprecationWarning` in Python, a warning
   on stderr from the CLI. The report shows `// @deprecated` on the line; CI treats that as an addition.
2. Announce it under `### Deprecated` in the Unreleased section of CHANGELOG.md, with the replacement.
3. Keep it working for at least one minor release, and in any case until the next major.
4. Remove it in a major release, announced under `### Breaking`.

## Changing the API

The report is generated, so every pull request that changes the public surface changes the report too:

```bash
npm run api:report    # rewrite api/frontier-fly.api.md; review the diff and commit it
npm run api:check     # what CI runs: fails if the committed report is out of date
npm run api:compat    # what CI runs on a pull request: compares the report with origin/main
```

What `api:compat` does with the diff, for the stable sections:

| The diff | Verdict |
| --- | --- |
| A new line | An addition. Passes |
| A line gains `// @deprecated` | A deprecation. Passes |
| A line disappears or changes, or a new required member or field appears | Breaking. Passes only if CHANGELOG.md announces it |

To announce one, name it in backticks under `## Unreleased`:

```markdown
## Unreleased

### Breaking

- `BenchPilot`: `reset` now receives the task id as well. Pilots that ignore it need no change.

### API changes

- `routeFromPreview`: new optional `toleranceM` option. Compatible; listed because the signature line changed.
```

The name is the entry's own name as the report spells it (`BenchPilot`, `mission` for a CLI command,
`frontierfly.bench.evaluate` or just `evaluate` for Python, `mission-file` for a format). Use `### Breaking`
for a real break: `npm run release:prepare` then refuses anything but a major release. Use `### API changes`
when the checker flags something that is compatible after all, such as an added optional parameter. Changes to
experimental sections never fail the check; the step summary lists them so a reviewer sees them.

## How it works

- [`scripts/api/report.ts`](../scripts/api/report.ts) writes the report. The TypeScript part reads the two entry
  points with the TypeScript compiler API ([`scripts/api/typescript.ts`](../scripts/api/typescript.ts)): one line
  per export and one per member, written the way the source writes them, so a TypeScript upgrade does not move the
  report. The CLI part comes from `cliSurface()` in the CLI itself, the Python part from
  [`scripts/api/python_surface.py`](../scripts/api/python_surface.py) (read with `ast`, nothing imported), and the
  formats from the JSON schemas and version constants.
- [`scripts/api/compat.ts`](../scripts/api/compat.ts) compares two reports line by line and reads the changelog
  ([`scripts/api/lib.ts`](../scripts/api/lib.ts) holds the logic, unit-tested in `tests/unit/apiReport.test.ts`).
- CI's `api` job runs both. The `frontier-fly`, `frontier-fly/experimental`, `frontier-fly/viewer` and `frontier-fly/embed` specifiers are
  mapped to the entry points by `exports` in `package.json`, so `import { validateMission } from 'frontier-fly'`
  resolves inside this repository. Outside it, install the TypeScript SDK, the same four entry points built and
  packed as a tarball ([SDK.md](SDK.md)).
