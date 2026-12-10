# The learned explorer

Short answer: a learned network now has its own column on the [scoreboard](../README.md#frontierbench-scoreboard). It does not fly the drone. It makes one decision: which candidate viewpoint the view-first planner goes to next. It was trained with reinforcement learning on the score the board counts. On fresh report-only seeds, flown once after it was frozen, it beats the hand-written goal rule it replaces on two tracks and ties it on four. It loses on one track it never trained on.

| Report block (flown once) | Learned explorer | View-first planner (rule) | Information gain | Learned − rule (95% CI) | Learned − information gain (95% CI) |
| --- | --- | --- | --- | --- | --- |
| Hard, 188001+ | **89.6%**, 0 crashes | 87.3%, 1 | 75.9%, 11 | **+2.4 (+1.1 to +3.8)** | +13.8 (+11.7 to +15.9) |
| Return, 188501+ | 75.8%, 3 | 75.4%, 0 | 64.8%, 10 | +0.5 (−2.0 to +2.6) | +11.0 (+7.3 to +14.9) |
| Overwatch, 189001+ | 64.2%, 2 | 55.8%, 3 | 64.9%, 4 | **+8.4 (+3.1 to +13.9)** | −0.7 (−5.9 to +4.5) |
| Drift, 189501+ | 80.6%, 2 | 80.1%, 0 | 61.3%, 24 | +0.5 (−1.1 to +2.0) | +19.3 (+14.9 to +24.1) |
| Degraded sensors, 195001+ | 80.7%, 3 | 80.9%, 6 | 48.3%, 61 | −0.1 (−3.1 to +2.6) | +32.4 (+27.2 to +37.6) |
| Hard drift, 195501+ | 61.7%, 1 | 59.2%, 1 | 41.1%, 32 | +2.5 (−3.7 to +8.4) | +20.6 (+13.5 to +27.5) |
| Dynamic hazards, 196001+ (never trained on) | 77.4%, 2 | 80.2%, 2 | 60.1%, 9 | **−2.8 (−5.3 to −0.4)** | +17.2 (+13.6 to +20.8) |

Each block is 30 flights per task. Every pilot flew the same buildings, and the differences are paired by flight. Overwatch scores the share of the flight the lost person is in view; every other row scores the forward camera's 3 m footprint. The numbers are in [docs/learned-explorer.json](learned-explorer.json) (`node scripts/docs/learned-explorer.mjs`); the flights are in `bench/results/learned-<block>-<track>/`.

On the scoreboard's own test splits, scored once for the new column like every other pilot, it is first on 7 of 9 rows and first by mean rank:

| Track (test split) | Learned explorer | View-first planner | Best other pilot |
| --- | --- | --- | --- |
| Hard | **89.0%**, 2 crashes | 87.9%, 4 | information gain 74.1% |
| Return | **76.6%**, 1 | 75.3%, 0 | information gain 62.0% |
| Drift | **80.1%**, 1 | 78.0%, 1 | information gain 63.0% |
| Hard drift | **62.1%**, 1 | 58.9%, 2 | information gain 43.6% |
| Degraded sensors | **80.7%**, 4 | 80.0%, 3 | NBVP 53.0% |
| Overwatch | 57.1%, 1 | 56.3%, 3 | **information gain 61.8%** |
| Integrity | 80.9%, 11 | 76.1%, 7 | **BA* coverage 81.5%** |
| Dynamic hazards | **77.2%**, 0 | 76.0%, 1 | information gain 62.4% |
| Legacy v3 (flown coverage) | **68.6%**, 1 | 67.6%, 0 | mission planner 68.0% |

The test-split margins over the view-first planner are small: 0.8 to 3.2 points. Each split was scored once, and the intervals are in [docs/scoreboard.json](scoreboard.json). The report blocks above are the cleaner comparison: they are fresh, paired, and carry their own intervals. The two disagree on overwatch (+8.4 on the report block, +0.8 on test) and on dynamic hazards (−2.8 on the report block, +1.2 on test). Read both as noisy, and read neither row as settled. On integrity the score depends on the flight and on the monitor, which is the same learned monitor in both house columns. There it crashes 11 times in 120 flights against the view-first planner's 7.

What this says, plainly:

- **The learned goal choice is worth having on the camera and overwatch tasks it trained on.** On Hard it adds 2.4 points with no crash in 150 flights. On overwatch it adds 8.4 points. That is the track where the hand-written rule lost to information gain before (55.8% vs 64.9% here); the learned explorer closes that gap to a tie.
- **On the own-pose tracks it is a tie.** These are drift, degraded sensors and hard drift. Training also flew the drift and degraded-sensor tasks; hard drift was held out. The intervals all straddle zero.
- **It does not transfer to the dynamic-hazards track.** That track has people walking and doors that swing shut. It arrived on `main` after training started and was never flown in training, so the network learned nothing about it. There it is 2.8 points below the rule, and the interval excludes zero. It still beats every published baseline there.
- **It is not a policy that replaces the planner.** Paths, braking, the trajectory tracker, camera aiming, the watch layer and the return supervisor are all the view-first planner's. A learned *goal choice* on top of a verified planner is the split learned next-best-view work usually makes, and the same one that worked for the quadrotor's waypoint picker ([QUAD_PICKER.md](QUAD_PICKER.md)).

## What it sees and decides

Every replan, the view-first planner groups the voxels it still wants to visit into clusters and offers the picker one candidate per cluster: the 12 best by the rule's own score, plus the current goal. The rule would take the cheapest candidate, with some hysteresis. The picker scores each candidate with `lin · x + w2 · tanh(W1 x + b1)` (32 hidden units) and the planner flies to the best one.

Each candidate has 24 features ([`src/sim/picker.ts`](../src/sim/picker.ts)), all from the drone's own maps and pose. 18 are the quadrotor picker's: path cost and length, the rule's score, cluster size, unknown space nearby, turning and reversing cost, a tracker flight-time estimate, open lane past the candidate, and context (time left, speed, number of candidates). Six are new for the view-first planner:

- `viewNear`: the share of known free voxels within 3 m that the lidar view mask has not yet had in sight.
- `camNear`: the same for the forward camera, which is what the board scores.
- `phase`: the planner's phase (unviewed, edge of unknown, sweep).
- `homeCand`, `homeNow` and `returnTask`: distances to the take-off point, and whether the flight counts only if the drone comes home.

The quadrotor picker's frozen 18-feature weights are zero-padded, so the default quad pilot flies bit-identically (tested).

The linear part starts as the rule and the hidden layer's output starts at zero. So before any training, the learned explorer flies **exactly** the view-first planner's flights (tested in [`tests/unit/learnedExplorer.test.ts`](../tests/unit/learnedExplorer.test.ts)). Learning only has to find improvements.

## How it was trained

Decision-level PPO ([`src/train/pickerPpo.ts`](../src/train/pickerPpo.ts)) treats one decision as one choice among the candidates. Its reward is the task's running score between this decision and the next ([`src/bench/run.ts`](../src/bench/run.ts) `progress()`), in percentage points:

- the camera footprint gained on camera tasks;
- the time the person has been in view on overwatch.

A return flight that does not come home loses at its last decision everything it saw, because the board scores it zero. A crash costs a fixed penalty. The discount is per env step (a semi-Markov step).

Script: [`scripts/train-view-picker.ts`](../scripts/train-view-picker.ts) (`npm run train:view`); worker job: [`src/train/viewPickerJob.ts`](../src/train/viewPickerJob.ts). All training ran on GitHub Actions (`train.yml`, `script=train:view`):

| Sweep | Run | Training tasks | Arms |
| --- | --- | --- | --- |
| A | 48184908420 | Hard, return, overwatch (12 tasks) | lr 3e-4, 1e-3, 3e-3; softer logits + entropy; 4 flights per task per update |
| B | 48234336061 | same | from A's best at lr 3e-4 and 1e-4; from the rule with 64 hidden; from the rule with crash cost 30; 8 flights per task |
| C | 48237635187 | + drift and degraded sensors (20 tasks) | from A's best at lr 3e-4 and 1e-4; from the rule; crash cost 30 |

Every arm learned. The practice score rose 2 to 4 points over the rule within about 100 updates, then plateaued.

## Seeds, in the order they were used

All in the seed ledger (`roadmap/next-wave-tracks.md`) before use:

1. **Training** flights draw buildings 186001-186999 for any training task.
2. **Practice, in-run** (187001 + 50 i + j, j < 20, task i of the training list): each run's own checkpoint choice, every 10 updates.
3. **Practice, selection** (same tasks, j = 20-49, all 20 tasks, 600 flights): choosing one network among the 12 finished runs' best checkpoints. The selection score was the mean track score minus 0.1 × the crash rate ([results/learned-explorer/selection.json](../results/learned-explorer/selection.json)).
   - The rule scored 76.3% with 15 crashes.
   - The chosen network (sweep B arm 3: from the rule, crash cost 30) scored 78.2% with 7 crashes.
   - The other candidates scored 76.6-77.9%.
4. **Report** blocks (table above), flown once after the network was frozen. The frozen network is [`src/bench/learnedExplorer.json`](../src/bench/learnedExplorer.json); its SHA-256 is in [results/learned-explorer/frozen.sha256](../results/learned-explorer/frozen.sha256).
5. **Scoreboard test splits**, scored once for the new pilot, like every other column.

Nothing was tuned on 188001+, 195001+ or a test split. One development check flew sweep A's best on the drift and degraded-sensor *dev* splits. On the sparse-lidar task it lost 4 returns, which is why sweep C added those tracks to training.

## Limits

- One decision is learned. The picker cannot change speed, aim the camera or decide when to go home. That caps how far it can move a score. The gain plateaued at a few points in every arm.
- The board's overwatch lead still belongs to information gain, by 0.7 points, within noise.
- Held-out conditions it was not trained on can cost it, as the dynamic-hazards track shows. Training on that track is the obvious next step.
- The picker scores 13 candidates every replan without the rule's early exit, which costs about 10% more planning time per flight.
