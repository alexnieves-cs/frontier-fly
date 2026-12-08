import '../film/film.css';
import './landing.css';
import type { FilmStatus } from '../film/page';
import { savingData } from '../ui/network';
import { AUTHOR, prefersReducedMotion, REPO_URL as REPO, siteHeader } from '../ui/siteNav';
import { isWebglError } from '../ui/startError';
import { atlasRates } from '../ui/tour/claims';
import { pct, results, type PilotResult } from './results';
import { mountBenchReplay } from './benchReplay';
import { scoreboard, scoreboardTable, type ReplayEntry } from './scoreboard';

const HERO_SCENARIO = 'cabin-day';

const contacts = (n: number): string => (n === 0 ? 'no wall contacts' : `${n.toFixed(1)} wall contacts per flight`);
/** "3 of 30 flights crashed · 0.4 wall contacts per flight", or just the contacts before the crash rule. */
function safety(p: PilotResult): string {
  if (p.crashes === null) return contacts(p.contacts);
  const crashed = p.crashes === 0 ? 'no crashes' : `${p.crashes} of ${p.episodes} flights crashed`;
  return `${crashed} · ${contacts(p.contacts)}`;
}

function markup(): string {
  const r = results();
  const falseClear = atlasRates().falseClear;
  const bars = r.pilots
    .map(
      (p) => `
        <li class="bar tone-${p.tone}">
          <span class="bar-name">${p.name}<small class="bar-contacts">${safety(p)}</small></span>
          <span class="bar-track"><span class="bar-fill" style="width:${(p.value * 100).toFixed(1)}%"></span></span>
          <span class="bar-value">${pct(p.value)}</span>
        </li>`,
    )
    .join('');
  const replay = scoreboard.replays[0];
  // Who leads how many rows, from the cells themselves, so the pitch cannot overstate the house pilot.
  // The legacy row is shown but not counted.
  const ranked = scoreboard.tracks.filter((t) => !t.legacy);
  const wins = scoreboard.pilots
    .map((p) => ({ p, n: ranked.filter((t) => scoreboard.cells[t.id]?.[p.id]?.best).length }))
    .filter((w) => w.n > 0)
    .sort((a, b) => b.n - a.n);
  const others = wins.slice(1).map((w) => w.p.short);
  const leadLine = wins[0]
    ? `${wins[0].p.short} leads ${wins[0].n} of ${ranked.length} tracks today${others.length ? `; ${others.length === 1 ? others[0] : `${others.slice(0, -1).join(', ')} and ${others.at(-1)}`} ${others.length === 1 && wins[1]!.n === 1 ? 'leads' : 'lead'} the rest` : ''}. Beat it.`
    : '';
  const tabs =
    scoreboard.replays.length > 1
      ? `<div class="replay-tabs" role="tablist" aria-label="Recorded flights">${scoreboard.replays
          .map((r, i) => `<button type="button" role="tab" class="replay-tab" data-replay="${i}" aria-selected="${i === 0}" aria-controls="bench-replay">${replayTabLabel(r)}</button>`)
          .join('')}</div>`
      : '';
  return `
  <div class="landing">
    ${siteHeader('home', { heading: false })}
    <section class="board" id="scoreboard" aria-labelledby="board-title">
      <div class="board-head">
        <div class="board-copy">
          <p class="kicker">FRONTIERBENCH · AN OPEN BENCHMARK, IN SIMULATION</p>
          <h1 id="board-title">Can your planner search a building better?</h1>
          <p class="board-pitch">
            Eight exploration planners for indoor search drones fly the same seeded buildings. Each track scores what a search
            needs: how much of the building the camera saw, whether the drone came home, held a lost person in view, or knew
            its position had gone bad. Every cell is read from the bench's result files; none is typed by hand. ${leadLine}
          </p>
        </div>
        <a class="board-shot" href="./film.html" aria-label="Watch the drone's full search mission">
          <img src="./hero/poster.webp" width="960" height="540" alt="The search drone flying through a cabin in the simulator, its lidar map drawn over the rooms it has searched" decoding="async" fetchpriority="high" />
          <span class="board-shot-cap">The drone, mid-search · watch the mission</span>
        </a>
      </div>
      ${scoreboardTable(REPO)}
      <p class="board-foot">
        Hover or focus a cell for its 95% interval, crashes, control run and commit. Higher is better; the best in each row is highlighted.
        <a href="${REPO}/blob/main/docs/LEADERBOARD.md" rel="noopener">Full leaderboard</a>
        <a href="${REPO}/blob/main/docs/LEADERBOARD.md#submit-an-entry" rel="noopener">Submit a pilot</a>
      </p>
    </section>

    ${
      replay
        ? `<section class="replay" aria-labelledby="replay-title">
      <div class="replay-head">
        <h2 id="replay-title">The same test building, flown by ${replay.flights.length === 1 ? 'one pilot' : `${replay.flights.length} pilots`}</h2>
        <p id="replay-blurb">${replayBlurb(replay)}</p>
      </div>
      ${tabs}
      <div class="replay-host" id="bench-replay" ${tabs ? 'role="tabpanel"' : ''}></div>
    </section>`
        : ''
    }

    <section class="hero" data-tour="hero" aria-label="Mission replay">
      <div class="hero-film" id="hero-film"></div>
      <div class="hero-poster" id="hero-poster">
        <img class="hero-still" src="./hero/poster.webp" width="960" height="540" alt="" fetchpriority="high" decoding="async" />
        <video class="hero-loop" muted playsinline loop preload="none" aria-hidden="true" tabindex="-1" disablepictureinpicture>
          <source src="./hero/loop.webm" type="video/webm" />
          <source src="./hero/loop.mp4" type="video/mp4" />
        </video>
      </div>
      <p class="hero-badge" id="hero-badge" role="status" aria-live="polite">
        <span class="badge-dot" aria-hidden="true"></span><span id="poster-status">Recorded flight · starting the live sim…</span>
      </p>
      <button type="button" class="hero-live" id="hero-live" hidden>Fly it live in this tab (about 7 MB)</button>
    </section>

    <section class="intro">
      <div class="intro-copy">
        <p class="kicker">THE SIMULATOR BEHIND IT · RUNS IN YOUR TAB</p>
        <h2 class="intro-title">frontier-fly</h2>
        <p class="pitch">
          A rescue drone that sweeps the woods, finds the building, flies in through an opening it fits, and searches
          room by room, in buildings it has never seen, on its own sensors and without the floor plan. The physics,
          the sensors, the autopilot and the 3D replay above all run in this tab. No server.
        </p>
        <ul class="proof" aria-label="Headline results">
          ${r.missions ? `<li><strong>${pct(r.missions.expectedOutcome)}</strong> of ${r.missions.flights} quadrotor missions end the right way</li>` : ''}
          <li><strong>${(falseClear.p * 100).toFixed(2)}%</strong> of flights call a building clear with someone inside</li>
          <li><strong>${pct(r.pilots[0]!.value)}</strong> of ${r.seeds} unseen hard buildings searched by the learned policy</li>
        </ul>
        <p class="method">
          Indoors a planner maps from the drone's own lidar and takes over whenever the learned policy stalls, and a
          failure atlas hunts for the flights where the mission is wrong. A small network, learned by imitation and fine-tuned with PPO, covers more than the planner on a
          simple airframe behind a lidar guard${r.quad ? `, and loses to it on quadrotor dynamics (${pct(r.quad.policy.coverage)} against ${pct(r.quad.planner.coverage)})` : ''}.
          <a href="#results-title">See the numbers</a>.
        </p>
      </div>
      <nav class="actions" aria-label="Start here">
        <a class="btn primary" href="./film.html">Watch the full mission</a>
        <button type="button" class="btn tour-start" id="tour-start">Take the 90-second tour</button>
        <a class="btn" href="./race.html">Race the pilots live</a>
        <a class="btn" href="./team.html">Send in a drone team</a>
        <a class="btn" href="./sim.html">Fly it yourself</a>
        <span class="more-links">
          <a href="./demo.html">Run a rescue mission</a>
          <a href="./mission.html">Plan a mission</a>
          <a href="./sim.html?train=1&amp;quality=low">Train it in your tab</a>
          <a href="./outdoor.html">Fly the outdoor site</a>
          <a href="${REPO}" rel="noopener">GitHub</a>
        </span>
      </nav>
    </section>

    <section class="results" data-tour="results" aria-labelledby="results-title">
      <div class="results-head">
        <h2 id="results-title">Indoor coverage on unseen hard buildings</h2>
        <p>Fraction of each building the drone saw before time ran out, and how often it touched a wall. Stage ${r.hardStage}, mean of ${r.seeds} fresh buildings no training or tuning ever saw, daylight.</p>
      </div>
      <div class="results-body">
        <ul class="bars">${bars}
        </ul>
        <div class="tiles">
          <div class="tile"><span class="tile-value">${pct(r.easy)}</span><span class="tile-label">coverage on easy buildings (${r.seeds} fresh)</span></div>
          <div class="tile"><span class="tile-value">${pct(r.night)}</span><span class="tile-label">coverage of the same hard buildings with the room lights off (it flies on lidar)</span></div>
          <a class="tile tile-limit" href="./atlas.html"><span class="tile-value">${(falseClear.p * 100).toFixed(2)}%</span><span class="tile-label">of flights call a building clear with someone inside (failure atlas)</span></a>
        </div>
      </div>
      <p class="results-foot">
        Every pilot flies the same ${r.seeds} buildings, measured at commit <code>${r.commit}</code>; the guarded policy's 95% interval is
        ${pct(r.pilots[0]!.ci[0])} to ${pct(r.pilots[0]!.ci[1])}.
        ${r.crashSpeed !== null ? `A contact faster than ${r.crashSpeed} m/s is a crash and ends the flight; coverage counts what was flown until then.` : ''}
        ${r.guardSaves ? 'Alone, the policy still crashes more often, even after retraining under the crash rule. The lidar guard is what makes it safe.' : ''}
        ${r.quad ? `On quadrotor dynamics the order flips: the quad-aware planner covers ${pct(r.quad.planner.coverage)} with ${r.quad.planner.crashes ?? 0} crashes and the policy crashes in ${r.quad.policy.crashes ?? 'most'} of ${r.quad.policy.episodes} flights.` : ''}
        Night, multi-floor and quadrotor results are in
        <a href="${REPO}/blob/main/docs/REPORT.md" rel="noopener">REPORT.md</a>; method and every condition in
        <a href="${REPO}/blob/main/docs/BENCHMARKS.md" rel="noopener">BENCHMARKS.md</a>.
      </p>
    </section>

    <section class="about" id="about" aria-labelledby="about-title">
      <div class="about-copy">
        <p class="kicker">ABOUT THE BUILDER</p>
        <h2 id="about-title">Built by ${AUTHOR.name}</h2>
        <p>
          frontier-fly is ${AUTHOR.name}'s project: a browser simulator, an autopilot that flies on its own sensors, and a benchmark for
          drones that search buildings for people. It is built in the open, every number on this site regenerates
          from code in the repository, and the limits are written down next to the results.
        </p>
        <p class="about-links">
          <a href="${AUTHOR.site}" rel="noopener">Portfolio</a>
          <a href="${AUTHOR.github}" rel="noopener">GitHub profile</a>
          <a href="${REPO}#readme" rel="noopener">The repository</a>
          <a href="${REPO}/blob/main/CITATION.cff" rel="noopener">Cite it</a>
        </p>
      </div>
      <ul class="skills" aria-label="What the project covers">
        <li><strong>Reinforcement learning</strong>behavior cloning, DAgger and PPO, trained in the browser and on CI</li>
        <li><strong>Robotics</strong>quadrotor dynamics, lidar mapping, scan-matching localization, PX4 SITL</li>
        <li><strong>Evaluation</strong>fresh-seed benchmarks with intervals, a failure atlas, an open leaderboard</li>
        <li><strong>Engineering</strong>TypeScript, three.js and WebGL, Rapier physics, a Python Gymnasium package, CI</li>
      </ul>
    </section>

    <footer class="foot">
      <span>frontier-fly · built by <a class="foot-author" href="${AUTHOR.site}" rel="noopener">${AUTHOR.name}</a> · civilian search, inspection, and confirm-clear only · MIT</span>
      <span class="foot-links">
        <a href="./mission.html">Plan a mission</a>
        <a href="./px4.html">PX4 in the loop</a>
        <a href="${REPO}/blob/main/docs/ARCHITECTURE.md" rel="noopener">Architecture</a>
        <a href="${REPO}" rel="noopener">Source</a>
      </span>
    </footer>
  </div>`;
}

