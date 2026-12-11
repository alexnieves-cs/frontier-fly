// Fly a FrontierBench flight in the browser with the frontier-fly SDK and draw it on a canvas.
//
//   npm install <frontier-fly-sdk tarball or its release URL>
//   npm run dev                 ->  open the page, pick a pilot, press Fly
//
// CI (scripts/sdk/smoke.mjs) builds this with Vite against the packed tarball, opens it in Chromium and checks
// the flight matches the committed scoreboard result.
import { BENCH_VERSION, validateMission, sampleMission } from 'frontier-fly';
import { BASELINES, BENCH_TASKS, benchRuns, createEnv } from 'frontier-fly/experimental';
import { drawFlight, drawingSize, recordFlight } from 'frontier-fly/viewer';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const pilotSelect = $<HTMLSelectElement>('pilot');
const fly = $<HTMLButtonElement>('fly');
const result = $<HTMLParagraphElement>('result');
const canvas = $<HTMLCanvasElement>('view');

for (const id of ['planner', 'planner-view', 'yamauchi', 'nbvp', 'random-walk']) pilotSelect.add(new Option(id, id));

const env = await createEnv();
const taskIndex = BENCH_TASKS.findIndex((t) => t.id === 'room');
const task = BENCH_TASKS[taskIndex]!;
const run = benchRuns('test', taskIndex)[0]!;
const mission = validateMission(sampleMission(1));
result.textContent = `Ready: FrontierBench v${BENCH_VERSION}, "${task.label}" seed ${run.seed}. Sample mission ${mission.ok ? 'valid' : 'invalid'}.`;

function flyOnce(): void {
  const make = BASELINES[pilotSelect.value];
  if (!make) return;
  const pilot = make();
  const t0 = performance.now();
  const flight = recordFlight(env, task, run, pilot);
  const ms = performance.now() - t0;
  const { width, height } = drawingSize(flight.building);
  canvas.width = width;
  canvas.height = height;
  drawFlight(canvas.getContext('2d')!, flight.building, flight.trail);
  const e = flight.episode;
  result.textContent = `${pilot.name}: coverage ${(e.coverage * 100).toFixed(1)}%, ${e.collisions} contacts, ${e.steps} steps (${(ms / 1000).toFixed(1)} s in this tab)`;
  result.dataset.episode = JSON.stringify(e);
}

fly.addEventListener('click', flyOnce);
fly.disabled = false;
