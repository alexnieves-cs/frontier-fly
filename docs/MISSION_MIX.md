# Missions over the realistic mix

The failure atlas ([ATLAS.md](ATLAS.md)) declares a mix of conditions: four mission kinds, one to three
buildings, people who stand, sit, lie, walk or hide, any time of day, wind from calm to 6 m/s, and a
sensor or airframe fault on 40% of flights. Over plain draws from that mix, the share of missions that
end the right way (the target found, or an empty site correctly cleared, and the drone home) was the
weakest number in the README: 41.2% on the October code. This page is how it was broken down, what was
changed, and what it is now.

## Why missions stopped

Dev seeds 268001-268300 (300 flights from the mix, main's code at `01dc961`), each tagged with the first
reason the drone headed home or put down (`firstStop` in `scripts/study/atlas-causes.ts` and in every atlas
flight since):

| Share of all flights | Reason |
| --- | --- |
| 43.0% | ended as expected |
| 17% | wind over the 3 m/s limit for flying near buildings sent it home |
| about 20% | a fault: a blind lidar arc, a failed motor, a camera, GNSS or link outage, a sagging pack |
| about 10% | searched everything and missed the target (people who walk or hide, small objects) |
| about 4% | three-building sweeps ran out of the time budget |

Of the fault returns, the GNSS, camera and link outages mostly **pass** (GNSS outages last 2-60 s, most
camera dropouts and link losses tens of seconds), but the mission ended on the pad anyway.

## The change: wait out a passing fault on the pad

After a safety return for a passing outage (the failsafe's GNSS, camera or operator-link return), the
drone stays on the pad with its monitors running. Once every health flag has been clear for 20 s it takes
off again, on a fresh pack while spares last, and searches the interrupted building from the start. It
gives up after 120 s. Nothing else waits: wind over the limit, a failed motor, a blind lidar arc, a sagging
pack, a collision or a no-fly return still end the mission on the pad (`runner.ts`, `RESUME_*` and
`PASSING_FAULTS`).

Tried and dropped, both found before any report flight unless noted:

- **Waiting out wind too.** On dev seeds the drone took off into gusts that pushed it into things beside the
  pad, or left it with no headway home (6 extra aborts, 3 crashes in 300 flights). Wind stays a hard stop;
  the 3 m/s limit looks right for this airframe.
- **Trusting a quiet monitor on the pad.** The lidar checks compare the ring with the building map and fall
  quiet outside, so a drone sent home by a blind lidar arc looked healthy on the pad and flew again, up to
  six times. This was found on the first report block (269001-275000, runs 48201179856 and 48201183218:
  46.4% against 43.2%, but 330 of 704 resumes were lidar flights and crashes rose 36 to 39). The fix: a
  resume needs every flag raised since the return began to be a passing outage. Checked on dev only, then
  flown on a new block, below.

## Result

Report block 276001-282000, 6,000 plain draws from the mix, recorded in the seed ledger before flying and
flown once by the frozen change (`6b85c91`, study run 48234771541) and by main (`5fb0edb`, no mission-code
change since `01dc961`; run 48234774350) as a paired control on the same seeds. Files:
`atlas/mc-mix.json`, `atlas/mc-mix-control.json`.

| | Main | This change |
| --- | --- | --- |
| End as expected | 42.7% | **46.2%** (44.9-47.4%) |
| Flights that changed | | 209 better, 0 worse |
| GNSS-loss flights | 10.5% | 46.2% |
| Camera-dropout flights | 8.7% | 31.0% |
| Link-loss flights | 31.9% | 37.2% |
| Crashed | 36 | 40 |
| Touched something | 83 | 88 |
| Called a building clear with someone inside | 14 | 14 |

The cost is honest: 420 flights took off a second time, and a second flight carries the same small risk as
the first, so four flights that ended safely on the pad crashed later. One of the four had been sent home by
a collision, not an outage; after this run, a return for a collision or a no-fly zone no longer waits (it was
1 of the 420 resumes, plus 1 no-fly return). Re-flown alone with the final code, both end exactly as on main,
so the final code is 46.2% with 39 crashes on these seeds.

What the rest are now: the README's realistic-mix row, computed from `atlas/mc-mix.json`. Wind and faults
that do not pass are by design: the drone stops and hands back to a person.

## The fault bench

The fault bench ([SAFETY_CASE.md](SAFETY_CASE.md)) was re-flown on its published seeds (77801+) with this
change (run 48234777199): 96.8% of faulted flights end safely, 452 finished the mission (392 on main), 421
flew home, 79 landed in place, 8 crashed. Main's own re-flight (run 48233697433, `5fb0edb`) is also 96.8%
with the same 8 crashes, so the change finishes 60 more faulted missions at no cost in safety. The bench's
previous published figure, 98.6% with 6 crashes, was flown on October's code (`0944176`); the drop is in
main since then, not in this change, and is worth its own look.
