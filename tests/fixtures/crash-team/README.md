# A team that crash-tests its autopilot

A small repository like an outside team's: a Python pilot that needs a package of its own
(`autopilot/`), a drone file and a floor plan. The `crash-test-action` job in `.github/workflows/ci.yml` copies
it out of this checkout and runs the crash-test Action (`crash-test/action.yml`) in it.

The pilot maps what the lidar sees and flies to the nearest edge of the unknown. It was written from the public
docs alone and never turns for home, so the crash test has something to find.
