# View-first planner

The view-first planner (`planner-view` in [`src/bench/baselines.ts`](../src/bench/baselines.ts),
`SensorPlannerOptions.view` in [`src/sim/sensorPlanner.ts`](../src/sim/sensorPlanner.ts)) is the sensor-only
planner with one rule changed: it goes after what its sensors have not yet seen, not after space it has not yet
flown through. It is the best hand-written pilot on most tracks of the
[scoreboard](../README.md#frontierbench-scoreboard), and the [learned explorer](LEARNED_EXPLORER.md) is this planner
with a trained network choosing its next goal.

This page is how it works and why each rule is there. Its results are on the scoreboard and in
[LEADERBOARD.md](LEADERBOARD.md), regenerated from the benchmark data. The round-by-round log of how it was built,
with every seed block flown along the way, is kept in [history/VIEW_FIRST_LOG.md](history/VIEW_FIRST_LOG.md).

## Why it exists

FrontierBench scores two kinds of coverage ([LEADERBOARD.md](LEADERBOARD.md)). *Flown* counts the 0.5 m voxels
the drone's center flew through. *Footprint* counts what came within 3 m of the sensor, the way exploration papers
score coverage, and the hard tracks score a forward 90° camera the same way. The sweeping planner was built for
the first. On the second, a 2016 next-best-view planner (NBVP, Bircher et al.) beat it. The view-first planner was
built to win on the measure exploration papers use, without reading anything the other pilots cannot.

## The rule

A voxel stops being a goal once the drone's **own** lidar plane has had it in line of sight within 3 m (72 rays
cast over the drone's own map, stopping at anything it has not seen free), not once the drone has flown through
it. The search, the path cost, the safety filters, the quadrotor tracker and the climber are the planner's,
unchanged. Each replan starts again from the view goals. It reads no ground truth: the footprint metric's
ground-truth rays never reach the pilot.

Going for views means longer legs at cruise speed, so on the quadrotor the braking margin is 0.30 m rather than
0.25 m, chosen among 0.25, 0.30 and 0.35 m on 100 practice flights (90501-90600).

## How the rule grew

Every change below was tuned on dev splits or practice blocks only, then checked once on report-only seeds. The
log has each block's numbers.

### Version 2: map the corridor before sweeping

The first version went straight from view goals to sweeping. On FrontierBench Hard's 40 m buildings that was
wrong: the 32-beam lidar ring maps a long corridor only where a beam happens to run along it, so the drone viewed
the mapped part, found nothing left, and swept the first quarter of the building for the rest of the flight. When
nothing known is left unviewed, version 2 flies to the edge of unknown space (unflown voxels next to unmapped
ones), and only when that is gone too does it go back to the flown-voxel goals and sweep with the time left. The
price is some flown coverage, because time goes to mapping corridors.

### Version 3: aim the camera, and walls are not unknown

The hard tracks score a forward 90° camera, and version 2 was built for a 360° ring. Version 3 keeps the ring for
choosing goals and keeps a second mask of what the camera has had in view. On the quadrotor it turns toward the
90° window with the most voxels within 3 m that the camera has not seen (`ViewOptions.look`), up to 0.8 rad/s; with
fewer than 4 left it faces the direction of travel. The kinematic airframe does not aim, because there it cost
coverage.

The same round fixed a bug that per-seed numbers exposed: the edge-of-unknown test treated a mapped wall voxel as
unknown (walls live in the occupancy map, not the seen map), so every wall was a goal and some 40 m buildings were
spent working along the walls of one quarter. Walls now count as known.

### Broken sensors: a map-backed safety filter

With a lidar sector, the flow sensor or most of the lidar ring dead, the planner crashed into walls its safety
filter could no longer see. Its pose was still good; the blind side was the problem. Two changes shipped:

- **`mapFill`.** A lidar ray that returns nothing reads, for the braking filter only, the distance to the first
  wall or unknown voxel on the drone's own map.
- **Fault declaration.** Two or more rays reading nothing where the map has a wall within 4 m, for 10 steps in a
  row, and the drone flies at 0.6× speed for the rest of the flight.

The other pilots on the board fly the shared safety filter without `mapFill`, so part of the planner's lead on the
degraded-sensor track is this safety change, not exploration. The blanket slow-down costs the most on the 40 m
building with a sector dead from take-off.

### Version 4: unmapped rooms compete from the start (the 40 m tie)

Version 3 tied nearest frontier (Yamauchi) on the kinematic 40 m building. The planner chose among mapped voxels it
had not yet viewed, and only when none were left did it fly to the edge of unknown space. A 20 m building runs out
of unviewed voxels in time; a 40 m building in 120 s never does, so the drone spent its flight on corners of the
part the lidar had mapped while the rooms behind the first doorways stayed unmapped.

Version 4 (`ViewOptions.frontiers`) lets both kinds of goal compete by path cost from the start: an unflown voxel
on the edge of unknown space is a goal even while unviewed voxels are left. That broke the tie on fresh seeds.

**It is on for the kinematic airframe only.** On the quadrotor flying on its own pose estimate, the maps painted
from the estimate leave many small unseen gaps beside walls, and the rule sent the drone after them: it cost about
11 points on the drift track, and the quadrotor gained nothing from it on the true pose either. So the quadrotor
keeps version 3's rule, bit for bit. No pilot flies the kinematic airframe on its own estimate, so whether the rule
survives drift there is not measured.

## What did not work

- **Narrowing the view mask to the camera** (a voxel counts as viewed only within 45° of the heading). It helped
  the quadrotor tasks and hurt the 40 m building. Dropped in favour of aiming.
- **Steering homeward late in the flight** on the return track. No change on dev.
- **Preferring goals with more unknown space around them** (`UnknownGain`, the classic information-gain proxy).
  It looked like +4.6 points on dev and was worth about +1 on test, at a small cost on the other tracks. Not
  shipped: twenty dev flights per task cannot see an effect that size, and it was the fifth setting tried on the
  same seeds.
- **Slowing down only toward rays declared dead.** False alarms on healthy flights cost 13 points on two dev
  splits and brought crashes back.
- For version 4 on the quadrotor: counting voxels the drone's own lidar had hit as walls, and asking for 2 to 5
  unknown voxels in a row. Neither closed the drift gap.

## Limits

- **The rule was designed with the metric in view.** It uses the metric's 3 m radius, and the camera aiming uses
  the hard track's 90° field of view, so the result says the planner can be pointed at footprint coverage, not
  that a real camera would see as much: no occlusion by the drone itself, no motion blur, no detection model.
- **NBVP sees half the building sooner.** It wins the first seconds and then stops; the view-first planner keeps
  going until nothing is left unviewed.
- **The baselines were not tuned.** NBVP and the other published methods run on their papers' parameters; the
  view-first planner was tuned on dev splits and practice blocks.
- **Crash counts are small.** A difference of a few crashes in 150 or 240 flights says "no more crashes", not
  "safer".

## Reproduce

```sh
npm run bench:score -- --pilot planner-view          # FrontierBench v3
npm run bench:hard -- --only planner-view,nbvp       # FrontierBench Hard (or --track return, drift, sensor, ...)
```

`bench/results/planner-view.json` and `bench/results/hard/planner-view.json` hold the published rows.
