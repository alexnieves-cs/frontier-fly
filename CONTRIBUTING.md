# Contributing

Thanks for taking a look. frontier-fly is a [crash test](docs/CRASH_TEST.md) for indoor drone autopilots, in simulation and for civilian use, with a benchmark and a built-in search autopilot behind it. Bug reports, crash-test reports that look wrong, benchmark results from other machines, new building or site generators, and policy improvements are all welcome.

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md). Security problems go through [SECURITY.md](SECURITY.md), not public issues. What the project supports, and how quickly to expect an answer, is in [docs/SUPPORT.md](docs/SUPPORT.md).

## New here?

[Your first contribution](docs/FIRST_CONTRIBUTION.md) walks the whole way from a clone to a merged pull request, with how long each step takes. Then pick a guide for what you want to add:

| Add | Guide | Code needed |
| --- | --- | --- |
| A pilot (your planner or policy, on the scoreboard) | [ADD_A_PILOT.md](docs/ADD_A_PILOT.md) | One file, TypeScript or Python |
| A world (your building, new conditions, or a new hazard in the generator) | [ADD_A_WORLD.md](docs/ADD_A_WORLD.md) | None, up to a new track |
| A sensor (a new reading every pilot can use) | [ADD_A_SENSOR.md](docs/ADD_A_SENSOR.md) | Simulator, sandbox and Python |

Issues labelled [`good first issue`](https://github.com/alexnieves-cs/frontier-fly/labels/good%20first%20issue) are small and described well enough to start on without asking; [`help wanted`](https://github.com/alexnieves-cs/frontier-fly/labels/help%20wanted) ones are bigger and open to anyone. Comment on an issue before you start so two people do not build the same thing. Where the project is going is in [ROADMAP.md](ROADMAP.md).

### Labels

A bot ([`.github/workflows/triage.yml`](.github/workflows/triage.yml), rules in [`.github/triage.json`](.github/triage.json)) does the routine labelling:

- A new issue gets `needs-triage` until a maintainer labels, assigns or closes it, so the open `needs-triage` issues are the ones nobody has answered yet.
- Within half an hour, a pull request gets an `area: ...` label for each part of the repository it touches (site, simulator, bench, learning, python, integrations, docs, ci).
- A first pull request gets `first contribution` and a short welcome. GitHub can hold CI on a newcomer's pull request until a maintainer approves the run, so running the checks below yourself saves a round trip.
- `health-check` issues are opened and closed by the scheduled health checks ([docs/HEALTH.md](docs/HEALTH.md)).

## Scope

This project is civilian and defensive only. Contributions that add pursuit, targeting, weapons, payload release, surveillance of real people, or evasion of real-world detection will be closed. Avoidance behavior means the drone moves out of the way. It does not track or engage.

## The benchmark rule

No capability lands without a scored track and a number attached. A new behavior, sensor, estimator or planner change comes with the FrontierBench track that measures it (an existing one, or a new one in `src/bench/hard.ts` with its own dev and test seed blocks), its dev numbers in the pull request, and the test split scored once for every pilot on the scoreboard. If the number goes down, say so. The scoreboard on the homepage and in the README is generated from `bench/results` by `npm run docs`, so a new track shows up there once its results are committed.

## Setup

Node 22 or newer and npm (`.nvmrc` pins 22; `nvm use` picks it up).

```bash
npm ci
npm run dev      # http://127.0.0.1:3000
```

The dev and preview servers send COOP/COEP headers so `SharedArrayBuffer` works. The production build adds `coi-serviceworker.js` for GitHub Pages, which cannot send headers.

## Before you open a pull request

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run check:pages   # loads every built page without COOP/COEP headers, like GitHub Pages
npm run api:check     # the public API report matches the code
```

If `npm run api:check` fails, the public API changed: run `npm run api:report`, look at the diff of `api/frontier-fly.api.md`, and commit it. A stable line that disappears or changes is a breaking change, and CI's `api` job fails it until CHANGELOG.md announces it; [docs/API.md](docs/API.md) says what is stable, what counts as breaking, and how to deprecate.

`npm run test:e2e` runs headless Chrome checks and writes its screenshots to `test-results/media/`. CI runs it on every pull request. `tests/e2e/a11y.spec.ts` runs axe (WCAG 2.1 A/AA) on every page in the site nav and checks that each canvas is either `role="img"` with an `aria-label` or `aria-hidden`; add a new page to its list. `npm run test:browsers` loads every page in Firefox, WebKit (Safari's engine), an Android phone, an iPhone and an iPad (`tests/e2e/browsers.spec.ts`; run `npx playwright install firefox webkit` once first), and CI runs each in its own job; add a new page to that file's `PAGES` list too. The same file switches WebGL and WebAssembly off and checks every page that needs them says so instead of going blank (`src/ui/startError.ts`). To refresh the committed screenshots in `docs/media/`, run `UPDATE_MEDIA=1 npm run test:e2e`.

`npm run test:coverage` is the unit suite with line counts, and CI fails it under the floor in `vitest.config.ts` (lines 77%, and a higher floor for each core library folder). Page and 3D scene code counts too: a test file that starts with `// @vitest-environment happy-dom` runs a page in a DOM with the helpers in `tests/helpers/fakeDom.ts`, which open a blank page that serves `public/`, hand out animation frames one at a time, and stand in for the canvas context and the WebGL renderer. `tests/unit/missionPage.test.ts` is the one to copy: it draws on the map with pointer events, saves a link and flies the plan. A new page comes with a test like it.

### Speed budgets

CI's `budgets` job fails when a page gets heavier or slower to load, or the simulator gets slower. Run it yourself after `npm run build`:

```bash
npm run perf:budgets      # every page in dist/ against tests/perf/budgets/<page>.json
npm run perf:throughput   # simulator steps/s against tests/perf/budgets/throughput.json
```

Each page has a budget file with three numbers: the gzipped JavaScript and CSS its HTML loads up front, the bytes on the wire until it is ready (`#app[data-ready="1"]`) over a throttled 10 Mbit/s, 40 ms link, and how long that took. Bytes may grow 5% over the budget; time may grow 50% plus 3 s, because 3D pages compile shaders on software WebGL and CI machines vary. The throughput gate times three single-thread workloads (kinematic step, lidar heuristic, rigid-body quad) and divides each by a fixed JavaScript loop timed alongside it, so a slower CI machine does not fail it; a workload fails when that ratio drops more than 25% below the baseline. `BUDGET_DEBUG=1 npm run perf:budgets -- --pages swarm.html` lists every response with its size and time.

The time and throughput baselines are the CI runner's own numbers (GitHub's `ubuntu-latest`, software WebGL), because that is where the gate runs: it renders the film and swarm pages about twice as slowly as a desktop, and the throughput ratios sit about 15% lower. If a page or the simulator is meant to get heavier or slower, rewrite the byte budgets with `npm run perf:budgets -- --update` (it keeps the recorded times) and copy any new times or throughput ratios from the `budgets` job's run summary; say why in the pull request. `--update --times` and `npm run perf:throughput -- --update` write your own machine's numbers, which is right only when you are on a machine like the runner.

