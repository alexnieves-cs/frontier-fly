# Bring your own building

Every FrontierBench score was flown in generated buildings or in the shipped set of real apartments. You can
also [crash-test](CRASH_TEST.md) a pilot in a floor plan of your own: a GIS or indoor-mapping export (GeoJSON), a CAD
drawing (ASCII DXF), the occupancy map a robot saved while mapping the building (ROS `map.yaml` with its PGM or
PNG), or a plan you draw in the browser. The importer turns the file into the same plan record the shipped
apartments use, checks that the drone can reach every room from the entrance, and the plan then flies under
the apartments task's rules on the site, in the CLI and in Python.

Simulation only, civilian use only ([INTENDED_USE.md](INTENDED_USE.md)). A plan that flies here says how the
simulated drone searches that layout; it does not make the building, or any drone, safe to fly in.

## Try it

- **Site:** the [Your building](https://alexnieves-cs.github.io/frontier-fly/build.html) page reads a file
  (nothing leaves the browser), shows the building the simulator made of it, and opens it in the 3D sim with
  *Fly it in 3D*. It also has three samples and a small editor: drag walls on a 0.5 m grid, click a wall with
  *Door* to open a 1 m doorway, then *Use this drawing*. *Download GeoJSON* saves any plan in a form you can
  edit and import again.
- **Command line:**

  ```bash
  frontier-fly crash-test plan.dxf --pilot my_pilot/pilot.py    # where and why your pilot fails in it
  frontier-fly import public/buildings/office-map.yaml          # what was read, and whether it can be flown
  frontier-fly import plan.dxf --out mine.json --geojson mine.geojson
  frontier-fly fly mine.json --pilot planner-view --flights 5 --out flights.json
  frontier-fly fly plan.geojson --lighting night-dark --quad --drone micro-whoop
  frontier-fly fly plan.geojson --pilot my_pilot/pilot.py --quad       # your own pilot (PILOTS.md)
  ```

  `import` exits 1 when the plan cannot be flown (it names every problem) and 2 when the file cannot be read.
  `fly` prints the mean share of the reachable air flown, the share of the floor the sensors swept and the
  crashes, and says why each flight ended; `--out` writes every flight in the bench results format. See [CLI.md](CLI.md).
- **Python:**

  ```python
  import frontierfly
  from frontierfly import building

  info = building.check("plan.dxf")             # rooms, size, reachability, problems, warnings, the plan
  result = building.fly("plan.dxf", "planner-view", flights=5)
  mine = building.fly("plan.dxf", MyPilot(), flights=5, quad=True)      # or "my_pilot/pilot.py"
  env = frontierfly.make(None, building="map.yaml")   # a Gymnasium env: every reset flies your building
  ```

  Or without a script: `python -m frontierfly check plan.dxf` and
  `python -m frontierfly fly plan.dxf --pilot my_pilot/pilot.py`.

- **TypeScript** (`frontier-fly/experimental`): `importBuilding(files)` → `{ plan, format, warnings }`,
  `checkBuilding(plan)`, `planToGeoJson(plan)`, and `buildingTask()` with `buildingRuns(plan, n)` for
  `runBenchEpisode`.

The samples in [public/buildings/](../public/buildings/) are one 16 × 10 m office (seven rooms around a corridor,
an entrance on the west wall) in every format: `office.geojson`, `office.dxf` (millimetres, turned 12°, no room
or door features), and `office-map.yaml` with `office-map.pgm` and `office-map.png` (0.05 m per pixel, turned 20°,
with scan specks and unknown space). `npm run plans:samples` writes them.

## What a plan needs

- **Walls that close the building.** The drone starts at the entrance and searches what the outside walls
  enclose. A gap of up to 1.6 m in the outside wall is read as the entrance; a wider one lets the outside in.
- **A way into every room.** A door feature, or just a gap in the wall, is a way through. A room with no way
  in is closed off, not reported as a problem: the check's room count drops and `droppedRooms` counts it, so
  compare the count with the rooms you drew.
- **Rooms**, if you have them. When a file names no rooms (or no doors), the importer finds them from the
  walls: it shrinks the free space by half a door width, takes each piece that is left as a room and grows it
  back (morphological room segmentation), and reads the narrow places where two rooms meet as doors. The
  warnings say when it did. `--door-width` (default 0.9 m) is the narrowest gap read as a corridor rather
  than a doorway.
- **A sensible size.** At most 200 m across, 2000 walls and 2000 points a wall. A plan wider than that is
  usually in the wrong units: the error says so.

Walls that are not square to each other are fine: the importer turns the plan so its main walls line up with
the axes (as the shipped apartments are), and keeps diagonal walls as a staircase of short wall pieces.

## Formats

### GeoJSON

A `FeatureCollection` whose features say what they are in a `kind` property (`type`, `category`, `layer`,
`class` and `feature_type` are read too): `wall`, `door`, `window` or `room` (and common synonyms such as
`partition`, `opening`, `glazing`, `space`, `corridor`, `A-WALL`).

| Feature | Geometry | Notes |
| --- | --- | --- |
| wall | Polygon, MultiPolygon, LineString, MultiLineString | A line is a wall centre line, `thickness` metres thick (default 0.1) |
| door, window | Polygon, or a LineString across the opening | A line becomes a 0.3 m deep opening |
| room | Polygon | `name` (or `room_type`) names it: *Kitchen 2* is a kitchen |

Coordinates are metres unless the collection has a `units` member (`mm`, `cm`, `m`, `in`, `ft`). RFC 7946
GeoJSON is longitude and latitude: a plan spanning less than 0.05° with no `units` is read as degrees and
projected to metres around its centre, so a building exported from a GIS tool or an indoor-mapping service
imports as it is. `frontier-fly import --geojson` and the site's *Download GeoJSON* write this format.

### DXF

ASCII DXF, as CAD tools export it (binary DXF and DWG are refused: save as ASCII DXF). The importer reads
`LINE`, `LWPOLYLINE`, `POLYLINE`, `ARC`, `CIRCLE`, `TEXT` and `MTEXT` from the `ENTITIES` section, and each
entity's **layer** says what it is: a layer whose name contains *wall* (or *wand*, *mur*, *muro*, *pared*,
*partition*) holds walls; *door*, *window*/*glaz* and *room*/*space*/*area* likewise. With no wall layer, every
line on an unrecognised layer is a wall.

- Lines and open polylines are wall faces or centre lines, 0.1 m thick; a closed polyline on a wall layer is a
  solid wall when it is at most 1 m across, else its edges are.
- Text inside a room names it.
- Units come from the header's `$INSUNITS`; with none, a drawing more than 300 units across is read as
  millimetres.
- Blocks (`INSERT`, such as door swing symbols) are skipped, with a warning: a gap in the walls is already a
  way through.

### ROS occupancy map

The `map.yaml` + image pair that `map_server`/`map_saver` write, and so what slam_toolbox, Cartographer and
GMapping save: `image`, `resolution` (m per pixel), `origin`, `negate`, `occupied_thresh` (default 0.65),
`free_thresh` (default 0.196) and `mode`. The image is PGM (P2 or P5, 8 or 16 bit) or PNG (any colour type,
1 to 16 bit, not interlaced). Dark is occupied, light is free, and map_saver's unknown grey (205) is unknown.

Pass the `.yaml` and the importer reads the image named in it from beside it (on the site, choose both files).
An image alone reads at `--resolution` (default 0.05 m per pixel) with the standard thresholds. The map is
turned to line its walls up, cleaned of specks under 0.25 m, worked at 0.05 m per pixel or coarser, and traced
into walls, rooms and doors. Unknown space counts as outside.

### Plan JSON

A plan record as `frontier-fly import --out` writes it and the shipped apartments use
(`src/plans/types.ts`): `fly` reads it back exactly.

## What you get

The importer's plan has `split: "eval"` and `source.dataset: "imported <format>"`, its id is `mine-<file name>`,
and coordinates are metres from the plan's corner, rounded to the millimetre. The same bytes always give the
same plan. `checkBuilding` converts it (`planToBuilding`) and reports the rooms kept, the doors, the plan and grid size, whether the
entrance was found, and the reachable air. A flight is the apartments task's: stage 3 limits, 120 s, and the
same scoring, with `--quad` for the randomized quadrotor and `--lighting` for the light.

**Use `--quad` when you fly more than once.** Without it the drone is the noise-free kinematic model, so the same
pilot in the same building flies the same flight on every seed, and `0/5 crashed` is one result, not five. With it,
every seed draws its own sensor noise and dynamics.

Flights in your building are not leaderboard scores: they say how a pilot does in that one layout.

### How your plan differs from what is flown

The simulator builds with 1 m cells, so a brought plan is redrawn before it is flown:

- **Walls come out 1 m thick.** The simulated building is larger outside than yours: an 18 × 12 m clinic with
  0.2 m walls is flown as 24 × 16 m.
- **Open floor keeps its clear width, to the nearest metre.** A 2 m corridor is 2 m wide, a 1.4 m one is flown
  1 m wide (harder than yours) and a 1.6 m one 2 m wide (easier). A room is stretched where a wall of another
  room crosses its line.
- **Every doorway is 1 m wide.**

The plan's `fit: "widths"` asks for this. The shipped apartments have no `fit`: they keep the older cut that
the scoreboard was flown with, which may squeeze a corridor to keep the whole plan nearer its real size.

## Limits

- One floor. Stairs, lifts and floor levels in the file are ignored.
- Furniture is not read from the file; the simulator places its own.
- Curved walls become short straight pieces, and walls thinner than about 0.1 m are thickened to the grid.
- A room the converter cannot fit on its 1 m grid (narrower than about a metre) is dropped and counted.
- Files are read whole, up to 64 MB each, and map images up to 4 million pixels after scaling.
