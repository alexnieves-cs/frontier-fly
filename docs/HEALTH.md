# Health checks

Some things break without anyone pushing a commit: the live site, a new browser release, a link to
someone else's page, a dependency advisory, the published container image, PX4 on a new runner image.
[`.github/workflows/health.yml`](../.github/workflows/health.yml) checks them on a schedule.

Each check that fails opens a GitHub issue titled **Health check failing: _check_**, labelled
`health-check`. Every further failing run adds a comment with its link, and the issue closes itself the
first time the check passes again. A check that did not run (the weekly ones, on the other days) leaves
its issue as it is. So the open `health-check` issues are exactly what is broken right now.

| Check | When | What passing means |
| --- | --- | --- |
| `live-site` | daily | Every page of the [live site](https://alexnieves-cs.github.io/frontier-fly/) answers 200, becomes ready, is cross-origin isolated and throws no page error ([`scripts/check-pages.mjs`](../scripts/check-pages.mjs)). |
| `newest-browsers` | weekly | The browser smoke file ([`tests/e2e/browsers.spec.ts`](../tests/e2e/browsers.spec.ts)) passes on the newest Playwright release, with its newest Chromium, Firefox and WebKit and the iPhone profile. CI pins Playwright, so this is the early warning for the next bump. |
| `links` | weekly | Every link in the repository's Markdown files resolves: relative links name a file that exists, web links answer below 400 ([`scripts/health/links.mjs`](../scripts/health/links.mjs)). Sites that refuse scripted requests (401, 403, 429) are listed but do not fail it. |
| `scoreboard` | weekly | Every FrontierBench entry re-scores to its committed result (`npm run bench:verify`, `npm run bench:team -- --verify`), and a sample of scoreboard flights re-flies bit for bit (`npm run determinism`). |
| `dependencies` | weekly | `npm audit --audit-level=high` finds nothing, and no direct dependency is a whole major version behind, except the ones [`.github/dependabot.yml`](../.github/dependabot.yml) holds back on purpose ([`scripts/health/freshness.mjs`](../scripts/health/freshness.mjs)). |
| `published-image` | weekly | `ghcr.io/alexnieves-cs/frontier-fly:latest` pulls, and its `doctor` command flies the reference flight identical to the published result. |
| `px4` | weekly | The whole PX4 and ArduPilot SITL flight check ([`px4.yml`](../.github/workflows/px4.yml), [AUTOPILOTS.md](AUTOPILOTS.md)) passes on `main` as it stands. |

Daily runs start at 06:17 UTC; the weekly checks join on Mondays. Actions, **health**, **Run workflow**
runs every check at once.

## PX4 launch retries

PX4 SITL on a shared runner sometimes never takes off for reasons that have nothing to do with the plan:
its simulated baro, compass or battery driver stalls during startup, so the preflight checks never pass
("No valid data from Baro/Compass", "Battery unhealthy"). [`scripts/px4/run-check.sh`](../scripts/px4/run-check.sh)
flies such a plan again on a fresh PX4, up to three launches in all (`PX4_LAUNCH_ATTEMPTS`). Only a
vehicle that never armed is relaunched: once it is armed, whatever happens is the result. Each report
records `launchAttempts`, and a relaunch leaves a warning on the run and the first launch's PX4 log
beside the report, so a flaky launch stays visible even when the retry passes.
