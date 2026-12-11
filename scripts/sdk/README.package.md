# frontier-fly TypeScript SDK {{version}}

The simulator, FrontierBench, the mission file format and a flight viewer from
[frontier-fly](https://github.com/alexnieves-cs/frontier-fly), as typed ES modules that import in Node 22+ and
in any browser bundler (Vite, esbuild, webpack, Rollup). Simulation only.

```bash
npm install https://github.com/alexnieves-cs/frontier-fly/releases/download/v{{version}}/frontier-fly-sdk-{{version}}.tgz
```

```ts
import { BENCH_VERSION, validateMission, sampleMission } from 'frontier-fly';
import { createEnv, BENCH_TASKS, benchRuns, BASELINES } from 'frontier-fly/experimental';
import { recordFlight, flightSvg } from 'frontier-fly/viewer';

const env = await createEnv();
const task = BENCH_TASKS[0]!; // one room
const flight = recordFlight(env, task, benchRuns('dev', 0)[0]!, BASELINES.planner!());
console.log(`coverage ${(flight.episode.coverage * 100).toFixed(1)}%`);
const svg = flightSvg(flight.building, flight.trail);
env.dispose();
```

| Import | Tier | What is in it |
| --- | --- | --- |
| `frontier-fly` | stable | The pilot contract, track ids, versions and seeds, the observation layout, mission files and their validator, flight-plan export, checkpoint parsing |
| `frontier-fly/experimental` | experimental | The env, scored bench episodes, the built-in pilots, task tables, the headless mission runner, buildings and real floor plans |
| `frontier-fly/viewer` | experimental | Record a flight's path and draw it top-down as SVG or onto a 2D canvas |
| `frontier-fly/embed` | experimental | The `<frontier-fly-player>` element for a bundled app, the player's postMessage API and its flight-log reader |

Stable names keep working for the whole major version; experimental ones may change in a minor release, always
listed in the changelog. The guide is [docs/SDK.md](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/SDK.md);
the contract is [docs/API.md](https://github.com/alexnieves-cs/frontier-fly/blob/main/docs/API.md). MIT licensed.
