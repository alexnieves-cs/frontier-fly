# Tutorials

Five walk-throughs, each one task from an empty folder to a result, with every command and file on the page.
They are for people who want to use frontier-fly in their own work; the [reference pages](../README.md#reference)
say everything a tool can do, and these say how to get one job done with it.

| Tutorial | What you do | Needs | Time |
| --- | --- | --- | --- |
| [Evaluate your planner in 10 minutes](evaluate-your-planner.md) | Install with pip, write a planner as a FrontierBench pilot, score it next to the view-first planner and read the comparison flight by flight | Python | 10 min |
| [Train a policy](train-a-policy.md) | Meet the Gymnasium env, train a network by imitation (DAgger) with numpy alone, wrap it as a pilot and score it against controls | Python | 10 min |
| [Import your building](import-your-building.md) | Draw a flat in GeoJSON, check it, see what a missing door does, fly three pilots through it, do the same with a robot's occupancy map, and train on it | Python | 10 min |
| [Gate your CI](gate-your-ci.md) | Set up a planner repository and an experiment file, watch the gate pass a refactor and fail a change that flies worse, and add the GitHub Actions workflow | git, Node.js | 15 min |
| [Embed a mission](embed-a-mission.md) | Record a search-and-rescue mission as an MCAP flight log and put it, with a live flight, on a web page that reacts to both | Node.js, a browser | 10 min |

Every tutorial is simulation only, for civilian use ([INTENDED_USE.md](../INTENDED_USE.md)). The commands are
for a bash or zsh shell on Linux or macOS; on Windows, use WSL or translate the few shell lines.

## These pages are tested

CI runs every tutorial on every pull request, as a reader would: each in a fresh folder, every command in page
order in one shell, every file written where the page says, and the output checked against the output shown
under it (the words must match; numbers may move as the simulator and pilots improve). A tutorial that stops
working fails the build (the `tutorials` job, [`scripts/tutorials/`](../../scripts/tutorials/run.mjs)). What a
reader would fetch from the project site (the pip index, `embed.js`, the sample buildings) is served from the
commit under test, so the pages are checked against the code they will ship with.

To run them yourself from a checkout:

```bash skip
npm run build                          # the embed tutorial needs the built site
npm run tutorials -- --site dist       # all five
npm run tutorials -- train-a-policy    # one, by its file name
npm run tutorials -- --list            # what each needs
```

A code block's first word is its language; the words after it tell the runner what to do with it, and neither
GitHub nor the docs site shows them. `bash` blocks run (`exit=1` expects that exit code, `skip` never runs, for
a clone or a push, `background` leaves a server running); `file=<path>` writes the block to that path; `text
output` under a command is the output it must print; `text open` opens a URL in Chromium and checks its console
against the output block under it. The first line of the page, a comment, says what the tutorial needs:
`python`, `checkout` (a copy of the commit under test as `./frontier-fly`) or `browser`.