If your change affects the policy, the simulator's speed, or what a page renders, refresh the measured numbers and commit the outputs:

```bash
npm run bench    # docs/benchmarks.json
npm run media    # docs/media/*.mp4, *.gif, media.json (needs ffmpeg)
npm run docs     # docs/ARCHITECTURE.md, docs/BENCHMARKS.md, README tables, docs/cards/
```

A new or retrained model, a re-run study and a changed dataset all change a card in `docs/cards/`: the numbers come from the results JSON and the size and SHA-256 from the shipped file, so `npm run docs` updates the card and CI fails until it is committed. A model or dataset that is new needs its entry in [`docs/cards/manifest.json`](docs/cards/manifest.json) first (the test `cards.test.ts` checks every shipped model file has one). A change to a runtime dependency in `package-lock.json` (Dependabot's `runtime-patches` included) needs `npm run notices` after `npm ci`, which rewrites [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The films (`npm run media:film`) take about six hours on one machine. Re-rendering the cabin film also refreshes the homepage hero's poster frame and recorded loop in `public/hero/` (`npm run media:hero` redoes just that from `docs/media/film-hero.mp4`). The `media` workflow re-renders the films, clips and screenshots on GitHub's runners instead, splitting each film over several of them, and pushes the result to a `media/<run id>` branch to review and merge in a pull request: `gh workflow run media` (inputs pick the films, clips and runner count).

A new Markdown page in `docs/` is a page of the docs site on the next build, with no other step; list it in [docs/README.md](docs/README.md) to place it in the sidebar ([how the site is built](docs/README.md#the-docs-site)). `tests/unit/docsSite.test.ts` fails on a link to a page, heading or image that does not exist.

Never edit the generated tables by hand. Edit `scripts/docs/*.template.md` for prose. Report numbers you measured, including the ones that miss a target.

## Code layout

- `src/gen`, `src/sim`, `src/rl`, `src/shared`, and `src/world/outdoor` stay headless. ESLint blocks Three.js imports and DOM globals there.
- `src/shared` holds the types, constants and messages every layer shares. Changes there ripple through the sim, the workers and the checkpoint, so open an issue first.
- The versioned observation (v2, 1088 floats) in [`src/sim/OBS_LAYOUT.md`](src/sim/OBS_LAYOUT.md) is tied to the shipped checkpoint. Changing it needs a new observation version and a retrained checkpoint.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the module graph.

## Assets

Only add assets with a clear free license (CC0, MIT, or similar) and record each one in [CREDITS.md](CREDITS.md) with its source. A dataset also gets a data card: an entry in [`docs/cards/manifest.json`](docs/cards/manifest.json) and a results function in `scripts/docs/cards.mjs`; one whose licence asks for attribution is then listed in THIRD_PARTY_NOTICES.md and in every build's notices. Keep each file under 5 MB. Larger videos go on a GitHub Release, linked from the README.

## Commits and pull requests

Keep pull requests focused. Describe what a user would see before and after the change, and include the numbers if you touched performance or coverage.

By contributing you agree your work is licensed under the [MIT license](LICENSE).
