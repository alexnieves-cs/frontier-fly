# Your first contribution

The whole way from a clone to a merged pull request. Every command here was run, in this order, in a fresh clone
on a clean Linux container on 2026-12-11; the times are from that run, on four CPU cores. Yours will differ, but
not by much. That run found one gap, now step 2's `npx playwright install chromium`: without it
`npm run check:pages` stops at once with "Executable doesn't exist".

If something on this page does not work for you, that is a bug in this page: open an issue.

## 1. Find something to do

- Issues labelled [`good first issue`](https://github.com/alexnieves-cs/frontier-fly/labels/good%20first%20issue)
  are small and say which files to touch and how to check the result.
- Or bring your own: a pilot for the scoreboard ([ADD_A_PILOT.md](ADD_A_PILOT.md)), a building or a new kind of
  world ([ADD_A_WORLD.md](ADD_A_WORLD.md)), a sensor ([ADD_A_SENSOR.md](ADD_A_SENSOR.md)), a fix for something
  that annoyed you.

Comment on the issue (or open one) before you start on anything bigger than a typo, so nobody builds the same
thing twice and you hear early if it does not fit the project: simulation only, civilian only
([INTENDED_USE.md](INTENDED_USE.md)).

## 2. Get the code

You need git and Node.js 22 or newer ([SUPPORT.md](SUPPORT.md) lists what is tested). Python is only needed
for the Python package and Python pilots. No GPU, no Docker, no accounts.

[Fork the repository](https://github.com/alexnieves-cs/frontier-fly/fork) on GitHub, then:

```bash
git clone https://github.com/<you>/frontier-fly.git     # about a minute: the repository holds its results and media
cd frontier-fly
npm ci                                                   # under a minute
npx playwright install chromium                          # once: the headless browser npm run check:pages uses
git switch -c my-change
```

`npm run dev` serves the site at <http://127.0.0.1:3000> and reloads as you edit. A [Codespace](https://codespaces.new/alexnieves-cs/frontier-fly?quickstart=1)
has all of this ready in the browser.

## 3. Make the change

Find your way around with [ARCHITECTURE.md](ARCHITECTURE.md), the generated map of `src/`. Three rules catch
most first pull requests:

- **Headless code stays headless.** `src/sim`, `src/gen`, `src/shared`, `src/rl` and `src/world/outdoor` run in
  Node, workers and Python, so they import no Three.js and touch no DOM. ESLint stops you.
- **Same seed, same flight.** Simulator code draws randomness from `src/shared/rng.ts` and does trigonometry
  with `src/shared/fdlibm.ts`, never `Math.random` or `Math.sin` ([DETERMINISM.md](DETERMINISM.md)).
- **Generated files are generated.** Tables in the README, BENCHMARKS.md and the leaderboard come from
  `npm run docs`; edit the templates in `scripts/docs/`, never the output.

A change to what the drone does comes with a scored number: [the benchmark rule](../CONTRIBUTING.md#the-benchmark-rule).
A new page of docs needs nothing but the Markdown file in `docs/` and a line in [docs/README.md](README.md).

## 4. Run the checks

These are the checks CI runs on every pull request. Run them before you push; each one names what it is
unhappy about.

| Command | What it checks | Time |
| --- | --- | --- |
| `npm run lint` | ESLint, including the headless rule | 11 s |
| `npm run typecheck` | TypeScript, strict | 12 s |
| `npm test` | Every unit test, the fuzzers and the docs links | 6 min |
| `npm run build` | The site and the docs site | 15 s |
| `npm run check:pages` | Every built page loads, with its security policy and no errors (after `build`) | 65 s |
| `npm run api:check` | The public API report matches the code | 4 s |

While you work, run only what you touched: `npx vitest run tests/unit/<file>.test.ts`. If `api:check` fails, you
changed the public API: run `npm run api:report` and commit the new `api/frontier-fly.api.md`
([API.md](API.md#changing-the-api) says what counts as breaking). CI also runs the end-to-end browser tests,
the Python package, the speed budgets and the same-flight check on six platforms;
[CONTRIBUTING.md](../CONTRIBUTING.md#before-you-open-a-pull-request) has the commands for each, but you rarely
need them locally.

A pilot change also needs its score: `npm run bench:score -- --pilot <file> --split dev`
(11 s for the example pilot on one task's 20 dev buildings).

## 5. Open the pull request

```bash
git add -A && git commit -m "Say what a user would notice"
git push -u origin my-change
```

GitHub then offers **Compare & pull request**. The template asks what changes for a user, before and after, and
has a short checklist; if the drone flies differently, put the numbers in. A short pull request that does one thing is reviewed fastest.

What happens next:

1. Within half an hour a bot labels the pull request by the parts it touches and, on your first one, says hello.
2. CI runs. On a newcomer's pull request GitHub may wait for a maintainer to approve the run first.
3. A maintainer reviews it, usually within two weeks ([SUPPORT.md](SUPPORT.md#getting-help)). Expect questions
   about numbers and about anything that could move a committed score.
4. Once CI is green and the review is done, it is squash-merged into `main`, which is what the live site serves.
   Your change is in the next release's changelog.

By contributing you agree your work is licensed under the [MIT license](../LICENSE).
