# Support

What frontier-fly runs on, which releases get fixes, how long a deprecated thing keeps working, and how quickly
you can expect an answer. Everything in the tables below is something CI runs; a test
(`tests/unit/supportTable.test.ts`) reads the workflows and fails when this page and CI disagree.

frontier-fly is maintained by one person. The promises here are sized for that: modest, and kept.

## Where it runs

### Browsers (the site)

Every page of the site needs WebGL2 and WebAssembly; a browser without either gets a page that says which one
is missing, not a blank screen. The headless CLI, the Docker image, the SDK and the Python package need no
browser.

| Browser | How CI tests it | When |
| --- | --- | --- |
| Chrome, Edge and other Chromium desktop browsers | `chromium`: every end-to-end test, the accessibility scan (axe, WCAG 2.1 A and AA) and the speed budgets | every pull request |
| Firefox (desktop) | `firefox`: every page loads, becomes ready and draws | every pull request |
| Safari (macOS) | `webkit`: the same page checks in WebKit, Safari's engine | every pull request |
| Safari on iPhone and iPad | `phone-iphone`, `tablet-ipad`: the same checks in WebKit with an iPhone 15 and an iPad screen, touch and user agent | every pull request |
| Chrome on Android | `phone-android`: the same checks in Chromium with a Pixel 7 screen, touch and user agent | every pull request |
| The newest Chromium, Firefox and WebKit | the `newest-browsers` health check, on the newest Playwright release ([HEALTH.md](HEALTH.md)) | weekly |

Supported means the current stable release of each browser. CI tests the browser builds that its pinned
Playwright ships, which track the stable channel, plus the newest ones weekly. Phones and tablets are emulated
in those engines, not real devices, so a GPU or memory limit that only a real phone has can still slip
through; [file it](https://github.com/alexnieves-cs/frontier-fly/issues/new?template=bug_report.yml) with the
device name.

### Node.js (the CLI, the SDK, the benchmark tools and building the site)

| Node.js | How CI tests it | Upstream end of life |
| --- | --- | --- |
| `22` | everything: unit tests, lint, the build, end-to-end tests, the API check, the SDK, the CLI outputs and sweeps | 2027-04-30 |
| `24` | the same-flight check on six platforms (below) | 2028-04-30 |
| `26` | the unit tests, and the same-flight check on six platforms | 2029-04-30 |

`package.json` asks for Node `>=22`. Dates are from the [Node.js release schedule](https://github.com/nodejs/Release#release-schedule).

### Operating systems (the CLI and the benchmark)

The same-flight check (`npm run determinism`, [DETERMINISM.md](DETERMINISM.md)) re-flies a sample of the
scoreboard on every platform below, on every Node version above, and requires every flight to match bit for bit:

| Platform | x64 | ARM |
| --- | --- | --- |
| Linux | `ubuntu-latest` | `ubuntu-24.04-arm` |
| macOS | `macos-15-intel` | `macos-latest` |
| Windows | `windows-latest` | `windows-11-arm` |

The rest of CI (the unit tests, the build, the browsers) runs on Linux. The Docker image is built for
`linux/amd64` and `linux/arm64`.

### Python (the `frontierfly` package)

| Python | How CI tests it | Upstream end of life |
| --- | --- | --- |
| `3.10` | the package installed as a user would, its tests (bit-for-bit bench parity included) and `python -m frontierfly.doctor` | 2026-10 (past; see below) |
| `3.12` | Python pilots (`pilot.py`) run in the bench sandbox by the unit tests | 2028-10 |
| `3.13` | the package, as for 3.10 | 2029-10 |
| `3.14` | the package, as for 3.10 | 2030-10 |
| `3.15` | the package, as for 3.10 | 2031-10 |

`pyproject.toml` asks for Python `>=3.10`. The wheel brings its own Node.js from PyPI, so no separate Node.js
is needed; `pypi.yml` installs it with pip from the project's index, checks the bundled Node.js runs, trains the
example and runs the package's tests on Linux (x64 and ARM), macOS (ARM) and Windows (x64), under Python 3.12.
Python 3.10 has passed its upstream end of life; it stays supported, and tested, until the next major release
(3.0.0), which may drop it. Dates are from the
[Python release cycle](https://devguide.python.org/versions/).

### Autopilots in the loop (simulation only)

| Autopilot | Version CI flies | When |
| --- | --- | --- |
| PX4 SITL | `v1.15.4` | every pull request, and weekly ([AUTOPILOTS.md](AUTOPILOTS.md)) |
| ArduPilot SITL (ArduCopter) | `Copter-4.5.7` | the same |

Other versions speak the same MAVLink and JSON interfaces and usually work; only these are checked. The ROS 2
bridge is tested against ROS 2 Jazzy's rosbridge server on every pull request ([ROS2.md](ROS2.md)).

## Which releases get fixes

| Release line | Gets |
| --- | --- |
| The newest release | every fix, in the next patch or minor release |
| The last minor of the previous major version | fixes for security problems of high or critical severity, for 90 days after the next major version ships |
| Anything older | nothing: upgrade. Within a major version an upgrade is safe by the [API contract](API.md) |

There is no separate long-term-support line. Fixes land on `main` first, which is also what the
[live site](https://alexnieves-cs.github.io/frontier-fly/) serves.

## Deprecation

**Code, commands and file formats.** [API.md](API.md#deprecating-and-removing) is the policy: a stable name is
marked deprecated, announced under `### Deprecated` in the changelog, kept working for at least one minor
release, and removed only in a major release. Experimental names may change in any minor release, and the
changelog says how.

**Platforms.** A Node.js, Python or browser version in the tables above is dropped only in a major release, or
in a minor release once it has passed its upstream end of life. Either way the changelog announces it under
`### Deprecated` at least one release before, and this page says so too.

**Scores.** A committed score never moves within a major version ([API.md](API.md#scores-are-part-of-the-contract)).

## Getting help

| You have | Go to | First reply |
| --- | --- | --- |
| A bug | an issue, with the [bug template](https://github.com/alexnieves-cs/frontier-fly/issues/new?template=bug_report.yml) | aim: within two weeks |
| A benchmark result from your machine | the [benchmark template](https://github.com/alexnieves-cs/frontier-fly/issues/new?template=benchmark_report.yml) | aim: within two weeks |
| An idea or a question | the [feature template](https://github.com/alexnieves-cs/frontier-fly/issues/new?template=feature_request.yml), or a blank issue | aim: within two weeks |
| A security problem | a private report ([SECURITY.md](../SECURITY.md)), never a public issue | within one week |

Answers first check the [FAQ](FAQ.md), the [guide's honest limits](GUIDE.md#honest-limits) and
[intended use](INTENDED_USE.md): simulation only, civilian only. Requests outside that scope are closed.
There is no paid support and no guaranteed fix time for bugs. Pull requests are the fastest route to a fix:
[CONTRIBUTING.md](../CONTRIBUTING.md) and [your first contribution](FIRST_CONTRIBUTION.md) show the way.
