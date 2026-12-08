# Drift and integrity: what a bad pose costs, and who knows when theirs has gone bad

_A writeup draft of two FrontierBench results. Every flight here is simulated in frontier-fly; nothing was flown on hardware. Every number is regenerated from bench output on each docs build: the drift tables from `bench/results/hard-drift*`, the pilot board from `bench/results/hard-integrity`, the estimator-only monitor study from [`integrity-dev.json`](integrity-dev.json) and [`integrity.json`](integrity.json), the learned monitor from [`integrity-learned-dev.json`](integrity-learned-dev.json) and [`integrity-learned.json`](integrity-learned.json). Scoring code: [`src/bench/drift.ts`](../src/bench/drift.ts), [`src/bench/integrity.ts`](../src/bench/integrity.ts), [`src/bench/integrityModel.ts`](../src/bench/integrityModel.ts). Full boards: [LEADERBOARD.md](LEADERBOARD.md#frontierbench-hard)._

- **Drift only hurts with weak ranging.** With a 90-beam lidar to 8 m, flying on the pose estimate costs no pilot more than noise. With the 24-beam, 4 m ring a light drone carries, it costs the view-first planner {{INT_HARD_COST}}, mostly in getting home.
- **The estimator's own 1σ is a poor integrity signal.** On the 40 m building with the short ring it sits over the alert limit whether the pose is good or bad. When sensors fail mid-flight it stays near {{INT_FAIL_BAD}} while the true error reaches {{INT_FAIL_WORST}}, so no multiple of it flags the failure reliably.
- **A learned monitor with a stated guarantee fixes most of that.** A small network reads the estimator's internals (how many returns each sweep had and how many matched, how long since a sweep was accepted, how long the flow sensor has been silent, how far the drone has flown on dead reckoning) and predicts how far off the pose may be. Conformal risk control on {{INT_L_CAL_FLIGHTS}} separate calibration flights sets its margin so that the expected share of hazardous steps is at most {{INT_L_ALPHA_PCT}}, whatever the network learned. On {{INT_L_FLIGHTS}} fresh test flights it scores {{INT_L_SCORE}} against {{INT_L_SIGMA}} for the 1σ ({{INT_L_GAP_SIGMA}}), and {{INT_L_HAZ}} of steps were hazardous, under the {{INT_L_ALPHA_PCT}} bound.
- **The board still goes to a pilot that rarely gets lost.** With the learned monitor the view-first planner rises to {{INT_PV_SCORE}}, {{INT_PV_RANK}}; {{INT_SILENT_BEST}}, reports nothing and rarely loses its pose. The view-first planner sees the most of the building and loses its pose the most.

## 1. What flying on an estimate costs

A drone indoors has no GPS. On the drift tracks nothing in the pilot's loop reads the true pose: it flies on the indoor estimator of [`src/loc`](../src/loc) (gyro, accelerometer, optical flow, range finder and lidar matched against the map it builds), while the score is still measured on the truth. Each pilot also flies the same seeds on the true pose, so the difference prices the estimate alone. The score is the share of the building that passed through the forward camera's view within 3 m; return tasks count only a flight that ends within 1.5 m of take-off. Test seeds: drift 99001+, hard drift 111001+, 30 per task, scored once.

**Drift track** (90-beam lidar to 8 m, four tasks, three of them return tasks):

{{INT_DRIFT}}

With a good ranging sensor the estimate costs nothing measurable. Every pilot's gap to its own true-pose flights is a tie except the planner + quad tracker's, which scores a little higher on its estimate than on the truth; we have not found why. This board shows that the pilots do not depend on ground truth. It does not show that drift is hard.

**Hard drift track** (the ranging a light drone carries: 24 beams to 4 m; every task returns home):

{{INT_DRIFT_HARD}}

Here the estimate hurts. The view-first planner scores {{INT_HARD_EST}} on its estimate against {{INT_HARD_TRUTH}} on the true pose, a cost of {{INT_HARD_COST}}. Most of it is coming home: {{INT_HARD_HOME}}. The cost grows with how well a pilot does on the truth: the pilots that score highest on the true pose lose the most to the estimate, and the view-first planner still leads on its estimate.

## 2. Does the pilot know when it is lost?

Every pilot on those boards flies on its estimate and says nothing about how good it is. The integrity track asks it to. After every action a pilot may report a **protection level**: a horizontal radius, in metres, that it claims holds its true position. The terms come from satellite navigation integrity monitoring:

- **Alert limit:** 1.5 m, the return tasks' home radius. A step is *available* when the claimed level is within it.
- **Hazardously misleading:** the pilot claims a level within the alert limit while its true error is over it, for longer than a 2 s **time to alert** in one run.
- **Score:** availability minus 10 × the hazardously misleading rate, over the whole step budget. Honest doubt costs a step; confident error costs ten. A crash leaves the rest of the budget unavailable, so crashing out of a bad pose does not pay.

A pilot that reports nothing claims a level of 0: it flies as if its pose were exact. Four tasks on the randomized quadrotor and its own estimate: the 40 m building with the short-range ring, dark rooms with the ring, rooms where 120° of lidar and the optical-flow sensor fail together at a random time between 20 and 60 s, and rooms with healthy sensors. Test seeds 161001+, 30 per task, scored once.

{{INT_PILOTS}}

The view-first planner is the only pilot that reports a level: since 2026-12-08 the learned monitor of section 4 (before that the estimator's 1σ, which scored 55.7% here and ranked 6th). It ranks {{INT_PV_RANK}} at {{INT_PV_SCORE}}. Against the leader, {{INT_SILENT_BEST}}, which reports nothing, the paired gap is {{INT_SILENT_GAP}}. The score is about the pose as flown, so it rewards a pilot that is never lost as much as one that knows when it is. The leader's pose is bad on {{INT_SILENT_BAD}} of steps and its camera sees {{INT_SILENT_CAMERA}} of the building; the view-first planner's is bad on {{INT_PV_BAD}} of steps and it sees {{INT_PV_CAMERA}}, the most of any pilot. The flights are the same as before; only the reported level changed, and this split was scored once with the frozen, calibrated monitor.

## 3. Monitors that read only the estimator's health

A protection level does not change how the drone flies, so every candidate monitor can be scored exactly on one set of flights ([`scripts/bench/integrity-study.ts`](../scripts/bench/integrity-study.ts)). All candidates read only the estimator's own health: its 1σ position uncertainty and its tracking state. The house monitor until 2026-12-08 was picked from these on {{INT_DEV_SEEDS}} and is reported on {{INT_TEST_SEEDS}}, the same flights as the pilot board above.

{{INT_MONITORS}}

The pick is {{INT_HOUSE_LABEL}}: {{INT_HOUSE_DEV}} on dev, {{INT_HOUSE_TEST}} on test. Always claiming the pose is good scores {{INT_ALWAYS_TEST}} on test; never claiming it scores {{INT_NEVER_TEST}}. Wider margins and "∞ once the estimator says it is degraded or lost" catch more bad steps but give up more good ones, and lose on both splits.

The monitor is the weak part, and the reason is the estimator's own uncertainty. On test the pose was over the alert limit on {{INT_BAD_TEST}} of steps ({{INT_BAD_FLIGHTS_TEST}} flights, worst {{INT_WORST_TEST}}), and the house monitor flagged {{INT_HOUSE_CAUGHT_TEST}} of those steps, leaving {{INT_HOUSE_HMI_TEST}} of the budget hazardously misleading. By task:

{{INT_TASKS}}

Two failure modes show up, one per hard task. On the 40 m building with the short ring, the 1σ barely moves with the true error: its median is {{INT_LARGE_GOOD}} when the pose is good and {{INT_LARGE_BAD}} when it is bad, both over the alert limit. The monitor flags most bad steps there, but only by saying "not sure" for most of the flight: it is available {{INT_LARGE_AVAIL}} of the time. When lidar and optical flow fail mid-flight, the opposite happens. The 1σ stays at a median of {{INT_FAIL_BAD}} while the true error grows to {{INT_FAIL_WORST}}, and the estimator still says it is tracking on {{INT_FAIL_TRACKING}} of those steps. The house monitor flags {{INT_FAIL_CAUGHT1}} of the bad steps there, and even eight times the 1σ flags {{INT_FAIL_CAUGHT8}}.

A monitor that reads only the estimator's 1σ and state cannot see this failure, because the estimator's covariance does not see it either. The sensors do: the flow sensor goes silent and a third of the lidar returns vanish. Section 4 reads that.

## 4. A learned monitor with a stated guarantee

**What it reads.** [`src/loc/integrity.ts`](../src/loc/integrity.ts) turns the estimator's internals into 22 numbers per step, all things the drone has: the 1σ and tracking state, the share of lidar returns in the last sweeps and how far it has fallen from the flight's best, the share the matcher used, inlier and conflict shares, the share of sweeps rejected, seconds since a sweep was accepted, metres flown on dead reckoning since then, how far and how surprisingly each accepted match moved the pose, seconds since the flow sensor last reported and its quality, the velocity filter's variance, recoveries, speed and time. Nothing reads the truth.

**What it predicts.** A {{INT_L_HIDDEN}} tanh network ([`src/bench/integrityModel.ts`](../src/bench/integrityModel.ts)) trained with the pinball loss to predict the {{INT_L_TAU}} quantile of log(error + 5 cm), on {{INT_L_SAMPLES}} steps of 400 flights of the view-first planner (seeds {{INT_L_TRAIN}}, 100 per task). The protection level is exp(output + c) − 5 cm.

**Where the guarantee comes from.** The offset c is set by conformal risk control (Angelopoulos, Bates, Fisch, Lei & Schuster 2024) on {{INT_L_CAL_FLIGHTS}} calibration flights (seeds {{INT_L_CAL_SEEDS}}, never used for anything else). Each flight's loss is the share of its step budget that is hazardous: true error over the 1.5 m alert limit while the level is within it. That loss never grows with c, so with n calibration flights the smallest c with (n × mean loss + 1) / (n + 1) ≤ α gives, for a new flight drawn the same way, **expected hazardous share ≤ α = {{INT_L_ALPHA}}**. The guarantee needs no assumption about the network or the error distribution, only that calibration and test flights are exchangeable: the same pilot, estimator and task mix. It is marginal over flights and tasks, not per flight. The calibration flights' hazardous share at the chosen offset was {{INT_L_CAL_RISK}}.

**How it was chosen, without touching the test block.** Network settings and α were picked on {{INT_L_DEV_FLIGHTS}} validation flights (the integrity dev split, extended to seeds 160001+, 100 per task), calibrating on half the flights and scoring the other half, both ways. Then the network and α were frozen and recorded in the seed ledger before a calibration or test flight was flown. On validation the pick scored {{INT_L_DEV_PICK}} against {{INT_L_DEV_SIGMA}} for the 1σ:

{{INT_L_DEV_TABLE}}

**Test.** {{INT_L_FLIGHTS}} fresh flights (seeds {{INT_L_SEEDS}}, 100 per task), scored once. The estimator's 1σ is shown as is and also calibrated the same way at the same α, so the comparison separates the calibration from the learning. {{INT_L_RIVAL}}, the board's leader, flew the same seeds:

{{INT_L_TABLE}}

- **The guarantee held.** Hazardous steps were {{INT_L_HAZ}} of the budget ({{INT_L_HAZ_CI}}), against a bound of {{INT_L_ALPHA_PCT}} on the expectation.
- **It beats every estimator-only monitor.** {{INT_L_SCORE}} against {{INT_L_SIGMA}} for 1 × 1σ ({{INT_L_GAP_SIGMA}}), {{INT_L_SIGMA_CONF}} for the 1σ calibrated to the same guarantee ({{INT_L_GAP_SIGMA_CONF}}), and {{INT_L_ALWAYS}} for claiming nothing ({{INT_L_GAP_ALWAYS}}). Calibration alone does not help the 1σ: to meet the bound it has to give up availability everywhere. The learning is what buys the score.
- **It sees the mid-flight failure.** On `pl-failing-quad` it scores {{INT_L_FAIL}} against {{INT_L_FAIL_SIGMA}} and flags {{INT_L_FAIL_CAUGHT}} of the bad-pose steps against {{INT_L_FAIL_SIGMA_CAUGHT}}. On the 40 m building it is available {{INT_L_LARGE_AVAIL}} of the time and scores {{INT_L_LARGE}} against {{INT_L_LARGE_SIGMA}}.
- **Against the board's leader** on the same seeds: {{INT_L_SCORE}} against {{INT_L_RIVAL_SCORE}} ({{INT_L_GAP_RIVAL}}).
- **What the guarantee is not.** The level is calibrated for the alert-limit event, not as a radius: the true error was over the claimed level on {{INT_L_MISS}} of steps. A level calibrated to cover the radius itself (loss `cover` in [`integrityModel.ts`](../src/bench/integrityModel.ts), the same bound on the share of steps with error over the level) is in the validation table: it gives up much more availability for the same α.

## Limits

- Simulation only. The estimator, its sensors and their faults are frontier-fly's models; the result says how these pilots behave on these models, not how a real estimator fails.
- One estimator. Every pilot shares [`src/loc`](../src/loc), so the integrity board compares what pilots do with the same health signal, not different estimators.
- The estimator-only monitors were picked from twelve simple candidates on 80 dev flights; the learned monitor's settings on 400 validation flights. Nothing on these boards was tuned on test or calibration seeds.
- The learned monitor's guarantee is for the view-first planner with this estimator on this task mix. A different pilot, estimator or task needs new calibration flights (they are cheap: 400 take about 15 minutes on four cores).
- A crash leaves the rest of the budget unavailable, the same as an honest "not sure". On the sensor-failure task the other pilots crash in {{INT_OTHERS_FAIL_CRASHES}} flights and so are rarely confidently wrong, while the view-first planner flies on ({{INT_PV_FAIL_CRASHES}} crashes) with a pose it does not flag. Whether a crash should cost more than doubt is a scoring choice; at this setting, crashing never beats flagging.
- The hazard weight (10) and time to alert (2 s) are choices, not standards. They are constants in [`src/bench/integrity.ts`](../src/bench/integrity.ts); a different weight would change the scores, and the per-step columns are published so a reader can rescore.

## Reproduce

```
npm run bench:hard -- --track drift-hard --split test          # and again with --truth
npm run bench:hard -- --track integrity --split test
npm run bench:integrity -- --split dev                          # pick the monitor
npm run bench:integrity -- --split test --out docs/integrity.json
# The learned monitor (seed of flight i on task t: base + 100 t + i):
npm run bench:integrity-data -- --base 190001 --count 100 --out train.bin       # train
npm run bench:integrity-data -- --base 160001 --count 100 --out val.bin         # validation
npm run bench:integrity-data -- --base 191001 --count 100 --out cal.bin         # calibration
npm run bench:integrity-data -- --base 192001 --count 100 --out test.bin        # test
npm run bench:integrity-data -- --base 192001 --count 100 --pilot boustrophedon --out rival.bin
npm run bench:integrity-learn -- train --data train.bin --out src/bench/integrity-monitor.json --tau 0.9 --epochs 10
npm run bench:integrity-learn -- validate --model src/bench/integrity-monitor.json --data val.bin --alpha 0.01,0.02,0.03,0.05 --loss hazard --out docs/integrity-learned-dev.json
npm run bench:integrity-learn -- calibrate --model src/bench/integrity-monitor.json --data cal.bin --alpha 0.02 --loss hazard --sigma-out src/bench/integrity-sigma-calibration.json
npm run bench:integrity-learn -- score --model src/bench/integrity-monitor.json --sigma-cal src/bench/integrity-sigma-calibration.json --data test.bin --rival rival.bin --rival-name "Boustrophedon coverage (BA*, Viet et al. 2013)" --out docs/integrity-learned.json
npm run docs                                                    # regenerate this page
```

Results commit: `{{INT_COMMIT}}`.
