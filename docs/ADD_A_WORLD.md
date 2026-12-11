# Add a world

A world is what the drone flies through: the building, and the conditions in it (light, wind, smoke, shut
doors, people walking past). There are three ways to add one, from no code at all to a new track on the
scoreboard. Start with the smallest that does what you need.

## 1. Fly your own building (no code)

Import a floor plan as GeoJSON, ASCII DXF or a robot's ROS occupancy map, or draw one on the
[Your building](https://alexnieves-cs.github.io/frontier-fly/build.html) page, and fly it:

```bash
npm run cli -- import public/buildings/office.geojson     # can it be flown? what is wrong?
npm run cli -- fly public/buildings/office.geojson --pilot planner-view --flights 5
```

(`frontier-fly import` and `frontier-fly fly` with the CLI from a release or the Docker image.) The importer says
which rooms the drone cannot reach and why. [BUILDINGS.md](BUILDINGS.md) has the formats, what a plan needs and
the limits. Nothing here needs a pull request: the plan is yours.

## 2. Change the conditions (no code)

A drone file's optional `world` block replaces a task's wind and lighting for every flight
([DRONES.md](DRONES.md#world-optional)):

```json
"world": { "windMps": 1.5, "lighting": "night-dark" }
```

Copy [`drones/frontier-ducted.json`](../drones/frontier-ducted.json), give it a new `id`, add the block and fly
with `--drone your-file.json`. A sweep file runs it against every pilot and seed in one go
([SWEEPS.md](SWEEPS.md)).

## 3. A new kind of world in the generator (code, and a track)

When the world needs something the generator cannot make yet, such as a new hazard or a new kind of layout, it
goes into the generator and onto the scoreboard. Open an issue first with what it stands for in a real
building and which pilots you expect it to hurt; this is the change reviewers look at hardest, because a
careless one moves every committed score.

[`src/gen/hazards.ts`](../src/gen/hazards.ts) is the model to copy. Shut and ajar doors, glass rooms, mirrors
and smoke were all added this way:

1. **Applied after generation, opt-in.** `applyHazards(spec, params)` takes a finished building and returns a
   changed copy. With no parameters set it changes nothing, so every existing task builds the same buildings,
   bit for bit, and every committed score stays put. Add your parameters to `HazardParams` in
   [`src/shared/types.ts`](../src/shared/types.ts) (or a parameter object of your own beside it), each one
   optional and off by default.
2. **Seeded.** Draw from `new RNG(seed, 'your-label')` ([`src/shared/rng.ts`](../src/shared/rng.ts)): a label of
   your own keeps your draws from shifting anything else's. Use `src/shared/fdlibm.ts`, not `Math`, for
   trigonometry, `exp`, `log` and `pow` ([DETERMINISM.md](DETERMINISM.md)).
3. **Still flyable.** Recompute the coverage denominator (`spec.reachableVoxels`) when the change closes off
   space, and never cut a building below what the drone can reach from the entrance
   (`HAZARD_MIN_REACHABLE` is how hazards do it).
4. **Headless.** Generation code runs in Node, workers and Python. No DOM and no Three.js under `src/gen` (ESLint
   blocks it); the 3D pages draw what the spec says.
5. **Tested.** [`tests/unit/hazards.test.ts`](../tests/unit/hazards.test.ts) is the pattern: the same seed gives the
   same building, the default changes nothing, and every room stays reachable over many seeds.
6. **Scored.** Add a task that turns it on, with its own dev and test seed blocks, the way the dynamic-hazards
   track was added to [`src/bench/hard.ts`](../src/bench/hard.ts), and score every pilot on the board on its
   test split once ([LEADERBOARD.md](LEADERBOARD.md)). Ask for free seed blocks in your issue: the project keeps
   a ledger of every seed used, and test seeds are never reused.

Then check that nothing else moved:

```bash
npm run bench:verify     # every committed scoreboard entry re-scores to its committed result
npm run determinism      # a sample of scoreboard flights re-flies bit for bit
```

and run the checks in [your first contribution](FIRST_CONTRIBUTION.md#4-run-the-checks).
