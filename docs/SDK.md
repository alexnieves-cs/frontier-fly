# The TypeScript SDK

The simulator, FrontierBench, the mission file format and a flight viewer, as typed ES modules you install into
your own project. They import in Node 22+ and in any browser bundler (Vite, esbuild, webpack, Rollup), with no
Node built-ins, no bundler-only syntax and no DOM types at import time. Simulation only, like the rest of the
project.

## Install

No registry account is needed: every release carries the package as a tarball.

```bash
npm install https://github.com/alexnieves-cs/frontier-fly/releases/download/v<version>/frontier-fly-sdk-<version>.tgz
```

Or build it from a checkout and install the file:

```bash
npm ci && npm run build:sdk          # writes dist-sdk/frontier-fly-sdk-<version>.tgz
cd ../your-project && npm install ../frontier-fly/dist-sdk/frontier-fly-sdk-<version>.tgz
```

Every pull request builds the same tarball (CI job `sdk`, artifact `frontier-fly-sdk`), so you can also try one
before it is released. The package is named `frontier-fly` and carries the repository's version. Its one
dependency is the physics engine, [Rapier](https://rapier.rs) (Apache-2.0), at the version this repository locks;
the tarball holds its licence notices and an SPDX bill of materials (`sbom.spdx.json`). Release tarballs are signed:
`gh attestation verify frontier-fly-sdk-<version>.tgz -R alexnieves-cs/frontier-fly`.

## What is in it

| Import | Tier | What is in it |
| --- | --- | --- |
| `frontier-fly` | stable | The FrontierBench pilot contract (`BenchPilot`, `BenchContext`, `SensorFrame`), track ids, versions and seeds, the observation layout (`OBS`, `OBS_DIM`), mission files with their validator and share links, flight-plan export to QGroundControl, Mission Planner and MAVLink, checkpoint parsing |
| `frontier-fly/experimental` | experimental | The env (`createEnv`), scored bench episodes (`runBenchEpisode`), the built-in pilots (`BASELINES`), task tables, the headless woods-to-building mission runner, generated buildings and real floor plans |
| `frontier-fly/viewer` | experimental | `recordFlight` keeps a flight's path; `flightSvg` and `drawFlight` draw it top-down over the floor plan, as an SVG string or onto any 2D canvas context |
| `frontier-fly/embed` | experimental | `definePlayer` registers `<frontier-fly-player>` in your app; the player's postMessage API (`readEmbedEvent`, `embedMessage` and their types) and its flight-log reader (`parseReplay`). For a page without a bundler, the site's `embed.js` does the same in one script tag ([EMBED.md](EMBED.md)) |

The tiers are the ones in [API.md](API.md): stable names keep working for the whole major version, experimental
ones may change in a minor release and the changelog says how. The exact list of every name and signature is
[api/frontier-fly.api.md](../api/frontier-fly.api.md).

## Fly one flight

```ts
import { BENCH_VERSION, type BenchPilot } from 'frontier-fly';
import { BASELINES, BENCH_TASKS, benchRuns, createEnv } from 'frontier-fly/experimental';
import { flightSvg, recordFlight } from 'frontier-fly/viewer';

const env = await createEnv(); // loads the physics engine once
const taskIndex = BENCH_TASKS.findIndex((t) => t.id === 'room');
const run = benchRuns('test', taskIndex)[0]!; // the first test seed
const pilot: BenchPilot = BASELINES.planner!();
const flight = recordFlight(env, BENCH_TASKS[taskIndex]!, run, pilot);
console.log(`FrontierBench v${BENCH_VERSION}: coverage ${(flight.episode.coverage * 100).toFixed(1)}%`);
const svg = flightSvg(flight.building, flight.trail);
env.dispose();
```

The flight is the same one the scoreboard holds: CI checks that this exact flight, from the installed tarball in
Node and in a Vite bundle in Chromium, equals the committed result in `bench/results/planner.json` field for field.

## Write your own pilot

A pilot is two methods. `reset` gets the task's context; `act` gets the observation (`OBS_DIM` floats laid out as
`OBS` says) and the sensor frame (maps, pose, lidar ranges), and returns `ACT_DIM` actions in [-1, 1].

```ts
import { ACT_DIM, type BenchPilot } from 'frontier-fly';

/** Fly straight until a wall is within a metre ahead, then turn left on the spot. */
export function bouncePilot(): BenchPilot {
  return {
    name: 'Bounce',
    reset() {}, // the context says the speed cap, step budget and airframe this task flies
    act(_obs, frame) {
      // Actions are [forward, left, up, yaw rate], each in [-1, 1]; lidar ray 0 points straight ahead.
      const a = new Float32Array(ACT_DIM);
      if (frame.lidar[0]! > 1) a[0] = 0.6;
      else a[3] = 1;
      return a;
    },
  };
}
```

Fly it with `recordFlight` or `runBenchEpisode` as above. To put it on the leaderboard, see
[LEADERBOARD.md](LEADERBOARD.md).

## Check a mission file

```ts
import { validateMission } from 'frontier-fly';

const result = validateMission(JSON.parse(text));
if (!result.ok) for (const issue of result.issues) console.error(`${issue.path}: ${issue.message}`);
```

## In a browser

Nothing changes. The physics engine ships its WebAssembly inside its JavaScript, so a bundler needs no plugin or
asset rule; target ES2022 if your own code awaits `createEnv()` at the top level. A flight runs on the main thread
(the one-room flight above takes about a third of a second); for long runs, fly in a Web Worker.
[examples/sdk/web](../examples/sdk/web) is a complete Vite page that flies a pilot you pick and draws it on a canvas.

## Examples

[examples/sdk/](../examples/sdk/README.md) has two small projects that install the tarball and use nothing from
`src/`: a Node script that validates a mission, flies a flight and writes `flight.svg`, and the Vite page.
`npm run test:sdk` builds the tarball and runs both the way CI does (it needs the npm registry for the examples'
own TypeScript and Vite, and Playwright's Chromium; point `SDK_CHROMIUM` at a browser binary to use another).

## How it is built

`npm run build:sdk` (scripts/sdk/build.mjs) bundles the three entry points with esbuild into ES2022 modules that
share their code, writes the declarations with the TypeScript compiler using no ambient type packages (so they
hold without `@types/node` or Vite's types, and with `"moduleResolution": "node16"` or `"bundler"`), and fails if
a module imports a Node built-in or uses `import.meta.env`, `require` or `process`. It then writes the package's
`package.json` (exports with types, the locked dependency versions), README, licence, notices and bill of
materials, and packs the tarball with `npm pack`, which fixes file times and order. Releases attach it as
`frontier-fly-sdk-<version>.tgz` with its `.spdx.json`.

Publishing to the npm registry is not done yet; when it is, the same package goes there unchanged.
