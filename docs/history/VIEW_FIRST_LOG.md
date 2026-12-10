# View-first planner: development log

> **Status: historical.** Retired on 2026-12-10. This is the round-by-round log of how the view-first planner was built and tested, versions 1 to 4, with every seed block flown along the way. How the planner works now is in [VIEW_FIRST.md](../VIEW_FIRST.md), and its current results are on the [scoreboard](../../README.md#frontierbench-scoreboard) and in [LEADERBOARD.md](../LEADERBOARD.md). The tables below are as each round flew them and are not regenerated.

FrontierBench scores two kinds of coverage ([LEADERBOARD.md](../LEADERBOARD.md)). *Flown* counts the 0.5 m voxels the
drone's center flew through. *Footprint* counts what came within 3 m of the sensor, the way exploration papers
score coverage. The sweeping planner was built for the first, and on the second a 2016 next-best-view planner
(NBVP, Bircher et al.) beat it: 89.7% against 87.7% for the quad-aware planner on the v3 test split.

The view-first planner (`planner-view` in `src/bench/baselines.ts`, `SensorPlannerOptions.view` in
`src/sim/sensorPlanner.ts`) changes one rule of the planner. A voxel stops being a goal once the drone's **own**
lidar plane has had it in line of sight within 3 m (72 rays cast over the drone's own map, stopping at anything
it has not seen free), not once the drone has flown through it. The search, the path cost, the safety filters,
the quadrotor tracker and the climber are unchanged. When nothing known is left unviewed, it flies to the edge of
unknown space (unflown voxels next to unmapped ones), and when that is gone too it goes back to the flown-voxel
goals and sweeps with the time left. Each replan starts again from the view goals. It reads no
ground truth; the footprint metric's ground-truth rays never reach the pilot.

Going for views means longer legs at cruise speed. On the quadrotor that brought two crashes on the dev split, so
the quadrotor's braking margin was raised from 0.25 m to 0.30 m, chosen among 0.25, 0.30 and 0.35 m on 100 practice
flights (90501-90600).

## Version 2 of the rule (FrontierBench Hard)

The first version (PR #126) went straight from view goals to sweeping. [FrontierBench Hard](../LEADERBOARD.md#frontierbench-hard)'s
40 m buildings showed why that was wrong: the 32-beam lidar ring maps a long corridor only where a beam happens
to run along it, so the drone viewed the mapped part, found nothing left, and swept the first quarter of the
building for the rest of the flight. Adding the edge-of-unknown step lifted the hard dev split's camera score
from 75.1% to 79.0% (crashes 3 to 0 of 100) and the v3 practice block's footprint from 98.3% to 99.5%. It costs
flown coverage (69.2% to 66.4% on practice), because time goes to mapping corridors instead of sweeping.

Because the code changed after the report-only block below had been flown, v2 was checked again on a **new**
report-only block, 94001-94760 (same layout), flown once:

| Pilot | Score (flown) | Footprint | Footprint curve area | Half seen, s | Flights ended by a crash |
| --- | --- | --- | --- | --- | --- |
| Sensor-only planner, view first (v2) | 64.2% | **99.6%** | 0.90 | 13.5 | 0 of 240 |
| Next-best-view RRT (NBVP) | 26.8% | 89.3% | 0.83 | 10.4 | 5 of 240 |
| Sensor-only planner + quad tracker | 68.3% | 88.8% | 0.66 | 39.7 | 1 of 240 |

Paired footprint gap +10.2 points over NBVP (95% interval +8.6 to +11.9), +10.8 over the quad-aware planner (+9.3
to +12.3). On the v3 test split v2 scores 99.0% footprint and 64.6% flown with no crash in 240 flights (v1: 98.7%,
67.9%, 1 crash). On FrontierBench Hard's test split its camera score is 79.1% against NBVP's 65.6% (+13.5, +10.3 to
+16.8), with 2 crashes in 150 flights against NBVP's 25; nearest frontier beats it on the kinematic 40 m task (73.3%
against 68.2%).

## Version 3: a camera to aim, and walls that are not unknown (FrontierBench Hard)

FrontierBench Hard scores a forward 90° camera, and v2 was built for a 360° ring. Round 1 of the hard track set a
goal on its dev split (92001+): a camera score of at least 85%, ahead of every baseline on every task, with no more
crashes. Three attempts, all tuned on dev only:

1. *Narrow the view mask to the camera* (a voxel counts as viewed only when it was within 45° of the heading).
   It helped the quadrotor tasks and hurt the 40 m building, 74.5% to 80.7% overall against v2's 79.0%. Dropped.
2. *Keep the ring for goals, aim the camera.* The planner keeps a second mask of what the camera has had in
   view, and turns toward the 90° window with the most voxels within 3 m it has not (`ViewOptions.look`), up to
   0.8 rad/s; with fewer than 4 left it faces travel as before. 82.2% on dev, no crash in 100 flights. On the
   kinematic airframe, which already turns as fast as it likes along its path, aiming cost coverage on both
   kinematic tasks, so the shipped baseline aims on the quadrotor only.
3. *A bug the per-seed numbers showed.* Some 40 m buildings scored 32% where nearest frontier scored 86%. The
   trace showed the drone working along the walls of one quarter of the building for 1,500 steps: the
   edge-of-unknown test treated a mapped wall voxel as unknown (walls are in the occupancy map, not in the seen
   map), so every wall was a goal. Counting walls as known took that building from 32% to 70% and the dev
   camera score to **86.6%**, 1 crash in 100 flights.

A crash check on 240 more quadrotor flights from the dev range (92001-92080 per task) gave 2 crashes with aiming
and 9 without it, so aiming does not add crashes.

The code was then frozen and a fresh report-only block, **95001-95430** (30 flights per task, task i at 95001 + 100 i),
was flown once by every pilot, including v2 from the commit before this change. Results: `bench/results/hard-95001/`.

| Pilot | Camera score | Ring footprint | Flown | Crashes | large | large-quad | sprint | quad-dark | floors-quad |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| View-first planner v3 | **85.8%** | 90.5% | 26.0% | 4 of 150 | 76.0 | 76.6 | 94.1 | 98.7 | 83.7 |
| View-first planner v2 (before this change) | 78.9% | 87.9% | 25.5% | 2 of 150 | 69.0 | 70.7 | 93.1 | 91.2 | 70.7 |
| Next-best-view RRT (NBVP) | 64.5% | 69.8% | 17.8% | 18 of 150 | 58.8 | 43.2 | 78.3 | 93.4 | 49.0 |
| Nearest frontier (Yamauchi) | 57.1% | 65.8% | 10.0% | 21 of 150 | 75.3 | 41.7 | 68.2 | 66.1 | 34.3 |
| Boustrophedon (BA*) | 45.0% | 48.5% | 23.2% | 13 of 150 | 26.7 | 24.1 | 44.2 | 78.0 | 51.9 |
| Sensor-only planner + quad tracker | 39.1% | 42.5% | 24.1% | 5 of 150 | 24.2 | 16.7 | 42.5 | 68.7 | 43.6 |
| Guarded policy | 38.7% | 42.4% | 20.2% | 43 of 150 | 31.6 | 18.1 | 48.9 | 61.6 | 33.2 |

Paired camera-score gaps (flights resampled within each task, 2000 draws): +21.3 points over NBVP (95% interval
+18.7 to +24.1), +28.7 over nearest frontier (+25.8 to +31.7), +6.9 over v2 (+4.6 to +9.2). On the kinematic 40 m
task the gap to nearest frontier is +0.6 (−3.4 to +5.2): **a tie, not a win**, so the "every task" half of the goal
is met on dev (74.8 against 72.0) but not shown on fresh seeds. Crashes: 4 of 150, the fewest of any pilot but two
more than v2 on the same block; with counts this small (and 2 against 9 on the 240-flight dev check) that is not
evidence either way. On the hard test split (93001+) v3 scores 86.0% (v2 79.1%) with 3 crashes in 150 (v2 2).

The wall fix also changes v3 on FrontierBench v3: test split 99.1% footprint (v2 99.0%), 67.4% flown (v2 64.6%), no
crash in 240 flights. `bench/results/planner-view.json` and `bench/results/hard/planner-view.json` now hold v3.

## Round 2: the return track, and a change that did not hold up

Round 2 added FrontierBench Hard's return track ([LEADERBOARD.md](../LEADERBOARD.md#return-track)): the camera score
counts only for a flight that ends back at take-off. Every explorer pilot flies under the same return supervisor,
so the view-first planner needed no homing code of its own; `SensorPlanner` gained `homing` and `homeDistance()`
for the supervisor to use. Goal on dev (96001+): at least 70% camera score, at least 95% of flights home, ahead
on every task. v3 as shipped scores 72.5% on dev with 79 of 80 home.

Two attempts to do better, both tuned on dev:

1. *Steer homeward late in the flight* (goal cost plus a weight times the goal's distance from take-off, rising
   over the last 70% or 50% of the flight). No change on dev (61.4% to 61.7% against 61.6% under the first
   supervisor). Dropped.
2. *Prefer goals with more unknown space around them* (`UnknownGain`, the classic information-gain proxy, 0.15
   path steps per voxel on the kinematic airframe and 0.1 on the quadrotor). Dev: return track 72.5% to 77.2%,
   hard track 86.6% to 87.6%. On the test splits it did not hold: return 75.0% against v3's 74.0% (+1.0), hard
   85.6% against 86.0%, and FrontierBench v3 flown 65.0% against 67.4% with one crash in 240. **Not shipped.**
   Twenty dev flights per task is not enough to see a 1 to 4 point effect, and this was the fifth setting tried
   on the same seeds.

Test split 97001+ (30 per task, every pilot once): v3 74.0%, 120 of 120 home, no crash; nearest frontier 53.1%
(103 home, 17 crashes); NBVP 49.7% (98, 22); BA* 32.3%; planner + quad tracker 26.0%.

## Round 3: flying on its own pose estimate

Every result above hands the planner its true position. Round 3's goal was to take that away and keep at least 90% of the true-pose score, with a lead of 15 points or more over every baseline. The drift track ([`src/bench/drift.ts`](../../src/bench/drift.ts), `DRIFT_TASKS` in [`src/bench/hard.ts`](../../src/bench/hard.ts)) feeds each pilot the src/loc estimator's pose and maps painted from that pose; its commands are flown in the real body frame, and the score is measured on the truth. Dev (98001+) met the goal with no change, so nothing was tuned. On test (99001-99330, flown once per pilot, with a paired true-pose control on the same seeds):

| Pilot | On its estimate | Same flights, true pose | Crashes (estimate) |
| --- | --- | --- | --- |
| View-first planner | **78.7%** | 78.5% | 0/120 |
| NBVP | 55.9% | 54.5% | 20/120 |
| Nearest frontier | 51.0% | 50.4% | 28/120 |
| BA* | 41.5% | 41.2% | 13/120 |
| Planner + quad tracker | 36.2% | 32.8% | 3/120 |

The lead is +22.8 points over NBVP (+19.4 to +26.6) and +27.7 over nearest frontier (+23.5 to +32.1). The estimate costs the view-first planner +0.2 points (−1.4 to +1.5), that is, nothing measurable, because the estimator keeps the error at 0.12 to 0.22 m on average (worst 0.80 m). The honest reading: the planner does not depend on ground truth, but this level of drift is not hard for any pilot. A harsher sensor model (lidar sector loss, glass, flow failure) is the next stressor. The quad tracker's +3.4 points on its estimate is unexplained.

## Round 4: broken sensors

Goal: with sensor faults, on its own pose estimate, lead every baseline by 15 points or more, crash in under 5% of flights, and lose under 15 points against the same flights with healthy sensors. The degraded-sensor track (`SENSOR_TASKS` in [`src/bench/hard.ts`](../../src/bench/hard.ts)) kills a 90° lidar sector, the flow sensor, three lidar rays in four, or 120° of lidar plus flow mid-flight. A fault hits the pilot and the estimator alike.

On dev (140001+) the v3 planner already led by 27 points but crashed in 18 of 80 flights, 17 of them on the mid-flight failure. Diagnosis: the crashes came with pose errors under 0.3 m. The blind side was flying into walls the safety filter could no longer see, not getting lost. Three attempts, on dev only:

1. Map-backed safety filter (`mapFill`): a no-return ray reads, for the braking filter only, the distance to the first wall voxel on the drone's own map. Crashes 18 to 12 on the failing task. Also counting unknown voxels as walls: 18 to 7 of 80.
2. Fault declaration: two or more rays reading nothing where the map has a wall within 4 m, 10 steps in a row, and the drone flies at 0.6× for the rest of the flight. 7 to 0 of 80; the healthy tracks' dev splits unchanged (hard 86.9% vs 86.6%, return 72.1% vs 72.5%, drift 78.8% vs 79.1%). Shipped.
3. Slow down only toward rays declared dead (cumulative count per ray): false alarms on healthy flights cost 13 points on the drift and return dev splits and brought crashes back. Dropped.

Test (141001-141430, flown once per pilot, with a healthy-sensor control on the same seeds):

| Pilot | With faults | Healthy sensors | Crashes (faults) |
| --- | --- | --- | --- |
| View-first planner | **80.0%** | 87.2% | 3/120 |
| NBVP | 53.0% | 64.9% | 52/120 |
| Nearest frontier | 47.0% | 57.5% | 61/120 |
| BA* | 46.0% | 50.5% | 24/120 |
| Planner + quad tracker | 30.7% | 40.8% | 42/120 |

Every part of the goal holds: +27.0 points over NBVP (+21.7 to +32.2), 2.5% of flights crash, and the faults cost 7.2 points (−9.9 to −5.2). The price is the blanket slow-down: on the 40 m task with a sector dead from take-off the planner scores 47.1% against 65.3% with healthy sensors. The baselines fly the shared safety filter without `mapFill`, so part of the lead is this safety change, not exploration.

## Version 4: unmapped rooms compete from the start (the 40 m tie)

Round 1 left one task where nearest frontier kept up: the kinematic 40 m building, a tie on fresh seeds (+0.6, −3.4
to +5.2). The cause was the order of the phases. The planner chose among mapped voxels it had not yet viewed, and
only when none were left did it fly to the edge of unknown space. A 20 m building runs out of unviewed voxels in
time; a 40 m building in 120 s never does, so the drone spent its flight on corners of the part the lidar ring had
mapped while the rooms behind the first doorways stayed unmapped. On 20 practice flights it flew 224 m per flight
to nearest frontier's 186 m and saw about the same.

Version 4 (`ViewOptions.frontiers`) lets both kinds of goal compete by path cost from the start: an unflown voxel
on the edge of unknown space is a goal even while unviewed voxels are left. Everything else is v3. Tuned on a new
practice block (150001-150200) and the dev splits only:

- Kinematic `large`, practice 150001-150060: 75.9% to 85.6% (nearest frontier 75.7% on 150001-150100). A path-cost
  bonus for frontier goals (0.5 to 10 m) did worse than none; aiming the camera on the kinematic airframe, a 2.2 m
  view radius and no edge bonus were all worse than v3 and were dropped.
- `large-quad`, practice 150101-150140: 79.3% to 79.7%, no real change.

**The rule is on for the kinematic airframe only.** The first version turned it on for both airframes, and a
report-only block (152001-152430) and the test splits were flown with it. Rescoring the drift track's test split
showed the cost: on the quadrotor flying on its own pose estimate the camera score fell from 78.7% to 67.5%, against
77.5% for the same flights on the true pose (drift dev: 79.1% to 67.6%). The estimate-painted maps leave many small
unseen gaps beside walls, and the rule sends the drone after them. Two repairs tried on drift dev did not close
the gap: counting voxels the drone's own lidar had hit as walls (76.0%), and asking for 2 to 5 unknown voxels in a
row (60 to 61% on the two 40 m drift tasks against v3's 65.2%). The quadrotor had gained nothing from the rule on the
true pose either (`large-quad` +0.4 and +0.5; `floors-quad` −4.5 on block 152001, −10.6 to +1.0), so the shipped
baseline keeps v3's rule on the quadrotor, bit for bit (its quadrotor flights below are identical to main's), and
uses v4's on the kinematic airframe, where the gain is. No pilot here flies the kinematic airframe on its own
estimate, so whether the rule survives drift there is not measured.

Because that choice was made after block 152001 had been flown, the final code was confirmed on one more fresh
report-only block, **153001-153430** (30 flights per task), flown once by v4, by v3 from main (`848a9da`) as a
paired control, and by NBVP and nearest frontier. Results: `bench/results/hard-153001/` (v3 in `control/`).

| Pilot | Camera score | large | large-quad | sprint | quad-dark | floors-quad | Crashes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| View-first planner v4 | **87.0%** | **84.5** | **75.4** | **95.0** | **97.9** | **82.2** | 3 of 150 |
| View-first planner v3 (main) | 84.7% | 74.0 | 75.4 | 93.8 | 97.9 | 82.2 | 3 of 150 |
| Next-best-view RRT (NBVP) | 65.2% | 59.6 | 42.3 | 78.9 | 84.3 | 60.7 | 28 of 150 |
| Nearest frontier (Yamauchi) | 58.2% | 73.4 | 41.8 | 62.2 | 72.9 | 40.5 | 17 of 150 |

On the kinematic 40 m task v4 is **+11.1 points over nearest frontier** (95% interval +6.6 to +16.1) and +10.5 over
v3 (+7.2 to +13.6). The tie is gone. Overall v4 is +2.3 over v3 (+1.6 to +3.1), +21.9 over NBVP (+18.9 to +24.8) and
+28.9 over nearest frontier (+25.6 to +32.1). The same on the other fresh flights: 90 more 40 m buildings
(151001-151090, `bench/results/hard-151001-large/`) give 84.7% against nearest frontier's 75.3% (+9.4, +6.8 to
+12.4) and v3's 76.3%; block 152001 with the final code gives 88.9% against v3's 86.9% (`large` 86.3 against
nearest frontier's 75.2).

The test splits, rescored once for v4: hard 87.8% (v3 86.0%, paired +1.8, +1.0 to +2.6; `large` 83.3% against nearest
frontier's 73.3%, +9.9, +6.0 to +14.0), 3 crashes in 150 as before; return 75.5% (v3 74.0%, +1.5, +0.7 to +2.4), 120 of
120 home, no crash, and the 30 s sprint's lead over nearest frontier is now +12.1 (+6.4 to +18.2) where it was within
noise; FrontierBench v3 99.7% footprint and 67.6% flown (v3 99.1%, 67.4%), no crash in 240. The drift track is all
quadrotor, and v4 leaves the quadrotor as v3 flew it, so v4 itself did not change the drift, degraded-sensor and hard
drift results.

**Re-scored on main (2026-11-27).** Version 4 was built on a branch that started before the degraded-sensor round's
map-backed safety filter (`mapFill`, above) reached main, so the test-split rows above, and the drift track's rows
flown before that round, had no `mapFill`. Main's view-first planner flies the quadrotor with it, and main's code
no longer replayed those rows, so they were flown again at `6f511e9`: hard 87.8% as before but 5 crashes in 150
(was 3), return 75.3% (was 75.5%), drift 78.0% on the estimate (was 78.7%; 1 crash in 120, was none) and 78.7% on
the true pose (was 78.5%), FrontierBench v3 unchanged at 99.7% footprint and 67.6% flown. Only quadrotor flights
changed: 59 of 150 on hard, 17 of 120 on return, 99 and 47 of 120 on drift, 23 of 240 on v3. Every kinematic flight
is identical. The hard drift, degraded-sensor and overwatch rows already flew with `mapFill` and replay exactly.
The report-only blocks above (151001, 152001, 153001) stay as flown, because they are paired with v3 controls from
`848a9da`, which had no `mapFill` either. Flown again on main they move by 0.1 points or less (153001 87.1%, 152001
88.9%, 151001 identical).

## Results of version 1

Seed blocks are in the project's seed ledger. Tuning used the FrontierBench dev split and a practice block
(90001+). The report-only block **91001-91630** (30 flights per generated task; the apartments task flies the 60
evaluation plans with fresh env seeds 91701-91760, so its plan geometry has been flown before) was flown once, by
the three pilots below, after the v1 code was frozen. Results: `bench/results/view-first/`.

| Pilot | Score (flown) | Footprint | Footprint curve area | Half seen, s | Flights ended by a crash | room | hard | dark | fast | floors | quad | apartments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Sensor-only planner, view first | 67.9% | **99.4%** | 0.90 | 13.6 | 0 of 240 | 100.0 | 99.9 | 100.0 | 100.0 | 97.8 | 100.0 | 98.1 |
| Next-best-view RRT (NBVP, Bircher et al. 2016) | 27.0% | 89.6% | 0.84 | 10.7 | 7 of 240 | 100.0 | 91.1 | 97.0 | 94.9 | 58.9 | 89.2 | 96.3 |
| Sensor-only planner + quad tracker | 68.5% | 89.2% | 0.66 | 39.8 | 0 of 240 | 100.0 | 88.3 | 96.0 | 99.2 | 76.4 | 70.5 | 94.0 |

Paired over the same flights (flights resampled within each task, 2000 draws), the view-first planner's footprint
score is **+9.8 points** above NBVP's (95% interval +8.4 to +11.2) and +10.2 above the quad-aware planner's (+9.0 to
+11.4). On the published test split v1 had 98.7% footprint and 67.9% flown coverage, with 1 crash in 240 flights,
the same count as the quad-aware planner (NBVP 89.7%, 5 crashes). `bench/results/planner-view.json` now holds v2.

## Limits

- **The rule was designed with the metric in view.** It uses the metric's 3 m radius, and v3's camera aiming uses
  the hard track's 90° field of view, so the result says the planner can be pointed at footprint coverage, not that
  a real camera would see as much: no occlusion by the drone itself, no motion blur, no detection model.
- **NBVP still sees half the building sooner** (10.4 s against 13.5 s on the 94001 block). It wins early and then
  stops; the view-first planner keeps going until nothing is left unviewed.
- NBVP runs on its paper's parameters and was not tuned; the view-first planner was tuned on the dev split and the
  practice block. The crash counts are small (0 against 7 and 0 in 240), so they say "no more crashes", not "safer".

Reproduce: `npm run bench:score -- --pilot planner-view --base 91001 --plans eval` (and `--pilot nbvp`,
`--pilot planner-tracker`); v3's fresh block: `npm run bench:hard -- --only planner-view,nbvp,yamauchi --base 95001 --count 30 --out bench/results/hard-95001`.
