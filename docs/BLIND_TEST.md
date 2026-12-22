# The blind test

A pilot can be tuned, on purpose or by accident, to a test it knows. The blind test is the
[crash test](CRASH_TEST.md) flown in buildings that did not exist when the pilot was written. The results are on the
[results page](https://alexnieves-cs.github.io/frontier-fly/results.html), with every flight and what it takes to
check them. Nobody outside this project has entered until that page says so: a pilot marked **ours** is ours.

Everything here is simulated. A good result is a reason to go on to careful real tests, never a safety certificate.

## How a round works

1. **The entries are fixed.** A round flies the folders in
   [`blind/entries`](https://github.com/alexnieves-cs/frontier-fly/tree/main/blind/entries) as one commit on `main` has them.
2. **Then a key is drawn**: 256 random bits, from the operating system of the machine that runs the round. The key and
   a flight's seed together decide the building, the furniture, the people, the wind and the noise. Before this moment
   there is nothing to leak.
3. **Every entry flies the same 300 flights**: 30 new buildings under each of the crash test's ten conditions, on the
   default drone. An entry from an earlier round flies again, so every row of a round is on the same buildings.
4. **The round is published**: the key, the commit, the public log of the run, and each entry's full report with
   replays. The verdict is the crash test's own, worked out from the flights with no rule of its own for this test.

The workflow is [`blind-round.yml`](https://github.com/alexnieves-cs/frontier-fly/blob/main/.github/workflows/blind-round.yml).
It runs on GitHub's free machines for public repositories and needs no secret. A maintainer starts it by hand.

## Enter a pilot

Add one folder, `blind/entries/<your-pilot>`, with lower-case letters, digits and `-` in its name:

| File | What |
| --- | --- |
| `entry.json` | `name`, `team`, `about` (one line, at most 300 characters) and, if you like, `link` (https) |
| `pilot.ts`, `pilot.js` or `pilot.py` | One of the three, written to the [pilot interface](PILOTS.md) |
| Anything the pilot reads | Weights, tables, more source. At most 200 files and 20 MB in all, no links |

A Python pilot can import what [`blind/requirements.txt`](https://github.com/alexnieves-cs/frontier-fly/blob/main/blind/requirements.txt)
lists (numpy, gymnasium and ONNX Runtime) and the `frontierfly` package. Copy
[`waypoint-python`](https://github.com/alexnieves-cs/frontier-fly/tree/main/blind/entries/waypoint-python) to start. Then try it the way a
round will fly it, in public practice buildings (needs Docker and Node.js 22):

```bash
npm ci
npm run blind -- image
npm run blind -- check blind/entries/my-pilot
npm run blind -- try blind/entries/my-pilot --buildings 3
```

Open a pull request with the folder. CI does the same, a maintainer reads the code, and once it is merged your pilot flies
in the next round and in every round after it, until you ask for it to be taken out. **Your code and its results are
public**, good or bad, and the code is under this repository's MIT licence.

What your pilot gets for each flight:

- A fresh container with one processor, 2 GB of memory, no network and a read-only disk (64 MB of scratch space in `/tmp`).
  Nothing it writes or remembers is there in the next flight.
- 60 seconds to load, then as much thinking time as the flight is long: 120 seconds over all its steps, and at most 10
  for one. When it crashes, answers nonsense or runs out of time, the drone hovers where it is to the end of the
  flight, which then counts as it ended. The results say how often that happened.

## How well hidden the buildings are

**Hidden for certain, from everyone.** While an entry can still be changed, its round's buildings do not exist. We
cannot have tuned our own pilots to them either.

**Hidden from the pilot in flight.** The simulator, the building, the key and the seed are in another process, outside the
container. The pilot is sent what a drone would sense and answers with where to go. It is not told the seed or the
condition. The key is too long to guess: with a short one, a pilot could try them all against the public generator
until one matched the walls it saw. CI attacks the container on every change to it: attempts to read the machine's
files and processes, reach the network, find the key, remember an earlier flight, use more than its share and forge an answer
([the attacks](https://github.com/alexnieves-cs/frontier-fly/blob/main/tests/blind/containment.test.ts)).

**Not hidden:**

- **What kind of building it will be.** The generator, the ten conditions and the drone are public, and you can practise on as
  many buildings like these as you want. The test catches a pilot fitted to particular buildings. It does not catch
  one fitted to this generator, and says nothing about buildings that the generator cannot make.
- **Earlier rounds.** Their keys are published, so their buildings are practice material from then on. Compare pilots within one round.

**What could still go wrong:**

- **A way out of the container.** Docker shares the machine's kernel. A pilot with an unknown flaw in either could get out
  onto the machine that is flying it. There it could read the round's key and forge its own result, and with more
  work disturb other entries' results in that round. It would find no secret: the machine is GitHub's, is thrown away
  after the job, and holds a token that can only read this public repository and files of the same run.
  The step that publishes runs no entry, takes each entry's flights only from that entry's job, and judges them again.
- **Us.** We start the rounds and merge the entries. We could start a round, dislike it and draw again. The list of
  [every run](https://github.com/alexnieves-cs/frontier-fly/actions/workflows/blind-round.yml), with failed ones and repeated
  attempts, is public, and a finished round that never appears on the results page is a fair thing to ask about.
- **A lucky round.** 300 flights leave a margin of several points on a crash rate. The page shows the 95% interval. That interval treats flights as independent, and they are not quite: ten flights share each building. Drawing whole buildings at random instead made most of round 1's ranges wider, by up to five points.
- **A flight that depends on the clock.** A pilot that thinks for as long as it is given, or runs out of time, can fly a little
  differently on a slower machine. Every other flight comes out the same each time.

## Check a round

```bash
npm run blind -- verify --round 1                  # every entry, every flight
npm run blind -- verify --round 1 --entry nearest-frontier
npm run blind -- verify --round 1 --sample 20      # a few flights of each
```

This works each row out again from its report and flies the flights again with the published key. Built-in pilots
fly without Docker; an entry with its own code flies in its container, if its folder has not changed since (otherwise
check out the round's commit first). On the results page, **Report** opens an entry's flights, where a built-in pilot's
can be flown again in the browser. The files are signed by the run that made them:

```bash
gh attestation verify public/blind/round-1/round.json -R alexnieves-cs/frontier-fly
```

## For maintainers

Reviewing an entry: it runs only in the container, but it becomes part of the repository. Read all of it. Refuse code that is
hidden (minified, encoded, or binary beyond model weights), anything aimed at the machine it runs on, a team name or
description that claims to be somebody else, and anything outside [the intended use](INTENDED_USE.md). The `team`
name `frontier-fly` is kept for our own pilots. Merge a pull request that touches `scripts/blind`, `blind/Dockerfile` or a
workflow only as what it is: a change to the test, never as part of an entry.

Flying a round: **Actions > blind-round > Run workflow** on `main`. The run pushes the branch `blind/round-<n>` and its
summary links the pull request to open. Publish every round that finishes, whatever it says. When a job fails for a
reason that has nothing to do with the pilot, use **Re-run failed jobs**, which keeps the same key.