/** Plays the recorded loop under the poster frame, unless the visitor asked for less motion or to save data. */
function playLoop(video: HTMLVideoElement, poster: HTMLElement): void {
  if (prefersReducedMotion() || savingData()) return;
  video.preload = 'auto';
  video.addEventListener('playing', () => poster.classList.add('moving'), { once: true });
  // Autoplay can be refused (Low Power Mode, some embeds): the poster frame stays, which is fine.
  video.play().catch(() => undefined);
}

function hasWebgl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') ?? canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

/** Runs `fn` once the page has loaded, the browser is idle, and the hero is on screen. */
function whenSettledAndVisible(target: HTMLElement, fn: () => void): void {
  const onScreen = () => {
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      fn();
    });
    io.observe(target);
  };
  const idle = () => {
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(onScreen, { timeout: 1500 });
    else setTimeout(onScreen, 200);
  };
  if (document.readyState === 'complete') idle();
  else window.addEventListener('load', idle, { once: true });
}

const TRACK_LABEL: Record<string, string> = { hard: 'Hard', overwatch: 'Overwatch', return: 'Return', drift: 'Drift', 'drift-hard': 'Hard drift', sensor: 'Degraded sensors', integrity: 'Integrity' };

function replayTabLabel(r: ReplayEntry): string {
  return r.task.person ? 'Keep a lost person in view' : 'Search a building';
}

