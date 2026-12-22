# Security

frontier-fly is a static site: everything runs in the visitor's browser, and there is no server, account, or stored data. The parts that could still matter are the pages themselves (for example, a crafted share link that runs script) and the CI workflows that score benchmark entries and [blind test](docs/BLIND_TEST.md) pilots from pull requests. What a blind test pilot can and cannot reach, and what an escape from its container would expose, is in [How well hidden the buildings are](docs/BLIND_TEST.md#how-well-hidden-the-buildings-are).

## Reporting a problem

Please report it privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability**. If that button is not available, open an issue that says you have a security report, without the details, and the maintainer will arrange a private channel.

You can expect a first reply within a week. Fixes land on `main`, which is what the live site serves.

## Supported versions

| Version | Security fixes |
| --- | --- |
| The newest release | Yes |
| The last minor of the previous major version | High and critical severity only, for 90 days after the next major ships |
| Older releases | No: upgrade |

The full support promise (platforms, deprecation, response times) is [docs/SUPPORT.md](docs/SUPPORT.md).

## What happens after you report

1. **Acknowledge**, within a week: the report is read, and you hear whether it is in scope.
2. **Reproduce and rate** the problem, privately in the advisory, with a severity on the CVSS scale. You can see
   and comment on the draft advisory throughout.
3. **Fix** it in a private branch of the advisory, with a test that fails before the fix. The aim for high and
   critical problems is a fix within 30 days of reproducing it; lower ones go into the next regular release.
4. **Release** a patch release of every supported version above, and redeploy the site.
5. **Disclose**: publish the advisory with the affected and fixed versions, credit you unless you would rather
   not be named, and request a CVE where one applies. Until then, please keep the details private.

## Supply chain

What CI checks, and what every shipped artifact carries:

| Check | Workflow | Fails when |
| --- | --- | --- |
| Code scanning (CodeQL: TypeScript/JavaScript, Python, the workflows) | `codeql.yml`, every pull request, main and weekly | a pull request adds a high-severity alert |
| Dependency review | `supply-chain.yml`, every pull request | a change adds an npm, pip or Actions dependency with a known vulnerability of moderate severity or worse (needs the repository's dependency graph on) |
| Vulnerability audit | `supply-chain.yml`, every pull request and main | any npm package in the lockfile has a known vulnerability of high severity or worse (`npm audit`), or any Python package the wheel installs has one at all (`pip-audit`) |
| Licences | `supply-chain.yml`, every pull request and main | any npm package in `package-lock.json`, or any Python package the wheel installs, has a licence outside [.github/license-policy.json](.github/license-policy.json) (permissive licences anywhere; MPL-2.0 only in build and test tools that never ship); `npm run check:licenses` runs the npm half locally |
| Pinned actions | all workflows | every third-party action is pinned to a full commit, and Dependabot bumps them weekly |

| Artifact | Bill of materials | Signed attestations (Sigstore, via GitHub) |
| --- | --- | --- |
| Site | `sbom.spdx.json` at the site root | build provenance and SBOM for the archive Pages deploys (`pages.yml`) |
| CLI | `sbom.spdx.json` inside the bundle; `frontier-fly-cli-<version>.spdx.json` beside the tarball on each release | build provenance and SBOM for `frontier-fly-cli-<version>.tar.gz` (`release.yml`) |
| Container image | BuildKit SBOM and provenance in the image index; `/opt/frontier-fly/sbom.spdx.json` for the CLI inside | build provenance and a full-image SPDX SBOM, pushed to GHCR beside the image (`docker.yml`) |
| Python wheel | `frontierfly/_server/sbom.spdx.json` for the bundled simulator; a CycloneDX SBOM of its Python dependencies in the run's artifacts | build provenance for the wheel and sdist, both SBOMs for the wheel (`pypi.yml`, on every non-pull-request run) |

The npm bills of materials are written by [scripts/security/sbom.mjs](scripts/security/sbom.mjs) from what each
bundler took in and the exact versions, sources and sha512 hashes in `package-lock.json`. The site's lists the
whole runtime dependency tree, so it can name a package the bundle left out, never the other way round.

To check that a file came from this repository's CI, with the [GitHub CLI](https://cli.github.com):

```sh
gh attestation verify frontier-fly-cli-1.5.0.tar.gz -R alexnieves-cs/frontier-fly
gh attestation verify oci://ghcr.io/alexnieves-cs/frontier-fly:latest -R alexnieves-cs/frontier-fly
gh attestation verify frontierfly-1.5.0-py3-none-any.whl -R alexnieves-cs/frontier-fly
```

## Page hardening

Every page carries a Content Security Policy, written by the build as the first tag in its `<head>` (GitHub
Pages cannot send headers). The policy lives in [scripts/security/csp.mjs](scripts/security/csp.mjs), with a
reason beside each directive:

- Scripts, workers, styles, fonts, images and data come from the site itself; nothing loads from another origin.
- Inline scripts run only by their sha256 hash (the build adds one for each); there is no `'unsafe-inline'` or `'unsafe-eval'` for scripts. `'wasm-unsafe-eval'` lets Rapier's physics WebAssembly compile, and does not allow `eval()`.
- Plugins, frames, form posts and `<base>` changes are blocked.
- Network connections go to the site, plus a WebSocket bridge on this machine (`ws://127.0.0.1` or `ws://localhost`) for the PX4 page.

`npm run check:pages` loads every built page (and, after a deploy, the live site) and fails on a page without
the policy or on any violation the browser reports, in the page or its workers.

## Outside input

Everything a visitor or a file can hand the code is checked before it reaches the simulator, and each reader is
fuzzed: `tests/fuzz/` runs property tests with [fast-check](https://fast-check.dev) on a fixed seed and budget
inside `npm test`, so CI replays the same cases on every run.

| Input | Reader | What the fuzzer holds it to |
| --- | --- | --- |
| Share links (`?seed=`, `?tod=`, `?stage=`, `?drones=`, `?speed=`, `?ws=` and the rest) | `src/shared/urlParams.ts`, each page's reader | always a usable value: seeds are whole numbers from 1 to 2^32 - 1, counts and times stay in range, no NaN or Infinity; the PX4 bridge address is only ever on this machine; every link the site writes opens unchanged |
| Mission links (`mission.html#m=...`) | `decodeMissionHash` | a mission that validates, or a list of issues; never a throw |
| QGroundControl `.plan` files | `importQgcPlan` | a mission that validates, or a reason for refusing it |
| Policy checkpoints (JSON or binary) | `parseCheckpoint` | an "invalid checkpoint" error naming the problem, or a network whose arrays fit its declared shape and whose actions are finite |
| Floor plans and multi-storey homes | `parsePlanSet`, `parseHomeSet` (`src/plans/validate.ts`) | refused with the record and field at fault, or converted to a building on a bounded grid (plans up to 200 m across) |
| CLI options | `scripts/cli/args.ts` | parsed, or a usage error (exit code 2) |

To hunt longer than CI does: `FUZZ_RUNS=20000 npm run test:fuzz` (or pick a stream with `FUZZ_SEED`). A failure
prints the seed and path that replay it.
