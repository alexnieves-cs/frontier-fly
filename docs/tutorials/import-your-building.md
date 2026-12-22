<!-- tutorial: needs=python timeout=900 -->
# Import your building

Fly the search drone through a building of your own. You draw a small flat as GeoJSON by hand, check that the
simulator can fly it, see what a missing door does, fly three pilots through it, and then do the same with the
occupancy map a robot saved while mapping an office. Last, you turn your building into a Gymnasium environment
to train on.

You need Python 3.10 or newer. [BUILDINGS.md](../BUILDINGS.md) is the reference for every format and rule; this
page is the walk-through. Simulation only: a plan that flies here says how the simulated drone searches that
layout, not that the building, or any drone, is safe to fly in ([INTENDED_USE.md](../INTENDED_USE.md)).

## 1. Install

As in [Evaluate your planner](evaluate-your-planner.md) (skip this if you have done it):

```bash
python3 -m venv .venv
. .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install frontierfly --extra-index-url https://alexnieves-cs.github.io/frontier-fly/pip/simple/
```

## 2. Draw a flat

A 10 × 8 m flat: a kitchen and a bedroom along the south wall, a hallway across the middle and a living room
along the north. The front door is a 1.2 m gap in the west wall, and each room's door is a gap in its wall.

```text
 y=8 +---------------------------------------+
     |              Living room              |
 4.5 +----------------+   +------------------+
door              Hallway                    |
 3.0 +-------+   +----------------+   +------+
     |    Kitchen     |      Bedroom         |
 y=0 +----------------+----------------------+
    x=0              x=5                    x=10
```

GeoJSON says what each feature is with a `kind` property: `wall`, `door`, `window` or `room`. A wall can be a
polygon or a centre line (`thickness` metres thick, 0.1 by default); coordinates are metres because the file
says `"units": "m"`. Save this as `flat.geojson`:

```json file=flat.geojson
{
  "type": "FeatureCollection",
  "units": "m",
  "features": [
    { "type": "Feature", "properties": { "kind": "wall", "thickness": 0.2 },
      "geometry": { "type": "LineString", "coordinates": [[0, 3], [0, 0], [10, 0], [10, 8], [0, 8], [0, 4.2]] } },
    { "type": "Feature", "properties": { "kind": "wall" },
      "geometry": { "type": "MultiLineString", "coordinates": [
        [[0, 3], [2, 3]], [[3, 3], [7, 3]], [[8, 3], [10, 3]],
        [[0, 4.5], [4, 4.5]], [[5, 4.5], [10, 4.5]],
        [[5, 0], [5, 3]]
      ] } },
    { "type": "Feature", "properties": { "kind": "room", "name": "Kitchen" },
      "geometry": { "type": "Polygon", "coordinates": [[[0, 0], [5, 0], [5, 3], [0, 3], [0, 0]]] } },
    { "type": "Feature", "properties": { "kind": "room", "name": "Bedroom" },
      "geometry": { "type": "Polygon", "coordinates": [[[5, 0], [10, 0], [10, 3], [5, 3], [5, 0]]] } },
    { "type": "Feature", "properties": { "kind": "room", "name": "Hallway" },
      "geometry": { "type": "Polygon", "coordinates": [[[0, 3], [10, 3], [10, 4.5], [0, 4.5], [0, 3]]] } },
    { "type": "Feature", "properties": { "kind": "room", "name": "Living room" },
      "geometry": { "type": "Polygon", "coordinates": [[[0, 4.5], [10, 4.5], [10, 8], [0, 8], [0, 4.5]]] } }
  ]
}
```

The rooms are optional. Leave them out and the importer finds them from the walls.

## 3. Check it

`building.check` imports the file, converts it to the simulator's building and checks that the drone can reach
every part of it from the entrance. Save this as `check.py`:

```python file=check.py
import sys

from frontierfly import building

info = building.check(sys.argv[1])
print(info["summary"])
print("ok:", info["ok"])
for warning in info["warnings"]:
    print("warning:", warning)
for problem in info["problems"]:
    print("problem:", problem)
```

```bash
python check.py flat.geojson
```

```text output
{'rooms': 4, 'droppedRooms': 0, 'planSize': [10.2, 8.2], 'gridSize': [13, 11], 'doors': 3, 'entrance': True, 'walkableCells': 77, 'reachableVoxels': 308}
ok: True
warning: the file has no doors, so 4 gaps in the walls were read as doors
```

Four rooms, three doors between them, an entrance found, and every one of the 308 voxels the coverage score
counts (0.5 m cubes at flight altitude) is reachable. The warning is the importer telling you what it guessed:
there are no `door` features, so it read the gaps as doors. That is what you meant.

**What a mistake looks like.** Say you forgot the bedroom door and drew its wall right through. Make that copy
of the file and check it:

```bash
sed 's/\[\[3, 3\], \[7, 3\]\], \[\[8, 3\], \[10, 3\]\],/[[3, 3], [10, 3]],/' flat.geojson > no-door.geojson
python check.py no-door.geojson
```

```text output
{'rooms': 3, 'droppedRooms': 1, 'planSize': [10.2, 8.2], 'gridSize': [13, 11], 'doors': 2, 'entrance': True, 'walkableCells': 61, 'reachableVoxels': 244}
ok: True
```

