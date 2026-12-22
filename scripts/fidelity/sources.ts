import type { FidelitySource } from '../../src/fidelity/table';

/** The public flight logs, pinned. scripts/fidelity/fetch.sh downloads exactly these. */
export const SOURCES: FidelitySource[] = [
  {
    id: 'nanobench',
    title: 'NanoBench (Ullah and Baca, 2026)',
    url: 'https://github.com/syediu/nanobench-iros2026',
    licence: 'BSD-3-Clause',
    revision: '934a1ab92c458cad99c9278a5cb63bf68af6e56c',
    vehicle: 'Crazyflie 2.1, 41 g, indoors under motion capture, motor commands logged',
    fit: '18 flights: multisine, circles, ramps, staircase, battery drain',
    judge: '89 flights: figure eights, helices, ovals, stars, trefoils, Lissajous curves, random waypoints',
  },
  {
    id: 'eth-tof',
    title: 'Matrix ToF Drones (Müller, Niculescu, Polonelli, Magno and Benini, ETH Zurich)',
    url: 'https://github.com/ETH-PBL/matrix_tof_drones',
    licence: 'GPL-3.0 (measured from, not redistributed)',
    revision: '3924acda6ff1ea6f6f2730d3aa755b2b6e4f1067',
    vehicle: 'Crazyflie 2.1 with a flow deck and a VL53L5CX 8 x 8 time-of-flight sensor, indoors under motion capture',
    fit: '8 even-numbered flights',
    judge: '7 odd-numbered flights',
  },
  {
    id: 'crazypad',
    title: 'CrazyPAD (Masalimov and Muslimov)',
    url: 'https://github.com/AerialRoboticsUUST/CrazyPAD',
    licence: 'MIT',
    revision: '5448265fa1bbb3ce983a73a9336cc6e887886360',
    vehicle: 'Two Crazyflie 2.1, hovering on whole and shortened propellers',
    fit: '86 hovers with motor 3 cut, and the hovers on whole propellers',
    judge: '84 hovers with motors 1 and 2 cut',
  },
  {
    id: 'uav-sead',
    title: 'UAV-SEAD state-estimation anomaly data set (Kabaoglu)',
    url: 'https://huggingface.co/datasets/aykutkabaoglu/UAV-SEAD_State_Estimation_Anomaly_Dataset',
    licence: 'CC BY 4.0',
    revision: '3a975f593001e57fb0d8349bdc91c384ce12bf24',
    vehicle: '1,396 labelled PX4 logs of multirotors, indoors and out; the labels are used, not the signals',
    fit: '703 logs (even hash of the name)',
    judge: '693 logs (odd hash)',
  },
];