function replayBlurb(r: ReplayEntry): string {
  const where = `${TRACK_LABEL[r.track] ?? r.track} track, task <code>${r.task.id}</code> (${r.task.label}), seed ${r.seed}: the task's first test seed, not a picked one.`;
  return r.task.person
    ? `${where} Top-down; the orange dot is the lost person on their walk, and a line joins the drone to them while they are in its 90° camera view from 2 m or more. Each count ends on that flight's score in the result files.`
    : `${where} Top-down; lit floor is what each pilot's 90° camera has had in view within 3 m, and each count ends on that flight's score in the result files.`;
}

function start(root: HTMLElement): void {
  root.innerHTML = markup();
  const replayHost = root.querySelector<HTMLElement>('#bench-replay');
  if (replayHost && scoreboard.replays[0]) {
    let stop = mountBenchReplay(replayHost, scoreboard.replays[0], REPO);
    const blurb = root.querySelector<HTMLElement>('#replay-blurb')!;
    const heading = root.querySelector<HTMLElement>('#replay-title')!;
    for (const tab of root.querySelectorAll<HTMLButtonElement>('.replay-tab'))
      tab.addEventListener('click', () => {
        const r = scoreboard.replays[Number(tab.dataset.replay)]!;
        for (const t of root.querySelectorAll('.replay-tab')) t.setAttribute('aria-selected', String(t === tab));
        stop();
        delete replayHost.dataset.ready;
        replayHost.innerHTML = '';
        heading.textContent = `The same test building, flown by ${r.flights.length === 1 ? 'one pilot' : `${r.flights.length} pilots`}`;
        blurb.innerHTML = replayBlurb(r);
        stop = mountBenchReplay(replayHost, r, REPO);
      });
  }
  // The page is usable now; the hero shows the recorded flight while the live replay loads behind it.
  root.dataset.ready = '1';
  const hero = root.querySelector<HTMLElement>('.hero')!;
  const film = root.querySelector<HTMLElement>('#hero-film')!;
  const poster = root.querySelector<HTMLElement>('#hero-poster')!;
  const video = root.querySelector<HTMLVideoElement>('.hero-loop')!;
  const badge = root.querySelector<HTMLElement>('#hero-badge')!;
  const text = root.querySelector<HTMLElement>('#poster-status')!;
  const live = root.querySelector<HTMLButtonElement>('#hero-live')!;
  root.querySelector('#tour-start')!.addEventListener('click', () => void import('../ui/tour').then((m) => m.startTour()));
  // A link straight to the tour's closing card (?tour=end) is about the numbers: the poster frame is enough.
  if (new URLSearchParams(location.search).get('tour') === 'end') {
    badge.hidden = true;
    return;
  }
  playLoop(video, poster);
  const onStatus = (status: FilmStatus, message: string) => {
    if (status === 'flying') text.textContent = 'Recorded flight · flying the mission live in your tab…';
    else if (status === 'building') text.textContent = 'Recorded flight · building the live 3D replay…';
    else if (status === 'ready') {
      poster.classList.add('hidden');
      poster.setAttribute('aria-hidden', 'true');
      badge.classList.add('live');
      text.textContent = 'Live · flown and drawn in your tab';
      // The live replay has taken over: stop decoding the recording.
      window.setTimeout(() => video.pause(), 700);
      window.setTimeout(() => badge.classList.add('faded'), 5000);
    } else {
      // The recording keeps playing; say why it is not live and offer the full film page.
      badge.classList.add('failed');
      if (isWebglError(message)) text.textContent = 'Recorded flight · the live replay needs WebGL, which is off in this browser';
      else text.innerHTML = 'Recorded flight · the live replay could not start here. <a href="./film.html">Open the mission film</a>';
      console.warn('Landing hero:', message);
    }
  };
  // The film (three.js, the physics engine, the mission stack, ~7 MB in all) is most of the page: it waits until
  // the page has loaded and the recorded loop is up, then flies and builds behind the loop and fades in when ready.
  const goLive = () => {
    live.hidden = true;
    if (!hasWebgl()) {
      onStatus('error', 'WebGL is not available');
      return;
    }
    text.textContent = 'Recorded flight · loading the live sim…';
    import('../film/page')
      .then(({ startFilm }) => startFilm(film, { embed: true, scenario: HERO_SCENARIO, onStatus }))
      .catch((error: unknown) => onStatus('error', error instanceof Error ? error.message : String(error)));
  };
  if (savingData()) {
    // Data saver or a 2G link: keep the poster frame, and load the live replay only on request.
    text.textContent = 'Recorded flight · data saver is on';
    live.hidden = false;
    live.addEventListener('click', goLive, { once: true });
    return;
  }
  whenSettledAndVisible(hero, goLive);
}

const root = document.querySelector('#app');
if (root instanceof HTMLElement) start(root);
