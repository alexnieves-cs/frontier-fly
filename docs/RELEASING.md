# Releasing

Four things ship from this repository. Each is built and tested in CI on every change; the site and the
container image publish on their own.

| What | Where | Workflow | Publishes |
| --- | --- | --- | --- |
| Site | GitHub Pages | `pages.yml` | On every push to main |
| Container image (CLI) | `ghcr.io/alexnieves-cs/frontier-fly` | `docker.yml` | On push to main (`latest`, `sha-<commit>`) and on `v*` tags (`1.2.3`, `1.2`) |
| Python package `frontierfly` | PyPI (not published yet) | `pypi.yml` | On a published GitHub release, or by hand with **publish** set, once the `PYPI_PUBLISHING` variable is `true` |
| Policy weights and model card | Hugging Face Hub | `huggingface.yml` | Only when run by hand with **upload** checked |

## Cutting a release

Releases are staged by the `release-pr` workflow; the only step that needs a person is the Publish button.

1. **Actions, release-pr, Run workflow** on `main`, with the version: `minor`, `patch`, `major` or an explicit
   `X.Y.Z`, and optionally the notes' opening paragraph. The workflow bumps the version everywhere it is written
   (`package.json`, `package-lock.json`, `python/pyproject.toml`, `frontierfly.__version__`, `CITATION.cff` with
   its release date), turns the changelog's `## Unreleased` section into `## X.Y.Z (date)` above a fresh empty
   one, and opens the pull request **Release X.Y.Z** with the notes as they will appear. It starts CI on the
   branch itself, since a pull request a workflow opens starts no runs of its own. To change the notes, edit
   that section of `CHANGELOG.md` on the branch: the paragraph under the heading is the summary (when the
   Unreleased section had none, the workflow writes one listing its topics).
2. **Merge it.** The version on `main` now has no published release, so the workflow builds every file from the
   merge commit: the tech report PDF, the headless CLI tarball and the wheel and sdist, each with its bill of
   materials, plus `SHA256SUMS`. It signs them (build provenance and SBOM attestations), saves them with the
   notes as a **draft** release `vX.Y.Z`, and checks the draft carries every file. The run page links the draft.
   The draft then stays at that commit. Later merges to `main` leave it alone unless they change the release
   itself: its version, or its section of `CHANGELOG.md`. So work merged while a release waits to be published
   stays in `## Unreleased` and out of the release. To put a fix into a staged release, add a line about it to
   that release's section of the changelog in the same pull request; merging it rebuilds the draft from the new
   commit. If a staging run fails, rerun it from its run page.
3. **Publish the draft** on the Releases page. Publishing makes the tag; `release.yml` sees the report and CLI
   already there and leaves them as reviewed, `pypi.yml` uploads the wheel (once trusted publishing is set up),
   `docker.yml` tags the image `X.Y.Z` and `X.Y`, and Zenodo archives the release.

The same steps run locally without the workflow: `npm run release:prepare -- minor` edits the files (commit
nothing until you have read the diff) and `npm run release:notes` prints the notes for the current version.

**Dry run.** Run the workflow with **dry_run** checked: it cuts the changelog without committing, builds and stages
a complete draft named `vX.Y.Z (dry run)` under a throwaway tag, checks it, and deletes it (check **keep_draft**
to look at it first, then delete it by hand). Every pull request that changes the release scripts or workflows
runs the same dry run. If there is nothing unreleased, a dry run stages the current version as it stands.

If the run cannot open the pull request (Settings, Actions, General, Workflow permissions, "Allow GitHub Actions
to create and approve pull requests" is off), the branch `release/vX.Y.Z` is still pushed and the run page
gives the link to open the pull request by hand.

A GitHub release also triggers `release.yml`, which attaches the tech report PDF and the headless CLI
(`frontier-fly-cli-<version>.tar.gz` with its SPDX bill of materials), and Zenodo archives the release under the concept DOI [10.5281/zenodo.23717793](https://doi.org/10.5281/zenodo.23717793).

The site, CLI, image and wheel each carry a bill of materials and a signed build provenance attestation, made by the
workflow that builds it; [SECURITY.md](../SECURITY.md#supply-chain) lists them and shows how to verify one.

## Container image

Nothing to set up: the workflow pushes with the repository's own token. The first push creates the package
under the owner's account, private. To let anyone `docker pull` it, open the package page
(github.com/users/alexnieves-cs/packages/container/package/frontier-fly), **Package settings**, and set the
visibility to public; check that it is linked to this repository. (Done for this repository: the image pulls anonymously.)

## Python package on PyPI

The wheel is pure Python plus the bundled simulator (`npm run build:py`), so one `py3-none-any` wheel
covers every platform; Node.js comes from its `nodejs-wheel-binaries` dependency (node on `PATH` where that has no
wheel). Until PyPI is set up, pages.yml serves the wheel built from `main` as a pip index on the site
(`scripts/py/pip-index.mjs`, `<site>/pip/simple/`), and pypi.yml's install jobs install from that index on Linux,
macOS, Windows and a container with no Node.js.

`frontierfly` is not on PyPI yet: until the trusted publisher below exists, install it from a checkout
(see [python/README.md](../python/README.md#install)). The workflow builds and tests the wheel either way, and
skips the upload with a notice, not a failure, while publishing is not configured.

Once, on [pypi.org](https://pypi.org/manage/account/publishing/) (and on
[test.pypi.org](https://test.pypi.org/manage/account/publishing/) to rehearse), add a pending trusted
publisher: project `frontierfly`, owner `alexnieves-cs`, repository `frontier-fly`, workflow `pypi.yml`,
environment `pypi` (`testpypi` on TestPyPI). No token goes into the repository. Then set the repository
variable `PYPI_PUBLISHING` to `true` (Settings, Secrets and variables, Actions, Variables).

Each release:

1. The release pull request bumps the version in `package.json`, `python/pyproject.toml` and
   `frontierfly.__version__` together (a test checks they match); PyPI never accepts the same version twice.
2. Optionally rehearse: Actions, **pypi**, **Run workflow** on main, publish `testpypi`; check
   `pip install -i https://test.pypi.org/simple/ --extra-index-url https://pypi.org/simple frontierfly`.
3. Publish the GitHub release (`v1.2.3`; see [Cutting a release](#cutting-a-release)). `pypi.yml` uploads the wheel to PyPI, `release.yml` attaches the
   report PDF and `docker.yml` tags the image. Running **pypi** by hand with publish `pypi` does the same
   upload.

## Policy on the Hugging Face Hub

`npm run hf:stage` writes `dist-hf/`: `policy.bin`, `pretrained.bin`, the result JSON, and a model card
generated from `docs/headline.json` and `bench/results/`, so the card's numbers are the README's. Running the
workflow without **upload** stages the same folder as an artifact and prints the card on the run page, to
review first.

Once, on [huggingface.co](https://huggingface.co/settings/tokens): create a token with write access and save it
as the repository secret `HF_TOKEN` (Settings, Secrets and variables, Actions). Then Actions,
**huggingface**, **Run workflow**, with the model repository (`<user>/frontier-fly-policy`) and **upload**
checked. The workflow creates the repository if it does not exist (public) and uploads a new commit to it.

Republish whenever the shipped checkpoint or the headline numbers change.
