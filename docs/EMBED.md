# Embed a flight in your page

Put a drone flight in any web page, docs site or blog post with two lines: a live FrontierBench flight that the
simulator flies in the reader's browser while they watch, or a flight log you recorded. Simulation only, like the
rest of the project.

```html
<script type="module" src="https://alexnieves-cs.github.io/frontier-fly/embed.js"></script>
<frontier-fly-player></frontier-fly-player>
```

That shows the sensor-only planner on the first test flight of the `room` task, top-down: the building, the path
flown so far, the drone's heading and its lidar, with play, pause, a time scrubber, a speed menu and the task's
running score. It is the same flight the scoreboard holds: CI checks that the flight in the embedded page equals
the committed result in `bench/results/planner.json` field for field (`tests/e2e/embed.spec.ts`).

`embed.js` is 5 kB (2 kB compressed). It defines the `<frontier-fly-player>` element, which puts the player
([embed.html](https://alexnieves-cs.github.io/frontier-fly/embed.html)) in an iframe next to the script and talks
to it with `postMessage`. The simulator runs in a worker inside that iframe, so your page stays responsive, and
nothing on your page is read by the player.

## Choose the flight

| Attribute | Default | |
| --- | --- | --- |
| `track` | the original v3 tasks | A scoreboard track: `hard`, `return`, `drift`, `sensor`, `drift-hard`, `overwatch`, `integrity`, `dynamic` |
| `task` | `room` on v3, else the track's first task | A task of the track. On v3: `room`, `hard`, `dark`, `fast`, `floors`, `quad` (the real-plan task needs a dataset the player does not download). `frontier-fly list` names every track's tasks |
| `seed` | the task's first test seed | Any whole number from 1 to 4294967295 |
| `pilot` | `planner` | A built-in pilot: `planner-view`, `nbvp`, `yamauchi`, `info-gain`, `rapid-frontier`, `boustrophedon`, `random-walk` and the rest of `BASELINES` |
| `src` | | A flight log to replay instead (below); `track`, `task`, `seed` and `pilot` are then ignored |
| `speed` | `1` | Playback rate, 0.25 to 16 times real time |
| `paused` | | Start paused. Without it the flight plays at once, unless the reader asked their system for reduced motion |
| `controls` | | `none` hides the control bar (steer it from script instead) |
| `title` | | The iframe's accessible name |

```html
<frontier-fly-player track="hard" task="large" pilot="planner-view" speed="4"></frontier-fly-player>
```

The element is a block, 16:10, as wide as its container; size it with CSS like any element
(`frontier-fly-player { aspect-ratio: 4 / 3; max-width: 720px }`). A live flight is the one
`frontier-fly bench` flies for that pilot, task and seed. People walking and doors shutting on the `dynamic`
track are simulated but not drawn; the player shows the building, the drone and its lidar.

## Replay a flight log

```html
<frontier-fly-player src="/logs/my-flight.mcap"></frontier-fly-player>
```

`src` takes an MCAP flight log, as `frontier-fly bench --mcap <dir>` and `frontier-fly mission --mcap <file>`
write them ([FORMATS.md](FORMATS.md#flight-logs-as-mcap)), or the same flight log as JSON (the `FlightLog` object
`writeFlightLog` takes). The element downloads it in your page, with your page's access to it, and hands the
bytes to the player; the player itself never fetches from another site (its Content Security Policy lets it
fetch only the frontier-fly site's own files). A bench log carries its scored episode, so a replay ends with
the same `episode` a live flight does. Logs up to 64 MB play; a mission log shows the woods and every building.

## Steer it from script

```js
const player = document.querySelector('frontier-fly-player');
player.addEventListener('ready', (e) => console.log('flying', e.detail.metadata.pilot));
player.addEventListener('ended', (e) => console.log('coverage', e.detail.episode?.coverage));
player.seek(30);   // simulated seconds from take-off
player.speed = 8;
player.play();
```

| Member | |
| --- | --- |
| `play()`, `pause()`, `seek(t)` | Steer playback. `seek` clamps to what has been flown so far |
| `speed` | Playback rate, read and write |
| `currentTime`, `duration`, `playing` | Where playback is. A live flight's `duration` grows until it is complete |
| `flight` | What is on show (`source`, `metadata`, `duration`, `complete`), from `ready` on |
| `episode` | The scored episode, from `ended` on |
| event `ready` | The flight is loaded. `detail.metadata` names the pilot, track, task and seed |
| event `timeupdate` | A few times a second while playing, and on every play, pause and seek |
| event `ended` | Playback reached the end of a complete flight. `detail.episode` is the scored FrontierBench episode, or null for a log without one |
| event `error` | The flight could not be loaded or flown; the player shows the same message |

Changing an attribute that picks the flight (`track`, `task`, `seed`, `pilot`, `src`) loads the new flight.

## Without the script: an iframe and the message API

The player page works on its own, so a page that cannot load scripts (some docs hosts) can embed it directly:

```html
<iframe src="https://alexnieves-cs.github.io/frontier-fly/embed.html?track=hard&task=large&pilot=planner-view"
        title="Drone flight" width="720" height="450" style="border:0"></iframe>
```

The link takes the attributes above as query parameters (`paused=1`, `controls=0`), plus `replay=<path>` for a
log served by the frontier-fly site itself and `wait=1` to show nothing until a `load` command. The player talks
to its parent with `postMessage`. Every message is an object with `protocol: 'frontier-fly-embed'` and `v: 1`:

| Host to player | |
| --- | --- |
| `{ type: 'play' }`, `{ type: 'pause' }` | |
| `{ type: 'seek', t }` | Seconds from take-off |
| `{ type: 'speed', rate }` | 0.25 to 16 |
| `{ type: 'load', source }` | `{ kind: 'live', track?, task?, seed?, pilot? }` or `{ kind: 'replay', bytes: ArrayBuffer, name? }` |
| `{ type: 'hello' }` | Ask for `ready` (if loaded) and `time` again, for a host that starts listening late |

| Player to host | |
| --- | --- |
| `{ type: 'ready', source, metadata, duration, complete }` | Sent when a flight is loaded |
| `{ type: 'time', t, duration, complete, playing, rate, progress }` | Playback position; `progress` is the task's running score, when the log has it |
| `{ type: 'ended', source, metadata, duration, complete, episode }` | |
| `{ type: 'error', message }` | |

```js
const frame = document.querySelector('iframe');
const send = (body) => frame.contentWindow.postMessage({ protocol: 'frontier-fly-embed', v: 1, ...body }, 'https://alexnieves-cs.github.io');
addEventListener('message', (e) => {
  if (e.source === frame.contentWindow && e.data?.protocol === 'frontier-fly-embed') console.log(e.data);
});
```

The player sends its first `time` message as soon as it listens; send commands after that. It accepts commands
only from the page that embeds it, checks every field (a malformed message is ignored), and sends back only the
flight's own data. Newer players keep answering version 1 messages: commands, events and fields may be added,
none removed or retyped.

## In a bundled app

The TypeScript SDK ([SDK.md](SDK.md)) carries the same pieces as the experimental entry point
`frontier-fly/embed`: `definePlayer(scriptUrl)` registers the element (pass the URL of the site that serves
`embed.html`, such as `https://alexnieves-cs.github.io/frontier-fly/embed.js`, or your own copy of the built
site), and the message API's types and readers (`EmbedCommand`, `EmbedEvent`, `readEmbedEvent`, `embedMessage`)
type a host that speaks it by hand. `parseReplay` reads a flight log into the player's flight model. The exact
list is the API report ([api/frontier-fly.api.md](../api/frontier-fly.api.md)).

## Notes

- **Hosting your own copy.** `npm run build` writes `embed.js` and `embed.html` into `dist/` with the rest of the
  site; serve that folder and point the script tag at it.
- **Isolated pages.** A host page that is itself cross-origin isolated (`Cross-Origin-Embedder-Policy:
  require-corp`) can only frame pages that opt in, which GitHub Pages cannot do; embed from your own copy with
  that header set, or leave the host page unisolated.
- **Privacy.** The player sets no cookies, stores nothing, and loads nothing but the frontier-fly site's own
  files. The iframe gets `referrerpolicy="no-referrer"`.
- **Cost.** The first live flight downloads the simulator (about 0.9 MB compressed, mostly the physics engine)
  into the iframe's worker. A replay needs only the element (2 kB compressed), the player (8 kB) and, for MCAP,
  the reader (11 kB). The player page has its own speed budget (`tests/perf/budgets/embed.json`).
