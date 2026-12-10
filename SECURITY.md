# Security

frontier-fly is a static site: everything runs in the visitor's browser, and there is no server, account, or stored data. The parts that could still matter are the pages themselves (for example, a crafted share link that runs script) and the CI workflows that score benchmark entries from pull requests.

## Reporting a problem

Please report it privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability**. If that button is not available, open an issue that says you have a security report, without the details, and the maintainer will arrange a private channel.

You can expect a first reply within a week. Fixes land on `main`, which is what the live site serves.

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
