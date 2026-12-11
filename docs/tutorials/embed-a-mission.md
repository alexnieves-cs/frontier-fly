<!-- tutorial: needs=checkout,browser timeout=900 -->
# Embed a mission

Put drone flights on a web page of your own: a whole search-and-rescue mission you recorded, replayed from its
flight log, and a live FrontierBench flight that the simulator flies in the reader's browser while they watch.
You record the mission with the command-line tool, write a page with two players and a few lines of script that
react to them, and open it. [EMBED.md](../EMBED.md) is the reference for every attribute, event and message.

You need Node.js 22 or newer and a frontier-fly checkout to record the mission (or Docker, below), Python 3 to
serve the page while you work on it, and a browser. Your page loads the player from the project site; nothing
on it is uploaded anywhere. Simulation only.

## 1. Record a mission

The mission is the whole flight the [live demo](https://alexnieves-cs.github.io/frontier-fly/) shows: take off,
sweep the woods, find the cabin, pick an opening, search the rooms, fly home. In an empty folder, with a
frontier-fly checkout in it:

```bash skip
git clone https://github.com/alexnieves-cs/frontier-fly
(cd frontier-fly && npm ci)
```

(In CI, this tutorial runs with a copy of the commit under test in `frontier-fly/` instead.) Fly the `cabin-day`
scenario and save its flight log as MCAP into a folder for your page:

```bash
mkdir -p my-site
cd frontier-fly
npm run cli -- mission --scenario cabin-day --mcap ../my-site/cabin-day.mcap
cd ..
```

```text output
...cabin-day...
```

It takes a few seconds, prints the after-action report (outcome, rooms searched, false clears, collisions,
battery) and writes the log: the drone's track, the mission's phases, its log lines and the buildings.
[MCAP](https://mcap.dev) is the format robotics tools such as Foxglove read, so the same file opens there too
([FORMATS.md](../FORMATS.md#flight-logs-as-mcap)). With Docker instead of a checkout:

```bash skip
docker run --rm -v "$PWD/my-site:/work" --user "$(id -u):$(id -g)" ghcr.io/alexnieves-cs/frontier-fly \
  mission --scenario cabin-day --mcap cabin-day.mcap
```

## 2. Write the page

Two lines embed a player: the script that defines `<frontier-fly-player>`, and the element. `src` replays a
flight log your page serves; without `src`, the element flies a live FrontierBench flight, chosen by `track`,
`task`, `seed` and `pilot`. The players fire `ready` when a flight is loaded and `ended` when it has played to
the end, with the scored episode for a live flight. Save this as `my-site/index.html`:

```html file=my-site/index.html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Our search drone</title>
    <script type="module" src="https://alexnieves-cs.github.io/frontier-fly/embed.js"></script>
    <style>
      body { font: 16px system-ui, sans-serif; max-width: 760px; margin: 2rem auto; padding: 0 1rem; }
      frontier-fly-player { margin: 1rem 0 2rem; }
    </style>
  </head>
  <body>
    <h1>Our search drone</h1>

    <h2>The cabin mission, from its flight log</h2>
    <frontier-fly-player id="mission" src="cabin-day.mcap" speed="16" title="The cabin mission"></frontier-fly-player>

    <h2>A 30-second sprint, flown live in your browser</h2>
    <frontier-fly-player id="live" track="hard" task="sprint" pilot="planner-view" speed="4"
                         title="The view-first planner on a sprint"></frontier-fly-player>
    <p id="score">Flying...</p>

    <script type="module">
      const mission = document.querySelector('#mission');
      const live = document.querySelector('#live');

      mission.addEventListener('ready', (e) => console.log(`mission loaded: ${e.detail.duration.toFixed(0)} s of flight`));
      mission.addEventListener('ended', () => console.log('mission replayed to the end'));

      live.addEventListener('ready', (e) => console.log(`live flight: ${e.detail.metadata.pilot}, task ${e.detail.metadata.task}`));
      live.addEventListener('ended', (e) => {
        const seen = e.detail.episode.camera.footprint; // the share of the floor the camera saw, 0 to 1
        document.querySelector('#score').textContent = `The camera saw ${(seen * 100).toFixed(1)}% of the building.`;
        console.log(`live flight ended: camera score ${(seen * 100).toFixed(1)}%`);
      });
    </script>
  </body>
</html>
```

The mission plays at 16 times real time, so it is over in a few seconds rather than minutes; drop `speed` to
watch it at its own pace, or let the reader pick from the player's speed menu. Everything in the player (play,
pause, the time scrubber) works from script too: `mission.seek(60)`, `mission.speed = 2`, `mission.play()`.

## 3. Open it

The page has to come from a web server, not a `file://` path, so that the player can read the log beside it.
Python's built-in one is enough while you work on it:

```bash background
python3 -m http.server 8000 --directory my-site
```

Open the page and its browser console:

```text open
http://localhost:8000/
```

```text output
mission loaded: ... s of flight
live flight: ..., task sprint
live flight ended: camera score 89.3%
mission replayed to the end
```

The live flight is the same flight `frontier-fly bench` flies for that pilot, task and seed, so the score the
page shows is the one on the [scoreboard](../LEADERBOARD.md); frontier-fly's own CI checks that an embedded
flight equals the committed result field for field. The first live flight downloads the simulator (about
0.9 MB compressed) into the player's frame; a replay needs only the player, about 20 kB.

## 4. Put it online

The folder is a static site: copy `my-site/` to GitHub Pages, Netlify, S3 or any web server, and it works as it
does on your machine. If your docs host will not run scripts, embed the player page in an iframe instead and
pass the flight in its address ([EMBED.md](../EMBED.md#without-the-script-an-iframe-and-the-message-api)).

## What to do next

- **Replay benchmark flights.** `frontier-fly bench --track hard --pilot nbvp --limit 3 --mcap logs/` writes
  one log per flight, for any built-in pilot; put them side by side to show how two methods search the same
  building.
- **Show a mission at night or with a person to find.** `--scenario backpack-night` and
  `--scenario compound-occupied` ([CLI.md](../CLI.md#mission-fly-the-search-and-rescue-mission)).
- **Build it into an app.** The [TypeScript SDK](../SDK.md) carries the player as `frontier-fly/embed`, with
  types for the message API.
