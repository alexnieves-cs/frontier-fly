# Searching a building without its floor plan

A technical report on frontier-fly's indoor autonomy: how much of it works from the drone's own sensors, what the learned policy adds, and where it still fails. Every number here is rendered from a JSON file a script in this repository writes; the scripts are listed under [Reproduce](#reproduce).

## Summary

- **Nothing the mission flies indoors reads the floor plan any more.** Before this work, the mission's indoor planner, its viewpoint checks and its exit routes all read the building's true cell grid. They now run on a map the drone builds from its lidar, its up and down range finders, and its own estimate of where the camera has looked. The floor-plan planner is kept only as an *oracle* reference.
- **Missions did not get worse without the floor plan.** On {{R_M_FLIGHTS}} fresh mission worlds per explorer, the sensor-only explorer meets the expected outcome in {{R_M_SENSOR}} of flights, the oracle planner in {{R_M_ORACLE}}, and the policy with the sensor-only fallback in {{R_M_POLICY}}; the intervals overlap. {{R_M_COLL}} of the {{R_M_ALL}} flights touched anything, and none confirmed a decoy.
- **No part of a mission reads ground truth.** Confirm-clear now decides from the drone's own tracks and maps, openings are measured by a depth-camera model, the fly-through tracks the aperture it sees, contacts are placed with the drone's own pose, and outdoor flight carries GNSS noise. On the same fresh worlds, the three kinematic explorers together meet the expected outcome in {{R_CC_ALL}} of {{R_CC_COMMON_FLIGHTS}} flights against {{R_CC_ALL_CTRL}} for the code that still read truth, on the three scenarios that code could fly. The cost is honest false clears: in a new sweep with a person lying in one building, {{R_CC_FC}} of {{R_CC_FLIGHTS}} flights declared that building clear, which could not happen when confirm-clear read the true cells. The one traced was a person the detector saw and the confirmation rule rejected, because a lying person scores like the decoys ([Confirm-clear](#confirm-clear-without-ground-truth)).
- **Over a declared mix of conditions, the shipped autopilot declares a building clear with someone inside on {{R_ATLAS_FC}} of flights** (95% CI {{R_ATLAS_FC_CI}}), and touches something on {{R_ATLAS_COL}}. Every false clear is on a sweep of an occupied site, where the rate is {{R_ATLAS_FC_OCC}}, and almost all are a person walking or hiding: the detector sees them, but repeated views never lift the mean confidence past the confirm bar. The mission bench above missed this because its occupied sweep only placed a person lying still ([Failure atlas](#failure-atlas)). Since then a person the drone saw strongly but could not confirm stays unresolved and blocks the clear, and person tracks follow a walker: on {{R_TRK_N}} fresh flights from the same mix, flown by both versions on the same seeds, false clears fell from {{R_TRK_FC_CTRL}} to {{R_TRK_FC}} of flights, and walking people were found {{R_TRK_WALK}} times against {{R_TRK_WALK_CTRL}} ([Unresolved contacts](#unresolved-contacts)).
- **Under the crash rule, the guarded policy covers the most and the planner never crashes.** A contact that starts faster than {{R_CRASH_SPEED}} m/s now ends the flight ([crash rule](#the-crash-rule)). On 30 fresh hard buildings the sensor-only planner covers {{R_PLANNER_HARD}} with no collisions. The learned policy under its lidar guard covers {{R_GUARD_HARD}}, with {{R_GUARD_CRASHES}} flights ended by a crash. Retrained under the rule, the bare policy covers {{R_POLICY_HARD}} with {{R_POLICY_CRASHES}} of its flights ended by a crash; the checkpoint trained before the rule crashed in 19 of 30 and covered 63.0% ([Retraining under the crash rule](#retraining-under-the-crash-rule)). The oracle teacher it imitates covers {{R_TEACHER_HARD}}.
- **Under the crash rule, imitation alone does not make a pilot that survives.** Trained and flown under the rule, the DAgger policy alone covers {{R_AB_FULL}} of the hard buildings and {{R_AB_FULL_CRASHES}} of its flights end in a crash; behavior cloning and every observation ablation crash as often or more, and without the local maps {{R_AB_NOLOCAL_CRASHES}} flights crash. Under the lidar guard the arms cover {{R_AB_G_MIN}} to {{R_AB_G_MAX}}, and only removing the frontier waypoint costs coverage there ({{R_AB_NONAV_G_D}} points). PPO is what lifts the bare policy: on {{R_RL_N}} held-out hard flights DAgger covers {{R_RL_BASE_HARD}}, the first PPO fine-tune {{R_RL_FIRST_HARD}} and the shipped policy, fine-tuned again under the rule, {{R_RL_HARD}}.
- **Outdoors, a probability search finds a lost person much sooner than the lane sweep the drone used to fly**: {{R_SAR_POA_MEAN}} restricted mean time against {{R_SAR_LANES_MEAN}} over {{R_SAR_SEEDS}} fresh daytime scenes, a paired difference of {{R_SAR_D_LANES}}. Most of that gain is not the prior: lanes spaced at the computed sweep width with buildings left for last differ from it by only {{R_SAR_D_SW}}, and the lost-person map features add nothing measurable over a bare distance ring. When the person is placed with no regard to the prior, the behavior prior costs time ({{R_SAR_UNI_D_SW}} against the sweep-width lanes).
- **On a quadrotor, the pilots built for the kinematic drone do not survive the crash rule.** With rigid-body dynamics and sensor noise, the pilots built for the kinematic drone overshoot into walls: the planner covers {{R_PLANNER_QUAD}}, the policy {{R_POLICY_QUAD}} and the oracle teacher {{R_TEACHER_QUAD}}, and most of their flights end in a crash. With the braking filter and the quad-aware tracker the planner covers {{R_Q_BRAKE_TRACK}} with {{R_Q_BRAKE_TRACK_CRASHES}} crashes. Nine training runs that tried to teach the shipped policy the quadrotor did not reach the planner ([QUAD_STUDENT.md](QUAD_STUDENT.md#before-the-student-a-negative-result)). A new network trained on the quadrotor from the default quad pilot, the quad student ([QUAD_STUDENT.md](QUAD_STUDENT.md)), does fly it end to end: on {{R_QS_N}} report-only flights it covers {{R_QS_SHIELD}} behind the braking shield with {{R_QS_SHIELD_CRASHES}} crashes, against {{R_QS_PLANNER}} ({{R_QS_PLANNER_CRASHES}} crashes) for the planner-only quad pilot and {{R_QS_DEFAULT}} ({{R_QS_DEFAULT_CRASHES}}) for its teacher. Alone it covers {{R_QS_ALONE}} and crashes in {{R_QS_ALONE_CRASHES}}. Whole missions flown on the quadrotor, which slow to 1 m/s indoors behind the braking filter, meet the expected outcome in {{R_MQ_SENSOR}} (planner) and {{R_MQ_POLICY}} (policy) of flights. An earlier run lost a third of the quadrotor compound sweeps to a stop-point time-out after the outdoor tilt limit went to 55°; the fix keeps 40° for slow moves around a building in calm air ([run 6](#confirm-clear-without-ground-truth)).
- **The planner now climbs.** Given the up and down range finders and a share of the budget per floor, the sensor-only planner takes shafts in the coverage environment. It reaches another floor in {{R_CLIMB_REACHED}} fresh multi-floor buildings and covers {{R_CLIMB_FLOORS}} of them against {{R_PLANNER_FLOORS}} without climbing, with {{R_CLIMB_COLL}} collisions per episode. The policy and the teacher still stay on the ground floor.
- **A rendered camera and a learned detector can fly the same missions.** The drone now renders what its camera sees and a small network, trained here on CC0 people and procedural objects, finds targets in the pixels. On {{R_V_PAIRS}} fresh paired flights it meets the expected outcome in {{R_V_VISION}} of them against {{R_V_ANALYTIC}} for the analytic detector, with {{R_V_FA}} false alarm(s) and {{R_V_FC}} false clear(s). At night, under the flashlight alone, it confirms the backpack in {{R_V_NIGHT_VISION}} of flights against {{R_V_NIGHT_ANALYTIC}}.
- **Learned map prediction is accurate and does not help coverage here.** A small network predicts the unseen flyable space behind a frontier far better than counting unknown voxels (R² {{R_MP_R2}} against {{R_MP_BASE_R2}}). Ranking frontiers by it leaves coverage unchanged ({{R_PRED_HARD}} against {{R_PLANNER_HARD}} on hard buildings), and so does the true hidden gain ({{R_ORACLEGAIN_HARD}}). In this environment coverage is limited by flight time, not by which frontier comes next.
- **A team of drones is the lever coverage was waiting for.** On {{R_TEAM_SEEDS}} fresh 40 × 40 m buildings with four minutes of flight, one sensor-only planner searches {{R_TEAM_SOLO_LARGE}}, three search {{R_TEAM_THREE_LARGE}} and four {{R_TEAM_FOUR_LARGE}}, sharing maps over a weak radio that walls attenuate. On the 20 m hard buildings three drones reach 80% in a median {{R_TEAM_THREE_HARD_EIGHTY}}; one drone alone does not get there in two minutes. Sharing maps is what matters: three drones without a radio do little better than one. Splitting frontiers adds a few points more and keeps the drones apart. A dedicated relay keeps the operator's picture fresher on a weak radio but costs a fifth of the coverage, so the shipped team has none.
- **The drone can estimate its own pose indoors.** An estimator that matches each lidar sweep against a map it builds itself, fused with the gyro and a downward optical-flow sensor, drifts {{R_LOC_DRIFT}} by day and {{R_LOC_DRIFT_NIGHT}} at night from its own map over about 200 m of flight in fresh hard buildings, and was 0.5 m off at some point in {{R_LOC_OVER}} flights. Dead reckoning on the same sensors drifts {{R_LOC_ODO}}. Displaced mid-flight, it noticed and re-acquired in {{R_LOC_KIDNAP}} flights. Flown closed loop, with every indoor map, path and command on the estimate instead of the simulator's pose, whole missions meet the expected outcome in {{R_ML_SENSOR}} of flights for the planner (vs {{R_ML_SENSOR_TRUTH}} on the true pose) and {{R_ML_POLICY}} for the policy (vs {{R_ML_POLICY_TRUTH}}), with the estimate {{R_ML_MAP}} from the drone's own map; daytime missions are unaffected and most of the gap is the night search. On a real robot's laser log (Intel Research Lab) the filter alone tracks locally but averages {{R_INTEL_ADAPTED}} of relation error over a 45-minute run. With a pose-graph loop closer added behind it, the same run scores {{R_INTEL_LOOP}} ({{R_INTEL_LOOP_HELD}} on the held-out part), against 0.22 m for a published 2009 scan matcher and 0.031 m for published graph SLAM on the same relations. On the drone's own flights it made the pose worse than the filter alone, so drone missions do not use it.

## Setup

**Coverage environment** (`src/sim/env.ts`). A drone explores a generated building: stage 0 is one room, stage 3 has rooms, hallways and loops, stage 4 adds a second floor joined by shafts. Furniture is solid. Coverage is the fraction of reachable 0.5 m voxels the drone has flown through. An episode ends at 95% coverage, after 2400 steps (1000 on stage 0) at 20 Hz, after 500 steps without new coverage, after 16 collisions, or at a crash: a contact that starts faster than {{R_CRASH_SPEED}} m/s into a surface ([crash rule](#the-crash-rule)). Dynamics are kinematic with a 0.15 s velocity lag unless stated; the quadrotor condition uses rigid-body dynamics with randomized mass, thrust, drag, motor lag, latency and sensor noise.

**Missions** (`src/mission/autonomy`). A drone takes off outside, sweeps the area, finds buildings, inspects their envelope for openings, enters through one, searches inside, and either confirms the targets it was sent for, declares buildings clear, or reports that it could not. Three scenarios: a daytime cabin search, a two-building safety sweep in which one building has two floors, and a night search for a backpack with every light off and only the drone's flashlight, next to a look-alike decoy. The camera detector misses with distance, occlusion, darkness and motion blur, confuses classes, and fires on decoys (`src/perception`).

### What each component may read

| Component | Reads | Privileged? |
| --- | --- | --- |
| Oracle teacher (`src/sim/frontier.ts`) | True floor plan and furniture | Yes. Used only to label training data, and as a reference row. |
| Learned policy | Observation v2: lidar ring, tilt rays, range finders, velocity, and maps built from what the drone has seen and flown | No |
| Sensor-only planner (`src/sim/sensorPlanner.ts`) | Its lidar, its seen and flown voxels, lidar occupancy evidence | No |
| Mission indoor explorer (`SensorExplorer`) | The above, plus up and down range finders (shafts) and its own estimate of what the camera has looked at | No |
| Oracle mission planner (`indoor: 'oracle'`) | True floor plan | Yes. Reference only. |
| Pose estimator (`src/loc`) | Gyro, accelerometer, optical flow, barometer, down range finder and a 90-beam 2D lidar, all with noise; the entry pose from the aperture tracker | No. In the estimated-pose mission arms, every indoor map, path, shield check, command and detection placement runs on its output. |
| Outdoor position | GNSS: RTK-grade noise (1.5 cm horizontal, 2.5 cm vertical, correlated over 30 s), plus the fault bench's errors when the fix degrades | No |
| Opening measurement (`OpeningSensor`) | The depth camera's fit of each opening's frame: position, size, face direction and door leaf angle, with errors that grow with range, a fixed bias per opening, and the drone's own pose error; views are fused by inverse variance | No. Entries are planned on the measured opening; whether a decoy opening is passable is not part of the measurement. |
| Fly-through (`ApertureSensor`) | A visual tracker's offset from the aperture it sees, 0.5 cm + 0.6% of range, filtered over 0.3 s | No. The drone flies its plan relative to the aperture it tracks, and the pose estimator starts from the last reading. |
| Contact placement | The camera's bearing and range in the drone's frame, placed with the drone's own pose; the building comes from the site map | No |
| Confirm-clear (`ownClear`) | Its own tracks, maps and explorer state: no open or confirmed contact of the class, at least 95% of the free voxels it mapped and can reach on each floor looked at, and no frontier left | No. The truth check (`truthClearStatus`) only scores the result. |
| Site map | Terrain, building footprints, tree canopy, the geofence | A declared prior, as an operator's map would be. Outdoors the drone plans and estimates what it has looked at against it. |
| Sensor models (lidar, range finders, camera detector, the two above) | The simulated world | They are the simulator side of each sensor; the mission reads only what they report. |

## Methods

**Policy.** A 512×256 MLP maps the 1088-float observation to `[vx, vy, vz, yawRate]`. It is trained by behavior cloning on the oracle teacher, then DAgger: the policy flies, the teacher labels every state it reaches, and the round kept is the one that scores best on held-out validation buildings (seeds 9001–9166), never the evaluation seeds. The shipped weights then fine-tune with PPO on the policy's own flights, with a critic that sees privileged state and a small imitation term (see [Fine-tuning on its own flights](#fine-tuning-on-its-own-flights)); that checkpoint is picked on its own tuning block, 66001–66299.

**Sensor-only planner.** Dijkstra over voxels the drone has flown or seen free and not occupied, with a cost for passing near unknown or occupied space. The goal is the frontier voxel with the best distance minus a bonus for unknown neighbours, kept with hysteresis and banned after 60 steps without progress. It flies a pure-pursuit point on the path at constant speed and 1.2 m above the floor, between the 0.9 m and 1.4 m furniture heights so the lidar ring sees the taller pieces. Every command passes a lidar velocity filter: along each ray with a return, the approach speed is capped so the drone can stop before the surface.

**Lidar occupancy.** Lidar that passes through a small window hole paints the wall behind it free. Each voxel counts returns and pass-throughs, and is occupied when its returns exceed half its pass-throughs. That closes window holes and keeps doorways, whose jambs only graze a few rays, open.

**Braking filter for the quadrotor.** The kinematic filter assumes the drone stops within a fixed horizon. A quadrotor stops by tilting back, which takes a reaction time (control latency plus the attitude loop) and then a bounded deceleration. The filter models the stopping distance as S(v) = v·t<sub>r</sub> + v²/(2a) and caps the approach speed along each lidar ray at the speed whose stopping distance fits the free range less a margin. It uses the measured velocity, so a drone that is already too fast for the gap is told to slow by the excess. t<sub>r</sub> = 0.21 s and a = 5 m/s² are the 97th percentile of stopping distances over randomized quadrotor airframes at the worst latency, measured on the tuning buildings; a unit test checks that the mission vehicle stops inside the same curve. A missing lidar reading counts as a return at the margin. The flight controller's body-rate limit was also lowered from 8 to 4 rad/s, close to PX4's default of 220°/s: at 8 rad/s, light randomized airframes flipped during hard stops.

**Taking shafts.** Wherever the up range finder reads at least 0.8 m past the ceiling, or the down range finder reads at least 0.8 m past the floor, the planner marks the voxel as part of a shaft. After 80% of an equal per-floor share of the step budget, or once no frontier is left, the drone does three things. It routes through its own map to the centre of the nearest marked group that leads to an unexplored floor. It climbs or descends there while holding xy. Then it explores the new floor. If a column turns out to be blocked, the drone forgets it and keeps sweeping. The share and the 0.8 m threshold were chosen on the tuning buildings.

**Map prediction.** For each frontier candidate the planner can subtract a predicted *hidden gain* from its path cost. The gain is the number of flyable voxels the drone has neither seen nor flown that lie within 4 m of travel. The input is the drone's own maps around the candidate at 0.5, 1 and 2 m resolution, 11×11 cells each, with known-flyable, flown, unknown and inside-the-footprint fractions. A 128×64 MLP maps that input to the gain. It is trained on {{R_MP_TRAIN}} candidates sampled while the planner explores buildings from a seed stream no evaluation draws (`trainingBuilding(stage, seed, 'mappred')`), labelled by a breadth-first search on the building's true flight map. On {{R_MP_VAL}} held-out candidates its mean absolute error is {{R_MP_MAE}} voxels, against {{R_MP_BASE_MAE}} for a least-squares fit of the unknown-voxel count. The same search on the true map is kept as an oracle gain source, the ceiling for any predictor. Both arms use one weight, 0.3 path-cost steps per voxel of gain, chosen on the tuning buildings.

**Lidar guard for the policy.** The policy's action goes through the same velocity filter with a tighter margin, and its altitude is pulled to 1.15 m above the floor. The guard does not descend while a wall is within 0.6 m, because a sill under the lidar ring is invisible to it.

**Mission explorer.** Per floor: *sweep* (the planner), then *look* (fly to the viewpoint that shows the most voxels the camera has not looked at, per metre of travel, and turn a full circle), then take a shaft that the up or down range finder found to a floor not yet searched, and finally return to the entry floor. At night the look estimate models the flashlight cone around the tilted camera, so the floor right under the drone does not count as looked at. The policy can fly the sweep instead; on a stall or collision it hands over to the planner, which always does the look phase.

**Pose estimation** (`src/loc`). An extended Kalman filter over position, heading and gyro bias. Between sweeps it integrates the gyro and a body-velocity filter (the accelerometer predicts, the optical-flow sensor corrects; in the dark the flow sensor drops most samples). Each 10 Hz lidar sweep is matched by Gauss-Newton against the estimator's own occupancy map, point to line: every occupied cell keeps the mean of the returns that hit it, and its wall direction comes from its neighbours, so walls sit where the lidar saw them rather than at cell centres. The odometry prior enters the match as a Mahalanobis term. Three details carry most of the accuracy. A *Manhattan heading fix* reads the building's wall directions in each sweep: walls run along the axes the drone measured from outside, so the dominant wall direction measures heading modulo 90° and removes both the entry heading error and gyro drift. *Degenerate directions* (the axis of a bare corridor) get neither a correction nor information from the sweep (Zhang, Kaess and Singh, 2016), so slight tilts in the map's wall normals can't drag the pose along the wall. When sweeps keep contradicting the map (returns landing in space it knows is free), a *correlative search* over a widening window re-acquires. The estimator reports its own health: position sigma against the building and against its map, and tracking, degraded or lost.

**Confirmation.** A contact is confirmed from at least three bearings whose best confidences average above the mission threshold. Indoors on a young map, re-views wait until the map offers enough bearings, plan one spare bearing, narrow the spacing for a target in a corner, skip bearings that added nothing, re-view the weakest bearing first, and hold longer in the dark.

## Results

### The crash rule

Until this rule, contacts cost the drone a small reward penalty and nothing else: the env stopped the motion into the wall and let the drone slide along it. The policy learned to use that, touching walls 3.4 times per flight on fresh hard buildings. Now every contact is measured by the airframe's speed into the surface at the moment it starts, the velocity the surface takes away. Faster than {{R_CRASH_SPEED}} m/s is a crash: the flight ends where it hit, and coverage counts what was flown until then. Slower touches are contacts, which a prop-guarded airframe survives; they are still counted and penalized. The limit is deliberately strict, a quarter of the env's 2 m/s cruise. The same rule ends missions (outcome `crashed`), and the fault bench counts a crash as unsafe. Training adds a crash penalty, and the shipped checkpoint has been retrained under the rule ([Retraining under the crash rule](#retraining-under-the-crash-rule)); FrontierBench applies the rule from version 3; v2 kept contacts free, and its board is kept for reference in [LEADERBOARD.md](LEADERBOARD.md).

On the 30 fresh hard buildings, the bare policy's contacts start at a median {{R_POLICY_CONTACT_SPEED}} m/s, so the rule ends {{R_POLICY_CRASHES}} of its flights; under its lidar guard the median is {{R_GUARD_CONTACT_SPEED}} m/s and {{R_GUARD_CRASHES}} flights crash. Every study below runs under the rule. The ablation arms were trained and flown again under it, the fine-tuning table flies each earlier checkpoint under it, and the drone teams, the speed study and the real floor plans fly under it as well.

### One airframe

Training, the benchmarks and the missions used to fly different drones: the coverage env a 0.45 kg micro quad, the mission planner and energy model a 1.2 kg quad on 10-inch props with a 74 Wh pack. They now share one airframe, `src/shared/airframe.ts`: a 0.45 kg ducted quad of the size and mass of a DJI Avata, on four 3-inch props with a 4S 2420 mAh (35.7 Wh) pack and a 0.15 m collision sphere. Ducts are what let a quad of this size bump a wall at walking pace, which is what the crash rule allows. The rigid-body dynamics, the collision radius, the battery model and the 3D mesh all read it. The momentum-theory battery model gives it about 17 minutes of hover on the usable 85% of the pack, against the reference airframe's rated 18.

That is less than the two-building sweeps need. A mission that reaches its battery budget with search left now lands at home, takes a fresh pack (up to two spares, 60 s on the pad) and flies on. A building search cut short is re-entered through the opening ranked on the first visit, and on the true pose the search resumes on the maps the first visit built. A flight whose own health monitor has flagged a fault comes home and stays home, so the fault bench still measures the failsafe (and a few nominal flights whose monitor flagged a lidar arc stop there too). Leaving a building mid-search is harder than leaving a finished one: from an upper floor the drone flies out along the shortest path on the trail it already flew, since the map's way down can cut a diagonal through a stairwell the descent check will not let it fly. The two-building compound sweep's time budget went from 20 to 25 minutes, planned as two flights. On the mission bench {{R_M_SWAP_FLIGHTS}} flights swapped a battery, {{R_M_SWAP_COMPOUND}} of the compound sweeps.

### Coverage on fresh buildings

{{STUDY_NOTE}}

{{STUDY_HEADLINE}}

<details>
<summary>Every condition and pilot</summary>

{{STUDY_TABLE}}

</details>

### Missions on fresh worlds

{{MISSION_BENCH_NOTE}}

{{MISSION_BENCH_TABLE}}

The night search is where the explorers differ most: the sensor-only explorer finds the backpack in {{R_M_NIGHT_SENSOR}} of worlds and the oracle planner in {{R_M_NIGHT_ORACLE}}. The oracle knows the floor plan, but the night changes (the flashlight-cone look estimate, closer re-views and a longer dwell) key off the drone's own sensing and do not apply to it. The compound sweep succeeds in {{R_M_COMPOUND}} of worlds for every explorer; the misses are worlds where no opening into one building is safe enough to enter, so the drone correctly reports the sweep incomplete. The policy hands {{R_M_HANDOFF}} of buildings to the planner, all after a stall and most of them in the compound sweep.

### Confirm-clear without ground truth

Until this change, a safety sweep asked the simulator whether the camera had seen every cell of a building, and a building with a person in it could never be declared clear, because the check read the person's cell. The drone now decides alone. A building is clear for a class when no contact of that class is open or confirmed there, at least 95% of the free voxels it mapped and can reach on each floor were looked at by its camera estimate (and a floor has at least 16 of them), and its explorer ran out of frontiers. Outdoors it uses the same look estimate on the site map. The truth check (`truthClearStatus`) only scores the result.

The rest of the mission path lost its truth reads at the same time: openings are measured by a depth-camera model whose error grows with range and carries a fixed bias per opening, views fused by inverse variance; the fly-through servoes on a visual tracker of the aperture, and the pose estimator starts from that tracker; contacts are placed with the drone's own pose; and outdoor flight carries RTK-grade GNSS noise.

To measure false clears the bench adds `compound-occupied`: the compound sweep with a person lying inside one building, expected outcome found. Both versions flew the same {{R_CC_SEEDS}} fresh worlds per scenario (code before this change at `{{R_CC_COMMIT_CTRL}}`, control → this code). The code before could not fly the occupied sweep, so the arrows cover the other scenarios and the occupied sweep is reported for this code alone. The control also predates the quadrotor stop-point fix (run 6 below), so its quadrotor rows differ for that reason as well, not only for ground truth:

{{CONFIRM_CLEAR_TABLE}}

Across the three kinematic explorers, on the three scenarios both versions flew, the expected outcome is {{R_CC_ALL}} now against {{R_CC_ALL_CTRL}} before, and the empty compound sweep ends correctly cleared in {{R_CC_CLEAR}} against {{R_CC_CLEAR_CTRL}}. Flights that touched anything: {{R_CC_COLL}} of {{R_CC_COMMON_FLIGHTS}}, against {{R_CC_COLL_CTRL}} before. Across every explorer, the occupied sweep ends found in {{R_CC_OCC}} of flights. False clears, flights that declared a building clear with a person inside it: {{R_CC_FC}} of {{R_CC_FLIGHTS}}; the old check could not produce one. In this run it was the oracle reference arm; development (79001–79016) had three in 128 occupied-sweep flights, one of them the sensor-only planner. The ones traced that were not the window bug below had the same cause: the detector saw the lying person from several bearings at a mean confidence of 0.62–0.67, under the 0.8 confirmation threshold, and the tracker rejected the contact after its re-views; the look estimate then counted the floor as searched. Refusing to clear any building with such a contact does not work here: the empty sweep's look-alike decoys score the same (0.66–0.67 on the tuning worlds), and with that rule no empty compound was ever cleared. Telling a lying person from a decoy is the detector's job, and until it can, the false-clear rate above is the number to quote.

Runs 1–5 flew seeds 79101–79130, each change between them a bug fix or from the tuning worlds. The table is run 6, a single run on a fresh block, 79201–79230, flown after the quadrotor fix below; no parameter was set from these seeds. Development used 79001–79016 and the showcase seeds.

- **Run 1** (97.2% across explorers) found that climb and descent columns around buildings were checked at the bare sweep radius, so inspection descents grazed tree canopy within millimetres, and 2 cm of GNSS error turned two such grazes into collisions. Every leg now keeps the inspection margin.
- **Run 2** (98.8%, 1 false clear) was the first report. Afterwards the night showcase world failed: the backpack's weakest view could never be re-viewed, because a hover point needed a metre of mapped free air and that bearing had half a metre. Re-view hover points now need one free voxel, the clearance the planner already flies doorways with; the tuning worlds showed no new collisions or false alarms.
- **Run 3** (99.1%, 3 false clears) flew that change, with the control re-flown on the then-current main. Two of its false clears were a bug: a track keeps the building of its first contact, so a person first seen through a window had none and, once confirmed, did not stop that building being declared clear. Tracks without a building are now placed by their current estimate.
- **Run 4** (99.1% against 97.9% for the control, 1 false clear) had no code changes after run 3 and was the version first approved.
- **Run 5** re-flew both versions on a main that had gained the reinforcement-learned policy checkpoint and the flight-control changes from the fault bench. The quadrotor arms then finished only about two thirds of compound sweeps, found or cleared, in both versions alike: the flights did not collide, they ran out of mission time near 1,170 s. That was a regression on main, not this change.
- **Run 6** is the table, on fresh seeds because 9600–9629 had been used to diagnose that regression. Its cause was the outdoor tilt limit moving to 55°: near a stop point the quadrotor leaned the whole limit each way, reversed late, and circled the point without getting inside its tolerance. The quadrotor now keeps the earlier 40° limit for slow moves (commanded under 0.5 m/s) during building approach and inspection, in calm air with no fault flagged, and the quadrotor rows are back at or near the kinematic rows' level. The control was flown at `{{R_CC_COMMIT_CTRL}}`, before that fix, which is why its quadrotor rows sit lower.

### Quadrotor dynamics and the braking filter

The quadrotor condition flies the same pilots on rigid-body dynamics with randomized mass, thrust, drag and motor lag, sensor noise and 0–2 ticks of control latency. The braking pilots are the planner and the guarded policy with the braking filter in place of the kinematic one; they run only on the quadrotor, where the model applies.

- **The planner** with the kinematic filter covers {{R_Q_PLANNER}} at {{R_Q_PLANNER_COLL}} collisions per episode. With the braking filter it covers {{R_Q_PLANNER_BRAKE}} at {{R_Q_PLANNER_BRAKE_COLL}}.
- **The guarded policy** covers {{R_Q_GUARD}} at {{R_Q_GUARD_COLL}} collisions per episode with the kinematic guard, and {{R_Q_GUARD_BRAKE}} at {{R_Q_GUARD_BRAKE_COLL}} with the braking guard. Fewer crashes leave it more of the episode to explore.
- **The quad-aware tracker** (`SensorPlannerOptions.tracker`, src/sim/tracker.ts) shapes the planner's command into one the airframe can fly: it ramps the command at the airframe's acceleration, slows for corners and for the U-turn at the end of each sweep lane, and caps the yaw rate while facing the direction of travel. With the braking filter the planner then covers {{R_Q_BRAKE_TRACK}} ({{R_Q_BRAKE_TRACK_CI}}) at {{R_Q_BRAKE_TRACK_COLL}} collisions per episode, touching anything in {{R_Q_BRAKE_TRACK_EPS}} day episodes; without the filter it covers {{R_Q_TRACK}} at {{R_Q_TRACK_COLL}}. On the tuning buildings the yaw cap did most of the work. The env's command is body-frame velocity, so a drone yawing at full rate through a U-turn asks for a world velocity that keeps rotating under it, and with the quadrotor's lag its sweep lanes broke up into loops. The default controller and the trained checkpoints are unchanged; the tracker is opt-in.
- **The lane U-turn explains only part of the gap to the kinematic airframe.** The planner covers by sweeping lanes one 0.5 m voxel apart, and the U-turn between two lanes has a 0.25 m radius, which the quadrotor (about 4 m/s² of acceleration at its 0.4 rad tilt limit) can only take at about 1 m/s. The kinematic drone takes it at cruise speed. But scored by what its sensor saw rather than the voxels it flew ([below](#coverage-the-way-exploration-papers-measure-it)), the quadrotor's gap is as large as before, so it also sees less of the building. On the tuning buildings (`scripts/study/footprint-diag.ts`, 9101–9108) the quadrotor flies about 13% less distance in the same episode, and enters about two thirds of the rooms where the kinematic drone enters nearly all of them. Latency and noise slow every approach, and the shortfall is in reaching rooms, not in sweeping them.

On whole missions, `policyQuad` and `sensorQuad` in the bench above fly the policy and the planner on the quadrotor airframe (`shared/airframe.ts`) with the braking filter as the indoor shield: {{R_MQ_COLL}} of {{R_MQ_ALL}} quadrotor flights touched anything.

### Climbing and map prediction

- **Climbing** on {{R_PLANNER_FLOORS_N}} fresh multi-floor buildings: {{R_CLIMB_FLOORS}} ({{R_CLIMB_FLOORS_CI}}) against {{R_PLANNER_FLOORS}} ({{R_PLANNER_FLOORS_CI}}) for the same planner without it. The gain is modest because the step budget is shared. The drone gives up the slow tail of the first floor for the fast start of the next, and coverage of a whole building stays budget-limited.
{{FLOORS_BUDGET_NOTE}}
{{STOREYS_NOTE}}
- **Map prediction** on hard buildings covers {{R_PRED_HARD}} ({{R_PRED_HARD_CI}}), and the oracle gain covers {{R_ORACLEGAIN_HARD}}. On multi-floor buildings the two cover {{R_PRED_FLOORS}} and {{R_ORACLEGAIN_FLOORS}}. Neither moves coverage outside the noise. The planner already prefers frontiers that border flown and blocked space, and in a 2400-step episode the drone is still finding new space when time runs out. Which frontier it takes next costs a few steps, not whole rooms. A learned gain is likely to matter where the goal is to see a target soon rather than to fly every voxel. The [sensor-footprint section](#coverage-the-way-exploration-papers-measure-it) measures that, and there map prediction is a clear gain.

A geometry fix in this round changes the multi-floor numbers slightly for pilots that do not climb. Before it, on buildings with three or more floors, a slab opened over every shaft cell of the floor above it, while the physics kept some of those holes closed. The range finders could see through ceilings the drone could not fly through. Slabs and physics now open only where a shaft joins the two floors, and the ground-floor slab no longer has holes over shafts that lead up.

### Speed and energy

Every pilot above cruises at 2 m/s. This study raises the speed cap to 3, 4 and 5 m/s on the same 30 held-out hard buildings, on the kinematic drone and on the quadrotor with domain randomization, and meters energy along each flight. A full action now asks for the episode's cap, so the shipped policy flies faster without retraining. The planner's speed is set to the cap. Brackets are bootstrap 95% intervals; collisions per episode are in parentheses in the table. The momentum weight was chosen on the tuning buildings (`scripts/study/speed-diag.ts`).

{{SPEED_FINDINGS}}

{{SPEED_TABLE}}

{{SPEED_FIGURE}}

### Coverage the way exploration papers measure it

Every coverage number above counts the 0.5 m voxels the drone's *center* flew through. That is a strict metric, and it rewards sweeping lanes one voxel apart, which is the U-turn the quadrotor cannot take at speed. Exploration papers usually score what the sensor observed instead. This section scores the same episodes both ways: **flown** as above, and **footprint**, the share of the reachable building that came within a sensor's view. The headline radius is 3 m, about where the detector's recall falls to half for the smallest search items (phone, radio); {{FOOTPRINT_RADII}} are tracked from the same rays. The radius was set from the detector model before any footprint number was computed, and no pilot or checkpoint was changed or chosen on it. Flown coverage stays the training reward, the checkpoint-selection metric and the FrontierBench score, so earlier numbers remain comparable; the footprint is reported beside it.

{{FOOTPRINT_NOTE}}

{{FOOTPRINT_FINDINGS}}

{{FOOTPRINT_FIGURE}}

<details>
<summary>Every condition and pilot, flown and footprint</summary>

{{FOOTPRINT_TABLE}}

</details>

The speed study scored the same way, flown / footprint at each speed cap:

{{FOOTPRINT_SPEED_TABLE}}

### Against published exploration methods

The planner above was designed in this repository, so it needs comparison against methods others published. FrontierBench now carries five of them as baselines ([LEADERBOARD.md](LEADERBOARD.md), `src/sim/explorers`), each written from its paper, and a random walk as the floor:

- **Nearest frontier** (B. Yamauchi, *A frontier-based approach for autonomous exploration*, IEEE CIRA 1997). Frontier cells are known-free cells next to unknown space. Regions smaller than three voxels are dropped. The drone flies to the nearest region by path length and keeps that goal until it arrives or makes no progress. Reached and inaccessible destinations are skipped after that.
- **Greedy information gain** (H. H. Gonzalez-Banos and J.-C. Latombe, *Navigation strategies for exploring indoor environments*, IJRR 2002). Candidate viewpoints are sampled in known free space next to unknown space and scored by the unknown area their sensor would see, times exp(−λ · path length). The drone flies the whole path to the best one, then chooses again. λ = 0.1 per metre was picked on the hard track's dev split; the paper leaves it free.
- **Rapid frontier** (T. Cieslewski, E. Kaufmann and D. Scaramuzza, *Rapid exploration with multi-rotors: a frontier selection method for high speed flight*, IEEE/RSJ IROS 2017). While a frontier lies in the forward camera's view, the drone flies straight at the one that needs the smallest change of velocity, so it keeps its speed. With none in view it falls back to nearest frontier.
- **Receding-horizon next-best-view, NBVP** (A. Bircher et al., *Receding horizon "next-best-view" planner for 3D exploration*, IEEE ICRA 2016). An RRT grows through known free space. Each node's gain is the unknown voxels its sensor would see, discounted by exp(−0.5 · path length) and summed along the branch. The drone flies only the first edge of the best branch, then regrows the tree from the rest of that branch.
- **Online boustrophedon coverage, BA\*** (H. H. Viet et al., *BA\*: an online complete coverage algorithm for cleaning robots*, Applied Intelligence 2013; after H. Choset and P. Pignon, *Coverage path planning: the boustrophedon cellular decomposition*, FSR 1997). It steps north, south, east or west, in that priority, into known-free cells it has not flown. At a dead end it backtracks along the shortest known path to the nearest uncovered cell next to a covered one. Its cell is the bench's 0.5 m voxel, so its lanes are one voxel apart.
- **Random walk** (no paper). A uniformly random heading, flown straight until the lidar shows a wall ahead or the leg times out, then a new one. It never plans, so it is the floor every planner should beat.

All five, and the random walk, run on the same inputs as the planner. They use its lidar occupancy map, its path cost near unknown space, its pure pursuit, its altitude hold and its safety filter (the braking filter on the quadrotor), and they take shafts through the same climber. So the comparison isolates *where each method chooses to go*. Parameters are the papers' own where a paper gives one (NBVP's λ = 0.5) and were not tuned on any split, apart from information gain's free λ. The papers' 360° sweep and NBVP's yaw sampling are dropped, because the lidar ring already sees 360° on every step. Every pilot flies the same 240 test flights:

{{BENCH_PUBLISHED}}

*Footprint curve area* is the normalized area under the footprint-over-time curve: 1 means the whole building was in view at once. *Half seen* is the mean time until half the building was inside the 3 m footprint.

The two kinds of method optimize different things, and the two metrics show it. Nearest frontier and NBVP are *mapping* methods. They stop when nothing in range is unknown, and the 8 m lidar maps most rooms from the doorway, so they fly through little of the building. Boustrophedon and this repository's planner are *coverage* methods: they keep flying until every reachable voxel is flown. On the bench score, which counts voxels flown, the planner and boustrophedon are about tied, and the mapping methods trail far behind. On the footprint, which counts what came within 3 m of the sensor, **NBVP beats the sweeping planner**. It also sees half the building in about a quarter of the time, and on the quadrotor it keeps far more of the building in view, because it never asks for the one-voxel U-turns the airframe cannot fly. Nearest frontier sees the least: it leaves each room once the lidar has mapped it from the door, which keeps a room's far corners outside 3 m. On multi-floor buildings both mapping methods use up a floor early, before they have flown over many shafts, so they reach fewer floors.

**Closing the gap.** The *view-first* planner (`planner-view`, [VIEW_FIRST.md](VIEW_FIRST.md)) keeps the planner's search, filters and tracker and changes one rule: a voxel stops being a goal once the drone's own lidar plane has had it in line of sight within 3 m, not once the drone has flown through it, and when nothing known is left unviewed it flies to the edge of unknown space, then sweeps unflown voxels with the time left. On the test flights above it gives up a few points of flown coverage and has the highest footprint of any pilot. On a fresh report-only block (94001+, flown once after tuning on the dev splits and a practice block) it views 99.6% of the building against NBVP's 89.3% (paired gap +10.2 points, 95% interval +8.6 to +11.9) with no crash in 240 flights, where NBVP crashed 5 times and the sweeping planner once ([development log](history/VIEW_FIRST_LOG.md#version-2-of-the-rule-frontierbench-hard)). Because v3's footprint now saturates, a harder track scores a forward 90° camera on 40 m buildings, 30 s sprints and the quadrotor in the dark and across floors ([FrontierBench Hard](LEADERBOARD.md#frontierbench-hard)); there the current view-first planner leads the strongest of five published methods, greedy information gain, by 13.8 points (87.9% against 74.1%, 95% interval of the paired gap 10.8 to 17.2) with 4 crashes in 150 flights against 16, with every pilot sharing the same stair supervisor across floors.

### Indoor localization

{{LOC_NOTE}}

{{LOC_HEADLINE}}

The shipped estimator's error against the building ({{R_LOC_ABS}} on average) is mostly the entry offset, which no amount of matching against its own map can remove; its drift against that map is about 5 cm. Without the lidar the same sensors drift {{R_LOC_ODO}} by day and at night, mostly from gyro bias ({{R_LOC_ODO_YAW}} of heading error on average). Matching sweeps without the IMU and flow drifts {{R_LOC_SCAN}} and occasionally loses the building outright. The 32-beam ring the policy reads is too sparse: {{R_LOC_SPARSE}} of drift, with {{R_LOC_SPARSE_OVER}} flights at some point 0.5 m off. The seen-free map the explorers plan on agrees {{R_LOC_IOU}} with the one painted from the true pose. The filter's own 95% ellipse held the true map-relative error {{R_LOC_HONEST}} of the time. The shipped estimator called itself lost while still accurate in {{R_LOC_FALSE_LOST}} of {{R_LOC_FLIGHTS}} flights.

**Kidnapped drone.** Halfway through each flight the estimate is moved 1 m and 15° without telling the filter, as a collision spin might. It re-acquired in {{R_LOC_KIDNAP}} flights, in {{R_LOC_KIDNAP_SEC}} on average:

{{LOC_KIDNAP}}

<details>
<summary>Every condition and estimator</summary>

{{LOC_TABLE}}

</details>

**Closed loop, in missions.** The `Loc` arms of the mission bench fly each explorer indoors on this estimate. The estimator starts at the doorway from the aperture tracker's last reading, so its entry error is the tracker's error plus the error in the measured opening the plan was made on. From there the drone's lidar paints its maps where the estimate says it is, the planners and the shield read the estimate, and each velocity and heading command turns by the heading error on its way to the airframe, as a flight controller holding the estimated heading would fly it. When the estimate reports itself lost, the drone hovers so the matcher can re-acquire. If it is still lost after 20 s, the failsafe ([SAFETY_CASE.md](SAFETY_CASE.md)) lands it where it is. The failsafe also sends it out of the building slowly once the estimate's own 1-sigma error passes 0.35 m. Over {{R_ML_FLIGHTS}} flights, {{R_ML_INDOOR}} of which entered a building:

{{MISSION_LOC_TABLE}}

Daytime missions are unchanged: the cabin search succeeds in every world on either pose. The estimate costs {{R_ML_GAP}} of expected outcome overall, and the Wilson intervals overlap. Most of it is the night search ({{R_ML_NIGHT}} on the estimate vs {{R_ML_NIGHT_TRUTH}} on the true pose), where the flashlight cone leaves little margin for a re-view placed 15–20 cm off. Before the aperture tracker, the estimate started from the true pose plus a drawn 10 cm, 1.7° error, and the compound sweeps lost more: some ended aborted when the estimate went lost and did not re-acquire within 20 s, and some ended incomplete on unreachable free slivers that the look estimate counted. Starting from the tracker and counting only free space connected to where the drone flew removed both on these worlds. {{R_ML_COLL}} estimated-pose flights touched anything (vs {{R_ML_COLL_TRUTH}} for the same explorers on the true pose). The worst error in any flight was {{R_ML_WORST}}; flights ever 0.5 m off: {{R_ML_OVER}}. Flights that called the pose lost at some point: {{R_ML_LOST}}.

Closing the loop found faults that replaying logged flights could not, all fixed on the mission tuning worlds (9101–9116) or by construction:

- **Walls first seen edge-on read as contradictions.** A free ray grazing along a wall marks the cells beside it free; a later return from that wall, a few cm off, lands in one of those cells, and the estimator rejected whole sweeps as inconsistent with its map. A return now contradicts the map only where the cell and all its neighbours have been seen: free space next to unseen space is where new surfaces appear. On the first mission tried, matched sweeps went from 78% to all but one.
- **Shaft climbs relied on the voxel grid lining up with the building.** The explorer climbed or descended at the centre of the voxels where the range finder saw through to the next floor. On the true pose those 0.5 m voxels align with the 1 m building cells, so a voxel that saw through lies inside the shaft. Offset by the entry error they don't, and a drone 9 cm from the slab edge clipped it. Before a climb the drone now finds the hole's edges with the range finder itself, flying slowly along each building axis until the reading closes, and centres between them. This changes the true-pose arms too.
- **Detections were placed with the true pose.** The camera model places a contact from the true pose, while the drone planned its re-views in the estimate's frame, so night re-views aimed 15–25 cm off the target. Contacts are now re-placed with the estimate. This fix came after a first full bench run, which it changed only in the estimated-pose arms (sensor planner at night: 73% to 80%).
- **A gyro read once per tick misses the turn.** The quadrotor's body rate sampled at the end of each 50 ms tick differs from its mean over the tick while the heading controller is turning, and the estimator, trusting it, drifted 15° in heading on quadrotor flights. A real IMU is read far faster than the control loop and its rate is integrated over the tick; the localizer now feeds the tick's heading change, and the quadrotor's heading error dropped to under 1°.
- **A sweep through the slab founded the next floor's map.** Climbing a shaft, the drone's estimated floor changes as it passes the slab, and the first sweep on the new floor founds that floor's map. Taken at slab height, that sweep sees the edge of the hole, not the rooms above, and nothing later matched it: the estimate coasted on odometry until it called itself lost. Sweeps within 35 cm of an upper slab are now neither matched nor mapped. It showed up after the slab geometry changed (a slab is now open only where a shaft joins two floors). It appeared on a tuning world and in a third full bench run, where the sensor planner's compound sweep ended aborted in 8 of 30 worlds. The fix was found on the tuning world, and the bench above is the fourth run.

### Real data: Intel Research Lab

Everything above is simulated. To check the estimator on a real robot's data, `scripts/study/intel-lab.ts` replays the Intel Research Lab log, a standard SLAM dataset: {{R_INTEL_MIN}} of a wheeled robot driving loops around an office floor in Seattle, {{R_INTEL_SWEEPS}} sweeps of a 180° SICK LMS laser, with wheel odometry ([data/intel-lab/README.md](../data/intel-lab/README.md) has the source and licenses). It is scored the way the published results on this log are: with the {{R_INTEL_RELS}} manually verified relations of the Freiburg SLAM benchmark (Kümmerle et al., *On measuring the accuracy of SLAM algorithms*, Autonomous Robots 2009). Each relation says where the robot was at one sweep in the frame of another; the error of a trajectory is the difference between its own displacement and the relation's, split into translation and rotation, averaged over relations. About 40% of the relations join the same place visited minutes apart, so they measure loop closure as much as tracking.

The estimator is the one the drone flies, unchanged; only the inputs are adapted. The 180 beams of a sweep fill the front half of its 360-slot ring at 1° each (the back half reads as misses; the drone's own lidar has 90 beams all round), the odometry's heading change stands in for the gyro, its step for the optical flow, and the change of that step for the accelerometer. Height sensors read a flat floor. The robot is not a drone, so the shipped parameters (20 cm map cells, the noise of a flow sensor, the drone's 8 m lidar range) are not its parameters either. The *adapted* arm changes two of them, to 10 cm cells and wheel-odometry noise, picked from a 24-point grid on the first 3,000 sweeps of the log only; the *held-out* column scores relations whose sweeps both come later. The score turned out to depend strongly on where the map grid's corner sits, a sign of how close to failure the estimator runs on this log, so every arm is run at five sub-cell shifts of the grid and the table gives the mean over them and, in brackets, the lowest and highest mean. Published rows are quoted from the papers, not rerun.

The *loop* arm adds loop closure (`src/loc/graph.ts`). The estimator runs in odometry mode as the front end. Every 0.25 m or 0.15 rad of travel a keyframe is matched against a submap of the 30 keyframes before it, and every second keyframe searches older keyframes near it for a loop. A loop is kept when at least 65% of its points fit the old submap and the match pins the pose well in both directions. Both kinds of match become edges of a pose graph, which Gauss–Newton optimizes with a Cauchy kernel on the loop edges, so a wrong closure loses its weight instead of bending the map. Its settings (keyframe spacing, submap length, 5 cm cells, the acceptance thresholds) were picked on the first 3,000 sweeps only, with `scripts/study/intel-loop-dev.ts`; the held-out column is the check.

{{INTEL_TABLE}}

{{INTEL_SPLIT_TABLE}}

From `npm run study:intel` at `{{R_INTEL_COMMIT}}`; per-relation errors are in `docs/intel-lab.json`.

**What the numbers say.**

- **With loop closure it is level with published graph SLAM.** The loop arm averages {{R_INTEL_LOOP}} of error ({{R_INTEL_LOOP_RANGE}} across grid shifts, so it no longer depends on where the grid sits) and {{R_INTEL_LOOP_HELD}} on the held-out relations, against 0.031 m and 1.3° for the graph-based SLAM Kümmerle et al. scored and 0.220 m for their scan matcher. GMapping (0.070 m) is beaten; Cartographer (0.023 m and 0.45°) and graph FLIRT (0.02 m) are still ahead. It accepted {{R_INTEL_LOOP_CLOSURES}} loop candidates over {{R_INTEL_LOOP_KEYS}} keyframes. Short relations are {{R_INTEL_LOOP_LOCAL}} off and relations between visits minutes apart {{R_INTEL_LOOP_LOOPS}}; the worst single relation is {{R_INTEL_LOOP_WORST}}. It costs {{R_INTEL_LOOP_MS}} of CPU per sweep in all, well inside the robot's sweep rate.
- **The loop closer needs a front end that does not jump.** Put behind the adapted estimator instead of its odometry mode, it averages {{R_INTEL_ADLOOP}} ({{R_INTEL_ADLOOP_LOOPS}} on loops). The filter matches against its one map, so when it comes back to a place mapped before drift it snaps to the old, misaligned walls, and the graph is handed a jump it cannot tell from motion. Doing all scan matching in the graph and feeding it only the smooth odometry is what works.
- **The filter alone does not reach the published methods on this log.** With the dev-picked parameters it averages {{R_INTEL_ADAPTED}} of translational error ({{R_INTEL_ADAPTED_RANGE}} across grid shifts) against 0.220 m for the scan matcher Kümmerle et al. ran in 2009, and 0.02–0.03 m for the graph-based methods and Cartographer, which close loops. As shipped for the drone it averages {{R_INTEL_SHIPPED}} ({{R_INTEL_SHIPPED_RANGE}}). Raw wheel odometry scores {{R_INTEL_ODOM}}.
- **Locally it tracks; the error is in the loops.** The median relation is {{R_INTEL_MEDIAN}} off. On relations under 10 s apart the adapted estimator is {{R_INTEL_LOCAL}} off, against {{R_INTEL_ODOM_LOCAL}} for the wheel odometry alone: over a second or two, good wheel odometry beats it. On relations between visits minutes apart it is {{R_INTEL_LOOPS}} off. It has no loop closure: it keeps one map and matches every sweep against it, so drift that has entered the map stays, and coming back to a place mapped before the drift, a sweep can match the old, misaligned walls and the pose jumps. Matching only against the last 40 m of travel (a rolling local map, tried at one grid position) cut the short-relation error from 7 to 4 cm but nearly doubled the loop error, and was dropped.
- **The Manhattan heading fix is the assumption that breaks.** In the simulator every wall runs along the building's axes, and the estimator snaps its heading to the dominant wall direction. Turned off, the adapted estimator averages {{R_INTEL_NOMAN}} ({{R_INTEL_NOMAN_RANGE}} across grid shifts, so its best run, {{R_INTEL_NOMAN_BEST}}, is better than the 2009 scan matcher and its worst is not). On the dev sweeps the fix still helped slightly, so it stays on in the adapted arm; this ablation was looked at after the full-log result and is reported as one, not as the result.
- **Scan matching alone fails here.** Without the odometry between sweeps it averages {{R_INTEL_SCAN}}: a 180° sweep that sees one corridor wall, or a room crowded with people and furniture, does not pin the pose on its own, and nothing carries the estimate through it.
- **It is fast.** {{R_INTEL_MS}} of CPU per sweep with 10 cm cells, about 20 times faster than the robot recorded them.

What this does and does not show: the estimator's inputs, map and matcher run on real laser data without changes and track a real robot locally, but on a 45-minute run with many loops the filter alone drifts metres. A pose graph with scan-matched loop closures behind it brings the run to the accuracy of published graph SLAM. The drone does not fly with it: on its own flights the graph was 15 cm from the drone's map against 5 cm for the filter alone (see Limitations). The drone's flights indoors are a few minutes in buildings a few rooms across, where the simulator says drift stays near 5 cm; this log is a harder regime than any building the drone searches, and the drone's own sensors (a flow camera and an IMU instead of wheels) are not tested by it at all.

### Ablations

{{ABLATION_NOTE}}

{{ABLATION_TABLE}}

What the ablations show under the crash rule, by day:

- **Alone, no imitation-only arm survives.** The full-observation DAgger policy covers {{R_AB_FULL}} and {{R_AB_FULL_CRASHES}} of its flights end in a crash. Before the rule the same recipe covered 61.5%: most of that was flown after a contact that now ends the flight.
- **DAgger beats behavior cloning alone, and not under the guard.** BC covers {{R_AB_BC}} alone, {{R_AB_BC_D}} points against DAgger (the runs span {{R_AB_BC_RANGE}} and {{R_AB_FULL_RANGE}}, which barely overlap). Under the guard the two cover the same, {{R_AB_BC_G}} and {{R_AB_FULL_G}}. What DAgger adds is recovery near walls, and the guard supplies that for both.
- **The navigation block is the only one whose loss shows under the guard.** Without the frontier waypoint and its distance (observation 52–63) the guarded policy covers {{R_AB_NONAV_G}}, {{R_AB_NONAV_G_D}} points ({{R_AB_NONAV_G_RANGE}} across runs against {{R_AB_FULL_G_RANGE}}).
- **Local maps matter for safety.** Without them the bare policy crashes on {{R_AB_NOLOCAL_CRASHES}} flights and covers {{R_AB_NOLOCAL}}, the lowest of any arm. Under the guard it covers {{R_AB_NOLOCAL_G}}, inside the spread of the full policy's runs.
- **Coarse maps add nothing measurable.** Without them the policy covers {{R_AB_NOCOARSE}} alone and {{R_AB_NOCOARSE_G}} under the guard, no worse than with them.
- **Anchored PPO helps a little under the rule.** It validated above its DAgger starting point in {{R_AB_PPO_WINS}} runs and covers {{R_AB_PPO}} alone against {{R_AB_FULL}}, with {{R_AB_PPO_CRASHES}} flights ended by a crash against {{R_AB_FULL_CRASHES}} and {{R_AB_PPO_COLL}} slower contacts per flight. Before the rule it scored slightly below DAgger. It runs 24 updates; the recipe in the next section runs hundreds and differs in scale, noise and critic.
- **Validation is noisy, between rounds and between runs.** The best round differs from run to run, and two training runs of the same arm differ by up to {{R_AB_MAX_SPREAD}} points of mean coverage (the range columns). Where two arms' ranges overlap, the difference is within training noise. Of the comparisons above, the navigation block under the guard and the local maps alone are clear of it; the others are not.

These runs use the default recipe without weight averaging, so the full arm is not the DAgger checkpoint that once shipped. Flown under the rule, that checkpoint covers {{R_RL_BASE_STUDY_DAY}} of the same buildings (table in the next section).

{{CURVES_FIGURE}}

### Fine-tuning on its own flights

The DAgger policy only ever learned to copy its teacher. Here it learns from its own flights with PPO, starting from the DAgger weights. Three changes made PPO work where the anchored fine-tune above did not:

- **Scale and a privileged critic.** Rollouts run on every core, 32 environments at about 11,000 steps a second, in the same episodes the policy is evaluated in (2400 steps, 16-collision limit, a quarter of them in the dark). A 400-update run is 3.3 million steps and takes about 45 minutes on four CPU cores. The critic is a separate network that also sees what the policy cannot: true coverage so far, the true distance to the nearest unflown voxel, the teacher's action, the collision budget used and the voxels left. It only shapes the advantages and never ships.
- **Little exploration noise.** The policy's action noise is cut to a standard deviation of 0.1 (pre-tanh). At 0.2 the sampled flights crash into the 16-collision limit, and PPO learns from wrecks.
- **A small imitation term on a replay, or none.** The teacher labels every state the policy reaches, and a BC term on a reservoir of those labels (weight 0.05) keeps the policy near the teacher where PPO has no signal. Imitating only the current batch, or imitating without PPO at all, wrecks the policy within 20 updates: on its own states the teacher's labels pull toward walls the student cannot see the way the teacher does.

{{RL_NOTE}}

{{RL_TABLE}}

Every flight in this table runs under the crash rule, whichever rule its checkpoint was trained under. On the {{R_RL_N}} held-out hard flights the DAgger checkpoint covers {{R_RL_BASE_HARD}}, and {{R_RL_BASE_CRASHES}} of its flights end in a crash. The first PPO fine-tune, trained while contacts were free, covers {{R_RL_FIRST_HARD}}, a paired change of {{R_RL_FIRST_DELTA}} points (95% interval {{R_RL_FIRST_CI}}), with {{R_RL_FIRST_CRASHES}} crashes. The shipped checkpoint, fine-tuned again under the rule ([next section](#retraining-under-the-crash-rule)), covers {{R_RL_HARD}} ({{R_RL_DELTA}} points against DAgger, {{R_RL_CI}}) with {{R_RL_CRASHES}} crashes, and touches walls {{R_RL_COLL}} times per flight below the crash speed. On the coverage study's hard buildings it covers {{R_RL_STUDY_DAY}} for DAgger by day, and {{R_RL_STUDY_NIGHT}} at night.

When contacts were free, as this section first reported, the first fine-tune covered 80.8% of the same {{R_RL_N}} flights against 61.0% for DAgger (a paired +19.7 points), more than the oracle teacher it imitated. The teacher is a greedy nearest-frontier rule and PPO optimizes coverage over the whole episode. Under the rule both checkpoints lose: the fine-tune falls from 80.8% to {{R_RL_FIRST_HARD}} and DAgger from 61.0% to {{R_RL_BASE_HARD}}. PPO's gain over DAgger holds, but both had leaned on contacts being free, flying into walls and sliding along them.

### Retraining under the crash rule

The checkpoint above learned when contacts were free. Under the crash rule it crashed on 19 of the 30 fresh hard buildings, and on every quadrotor flight. It was fine-tuned again with the same PPO learner, now in episodes that end at a crash, in three sweeps of six, six and four configurations on GitHub's runners (`.github/workflows/train.yml`, 600 to 1200 updates each). Every checkpoint was picked on the tuning block (66001+), and the final one on 128 hard tuning buildings plus 16 quadrotor ones; the fresh block 69001+ was flown once, only to report.

- **A bigger crash penalty alone does little.** The plain recipe, and the same with an extra 30-point crash penalty and a penalty per m/s of contact speed, both stayed at 40–55% crashes on the tuning buildings within 600 updates. The crashes are sideways moves while turning toward a wall, at 0.4 to 1.4 m/s.
- **Learning the guard's braking works.** The imitation labels become the policy's own action passed through the lidar guard, horizontal velocity only (copying the guard's fixed height hold as well wrecked the policy in 10 updates). With that term at weight 0.5, the crash and contact-speed penalties doubled, and a learning rate of 2·10⁻⁵, crashes on the tuning buildings fell to about 25%. Labels from the teacher's guarded action collapsed instead.
- **Half the flights on the quadrotor.** Continuing from that checkpoint with half of the rollouts on quadrotor dynamics (full domain randomization) and more action noise (standard deviation 0.14) gave the shipped checkpoint, update 750 of that run.

On the 48 fresh report-only buildings (69001+), the retrained policy alone crashes on 6 of 48 hard flights against 25 of 48 for the checkpoint trained before the rule, and covers 78.8% of the hard buildings against 63.1%. On 16 fresh quadrotor flights it covers 20.0% against 3.2%, and 12 still crash against 16. In the coverage study (above) it covers {{R_POLICY_HARD}} of the 30 fresh hard buildings by day with {{R_POLICY_CRASHES}} crashes. The cost is slow contacts: alone it touches walls about four times per flight, below the crash speed, where the old checkpoint touched about once before crashing. Under the lidar guard the two checkpoints cover about the same. Real apartments are the exception. Their 1 m doors and passages are narrower than anything in training, and there the retrained policy alone crashes on 170 of 180 flights and covers 36.1%; with the guard it covers 67.0% ([REAL_PLANS.md](REAL_PLANS.md)). On FrontierBench, which leaves contacts free, its apartment score fell from 72.8% to 68.8% alone and from 79.4% to 72.4% guarded, so the retrain cost a few points on real layouts while it gained on generated ones.

Reproduce: `npm run train:ppo -- --init <sweep-1 checkpoint> --labels guard-self --bc 0.5 --crash-penalty -60 --impact-penalty 20 --lr 2e-5 --quad 0.5 --log-std -2.0 --seed 53`, after a first 450 updates from the pre-rule checkpoint with the same flags but no `--quad` and the default noise; `npm run train:ppo -- --validate-only public/checkpoints/pretrained.bin --set fresh --eval-quad` for the fresh numbers.

The runs behind it, with hard coverage on the tuning block (66001–66299, the only seeds used to pick checkpoints):

{{RL_RUNS_TABLE}}

{{RL_CURVES_FIGURE}}

**Memory did not help.** The same recipe with a small recurrent memory (a 64-unit GRU feeding the second layer, starting from zero so it changes nothing at first) reaches 72.2% on the held-out hard flights after 260 updates, against 72.4% for the feed-forward run at the same point, with fewer collisions (2.0 against 2.9 per flight). It trains about three times slower, so the shipped policy has no memory. Both runs are in the table above.

Every bench in this report that flies the policy was re-run once with the new weights: the coverage study, the speed study, the mission bench, the real-floor-plan bench and the camera bench. The ablation arms above were trained again under the rule afterwards, and the fine-tuning table flies the two earlier checkpoints under it (`results/archive/checkpoints/`).

## Outdoor search for a lost person

Before this work the drone searched outdoors with a boustrophedon lawnmower: parallel lanes over the whole area at a fixed spacing, then every building it had found. That is the right plan when nothing is known about where the person is. A lost-person search almost always knows something: where they were last seen, and how lost people tend to move. This section replaces the lanes with a search that flies where the person is most likely to be, and measures it against the lanes on worlds it was never tuned on.

### Method

**Probability of area (POA).** The search area is a 2 m grid (`src/mission/autonomy/sar`). Each cell holds the probability that the person is there. Each building holds one number for its whole interior, and a *rest of world* term holds what the drone cannot reach: ground beyond the geofence, and ground hidden under dense tree cores or inside no-fly zones.

**Lost-person prior.** The prior is a mixture of five reorientation strategies of the kind catalogued in the lost-person behavior literature (Syrotuck 1977; Hill 1998; Koester 2008): staying put, following a trail, wandering, climbing for a view, and heading for shelter. Each strategy is a log-normal distance ring around the last known point, shaped by the map: the trail strategy is drawn to trail corridors, the view strategy to higher ground, the shelter strategy to the buildings (60% of its mass goes inside them). The weights and ring sizes are set by hand to be plausible for a short, local loss; they are not taken from the published tables. Every prior also gives each building the mass of its floor area, so a person can always be inside one.

**Probability of detection (POD).** For each camera frame, the model predicts the chance that the detector reports a person in each cell inside the gimbal camera's footprint, from range, viewing angle, light, motion blur and the sensor (RGB by day, thermal at night). A precomputed sky-view map gives, for every cell and 32 bearings, the elevation angles at which tree crowns and roofs block the sightline, so the model does not count looks through foliage.

**Belief update.** After every frame each cell's mass is multiplied by one minus its POD: Bayesian search with negative information (Stone, *Theory of Optimal Search*, 1975). The cumulative probability of success (POS) is the mass removed. A building's mass is cleared by the probability that its interior search would have found the person.

**Planner.** A receding-horizon beam search over 6 m legs in 12 headings, five legs deep, scores each path by the discounted mass it would remove, with a pull toward the richest remaining block so the drone does not strand itself. It flies two legs and replans. A building is visited when its mass per second of travel and search beats what the open ground offers. The search ends when 99% of the reachable mass is gone or the budget runs out.

**Confirmation outdoors.** The gimbal camera sees a person on the ground from 12–14 m, beyond the 9 m the confirmation tracker used to count, so outdoor views never counted toward confirmation. Outdoor tracks now count views to the gimbal's real range, and the drone drops to 7 m or 9.5 m above the person for its confirming looks when the air is clear. This applies to every outdoor search mode, the lanes included.

### Benchmark

Each scene is a seeded world, a last known point 8–20 m from the command post, and a person placed by simulating one of the five strategies as an agent that walks the map (the planner never sees which). In the *uniform* condition the person is instead placed uniformly over open ground and building floors, so the behavior prior is wrong by construction. At night the drone flies a thermal camera. Six methods fly every scene:

| Method | What it is |
| --- | --- |
| Lane sweep (shipped) | The lawnmower the drone flew before, lanes at its default 20% footprint overlap, buildings as found |
| Lane sweep, sweep-width spacing | The same lanes spaced at the sweep width computed from the POD model ({{R_SAR_SWEEP_WIDTH}}), buildings last: the strongest no-information baseline |
| Probability search | The method above |
| One-leg greedy | The same belief, flying the best single leg each time |
| Distance ring only | The prior with no map features |
| Flat prior | A uniform prior: the planner and belief with no lost-person knowledge |

{{SAR_NOTE}}

### Results

{{SAR_TABLE}}

{{SAR_CURVES_FIGURE}}

Paired over the same scenes (bootstrap 95% intervals; negative times are faster than the baseline):

{{SAR_PAIRED_TABLE}}

**What the numbers say.** Against the shipped lanes the probability search is faster in every condition (by day, {{R_SAR_D_LANES}}). The honest baseline is the sweep-width lanes, and against it the difference is {{R_SAR_D_SW}} by day and {{R_SAR_NIGHT_D_SW}} at night: within noise. Two changes explain most of the gain over the shipped lanes, and both are classical search theory rather than the prior: spacing lanes at the sweep width instead of a 20% image overlap, and leaving buildings until the open ground is done. The ablations agree. With the distance ring alone the probability search averages {{R_SAR_RING_MEAN}}, and with a flat prior {{R_SAR_FLAT_MEAN}}, against {{R_SAR_POA_MEAN}} for the full prior. In these scenes most people stay within a sweep width or two of the last known point, so any search that starts there and spirals out finds them in the first minute; the map features would need larger areas or longer walks to matter, and the benchmark does not show that they do.

Where the prior is wrong it hurts. With the person placed uniformly the full prior is {{R_SAR_UNI_D_SW}} slower than the sweep-width lanes, most likely because it spends its first minutes where it believes the person is, near the last known point. The one place it helps is buildings: in the uniform condition it searches every building interior that holds the person ({{R_SAR_UNI_POA_BLD}} found against {{R_SAR_UNI_SW_BLD}} for the sweep-width lanes), because every building carries prior mass and is visited when that mass is worth the trip.

By how the person moved (daytime scenes; found / median time to find):

{{SAR_STRATEGY_TABLE}}

{{SAR_BELIEF_FIGURE}}

**Is the model calibrated?** {{SAR_POD_NOTE}} The belief's own POS is checked against outcomes with blind flights: each scene is flown once more with nobody in it, so the POS curve runs to the end of the budget instead of stopping at a find. By day the model predicts {{R_SAR_POS_90_PRED}} success by 90 s and {{R_SAR_POS_300_PRED}} by 300 s; {{R_SAR_POS_90_OBS}} and {{R_SAR_POS_300_OBS}} of searches had confirmed the person by then. With the person placed uniformly the prior is wrong and the model says so poorly: it predicts {{R_SAR_UNI_POS_900_PRED}} success by the end of the budget against {{R_SAR_UNI_POS_900_OBS}} found.

{{SAR_CALIBRATION_FIGURE}}

## Drone teams

The single-drone results above say coverage is limited by flight time. The direct answer is more drones. Here two to four copies of the sensor-only planner search one building together (`src/team/`).

### Method

- **Radio.** Every drone and a base radio outside the entry talk over a 2.4 GHz link modelled with the multi-wall model: free-space loss plus a fixed loss for each wall the straight line crosses (drywall 3 dB, glass 2 dB, wood 5 dB, concrete 12 dB, metal 26 dB, a floor slab 15 dB; typical 2.4 GHz values from ITU-R P.2040 and indoor measurements), and 4 dB of log-normal shadowing per packet. The transmitter is deliberately weak (0 dBm, sensitivity −82 dBm) so walls matter inside a 40 m building; the weak setting is −10 dBm. The radio reads the true floor plan, as radio waves do; no drone does.
- **Map sharing.** Each radio keeps the team map as far as it knows it (seen-free and flown voxels) and an append-only log of what it learned. Twice a second it sends every other radio the part of its log that radio has not acknowledged, at most 1,500 voxels per packet; a lost packet is resent next round. What a drone hears it forwards, so maps travel over several hops, through teammates, to the base.
- **Frontier split.** Each drone runs its own planner on its own copy of the team map. A frontier costs more within 6 m of a goal a lower-numbered teammate announced, and more when a teammate it has heard from is closer to it, in the spirit of coordinated multi-robot exploration and RACER's pairwise split. Without the fixed order, strong goal claims let two drones push each other off their goals in turn. The two weights and the order were picked from 25 settings on the tuning buildings (`docs/team-tuning.json`).
- **Relay.** In the relay arms the last drone explores until its mean link margin to the base drops below 6 dB, then flies back along its own track to the deepest point with 3 dB to spare and hovers there.
- **Separation.** Drones are not physics bodies in the simulator, so they cannot hit each other. Each drone instead cuts the part of its velocity that closes on a teammate within 1.5 m, as its lidar filter does for walls, and the bench counts steps where two drone centres come within 0.35 m.
- **Buildings and metrics.** *Hard* is the coverage study's 20 m stage-3 building and two-minute budget. *Large* tiles four hard floor plans 2 × 2 with doorways between them (the stage-3 generator itself stops at eight rooms, so a 40 m request gives halls wider than the lidar's range) and allows four minutes. Drones launch one second apart from the same entry. Coverage is the union of voxels flown. *Base knows* is the share whose report reached the base radio, the picture an operator could act on; the *awareness gap* is coverage minus base-known, averaged over the run and at its worst.

### Results

{{TEAM_NOTE}}

{{TEAM_TABLE}}

{{TEAM_FIGURE}}

Three drones on large buildings search {{R_TEAM_THREE_LARGE_D}} more than one. Scaling is close to linear up to three drones: coverage per drone-minute falls only a little as drones are added, and overlap, the flown voxels summed over drones divided by their union, stays near 1.1. On hard buildings two drones already reach the 95% stop, so more drones show up as time to clear rather than coverage.

Ablations, three drones:

{{TEAM_ABLATION_TABLE}}

- **Sharing maps is most of the gain.** Without the radio each drone explores alone and covers what the others already did: {{R_TEAM_NONE_D}} against the full team on large buildings, and overlap near 2.7.
- **Splitting frontiers adds a few points and keeps drones apart.** Without claims the drones share maps but chase the same frontiers: {{R_TEAM_NOCLAIMS_D}}, and they spend many more steps within 0.35 m of each other.
- **The radio limits what the base knows, not how much gets searched.** A perfect radio changes coverage by {{R_TEAM_PERFECT_D}}. With the 0 dBm radio the base trails the truth by {{R_TEAM_GAP}} (mean / worst); with the −10 dBm radio by {{R_TEAM_WEAK_GAP}}.
- **Energy follows drone count, and no pack runs low.** The battery column integrates the power model from the speed study (`DEFAULT_BATTERY`, the airframe's 35.7 Wh pack) over each drone's flight. A 240 s search never uses more than {{R_TEAM_PACK}} of any drone's usable pack, so endurance does not bind at this budget; time does. Searched points per team Wh fall slowly with team size on large buildings ({{R_TEAM_WH_SOLO}} for one drone, {{R_TEAM_WH_FOUR}} for four), because extra drones spend some of their flight on ground a teammate already covered. Without the radio, each searched point costs more than twice the energy.
- **A dedicated relay is not worth a drone here.** On the weak radio it changes the worst awareness gap by {{R_TEAM_WEAK_RELAY_GAPMAX_D}} ({{R_TEAM_WEAK_RELAY_GAP}} against {{R_TEAM_WEAK_GAP}}) and coverage by {{R_TEAM_WEAK_RELAY_D}}. Three explorers already chain the link back to the base most of the time. A relay should pay where the building is deeper than the team can chain, or where an operator needs a live picture more than a fast one.

The live page (`team.html`) runs this code in the browser: the truth beside what the base sees, with the radio links drawn.

### PX4 flying every drone

The bench above flies the kinematic airframe. Here every drone of the team is flown by its own copy of PX4 v1.15.4, the autopilot firmware real drones run: EKF2 and the multicopter position, attitude and rate controllers, in software-in-the-loop on frontier-fly's rigid body, in lockstep (`src/px4/px4Dynamics.ts`, `scripts/px4/team.ts`). Up to four PX4 processes fly one building at once.

- **Three airframes, the same buildings.** *PX4 in the loop* swaps each drone's airframe for PX4. *Quad model* flies the env's own rigid body and cascaded controller with the same pilot and spacing rule, so the difference between the two is PX4. *Kinematic* is the bench's airframe and plain planner.
- **Pilot.** The quadrotor pilot from [Quadrotor dynamics](#quadrotor-dynamics-and-the-braking-filter): braking filter, tracker and learned goal picker. With the plain planner, PX4 drones oscillated on the tuning buildings and covered a third of them.
- **No GNSS indoors.** Each drone boots its own PX4, arms and takes off at the entry on GNSS. Then the fix is cut and PX4 flies the search on external vision: the true pose with VIO-grade noise and drift, fused by EKF2. The team sends each PX4 a velocity setpoint every 50 ms; PX4 runs at 250 Hz.
- **Spacing.** A braking-aware rule replaces the bench's: each drone keeps 0.6 m from the others, brakes on the closing speed of each pair (half each), and the wall braking filter runs after it. On the tuning buildings the bench's rule let two PX4 drones pass 0.13 m apart.
- **What still reads the truth.** The planner, its maps and the spacing rule use the true pose, as the mission runner does; only PX4's controllers fly on the drifting estimate. Drones are not physics bodies to each other, so a close pass is counted (centres within 0.35 m), not simulated.
- **Seeds.** The spacing rule and the pilot choice were tuned on dev buildings 83001–83010 and 83501–83510. The results are on the test split: hard {{PXT_HARD_SEEDS}} and large {{PXT_LARGE_SEEDS}}, every airframe and team size on every building, paired. A search stops at 95% of the floor.

{{PXT_TABLE}}

{{PXT_FIGURE}}

PX4 in place of the quad model, same pilot and buildings, paired difference in searched floor:

{{PXT_SWAP}}

- **A PX4 team splits a building.** On {{PXT_HARD_N}} hard buildings four PX4 drones search {{PXT_HARD_FOUR}} and reach 80% in a median {{PXT_HARD_FOUR_T80}}, where one PX4 drone searches {{PXT_HARD_SOLO}} in its two minutes. On {{PXT_LARGE_N}} large buildings four search {{PXT_LARGE_FOUR}} against {{PXT_LARGE_SOLO}} for one, {{PXT_LARGE_FOUR_D}}.
- **PX4 is slower than the model, most where time binds.** With four drones on large buildings PX4 searches {{PXT_LARGE_SWAP_FOUR}} against the quad model ({{PXT_LARGE_FOUR}} against {{PXT_LARGE_QUAD_FOUR}}). On hard buildings both teams of four reach the 95% stop, but PX4's take a median {{PXT_HARD_FOUR_T80}} to 80% against {{PXT_HARD_QUAD_FOUR_T80}}. PX4 follows the planner's velocity setpoints {{PXT_TRACK}} RMS off. Its default acceleration and jerk limits smooth every command, so it brakes and turns later than the model the pilot was tuned on; the pilot was not retuned for PX4.
- **Close passes stay rare, and one is traced.** {{PXT_CONTACT_EPS}} of {{PXT_CONTACT_FLIGHTS}} PX4 team flights had two drones within 0.35 m, against {{PXT_KIN_CONTACT_EPS}} of {{PXT_KIN_FLIGHTS}} for the kinematic team on the bench's rule. On hard building 83102, drones 2 and 3 traded goals and flew at each other; PX4's lag carried them through the 0.6 m keep-out to 0.18 m apart for 0.6 s. The rule read true positions there, so the lag alone did it. A real team would space on estimates, which here are off by {{PXT_EKF_MEAN}} RMS and up to {{PXT_EKF_WORST}}, so its keep-out would need to grow by about that much.
{{PXT_SAFETY}}

{{PXT_HEALTH}}

{{PXT_LOCKSTEP}}

[`swarm.html`](https://alexnieves-cs.github.io/frontier-fly/swarm.html) replays three of these flights in 3D: four PX4 drones on hard building 83101 and large building 83601, against one PX4 drone on the same building, and the close pass on 83102 at true speed.

## Search by sight

Every mission above detects with an *analytic* camera: a recall curve over distance, light and blur, and a dice roll, with no pixels (`src/perception/detector.ts`). This section replaces it with a camera and a learned detector and flies the same missions again.

### Method

**Camera** (`src/vision/scene.ts`). A software rasterizer draws the drone's view at 160×120 from the same world the missions fly: walls with door and window cut-outs, floors, furniture, terrain, trees, people and objects. Shading has the sun, room lights and the drone's flashlight cone; a sensor model sets exposure from the scene, adds read noise that grows with gain, and quantizes to 8 bits, so night frames are dark and grainy. The renderer also writes a depth image and an instance image. The instance image is used only for labels and for scoring; the drone never reads it. It runs in Node and in the browser at about 4 ms a frame.

**People** are the CC0 KayKit mannequin ([CREDITS.md](../CREDITS.md)) baked into ten poses (standing, sitting, lying, hiding and six walking frames) by `scripts/vision/bake-humanoid.mjs`. The pose, shirt colour and turn match the 3D view. Decoys look different from what they imitate: the mannequin is plain grey plastic, and the real backpack and toolbox have a flap, straps or a handle that their look-alikes lack. The same details are in the 3D view.

**Detector** (`src/vision/detector.ts`). A CenterNet-style convolutional network with about 180k parameters reads the 160×120 frame and outputs, on a 20×15 grid, a heatmap for each of nine classes (person and eight objects) and a box size and offset. Decoys are trained as background. It is trained in TF.js with focal loss on 32,000 frames (80 per world), rendered from worlds 66001–66400 with random surface colours, shirt colours and light levels on three worlds in four. The checkpoint is the epoch with the lowest loss on practice frames from worlds 66501–66560. Confidences are calibrated on the same practice frames with a two-parameter logistic fit.

**From box to contact** (`src/vision/source.ts`). Each detection above a calibrated confidence of 0.3 becomes a contact. Its position is the ray through the box centre at the range of the nearest surface the depth image sees inside the box, plus 15 cm to the body centre and 3% noise. The camera is assumed to be RGB-D. Everything after that is unchanged: the same tracker, the same three-bearing confirmation at the same threshold, and the same re-view flights. Which space counts as looked at is still estimated geometrically, as before.

### Detector on fresh frames

On {{R_V_FRAMES}} from fresh worlds 67001–67060 the detector scores a mean AP of {{R_V_MAP}} at IoU 0.5, {{R_V_PERSON_AP}} for people. Calibration brings the expected calibration error from {{R_V_ECE_RAW}} to {{R_V_ECE_CAL}}. It fires on empty background {{R_V_BG_FP}} times a frame and called a mannequin a person {{R_V_MANNEQUIN}} times it saw one; it called the decoy pack a backpack {{R_V_DECOY_PACK}} times. It takes {{R_V_MS}} a frame on the CPU with TF.js's native backend.

{{VISION_CLASS_TABLE}}

Recall at a calibrated confidence of 0.5, by distance (labelled boxes in brackets):

{{VISION_RECALL_TABLE}}

![Eight fresh camera frames with the detector's boxes, day above and night below](report/vision-frames.png)

### Missions with the camera

Each scenario is flown on 30 fresh worlds (67201–67230) with both indoor explorers, once with the analytic detector and once with the camera, {{R_V_FLIGHTS}} camera flights in all. Contact gating was set on practice worlds 66601–66616 and not changed after.

Since missions stopped reading ground truth, a building is clear only when no contact is still open there. A one-frame false detection the camera placed in a building's wall had no free point around it to be looked at again from, so it stayed open and the building could never be declared clear: on the first reported block (67101–67130), re-flown after that change, the camera met the expected outcome on only 61.7% of compound sweeps. The last look before leaving a building now re-views such a contact from the nearest free point, and rejects it when nothing in the drone's own map can see it. Found on the practice worlds only, it is reported on this fresh block. On the same 180 paired flights, the code before the fix scores 65.0% on camera compound sweeps and 82.8% on all camera flights, with no false clear either way.

{{VISION_MISSION_TABLE}}

{{VISION_RESULT_NOTE}}

## Failure atlas

The mission bench flies a few fixed scenarios, so it can only find the failures someone thought to stage. The failure atlas asks instead how often the shipped autopilot (`policyQuad`: the policy indoors with the sensor-only planner as backup, on the quadrotor, with the operator approving every entry) fails over a declared distribution of {{R_ATLAS_DIMS}} mission dimensions: the mission kind, the number of buildings, the person's pose, objects and decoys, interior lights, time of day, wind and gusts, and a sensor or airframe fault on 40% of flights with its onset and severity. The full method, the conditional rates and every failing flight are in [ATLAS.md](ATLAS.md) and on the [atlas page](https://alexnieves-cs.github.io/frontier-fly/atlas.html), where each one replays in the browser.

**Method.** A cross-entropy search ({{R_ATLAS_SEARCH_N}} flights) learns a proposal distribution that makes each failure common, scored by how close a flight came to it. Fresh flights drawn from a mixture of that proposal and the nominal distribution then give an importance-sampled rate, and plain Monte Carlo on its own seeds checks it. No seed block used here is used by any other study, and nothing was tuned on them. The rates below are a re-run of the two importance-sampled estimates and the Monte Carlo check on fresh seeds (255001–267000) with the current code: unresolved contacts ([below](#unresolved-contacts)), the one airframe and the policy retrained under the crash rule. The proposal is still the one the search learned at v1.0.0. The collision search found no dimension to shift (collisions have no single driver), so its proposal stayed the nominal mix and its "importance sampling" column is a second plain draw on its own seeds; the false-clear column is the only one that is truly importance-sampled.

| Event | Importance sampling (95% CI) | Plain Monte Carlo (95% CI) |
| --- | --- | --- |
| False clear | {{R_ATLAS_FC}} ({{R_ATLAS_FC_CI}}), {{R_ATLAS_FC_N}} flights | {{R_ATLAS_FC_MC}} ({{R_ATLAS_FC_MC_CI}}), {{R_ATLAS_FC_MC_K}} of {{R_ATLAS_FC_MC_N}} |
| Collision | {{R_ATLAS_COL}} ({{R_ATLAS_COL_CI}}) | {{R_ATLAS_COL_MC}} ({{R_ATLAS_COL_MC_CI}}) |

**Where the false clears are.** All of them are on sweeps of an occupied site, where the drone's job is to confirm clear and a person is inside: {{R_ATLAS_FC_OCC}} ({{R_ATLAS_FC_OCC_CI}}) of those flights. On every mission with someone or something to find the rate is {{R_ATLAS_FC_TARGET}}. Find-a-person and find-an-object missions had none. The person's pose decides it: across all flights a walking person is falsely cleared on {{R_ATLAS_WALK}} and a hiding one on {{R_ATLAS_HIDE}}, against {{R_ATLAS_STILL}} for a person standing, sitting or lying ({{R_ATLAS_MOVING_K}} false clears had a moving or hiding person). In the cases traced the detector does see the person, with confidences around 0.7 to 0.9 on single views, but the confirmation rule averages repeated views and the average never reaches the confirm bar, so the contact is rejected and the building is called clear. The earlier mission bench reported 1 false clear in 360 flights because its occupied sweep only ever placed a person lying still.

**Collisions** have no single driver. The worst slices, a sagging battery and a silent lidar, are about twice the mean, and most contacts happen while the drone leaves or explores a building.

### Unresolved contacts

The first atlas run measured the code at v1.0.0, where 3.55% of flights (importance-sampled) were false clears. Its false clears came from the confirmation rule: a person track that ran out of re-views short of the bar was rejected, and nothing then stood in the way of a clear. Two changes followed (`src/mission/autonomy/planner/confirm.ts`, `phases/search.ts`):

- **Unresolved, not rejected.** A track that runs out of re-views closes as *rejected* only when its views score no better than a lookalike does. Otherwise it is *unresolved*: it stays live (a later view can still confirm it), it blocks a clear of the building it is in, and the mission report lists it for a person to check. The floor is 0.70 mean confidence, set on a dev block (240001-240240) where decoy tracks closed at 0.48 to 0.68 and the real people the drone failed to confirm at 0.62 to 0.80. It belongs to this simulated detector, as the confirm threshold does; a different detector needs its own.
- **Tracks that follow a walker.** A person track's estimate leans on its newest contacts, its association gate grows at walking speed while it is unseen (up to 4 m), and two tracks of one walker that were never seen in the same frame are merged. People are re-viewed from 3.2 m first instead of 2.2 m: motion blur in the detector model falls with distance, so a walker scores higher a little farther away.

Both versions flew the same {{R_TRK_N}} fresh flights (seeds {{R_TRK_SEEDS}}, plain Monte Carlo from the atlas's nominal distribution, flown once after tuning; the new code at `{{R_TRK_COMMIT}}`, the control at `{{R_TRK_CTRL_COMMIT}}`).

| | Before | After |
| --- | --- | --- |
| False clear, per flight | {{R_TRK_FC_CTRL}} ({{R_TRK_FC_CTRL_CI}}), {{R_TRK_FC_CTRL_K}} flights | {{R_TRK_FC}} ({{R_TRK_FC_CI}}), {{R_TRK_FC_K}} flights |
| False clear, sweeps of an occupied site | {{R_TRK_OCC_CTRL}} | {{R_TRK_OCC}} |
| Mission ends as expected | {{R_TRK_OK_CTRL}} | {{R_TRK_OK}} |
| Walking person found (find and sweep missions) | {{R_TRK_WALK_CTRL}} of {{R_TRK_WALK_N}} | {{R_TRK_WALK}} |
| Hiding person found | {{R_TRK_HIDE_CTRL}} of {{R_TRK_HIDE_N}} | {{R_TRK_HIDE}} |
| Empty sweep cleared | {{R_TRK_EMPTY_CTRL}} of {{R_TRK_EMPTY_N}} | {{R_TRK_EMPTY}} |
| Collision, per flight | {{R_TRK_COL_CTRL}} | {{R_TRK_COL}} |

What it costs: a sweep with an unresolved person ends *incomplete* rather than *found*, so most of the former false clears became incomplete sweeps, not finds. Hiding people are found less often than before, and a few empty sweeps no longer clear. Every remaining false clear has a hiding person whose views averaged 0.66 to 0.69, inside the band decoys also reach: this detector cannot tell them from a mannequin, and only a better detector or more views would.

## Doors, glass and smoke

Until now every interior door stood open and door leaves were only drawn. Three hazards now change what the drone can fly through and what its sensors return, each with its own seed block, pass condition and bench row (`src/gen/hazards.ts`, applied after generation and seeded by the building):

- **Doors.** A share of interior doorways is shut: the leaf becomes a wall cell with a door surface, and a shut door is never opened. A shut door that leaves less than half the building reachable is opened again. Most of the others get a thin leaf standing ajar at 30–75°, a collidable obstacle in the doorway. Coverage counts only what is reachable with the doors as they are.
- **Glass and mirrors.** The inner walls of some rooms turn to glass, where a lidar beam drops out 35% of the time and reads as max range, and a few interior wall faces become mirrors that return the reflected path, so the wall reads further away than it is.
- **Smoke.** Some rooms fill with smoke of visibility 1.5–4 m. A horizontal lidar beam crossing smoke can come back early, and the camera detector's recall falls with the smoke's transmittance along the line of sight.

The explorers know hazards exist but not where. With hazard awareness on, a mission logs every shut door it sees whose far side it has not searched and will not call a building clear while one is left; it tells the operator a ground team is needed. It skips smoke-filled voxels when it scores a look, and it never rejects a contact seen in smoke: the contact is left unresolved, which blocks the clear. The unaware control flies the same code with all three switched off.

**Coverage.** The hard-building coverage study flies each hazard on fresh stage-3 buildings 86001–86030 (day), paired with the same buildings without hazards. The pass condition, fixed before the run: the sensor-only planner and the guarded policy each keep at least 90% of their own no-hazard coverage and crash on at most 2 of 30 flights, in every hazard (crash = contact at 0.5 m/s or more). Cells give mean coverage, then crashes of 30 in brackets, then the ratio to the pilot's own control.

{{HAZARD_COVERAGE_TABLE}}

{{HAZARD_COVERAGE_PASS}}

**Missions.** Sweeps of an occupied compound with shut and ajar doors, the same with smoke, and the injured-hiker cabin with smoke or with glass rooms and mirrors, each flown on the first 30 seeds of a fresh block from 86501. The door and glass scenarios keep only seeds whose first building has an interior doorway, a rule fixed before the run ({{HAZARD_MISSION_SEEDS}}). The pass condition, fixed before the run: with awareness on, no false clear in any flight, and the hiker found in at least 80% of the cabin flights.

{{HAZARD_MISSION_TABLE}}

{{HAZARD_MISSION_PASS}}

{{HAZARD_NOTE}}

## Failure gallery

Top-down views of chosen coverage episodes: walls dark, shafts orange, furniture grey, flown voxels light blue, the track blue, the start green, collisions red. The episodes are picked by rule from the coverage study (`scripts/study/gallery.ts`).

{{GALLERY}}

## Negative results and limitations

- **The drone falsely clears moving and hiding people.** About one in eight sweeps of an occupied site ends with the building declared clear, almost always with a walking or hiding person the detector did see. The fix is in the confirmation rule (a moving contact should be re-acquired, not averaged), not in the detector, and it is not attempted here.
- **Imitation alone is bounded by its teacher.** The DAgger policy imitates an oracle that sees the floor plan, yet on fresh hard buildings it did not beat a planner that sees only lidar. Only PPO on its own flights took it past both, and it still collides where the planner does not.
- **The policy alone still crashes more than under its guard.** Retraining under the crash rule cut its crashes on the 30 fresh hard buildings from 19 to {{R_POLICY_CRASHES}} by day, but it now bumps walls slowly far more often than before, and the lidar guard still removes most of the remaining crashes. The guard stays on in missions and on the homepage.
- **Only the planner climbs.** The teacher and the policy still chase ground-floor frontiers on multi-floor buildings. The planner's floor share is a fixed rule, not a plan over the whole building.
- **The policy barely flies the quadrotor.** It is now trained with half of its flights on randomized quadrotor dynamics, which lifts its quad coverage from 4% to about 20%, but most of its quad flights still end in a crash, where the quad-aware planner has none. A velocity command that assumes the airframe stops at once is the wrong interface for a drone that brakes by tilting; a policy that outputs attitude, or one trained with the braking filter in the loop, is not attempted.
- **The sweeping planner is not the best explorer by every measure.** It ties a textbook boustrophedon sweep on the bench score, and by the footprint a 2016 next-best-view planner (NBVP) sees more of the building and sees it sooner ([Against published exploration methods](#against-published-exploration-methods)). The view-first variant beats NBVP on the footprint, but its goal rule was designed with the footprint metric in view (same 3 m radius, same 360° plane), so the win says the planner can be pointed at that metric, not that it sees better with a real camera. A forward camera with a narrow field of view would need goals that also say which way to look.
- **The braking model is fitted, not derived.** Its two constants come from simulated stopping tests on the randomized airframes. A heavier airframe, a stronger wind or a slower controller needs them measured again.
- **Night confirmation is near the detector's ceiling.** Under the flashlight alone the per-frame confidence barely clears the 0.8 threshold, so confirmation needs several clean bearings. A target boxed in by furniture can leave too few.
- **Entry is conservative by design.** When no opening is safe enough, the drone does not enter and the sweep stays incomplete. That costs success rate and never a false clear.
- **The lost-person prior is not what makes the outdoor search fast.** Sweep-width lanes, a distance ring and a flat prior all do about as well by day. The strategy weights and ring sizes are hand-set, not fitted to incident data, and the simulated walker that places the person was written alongside the prior, so even this agreement is optimistic.
- **The search belief is miscalibrated.** It credits a building interior only once the drone leaves it, so by day it trails the outcomes early ({{R_SAR_POS_90_PRED}} predicted by 90 s against {{R_SAR_POS_90_OBS}} found). It also trusts its prior: with the person placed uniformly it predicts {{R_SAR_UNI_POS_900_PRED}} success and {{R_SAR_UNI_POS_900_OBS}} of searches succeed.
- **Teams fly a simple world.** Drones in a team cannot collide physically (they keep apart with a velocity filter, and the bench counts close passes: {{R_TEAM_CONTACTS}} steps within 0.35 m over every team episode, mostly around the shared entry). They share a radio channel with no contention, all fly the kinematic airframe by day. The bench reports battery energy. A drone turns back along its own track once its energy used plus 1.5 times its estimated way home would empty the pack (`packWh` in `src/team/run.ts`), but none comes close in 240 s, so the bench never exercises it; a unit test does, with a 1.2 Wh pack.
- **The quadrotor can't use a faster cruise.** The planner steers with pure pursuit and a velocity command, which suits a drone that changes velocity almost instantly. A simple corner-speed tracker didn't help, and the evidence points to the airframe's acceleration (about 3 m/s² at the controller's tilt limit) rather than the planner. A full minimum-time trajectory planner, or a stiffer airframe, is untested.
- **The camera is a renderer, not a photograph.** People are one low-poly mannequin in ten poses with a coloured shirt, objects are boxes with a few details, and the detector trains and tests on the same renderer. Its scores say nothing about real images. Range comes from a perfect depth image plus 3% noise, and which space counts as looked at is still estimated geometrically, not from the detector.
- **Phones are not found.** The detector's AP for phones is near zero; at 160×120 a phone is a few pixels. No mission asks for one.
- **Some sensor models are simple.** The opening sensor and the aperture tracker are error models of a depth camera and a visual tracker, not image processing, and GNSS is RTK-grade with no multipath near walls. A rougher sensor would cost entries before it cost false clears: confirm-clear rests on the drone's own maps, not on these.
- **Confirm-clear is only as good as the look estimate.** A building is declared clear when at least 95% of the free voxels the drone mapped and can reach on each floor were looked at by its camera estimate, so up to 5% of a floor can go unlooked. Space the lidar never mapped (behind furniture taller than the ring, or under a table) is not counted, and the detector can still miss a person in looked-at space. The occupied sweep measures the result, on one target pose per world.
- **The estimate is less safe on the quadrotor.** In the closed-loop table above, the quadrotor flying on the estimate touches something in more flights than any other arm and than the same explorer on the true pose, all in the compound sweeps, and the kinematic arms on the estimate are not affected. Replayed, the touches are slow (at most 0.35 m/s), all in the compound's larger second building on its upper floor, while exploring or leaving. In two of the four replayed the estimate had drifted 0.7 to 1.2 m from the building; in the other two it stayed within 15 cm. One cause found on the way is fixed: the route out skips waypoints the lidar shield will not let the drone reach, so a blocked way out could end metres short of the opening, and the fly-through, whose alignment is not shielded, then flew straight at the opening through the wall between. The exit now routes again (the trail flown in, then the map) and lands in place if the opening stays out of reach. On 120 fresh flights (seeds 79301+, both quadrotor arms, before and after) the fix leaves the touch count at 3. The wall-through case was found on seed 79221, which belongs to the published block 79201–79230, so that block's touch count for this arm is no longer a held-out number. **The rest was the stairwell.** Every remaining upper-floor touch was vertical: the drone climbing into, or descending onto, the slab at the rim of the hole between floors. Before a climb the explorer probes the hole with its range finder along each axis and centres between the edges, and two things put that centre under the slab: it averaged a real edge with a stop at the probe's reach limit (a probe that started beside the hole, because the hole was mapped from a drifted estimate), and it began the second axis while still drifting onto the first axis' centre, so it sampled the wrong line. The centre is now the middle of the stretch the range finder saw open, the drone settles over it before the next probe and before the climb, and an axis that never saw through gives the shaft up. On top of that, indoors the up and down range finders veto a climb or descent into a slab they see within 0.35 m, which also covers a way out along trail points laid on a drifted estimate. Diagnosed on 152 compound sweeps per arm (79001–79016, 79201–79230, 79301–79330, now practice seeds for this arm): flights with a touch fell from 8 to 0 on the estimate and from 4 to 0 on the true pose. On a fresh report-only block (79401–79460, both compound sweeps, flown once by this code and by main's): 3 to 2 on the estimate and 5 to 2 on the true pose; expected outcomes 116 to 115 and 113 to 114 of 120. All four remaining flights are seed 79438, where the drone touches a wall at walking pace in the first, single-floor building while confirming a contact, identically on main; that is a different cause and is open.
- **The coverage study's policy and planner never fly on the estimate.** Only the mission bench does; the coverage numbers above are on the true pose.
- **The localization sensors are idealized in places.** Each lidar sweep is instantaneous (no motion distortion), the flow sensor's errors are white plus a per-flight scale error, walls are perfectly flat and axis-aligned (which the Manhattan heading fix relies on), and nothing in the building moves. The drone's estimator has no loop closure in flight: drift that enters the map stays in it. The loop closer was tried behind it offline, on 24 of the drone's own flights in the estimator's tuning buildings (`scripts/study/loc-loop.ts`), and made the pose worse: 15 cm from the drone's own map against 5 cm for the filter alone, with no setting tried closing the gap. These buildings are a few rooms across and the filter's single map already stays consistent in them, and a 90-beam ring gives the graph's keyframe matches less to hold on to than the Intel robot's 180 beams at 1°. So missions do not use it.
- **The footprint is an idealized sensor.** It is a 360° ring of perfect rays in the lidar plane: no field-of-view limit, no lighting, no motion blur, and nothing above or below the drone's altitude. A forward camera with a narrow field of view would score lower and would reward pilots that turn to look. It measures what came into view, not whether a target there would have been recognized.
- **One simulator, one real log.** Everything here is measured in this repository's simulator; nothing has flown on hardware. The one real data the code has seen is the Intel Research Lab laser log, which only the pose estimator replays (above), and on it the filter alone drifts metres over the 45-minute run while the loop closer is comparable to published graph SLAM.
- **Staged scenarios flatter whole missions.** The mission bench flies four fixed scenarios in calm air with no faults, and its person lies still. Over the failure atlas's declared mix the same autopilot ends fewer than half of its missions as expected (the README's results table has the rate); most of the rest end incomplete.
- **Slow contacts are free.** The crash rule ends a flight at 0.5 m/s, and coverage counts voxels flown, so a pilot that brushes walls slowly is not penalised. The retrained policy alone still touches a wall in about half of its hard flights.
- **The built-in controller brakes harder than PX4.** On the same physics it stops the quadrotor in about a quarter of the distance PX4's default gains need ([PHYSICS_VALIDATION.md](PHYSICS_VALIDATION.md)), so every crash and braking number here is optimistic for a drone flown by PX4.
- **Report-only seeds are held out, not unseen.** No model or setting was tuned on a report block, with the one exception named under the pose-estimate missions, but the blocks behind the headlines are re-flown after each round of code changes.

## Seeds and protocol

| Use | Seeds |
| --- | --- |
| Training | Curriculum seeds drawn by the world pool, excluding every seed below |
| Checkpoint selection | 9001–9166 (coverage validation buildings) |
| Picking the PPO fine-tune | 66001–66299 (stage 3 and 0, day and night) |
| PPO fine-tune comparison (reported) | 68001–68299, with the protocol seeds and coverage study buildings |
| Tuning the sensor planner and guard | Coverage buildings 9101–9108 |
| Tuning the mission explorer and re-views | Mission worlds 9101–9116 and the three showcase seeds |
| Coverage study (reported) | 20001+, 30001+, 40001+, 50001+ (30 each) |
| Speed study (reported) | 30001+ and 50001+, the coverage study's hard and quadrotor buildings |
| Tuning sensor-only missions (confirm-clear, openings, aperture tracking) | Mission worlds 79001–79016 |
| Mission bench (reported), and its control on the code before | 79201–79230 (runs 1–5: 79101–79130; the control of run 4 and earlier: 9600–9629) |
| Tuning the outdoor search, its prior and POD model | 7100–7139 |
| Outdoor search bench (reported) | 7600–7699 (day), 7600–7659 (uniform person, night) |
| Tuning the team's frontier split | 66001–66016 (hard and large) |
| Drone-team bench (reported) | 70001–70030 (hard), 71001–71030 (large) |
| Training and checking the camera detector | Frames from worlds 66001–66400 (training), 66501–66560 (checkpoint and calibration), 67001–67060 (reported) |
| Tuning camera contacts | Mission worlds 66601–66616 |
| Camera mission bench (reported) | 67201–67230 (before the wall-contact fix: 67101–67130) |
| Tuning the pose estimator | Coverage buildings 7001–7012 (stage 3), mission worlds 9101–9116 for the closed-loop fixes |
| Localization study (reported) | 60001+ (hard) and 62001+ (easy), 30 each |
| Real floor plans ([REAL_PLANS.md](REAL_PLANS.md)) | 20 dev and 60 eval apartments; env seeds 74001+ and 75001+ (dev), 72001+ (reported) and 73001+ (matched generated controls) |
| FrontierBench ([LEADERBOARD.md](LEADERBOARD.md)) | 81001+ (dev) and 82001+ (test); team track 83001+ and 83101+; apartments task 84001+ and 84101+ |
| Real-data check (Intel Research Lab log) | Parameters picked on sweeps 0–2999 only; reported on the whole log and on the relations after sweep 2999 |
| Tuning indoor hazards | Coverage buildings and mission worlds 81901–81999 |
| Indoor hazards (reported) | Coverage 86001–86030 (stage 3, day); missions 86501+ (first 30 seeds per scenario) |
| Fixed eval protocol ([BENCHMARKS.md](BENCHMARKS.md)) | 101, 202, 303, 404 and 4242, 5150, 6160 |

## Reproduce

```bash
npm ci
npm run study:coverage   # docs/study.json: every pilot, 30 fresh buildings per condition, flown and footprint coverage
npm run study:missions   # docs/mission-bench.json: each indoor explorer, airframe and pose source, 30 fresh worlds per scenario
npm run study:team       # docs/team-bench.json and docs/report/team-curves.svg: 1 to 4 drones and the team ablations
npm run study:sar        # docs/sar-bench.json and docs/report/sar-belief.svg: six outdoor search methods
npm run train:ppo -- --init public/checkpoints/pretrained.bin --out ppo.bin   # PPO fine-tune (see scripts/train-ppo.ts for the shipped recipe)
vite-node scripts/study/rl-finetune.ts -- dagger=old.bin ppo=ppo.bin   # docs/rl-finetune.json
npm run study:speed      # docs/speed-study.json: coverage and energy at speed caps of 2 to 5 m/s
npm run study:plans      # docs/plans-bench.json: real apartments against same-size generated buildings
npm run bench:board      # bench/results/*.json: every FrontierBench baseline on the test split
npm run bench:team -- --board   # bench/results/team/*.json: the baseline drone teams
npm install --no-save @tensorflow/tfjs-node@4.22.0   # native TF.js for the camera scripts
npm run study:vision     # docs/vision-bench.json: missions with the camera and the learned detector
# Camera detector: scripts/vision/make-dataset.ts, train-detector.ts and eval-detector.ts (see their headers)
npm run study:loc        # docs/localization.json: pose estimator arms over 120 fresh flights
npm run study:intel      # docs/intel-lab.json: the same estimator on the real Intel Research Lab log (data/intel-lab/)
vite-node scripts/study/gallery.ts          # docs/report/*.svg
# Ablations: one train:indoor run per arm, then scripts/study/ablations.ts (see its header)
npm run docs             # re-render this page, BENCHMARKS.md and the README
```
