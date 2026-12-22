# Benchmarks

Every number on this page comes from a script in this repository. `npm run bench` writes `docs/benchmarks.json`, `npm run study:coverage` and `npm run study:missions` write `docs/study.json` and `docs/mission-bench.json`, `npm run media` writes `docs/media/media.json`, and `npm run docs` renders them into this page, [REPORT.md](REPORT.md) and [RESULTS.md](RESULTS.md). Nothing is typed in by hand. When a target is missed, the table says so.

{{PROVENANCE}}

## Against the project goals

{{TARGET_TABLE}}

## Coverage

{{PROTOCOL}}

The **browser pilot** is what the live demo flies when you pick **Policy**: observations go through the checkpoint's running normalization (clipped to ±5), or straight to the network when that normalization is the identity, as it is for the shipped checkpoint. **Raw observations** always feeds the network unnormalized, the way `npm run eval:coverage` does. Both rows are kept so a checkpoint with a real normalizer shows any gap between the two. The seeds and step budgets are the fixed protocol in `src/eval/coverage.ts`. The **lidar heuristic** is the scripted pilot the screenshot URLs use. It is a floor for comparison, not a learned policy.

{{COVERAGE_TABLE}}

<details>
<summary>Per-seed results</summary>

{{PER_SEED_TABLE}}

</details>

## Coverage study on fresh buildings

{{STUDY_NOTE}}

The **oracle teacher** reads the true floor plan; it is the DAgger teacher the policy imitates, so it bounds what imitation can reach. The **sensor-only planner** (`src/sim/sensorPlanner.ts`) plans frontier routes on the drone's own lidar map and filters every velocity through the lidar ring. The **lidar guard** (`src/sim/lidarSafety.ts`) wraps the policy's action with that same filter and holds 1.15 m above the floor. [REPORT.md](REPORT.md) discusses what these numbers mean.

{{STUDY_HEADLINE}}

<details>
<summary>Every condition and pilot</summary>

{{STUDY_TABLE}}

</details>

## Simulator throughput

Single-thread numbers are Node on the machine above. The worker rows use `node:worker_threads` and the same rollout code the browser workers run: the physics row two envs per worker with the lidar heuristic, the policy row eight envs per worker, one batched forward pass per step, and episode resets onto pre-built worlds (`src/sim/worldPool.ts`), timed after a short warm-up. Until v0.8 the browser ran two envs per worker and rebuilt the building and its Rapier world on every reset, which measured 3,958 env steps/s on the same machine type.

{{THROUGHPUT_TABLE}}

## Rendering

{{RENDER_NOTE}}

{{RENDER_TABLE}}

## Missions

{{MISSION_TABLE}}

### On fresh seeds

{{MISSION_BENCH_NOTE}}

{{MISSION_BENCH_TABLE}}

## Indoor hazards

Shut and ajar doors, glass and mirrors, and smoke; method and pass conditions in [REPORT.md](REPORT.md#doors-glass-and-smoke). Coverage on fresh hard buildings 86001–86030 (mean coverage, crashes of 30, ratio to the pilot's own no-hazard run):

{{HAZARD_COVERAGE_TABLE}}

Missions on fresh worlds from 86501:

{{HAZARD_MISSION_TABLE}}

## Reproduce

```bash
npm ci
npm run bench           # coverage on the eval seeds, throughput, and a 10-seed mission bench
npm run study:coverage  # every pilot on 30 fresh buildings per condition, docs/study.json (minutes on 4 cores)
npm run study:missions  # three indoor explorers on 30 fresh worlds per scenario, docs/mission-bench.json
npm run media   # headless video capture and frame rates (needs ffmpeg)
npm run docs    # re-render this page and the RESULTS.md tables
```

Seeds can be overridden with `BENCH_EASY_SEEDS=1,2,3` and `BENCH_HARD_SEEDS=...`, and the checkpoint with `BENCH_CHECKPOINT=path.json`.
