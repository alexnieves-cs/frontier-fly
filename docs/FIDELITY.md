# How close the simulator is to real flights

A crash test in simulation is only worth what the simulator is worth. This page compares frontier-fly with
public logs of real drones, says where the two agree, where they do not and by how much, and lists what no
public data covers. A crash-test report can cite it line by line: the same table is in
[docs/fidelity.json](fidelity.json).

<!-- fidelity-summary:start -->
**4 matched, 12 off, 11 with no data.** Of the 12 that are off, the simulator is easier to fly than reality in 7. Computed 2026-12-22.
<!-- fidelity-summary:end -->

## What to take from it

- **Trust comparisons, not rates.** The simulator is good enough to say that one pilot, or one condition, is
  worse than another. No public data says how often indoor drones crash, so a crash rate from a report does not
  predict a real one.
- **Be careful with pilots that lean on range readings.** Real small range sensors are late, and beyond about
  2.5 m they often return nothing. The default simulated sensors do neither.
- **Do not lean on a pass with a weak motor.** Real thrust falls with the square of the battery voltage and real
  motors answer late. The default simulated drone has neither problem, and with both added a pilot that never
  crashed on a weak motor crashed in 12 of 30 flights ([below](#what-the-gaps-change-in-a-crash-test)).
- **Every measured drone here is a 41 g Crazyflie.** The default 0.45 kg ducted drone has been checked against
  PX4's simulator ([PHYSICS_VALIDATION.md](PHYSICS_VALIDATION.md)), not against real flights.

## Where they differ

"Easier to fly in" says which way the gap cuts. Where it says the simulator, results from it are flattering.

<!-- fidelity-off:start -->
| Compared | Real | Simulator as shipped | With measured settings | Easier to fly in | Held-out flights | Reading it |
| --- | --- | --- | --- | --- | --- | --- |
| **Sideways speed half a second after real motor commands** (share of the speed change explained) | 100% | 61% | 63% | Neither | 89 | Given the real motor commands and attitude, the simulated body predicts 61% of how the sideways speed changes over the next half second. *The typical miss is 0.11 m/s. A one-degree misalignment between the motion-capture frame and the drone would cause 0.09 m/s on its own, and the logs cannot rule it out.* |
| **How fast motors answer** (first-order motor lag) | 65 ms (55 ms to 65 ms) | 15 ms | 55 ms | The simulator | 89 | Small brushed motors took about 65 ms to answer; the simulator's example drone of the same weight assumes 15 ms, and its default (a larger brushless drone) 30 ms. *Includes any delay in logging, so the motors themselves may be faster. Measured on brushed motors; no log covers the default drone's.* |
| **Thrust as the battery runs down** (n in thrust ~ voltage^n at a fixed motor command) | 2.28 (2.2 to 2.38) | 0 | 2 | The simulator | 83 | Real thrust falls with about the square of battery voltage: 10% less voltage costs roughly 20% of the thrust. The default simulated drone keeps full thrust to the end. *Voltages from 3.1 to 3.7 V under load. An autopilot that corrects for voltage hides the loss until the motors reach full command.* |
| **Range sensor noise up to 2.4 m** (spread of the range error) | 1.2 cm | 2.5 cm | 1.4 cm | Reality | 5 | Up to 2.4 m a real time-of-flight sensor is steadier than the simulated one, once its delay is taken out. *A wooden panel, seen by the mean of the four centre zones. Readings also ran 21 mm short.* |
| **How old a range reading is** (delay) | 85 ms | 0 ms | 100 ms | The simulator | 5 | Range readings describe where the drone was about 85 ms ago. The simulated sensors report the present, so the simulated drone sees a wall sooner than a real one: 9 cm sooner at 1 m/s. *One sensor (VL53L5CX, 8 x 8 zones at 15 Hz) and one logging setup, whose own delay is included. The simulator moves in 50 ms steps, so the measured setting rounds to 100 ms.* |
| **Range readings that come back from 2.4 to 4 m** (share of readings returned) | 75% (65% to 80%) | 99% | 42% | The simulator | 4 | Between 2.4 and 4 m a real time-of-flight sensor lost 25% of its readings of a plain wooden panel; the simulator loses 1%. A pilot that treats "no reading" as "open space" is flattered by the simulator. *Loss varied a lot from flight to flight: the setting fitted on the other flights overstates it here, so the shipped and measured settings bracket the real sensor rather than match it. For a multizone time-of-flight sensor, not a spinning lidar.* |
| **Worst position error on optical flow alone** (median over flights of the largest error) | 26 cm (23 cm to 27 cm) | 18 cm | 37 cm | The simulator | 7 | Flying on gyro and optical flow, the real drone was at worst 26 cm out over 8 to 27 s; the simulated one, flown along the same paths, 18 cm. *Short flights in one lit room. The shipped and measured settings bracket the real drift. Slow turning on the spot drifted most against the simulator (23 cm real, 7 cm simulated).* |
| **Position error at landing on optical flow alone** (median over flights of the final error) | 9.9 cm (2.5 cm to 23 cm) | 17 cm | 36 cm | Reality | 7 | Real flights that flew out and back ended 10 cm out against 17 cm simulated: part of the real error cancels on the way back, and the simulated error does not. *On the fitting flights the real error at landing was larger than the simulated one (27 against 20 cm), so the direction of this gap is not settled.* |
| **Gyro noise** (noise per sample) | 0.006 rad/s | 0.01 rad/s | 0.0065 rad/s | Reality | 89 | The simulated gyro is noisier than the real one. *The published logs are smoothed when they are resampled to 100 Hz, which lowers the real figure.* |
| **Accelerometer noise** (noise per sample) | 0.0192 m/s² | 0.08 m/s² | 0.022 m/s² | Reality | 89 | The simulated accelerometer is noisier than the real one. *The published logs are smoothed when they are resampled to 100 Hz, which lowers the real figure.* |
| **How long a position source misbehaves** (length that one disturbance in ten exceeds) | 58.8 s (37.1 s to 92.1 s) | 40 s | – | The simulator | 91 | In logs where the outside position source went wrong, half of the disturbances lasted over 9 s and one in ten over 59 s. The simulator's position-loss faults last 3 and 40 s. *Labelled by hand by the data set's authors, on larger drones, indoors and out; 91 of 693 logs had one, but the logs were collected to study faults, so that is not a failure rate.* |
| **What a slow bump does to an open-frame drone** (contact speed that ended the flight, against the speed the crash rule forgives) | 0.45 m/s | 0.5 m/s | 0.4 m/s | The simulator | 1 | One real flight ran into a panel at 0.45 m/s and fell to the floor. The default crash rule forgives contacts up to 0.5 m/s, which was set for a ducted frame. *A single flight of an unguarded 41 g drone. It says an open frame needs a lower limit; it does not say what the limit is for ducts.* |
<!-- fidelity-off:end -->

## Where they agree

<!-- fidelity-matched:start -->
| Compared | Real | Simulator as shipped | With measured settings | Held-out flights | Reading it |
| --- | --- | --- | --- | --- | --- |
| **Sideways drag of a 41 g quad** (drag per m/s of sideways speed) | 0.0162 N per m/s (0.016 N per m/s to 0.0164 N per m/s) | 0.02 N per m/s | 0.0162 N per m/s | 89 | The rotor drag built into the simulator is slightly stronger than the whole measured drag of a 41 g quad, so a light drone should not be given body drag on top of it. *Up to about 1.3 m/s, in still air.* |
| **Distance from the commanded path** (median RMS distance to the setpoint) | 31 cm (30 cm to 39 cm) | 25 cm | – | 88 | Flying the same moving setpoints with the same position gain, the simulated drone trails its path about as far as the real one does. *Smooth paths at up to about 1 m/s, where the position gain sets most of the distance. It says nothing about hard stops: there the simulator's controller is far stiffer than PX4's (docs/PHYSICS_VALIDATION.md).* |
| **Hovering with two damaged propellers** (share of damaged hovers that hold) | 100% | 100% | – | 84 | Every real flight with two cut propellers (down to 40 of 47 mm) stayed in the air. The simulated drone, given the same thrust loss on the same motors and battery, held its hover in 100% of them. *Real thrust loss reached 27% on a motor, about the 25% that the crash test's weak motor loses. Only flights that flew were published, and none covers the missions' severe fault (45%).* |
| **Thrust left on a shortened propeller** (mean thrust left on the cut propellers) | 87% (86% to 88%) | 90% | – | 84 | A constant loss of thrust on one motor, which is how the simulator models a damaged propeller, describes the real damage well: the loss follows the length cut off. *Steady hover only. Vibration from a damaged propeller, which can upset the sensors, is not simulated.* |
<!-- fidelity-matched:end -->

## What no data covers

These parts of a crash test rest on assumptions, datasheets or other simulators.

<!-- fidelity-no-data:start -->
| Not covered | Why, and what the simulator does instead |
| --- | --- |
| The default 0.45 kg ducted drone | No public log with a usable licence has motor commands and true motion for a ducted drone of this size, so its own dynamics are checked only against PX4 (docs/PHYSICS_VALIDATION.md). |
| How fast the drone tilts when the motors ask | The public logs record motors at 100 Hz with loose timing, too slow to test turning and tilting against motor commands. |
| Hard stops and dodges near obstacles | The licensed flights follow smooth paths. The simulator brakes much harder than PX4 does on the same drone, so its stopping distances are probably too short. |
| A spinning lidar on a small indoor drone | The noise and missed returns of the default 8 m lidar are datasheet figures. The Intel Lab log checks the mapping, not the sensor in flight. |
| Glass, mirrors and dark surfaces | The simulator drops 35% more readings on glass by assumption. |
| Optical flow with the lights off | The simulator drops 60% of flow samples in the dark by assumption; every licensed flight was in a lit room. |
| A flow sensor that stops | No log shows an indoor drone losing its flow sensor in flight. |
| Part of a lidar going blind | No log shows it. |
| Draughts indoors | No licensed log records indoor air speed with the drone's response. |
| People walking and doors shutting near a drone | Their speeds and timing are assumptions, and no log has a drone reacting to them. |
| How often drones crash indoors | No public data set counts crashes against flights for indoor autonomy. The crash rates in a report compare pilots with each other in simulation; they do not predict a real rate. |
<!-- fidelity-no-data:end -->

## Flying with the measured settings

What the flights showed is now available as settings. All of them are off by default, so every published score,
benchmark and recorded flight stays exactly as it was.

- **A drone measured from real flights.** `--drone crazyflie-21`
  ([drones/crazyflie-21.json](../drones/crazyflie-21.json)) has the fitted thrust, motor lag, drag, battery sag,
  range noise, range loss and range delay.
- **New drone-file fields** ([DRONES.md](DRONES.md)): `airframe.inducedDrag`, `airframe.tunedController`,
  `battery.thrustLossAtEmpty`, `sensors.noise.lidarFalloff` and `sensors.noise.lidarLagTicks`.
- **A measured sensor profile for flying on an estimated position**: `MEASURED_TOF_FLOW` in
  [src/loc/measured.ts](../src/loc/measured.ts), for a ring of time-of-flight sensors and a flow deck.

Range loss and flow drift changed so much between real flights that the values fitted on one half overstate them on
the other half. For those two, treat the shipped settings as the good day and the measured ones as the bad day:
the real sensor fell between them.

## What the gaps change in a crash test

The same pilot (view-first) flew the same 30 buildings in four crash-test conditions, on a 45 g micro quad with a
controller tuned to it. Only the drone file changes between columns: as shipped, with the measured range loss and
delay, with the measured motor lag and battery sag, and with both.

| Condition | As shipped | Measured range sensors | Measured motors and battery | Both |
| --- | --- | --- | --- | --- |
| Calm | 0 crashes, 87% seen | 0, 70% | 0, 84% | 0, 70% |
| People walking | 0, 88% | 0, 70% | 0, 87% | 0, 70% |
| Own position | 0, 82% | 0, 68% | 0, 81% | 0, 65% |
| Weak motor | 0, 90% | 0, 70% | **12 of 30**, 75% | **8 of 30**, 61% |

- **A weak motor is where the simulator is most flattering.** As shipped it caused no crash. With real motor lag
  and a real battery it brought down 12 of 30 flights (95% interval 25% to 58%).
- **Real range sensors cost coverage, not crashes**, for this pilot: it saw 14 to 20 points less of each building.
  The range loss used here is the bad-day value, so the true cost is probably smaller.
- **The other conditions kept their result**: no crashes with either set.

The measured `crazyflie-21` has little thrust to spare and no ducts, and the pilot was never tuned for it. It
crashed in 7 of 30 calm flights and 29 of 30 with a weak motor. Seeds 291201 to 291230; run it again with
`npx vite-node scripts/fidelity/study.ts -- --seed 291201 --flights 30 --condition weak-motor`.

## How it was measured

Every data set was split before anything was fitted. Values were fitted on one part and every number in the tables
above was scored on the other. No setting was changed after the scoring.

<!-- fidelity-sources:start -->
| Data | Licence | What flew | Fitted on | Scored on |
| --- | --- | --- | --- | --- |
| [NanoBench (Ullah and Baca, 2026)](https://github.com/syediu/nanobench-iros2026) at `934a1ab92c` | BSD-3-Clause | Crazyflie 2.1, 41 g, indoors under motion capture, motor commands logged | 18 flights: multisine, circles, ramps, staircase, battery drain | 89 flights: figure eights, helices, ovals, stars, trefoils, Lissajous curves, random waypoints |
| [Matrix ToF Drones (Müller, Niculescu, Polonelli, Magno and Benini, ETH Zurich)](https://github.com/ETH-PBL/matrix_tof_drones) at `3924acda6f` | GPL-3.0 (measured from, not redistributed) | Crazyflie 2.1 with a flow deck and a VL53L5CX 8 x 8 time-of-flight sensor, indoors under motion capture | 8 even-numbered flights | 7 odd-numbered flights |
| [CrazyPAD (Masalimov and Muslimov)](https://github.com/AerialRoboticsUUST/CrazyPAD) at `5448265fa1` | MIT | Two Crazyflie 2.1, hovering on whole and shortened propellers | 86 hovers with motor 3 cut, and the hovers on whole propellers | 84 hovers with motors 1 and 2 cut |
| [UAV-SEAD state-estimation anomaly data set (Kabaoglu)](https://huggingface.co/datasets/aykutkabaoglu/UAV-SEAD_State_Estimation_Anomaly_Dataset) at `3a975f5930` | CC BY 4.0 | 1,396 labelled PX4 logs of multirotors, indoors and out; the labels are used, not the signals | 703 logs (even hash of the name) | 693 logs (odd hash) |
<!-- fidelity-sources:end -->

- **Flight.** The simulated body starts in the real drone's state and is given the real motor commands and
  attitude; its speed is compared half a second later. Drag comes from the accelerometer, which reads little else
  when a drone flies level at a steady speed. Samples the published files interpolated badly (motor commands
  above 100%) are left out, with 0.2 s on each side.
- **Range.** The true distance is the one from the tracked drone to the tracked panel along the sensor's axis. The
  delay is the one that leaves the least spread in the error.
- **Position.** The real path is flown by the simulator's own sensor model and estimator, 101 times with different
  noise, on gyro and optical flow alone. Both start from the true pose.
- **Damage.** The thrust left on a cut propeller is read from how much harder its motor works in a hover than with
  a whole one, corrected for the battery. One mistake was corrected after the first scoring: the simulated hover
  had used the thrust of the wrong data set's drone, and now uses that of the damaged drone's own healthy flights.
- **Matched** means within 25% unless the row says otherwise. Intervals resample whole flights.

To run it again (about 1 GB of downloads, then under a minute):

```bash
npm run fidelity:fetch -- --data ../flight-logs
npm run fidelity -- --data ../flight-logs
```

Logs that looked useful and were left out: two sets without a licence (the IDSIA nano-drone benchmark and the
Toronto UWB set), and sets on hosts we could not reach from the build machine. A log of a ducted drone with motor
commands and true position, or of any indoor drone hitting things, would improve this page most;
[open an issue](https://github.com/alexnieves-cs/frontier-fly/issues) if you have one you can share.

## The file

`docs/fidelity.json` is typed in [src/fidelity/table.ts](../src/fidelity/table.ts). Each row has an `id`, an
`area`, a `status` (`matched`, `off` or `no-data`), a one-sentence `finding`, the `real` and `sim` values with
their `unit`, who has it easier (`kinder`), a `caveat`, and the ids of the crash-test
`conditions` it bears on ([src/lab/conditions.ts](../src/lab/conditions.ts)).
`rowsFor(FIDELITY, ['own-position'])` from `src/fidelity` returns the rows for a condition, worst news first.
