# A team's repository, gated by FrontierFly

A sample of what a repository outside frontier-fly looks like when it gates its planner with the FrontierFly
Action: the planner (`planner/`), an experiment file with a `gate` block (`frontier-fly/experiment.json`) and the
workflow that runs the Action on every pull request (`.github/workflows/frontier-fly.yml`).

frontier-fly's own CI lays this folder out as a fresh git repository, changes the planner, and runs the Action
on it end to end (the `gate` job in `.github/workflows/ci.yml`); `tests/unit/gate.test.ts` does the same with the
gate's command line. Simulation only.
