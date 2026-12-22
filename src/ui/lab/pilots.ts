/** The built-in pilots the crash test offers, best first. Names are for people who have not read the scoreboard. */
export const LAB_PILOTS: readonly { id: string; label: string; about: string }[] = [
  { id: 'planner-view', label: 'View-first planner', about: 'The strongest hand-written pilot here. It goes where the camera will see most.' },
  { id: 'info-gain', label: 'Greedy information gain', about: 'Published in 2002: flies to the view with the most new area for its distance.' },
  { id: 'yamauchi', label: 'Nearest frontier', about: 'Published in 1997: flies to the closest edge of what it has seen.' },
  { id: 'nbvp', label: 'Next-best-view planner', about: 'Published in 2016: samples a tree of paths and follows the most informative.' },
  { id: 'rapid-frontier', label: 'Rapid frontier', about: 'Published in 2017: picks frontiers that keep its speed up.' },
  { id: 'heuristic', label: 'Lidar rules', about: 'A few hand-written rules on the lidar, with no map.' },
  { id: 'random-walk', label: 'Random walk', about: 'Flies straight until something is close, then turns. The floor of what a pilot can do.' },
];
/** The pilot a test is compared with when asked. */
export const REFERENCE_PILOT = 'planner-view';