The plan still flies, but the bedroom is gone: a room with no way in is closed off, so `rooms` drops to 3 and
`droppedRooms` says one was lost. Always compare the room count with the rooms you drew. A plan that cannot be
flown at all (no entrance, nothing reachable, the wrong units) gets `ok: False` and a `problem` line that says
what to fix.

## 4. Fly it

`building.fly` flies a built-in pilot through the plan under the real-apartments task's rules (120 s, the
stage 3 sensors), one scored flight per seed. Compare three pilots: the view-first planner, Yamauchi's classic
nearest-frontier method, and a random walk. Save this as `fly.py`:

```python file=fly.py
import sys

from frontierfly import building

for pilot in ["planner-view", "yamauchi", "random-walk"]:
    r = building.fly(sys.argv[1], pilot, flights=5)
    print(f"{pilot:<13} flew {r['coverage']:.0%} of the air, sensors swept {r['footprint']:.0%} of the floor, {r['crashes']} crashes")
```

```bash
python fly.py flat.geojson
```

```text output
planner-view  flew 87% of the air, sensors swept 100% of the floor, 0 crashes
yamauchi      flew 15% of the air, sensors swept 92% of the floor, 0 crashes
random-walk   flew 59% of the air, sensors swept 87% of the floor, 0 crashes
```

Two numbers, because they answer different questions. **Flown** is the share of the reachable air the drone's
body passed through; **swept** is the share of the floor its 3 m sensor footprint covered, which is closer to
"was every room looked into". Yamauchi's method stops as soon as its map has no frontier left, so it has seen
92% of the floor while flying through very little of the air: in a small flat, that is the efficient answer.

The walls and the furniture are the same on every flight. Without `quad=True` the drone has no noise either, so a
planner flies the same flight on every seed and five flights are one result (only the random walk draws its own).
Pass `quad=True` to fly the quadrotor, where each seed draws its own sensor noise and dynamics, before you read
anything into a crash count. `lighting="night-dark"` flies it in the dark.

## 5. Use a robot's map instead

The occupancy map a robot saves while it maps a building (`map_saver`, slam_toolbox, Cartographer) is a
`map.yaml` and an image. Download the sample office map, a 16 × 10 m office that the importer has to turn
straight, clean of scan specks and split into rooms:

```bash
curl -fsSO https://alexnieves-cs.github.io/frontier-fly/buildings/office-map.yaml
curl -fsSO https://alexnieves-cs.github.io/frontier-fly/buildings/office-map.pgm
python check.py office-map.yaml
```

```text output
{'rooms': 7, 'droppedRooms': 0, ...
ok: True
warning: removed 87 scan specks smaller than 25 cm
warning: turned the map -20.0° so its walls run along the axes
```

Pass the `.yaml`: the importer reads the image it names from beside it. Fly it the same way:

```bash
python fly.py office-map.yaml
```

```text output
planner-view  flew 50% of the air, sensors swept 100% of the floor, 0 crashes
yamauchi      flew 9% of the air, sensors swept 65% of the floor, 0 crashes
random-walk   flew 25% of the air, sensors swept 38% of the floor, 0 crashes
```

Seven offices off a corridor is a harder search than a flat: within the 120 s, the planner looks into every
room and the others do not.

A DXF drawing works the same: export ASCII DXF from your CAD tool with walls on a layer whose name contains
*wall* ([BUILDINGS.md](../BUILDINGS.md#dxf)).

## 6. Train on it

Any environment can fly your building: pass `building=` and every reset flies it. It is the same Gymnasium environment as the benchmark tasks, so everything in
[Train a policy](train-a-policy.md) works on it. Save this as `env.py`:

```python file=env.py
import frontierfly

env = frontierfly.make(None, building="flat.geojson")
obs, info = env.reset(seed=0)
print("observation", obs.shape, "action", env.action_space.shape)
total, steps, done = 0.0, 0, False
while not done:
    obs, reward, terminated, truncated, info = env.step_pilot("planner-view")
    total, steps, done = total + reward, steps + 1, terminated or truncated
print(f"planner-view in your flat: {steps} steps, reward {total:.0f}, coverage {info['coverage']:.0%}")
env.close()
```

```bash
python env.py
```

```text output
observation (1088,) action (4,)
planner-view in your flat: 2400 steps, reward 255, coverage 87%
```

## What to do next

- **See it in 3D.** The site's [Your building](https://alexnieves-cs.github.io/frontier-fly/build.html) page
  reads the same files in the browser (nothing is uploaded), draws the building the simulator made of it, and
  flies it in the 3D sim. It also has a small editor and saves any plan as GeoJSON.
- **From the command line,** without Python: `frontier-fly import flat.geojson` and
  `frontier-fly fly flat.geojson --pilot planner-view --flights 5`, from the Docker image or a checkout
  ([CLI.md](../CLI.md)).
- **Fly your own pilot in it.** Write one in [Evaluate your planner](evaluate-your-planner.md), then
  `python -m frontierfly fly flat.geojson --pilot my_pilot/pilot.py --quad`, or pass it to `building.fly` as the
  second argument. Flights in your building are comparisons, not leaderboard scores.
