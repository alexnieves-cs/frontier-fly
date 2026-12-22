// The crash test (lab.html): choose or bring a pilot, a drone and a building, fly the test in this browser, and
// read, save or share the report. Everything runs here: nothing a person brings is uploaded.
import { version } from '../../../package.json';
import { DRONES, describeDrone, parseDrone, type DroneConfig } from '../../drone';
import {
  CONDITIONS, DEPTHS, DIALS, asLabUnits, breakingPoint, buildLabReport, dialById, landUnit, nextFlights, labUnits, parseLabReport, reportDocument, reportFromHash, reportHtml, reportText, reportToHash, REPORT_CSS, unitKey,
  type BreakingPoint, type Depth, type FlownFlight, type LabFlight, type LabBuilding, type LabReport, type LabSubject, type LabUnit,
} from '../../lab';
import { mountReplays, type ReplayPlayer } from '../../lab/player';
import { STARTER_PILOT } from '../../lab/pilotFile';
import { CONDITION_LABELS, esc, levelWords, limitWords, limitsHtml, outcomeOf } from '../../lab/render';
import type { PlanRecord } from '../../plans/types';
import { loadMyBuilding } from '../build/stored';
import { REPO_URL, siteFooter, siteHeader } from '../siteNav';
import type { FlySetup, PilotSource } from './messages';
import { LAB_PILOTS, REFERENCE_PILOT } from './pilots';
import { FlightError, flyAll, poolSize, type RunHandle } from './pool';

declare global {
  interface Window {
    __lab?: { ready: boolean; running: boolean; report: LabReport | null };
  }
}

const GUIDE = './docs/crash_test.html';
const DEPTH_TEXT: Record<Depth, string> = {
  quick: 'A first look. Too few flights to pass.',
  standard: 'Enough for a verdict.',
  thorough: 'Finds rarer failures.',
};
/** Reports the site itself serves, by path under its root and without `.json`. Nothing else can be opened by address. */
export const HOSTED_REPORT = /^blind\/round-[1-9][0-9]{0,3}\/[a-z0-9][a-z0-9-]{0,39}$/;
type BuildingChoice = 'generated' | 'office' | 'mine' | 'file';

interface Brought {
  name: string;
  plan: PlanRecord;
  attribution?: string;
}

export function startLab(root: HTMLElement): void {
  new LabPage(root).start();
}

const hex = (b: ArrayBuffer): string => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

class LabPage {
  private pilotFile: { name: string; code: string } | null = null;
  private droneFile: DroneConfig | null = null;
  private buildingFile: Brought | null = null;
  private run: RunHandle | null = null;
  private stopped = false;
  private player: ReplayPlayer | null = null;
  private report: LabReport | null = null;
  /** The code behind the report on show, when it was a pilot file run in this visit. */
  private reportPilot: PilotSource | null = null;

  constructor(private readonly root: HTMLElement) {}

  private q<T extends HTMLElement>(sel: string): T {
    return this.root.querySelector(sel) as T;
  }

  start(): void {
    this.root.className = 'lab';
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(REPORT_CSS);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    this.root.innerHTML = this.markup();
    this.bind();
    window.__lab = { ready: false, running: false, report: null };
    const open = async () => {
      if (await this.openLink() || await this.openHosted()) return;
      await this.openExample();
    };
    void open().finally(() => {
      window.__lab!.ready = true;
      this.root.dataset.ready = '1';
    });
  }

  private markup(): string {
    const mine = loadMyBuilding();
    const depth = (d: Depth) => `<label class="lab-choice"><input type="radio" name="depth" value="${d}"${d === 'standard' ? ' checked' : ''} /><span><b>${d[0]!.toUpperCase()}${d.slice(1)}</b> ${DEPTHS[d] * CONDITIONS.length} flights<small>${DEPTH_TEXT[d]}</small></span></label>`;
    return `${siteHeader('lab', { page: 'Crash test' })}
    <main class="lab-main">
      <h2 class="lab-title">Find out where your indoor drone autopilot crashes, before it does</h2>
      <p class="lab-lede">Choose or bring a pilot, a drone and a building. The test flies them through ${CONDITIONS.length} conditions in simulation and reports what failed, why, and what to try next. It runs in this browser, and your files stay on this computer.</p>
      <form class="lab-form" id="lab-form" aria-label="What to test">
        <fieldset class="lab-pick"><legend>Pilot</legend>
          <label class="lab-field" for="lab-pilot">Who flies</label>
          <select id="lab-pilot">
            <optgroup label="Yours"><option value="file">Your pilot file</option><option value="write">Write one here</option></optgroup>
            <optgroup label="Built in">${LAB_PILOTS.map((p) => `<option value="${p.id}"${p.id === 'yamauchi' ? ' selected' : ''}>${p.label}</option>`).join('')}</optgroup>
          </select>
          <p class="lab-about" id="lab-pilot-about"></p>
          <label class="lab-file" id="lab-pilot-drop" hidden><input type="file" id="lab-pilot-file" accept=".ts,.js,.mjs,.mts,.py" /><span><b>Choose a file</b> or drop it here<small>TypeScript or JavaScript, one file. <a href="./docs/pilots.html">What a pilot is</a></small></span></label>
        </fieldset>
        <fieldset class="lab-pick"><legend>Drone</legend>
          <label class="lab-field" for="lab-drone">What it flies</label>
          <select id="lab-drone"><optgroup label="Yours"><option value="file">Your drone file</option></optgroup>
            <optgroup label="Built in">${Object.values(DRONES).map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')}</optgroup></select>
          <p class="lab-about" id="lab-drone-about"></p>
          <label class="lab-file" id="lab-drone-drop" hidden><input type="file" id="lab-drone-file" accept=".json" /><span><b>Choose a file</b> or drop it here<small>Mass, motors, battery and sensors, as JSON. <a href="./docs/drones.html">How to write one</a></small></span></label>
        </fieldset>
        <fieldset class="lab-pick"><legend>Building</legend>
          <label class="lab-field" for="lab-building">Where</label>
          <select id="lab-building"><optgroup label="Yours"><option value="file">Your floor plan</option>${mine ? '<option value="mine">The plan you drew or loaded here</option>' : ''}</optgroup>
            <optgroup label="Built in"><option value="generated" selected>Generated buildings</option><option value="office">Sample office</option></optgroup></select>
          <p class="lab-about" id="lab-building-about"></p>
          <label class="lab-file" id="lab-building-drop" hidden><input type="file" id="lab-building-file" multiple accept=".geojson,.json,.dxf,.yaml,.yml,.pgm,.png" /><span><b>Choose files</b> or drop them here<small>GeoJSON, DXF, or a ROS map (.yaml with its image). <a href="./build.html">Draw one instead</a></small></span></label>
        </fieldset>
        <div class="lab-editor" id="lab-editor" hidden><label class="lab-field" for="lab-code">Your pilot, in TypeScript</label>
          <textarea id="lab-code" spellcheck="false" autocapitalize="off" autocomplete="off" rows="24">${esc(STARTER_PILOT)}</textarea>
          <p class="lab-about">It is called 20 times a second with what the drone senses and answers with where to go. <a href="./docs/pilots.html">Everything it can read</a></p></div>
        <fieldset class="lab-depth"><legend>How thorough</legend>${(Object.keys(DEPTHS) as Depth[]).map(depth).join('')}</fieldset>
        <label class="lab-check"><input type="checkbox" id="lab-compare" /> <span>Fly the ${LAB_PILOTS[0]!.label.toLowerCase()} on the same flights too, to compare</span></label>
        <div class="lab-go"><button type="submit" id="lab-run">Run the crash test</button><p id="lab-form-error" class="lab-error" role="alert"></p></div>
      </form>
      <section class="lab-live" id="lab-live" hidden aria-labelledby="lab-live-title">
        <h2 id="lab-live-title">Flying</h2>
        <div class="lab-bar"><progress id="lab-progress" max="1" value="0" aria-label="Flights flown"></progress><button type="button" id="lab-stop">Stop and report</button></div>
        <p id="lab-status" role="status" aria-live="off"></p>
        <div class="lab-report" id="lab-live-grid"></div>
      </section>
      <section id="lab-result" aria-label="Report" tabindex="-1">
        <div class="lab-tools" id="lab-tools" hidden>
          <p id="lab-source"></p>
          <div class="lab-buttons">
            <button type="button" id="lab-link">Copy link</button><button type="button" id="lab-html">Download report</button><button type="button" id="lab-json">Download data</button><button type="button" id="lab-again" hidden>Fly it again to check</button>
          </div>
          <p id="lab-tool-status" role="status"></p>
        </div>
        <div id="lab-report"></div>
      </section>
      <section class="lab-more">
        <div><h3>Open a report</h3><p>Someone sent you a report file? Open it here to read it, watch its flights and fly them again.</p>
          <label class="lab-file"><input type="file" id="lab-open" accept=".html,.json" /><span><b>Choose a report</b> or drop it here<small>.html or .json</small></span></label><p id="lab-open-error" class="lab-error" role="alert"></p></div>
        <div><h3>Test on every change</h3><p>The same test runs from the command line and in GitHub Actions, where a pilot that is not ready fails the check. <a href="./docs/crash_test_autopilots.html">PX4, ArduPilot and ROS 2</a> fly it too.</p>
          <pre><code>uses: alexnieves-cs/frontier-fly/crash-test@v2.0.0
with:
  pilot: pilot.ts</code></pre><p><a href="${GUIDE}">How the crash test works</a> · <a href="${REPO_URL}">Source</a></p></div>
      </section>
    </main>
    ${siteFooter()}`;
  }

  private bind(): void {
    const params = new URLSearchParams(location.search);
    const preset = (sel: string, name: string) => {
      const el = this.q<HTMLSelectElement>(sel);
      const v = params.get(name);
      if (v && [...el.options].some((o) => o.value === v)) el.value = v;
      el.addEventListener('change', () => this.describe());
    };
    preset('#lab-pilot', 'pilot');
    preset('#lab-drone', 'drone');
    preset('#lab-building', 'building');
    if (!params.get('drone')) this.q<HTMLSelectElement>('#lab-drone').value = 'frontier-ducted';
    this.describe();

    this.dropzone('#lab-pilot-drop', '#lab-pilot-file', async ([f]) => {
      this.pilotFile = null;
      if (/\.py$/i.test(f!.name)) throw new Error(`${f!.name} is a Python pilot. Those run from Python or the command line; the guide below shows how.`);
      this.pilotFile = { name: f!.name, code: await f!.text() };
      return `${f!.name} is ready.`;
    });
    this.dropzone('#lab-drone-drop', '#lab-drone-file', async ([f]) => {
      this.droneFile = null;
      this.droneFile = parseDrone(await f!.text(), f!.name);
      return describeDrone(this.droneFile);
    });
    this.dropzone('#lab-building-drop', '#lab-building-file', async (files) => {
      this.buildingFile = null;
      this.buildingFile = await this.readBuilding(await Promise.all(files.slice(0, 4).map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))));
      return `${this.buildingFile.name}: ${this.buildingText(this.buildingFile)}`;
    });
    this.dropzone('.lab-more .lab-file', '#lab-open', async ([f]) => {
      const err = this.q('#lab-open-error');
      err.textContent = '';
      try {
        if (f!.size > 64 * 1024 * 1024) throw new Error('That file is too large to be a report.');
        this.show(parseLabReport(reportText(await f!.text())), `Opened from ${f!.name}. The verdict was worked out again from its flights.`);
      } catch (e) {
        err.textContent = (e as Error).message;
      }
      return '';
    });
    this.q<HTMLFormElement>('#lab-form').addEventListener('submit', (e) => {
      e.preventDefault();
      void this.fly();
    });
    this.q('#lab-stop').addEventListener('click', () => {
      this.stopped = true;
      this.run?.stop();
    });
    this.q('#lab-html').addEventListener('click', () => this.report && this.download(`${this.fileName()}.html`, reportDocument(this.report), 'text/html'));
    this.q('#lab-json').addEventListener('click', () => this.report && this.download(`${this.fileName()}.json`, JSON.stringify(this.report), 'application/json'));
    this.q('#lab-link').addEventListener('click', () => void this.copyLink());
    this.q('#lab-again').addEventListener('click', () => void this.check());
    window.addEventListener('hashchange', () => void this.openLink());
  }

  /** One file box: the picker and a drop target. `read` returns the line to show, or throws one. */
  private dropzone(box: string, input: string, read: (files: File[]) => Promise<string>): void {
    const el = this.q(box);
    const field = this.q<HTMLInputElement>(input);
    const take = async (files: File[]) => {
      if (!files.length) return;
      const about = el.parentElement!.querySelector<HTMLElement>('.lab-about');
      this.q('#lab-form-error').textContent = '';
      try {
        const line = await read(files);
        if (about) {
          about.textContent = line;
          about.dataset.tone = 'ok';
        }
      } catch (e) {
        if (!about) return;
        about.textContent = (e as { issues?: unknown[] }).issues && Array.isArray((e as { issues: unknown[] }).issues) && typeof (e as { issues: unknown[] }).issues[0] === 'string' ? (e as { issues: string[] }).issues.join(' ') : (e as Error).message;
        about.dataset.tone = 'bad';
      }
    };
    field.addEventListener('change', () => {
      const files = [...(field.files ?? [])];
      field.value = '';
      void take(files);
    });
    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      el.classList.add('over');
    });
    el.addEventListener('dragleave', () => el.classList.remove('over'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('over');
      void take([...(e.dataTransfer?.files ?? [])]);
    });
  }

  /** The line under each picker, and which file boxes show. */
  private describe(): void {
    const set = (id: string, text: string, tone = '') => {
      const el = this.q(id);
      el.textContent = text;
      el.dataset.tone = tone;
    };
    const pilot = this.q<HTMLSelectElement>('#lab-pilot').value;
    this.q('#lab-pilot-drop').hidden = pilot !== 'file';
    this.q('#lab-editor').hidden = pilot !== 'write';
    set('#lab-pilot-about', pilot === 'file' ? (this.pilotFile ? `${this.pilotFile.name} is ready.` : '') : pilot === 'write' ? 'Starts from a small pilot that flies, and fails. Edit it below.' : LAB_PILOTS.find((p) => p.id === pilot)!.about);
    const drone = this.q<HTMLSelectElement>('#lab-drone').value;
    this.q('#lab-drone-drop').hidden = drone !== 'file';
    const d = drone === 'file' ? this.droneFile : DRONES[drone]!;
    set('#lab-drone-about', d ? `${(d.airframe.massKg * 1000).toFixed(0)} g, ${(200 * d.airframe.collisionRadiusM).toFixed(0)} cm across, up to ${d.limits.maxSpeedH} m/s, lidar to ${d.sensors.lidarRangeM} m.` : '');
    const b = this.q<HTMLSelectElement>('#lab-building').value as BuildingChoice;
    this.q('#lab-building-drop').hidden = b !== 'file';
    set('#lab-building-about', b === 'generated' ? 'Newly generated, furnished floors. Every condition is flown in the same ones, so the difference is the condition.' : b === 'office' ? 'Six rooms on a corridor. Every flight is in this one building.' : b === 'mine' ? 'Kept in this browser from the building page.' : this.buildingFile ? `${this.buildingFile.name}: ${this.buildingText(this.buildingFile)}` : '');
  }

  private buildingText(b: Brought): string {
    return `${b.plan.areas.length} rooms. Every flight is in this one building.`;
  }

  private async readBuilding(files: { name: string; bytes: Uint8Array }[]): Promise<Brought> {
    const { checkBuilding, importBuilding } = await import('../../plans/import');
    const got = await importBuilding(files);
    const check = checkBuilding(got.plan);
    if (!check.ok) throw new Error(`This plan cannot be flown yet: ${check.problems.join(' ')}`);
    return { name: files[0]!.name, plan: got.plan };
  }

  /** What the form says, checked, or an Error in words. */
  private async choices(): Promise<{ pilot: PilotSource; drone: DroneConfig; brought: Brought | null; count: number }> {
    const p = this.q<HTMLSelectElement>('#lab-pilot').value;
    if (p === 'file' && !this.pilotFile) throw new Error('Choose your pilot file first, or pick a built-in pilot.');
    const pilot: PilotSource = p === 'file' ? { kind: 'file', ...this.pilotFile! } : p === 'write' ? { kind: 'file', name: 'my-pilot.ts', code: this.q<HTMLTextAreaElement>('#lab-code').value } : { kind: 'built-in', id: p };
    const d = this.q<HTMLSelectElement>('#lab-drone').value;
    if (d === 'file' && !this.droneFile) throw new Error('Choose your drone file first, or pick a built-in drone.');
    const b = this.q<HTMLSelectElement>('#lab-building').value as BuildingChoice;
    let brought: Brought | null = null;
    if (b === 'file') {
      if (!this.buildingFile) throw new Error('Choose your floor plan first, or pick a built-in building.');
      brought = this.buildingFile;
    } else if (b === 'mine') {
      const plan = loadMyBuilding();
      if (!plan) throw new Error('The plan kept in this browser is gone. Load it again.');
      brought = { name: plan.id, plan };
    } else if (b === 'office') {
      const r = await fetch(`${import.meta.env.BASE_URL}buildings/office.geojson`);
      if (!r.ok) throw new Error('The sample office could not be loaded. Check the connection and try again.');
      brought = { ...(await this.readBuilding([{ name: 'office.geojson', bytes: new Uint8Array(await r.arrayBuffer()) }])), name: 'Sample office' };
    }
    const depth = this.q<HTMLInputElement>('input[name=depth]:checked').value as Depth;
    return { pilot, drone: d === 'file' ? this.droneFile! : DRONES[d]!, brought, count: DEPTHS[depth] };
  }

  private async fly(): Promise<void> {
    if (this.run) return;
    const error = this.q('#lab-form-error');
    error.textContent = '';
    const button = this.q<HTMLButtonElement>('#lab-run');
    button.disabled = true;
    window.__lab!.running = true;
    try {
      const { pilot, drone, brought, count } = await this.choices();
      const setup: FlySetup = { pilot, drone, ...(brought ? { plan: brought.plan } : {}) };
      const units = labUnits(count);
      const compare = this.q<HTMLInputElement>('#lab-compare').checked && !(pilot.kind === 'built-in' && pilot.id === REFERENCE_PILOT);
      const main = await this.runUnits(setup, units, count, compare ? 'Flying your pilot, 1 of 2' : 'Flying');
      const other = compare && !this.stopped ? await this.runUnits({ ...setup, pilot: { kind: 'built-in', id: REFERENCE_PILOT } }, units, count, 'Flying the comparison, 2 of 2') : null;
      const building: LabBuilding = brought ? { kind: 'brought', name: brought.name, plan: brought.plan, ...(brought.attribution ? { attribution: brought.attribution } : {}) } : { kind: 'generated' };
      const report = buildLabReport({
        frontierFly: version, subject: await this.subject(pilot, main.pilotName), drone, building, seconds: main.seconds, count, flown: main.flown, date: new Date().toISOString().slice(0, 10),
        ...(other && other.flown.length ? { reference: { subject: { kind: 'built-in', id: REFERENCE_PILOT, name: LAB_PILOTS[0]!.label }, flights: other.flown.map((f) => f.flight) } } : {}),
      });
      this.q('#lab-live').hidden = true;
      this.show(report, 'Your report. It lives only on this page until you save or share it.', pilot);
      const hash = await reportToHash(report);
      // The address becomes the report's link, so a reload keeps it.
      if (hash) history.replaceState(null, '', `${location.pathname}${location.search}#${hash}`);
      this.q('#lab-result').focus({ preventScroll: true });
      this.q('#lab-result').scrollIntoView({ behavior: 'smooth' });
    } catch (e) {
      const unit = e instanceof FlightError ? e.unit : undefined;
      error.textContent = `${(e as Error).message}${unit ? ` (${(CONDITION_LABELS[unit.condition] ?? '').toLowerCase()}, seed ${unit.seed})` : ''}`;
      error.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } finally {
      this.q('#lab-live').hidden = true;
      button.disabled = false;
      this.run = null;
      this.stopped = false;
      window.__lab!.running = false;
    }
  }

  private async subject(p: PilotSource, name: string): Promise<LabSubject> {
    if (p.kind === 'built-in') return { kind: 'built-in', id: p.id, name: LAB_PILOTS.find((x) => x.id === p.id)?.label ?? name };
    return { kind: 'file', id: p.name.slice(0, 120), name, ...(crypto.subtle ? { sha256: hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(p.code))) } : {}) };
  }

  /** Fly a list of flights with the live panel on. */
  private async runUnits(setup: FlySetup, units: LabUnit[], count: number, title: string): Promise<{ flown: Required<FlownFlight>[]; pilotName: string; seconds: number }> {
    const live = this.q('#lab-live');
    const base = units[0]!.seed;
    live.hidden = false;
    this.q('#lab-live-title').textContent = title;
    const progress = this.q<HTMLProgressElement>('#lab-progress');
    progress.max = units.length;
    progress.value = 0;
    const status = this.q('#lab-status');
    status.textContent = 'Starting the simulator…';
    this.q('#lab-live-grid').innerHTML = `<table class="lab-grid"><tbody>${CONDITIONS.map((c) => `<tr><th scope="row"><b>${c.label}</b></th><td class="lab-dots"><div>${Array.from({ length: count }, (_, i) => `<span class="lab-dot" data-r="none" data-unit="${c.id}:${base + i}"></span>`).join('')}</div></td></tr>`).join('')}</tbody></table>`;
    live.scrollIntoView({ block: 'start', behavior: 'smooth' });
    const t0 = performance.now();
    let crashed = 0;
    let lost = 0;
    this.run = flyAll(setup, units, ({ flight }, landed) => {
      if (flight.crashed) crashed++;
      else if (outcomeOf(flight) === 'lost') lost++;
      live.querySelector(`[data-unit="${unitKey(flight)}"]`)?.setAttribute('data-r', outcomeOf(flight));
      progress.value = landed;
      const left = ((performance.now() - t0) / 1000 / landed) * (units.length - landed);
      status.textContent = `${landed} of ${units.length} flights. ${crashed} crashed, ${lost} did not come back.${landed >= 5 && landed < units.length ? ` About ${left < 90 ? `${Math.max(1, Math.round(left))} s` : `${Math.round(left / 60)} min`} left.` : ''}`;
    });
    const out = await this.run.done;
    if (!out.flown.length) throw new Error('Stopped before any flight finished.');
    return out;
  }

  /** Whether this page can fly a report's flights again: a built-in pilot, or the file that was just tested. */
  private flyable(r: LabReport, pilot: PilotSource | null): PilotSource | null {
    if (pilot) return pilot;
    return r.subject.kind === 'built-in' && LAB_PILOTS.some((p) => p.id === r.subject.id) ? { kind: 'built-in', id: r.subject.id } : null;
  }

  private setupOf(r: LabReport, pilot: PilotSource): FlySetup {
    return { pilot, drone: r.drone, seconds: r.seconds, ...(r.seeds.key ? { key: r.seeds.key } : {}), ...(r.building.kind === 'brought' ? { plan: r.building.plan } : {}) };
  }

  private show(r: LabReport, source: string, pilot: PilotSource | null = null): void {
    this.player?.destroy();
    this.report = r;
    this.reportPilot = this.flyable(r, pilot);
    window.__lab!.report = r;
    const el = this.q('#lab-report');
    const canFly = this.reportPilot !== null;
    el.innerHTML = reportHtml(r, { canFly, guideUrl: GUIDE });
    this.q('#lab-source').textContent = source;
    this.q('#lab-tools').hidden = false;
    this.q('#lab-tool-status').textContent = '';
    this.q('#lab-again').hidden = !canFly || pilot !== null;
    const article = el.querySelector<HTMLElement>('.lab-report')!;
    this.player = article.querySelector('[data-player]')
      ? mountReplays(article, r, CONDITION_LABELS, canFly ? { fly: (condition, seed) => this.refly(r, { condition, seed }) } : {})
      : null;
    this.limitTools();
    // A report from a link carries no replays: fly the first failure again so there is something to watch.
    if (canFly && !r.replays.length && this.player) {
      const f = r.flights.find((x) => x.crashed) ?? r.flights.find((x) => !x.returned) ?? r.flights[0];
      if (f) void this.player.show(f.condition, f.seed);
    }
  }

  /** The controls that turn one condition up until the pilot crashes. */
  private limitTools(): void {
    const box = this.q('#lab-report').querySelector<HTMLElement>('[data-limit-tools]');
    const r = this.report;
    if (!box || !r) return;
    box.className = 'lab-limit-tools';
    const known = new Set(r.breaking?.map((p) => p.id));
    const first = (r.verdict.conditions.find((c) => c.grade !== 'pass' && dialById(c.id) && !known.has(c.id)) ?? DIALS.find((d) => !known.has(d.id)) ?? DIALS[0]!).id;
    box.innerHTML = `<label>Turn up <select id="lab-dial">${DIALS.map((d) => `<option value="${d.id}"${d.id === first ? ' selected' : ''}>${esc(d.label)}</option>`).join('')}</select></label>
      <label>Flights at each strength <select id="lab-dial-flights"><option value="30">30, a first look</option><option value="100" selected>100, surer</option></select></label>
      <button type="button" id="lab-dial-run">Find its limit</button><button type="button" id="lab-dial-stop" hidden>Stop</button>
      <p id="lab-dial-status" role="status">Up to 800 flights on this computer, usually a few minutes. <a href="./docs/breaking_points.html">How it works, and the built-in pilots' limits</a></p>`;
    this.q('#lab-dial-run').addEventListener('click', () => void this.findLimit());
    this.q('#lab-dial-stop').addEventListener('click', () => {
      this.stopped = true;
      this.run?.stop();
    });
  }

  private async findLimit(): Promise<void> {
    const r = this.report;
    const pilot = this.reportPilot;
    if (!r || !pilot || this.run) return;
    const dial = dialById(this.q<HTMLSelectElement>('#lab-dial').value)!;
    const options = { flights: Number(this.q<HTMLSelectElement>('#lab-dial-flights').value) };
    const status = this.q('#lab-dial-status');
    const controls = [...this.root.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('#lab-dial, #lab-dial-flights, #lab-dial-run, #lab-run, #lab-again')];
    for (const c of controls) c.disabled = true;
    this.q('#lab-dial-stop').hidden = false;
    window.__lab!.running = true;
    let said = '';
    try {
      const log = new Map<string, LabFlight>();
      let batch = asLabUnits(nextFlights([dial], log, options));
      let before = 0;
      let t0 = performance.now();
      status.textContent = 'Starting the simulator…';
      // A limit joins the report's own flights, so another version has to fly those the same way first.
      if (r.frontierFly !== version && !await this.fliesTheSame(r, pilot)) throw new Error(`This report was made with frontier-fly ${r.frontierFly}, and ${version} flies it differently. Run the test again to find its limits here.`);
      if (this.stopped) return void (said = 'Stopped before there was an answer.');
      this.run = flyAll(this.setupOf(r, pilot), batch, ({ flight }, landed, unit) => {
        landUnit(log, unit, flight);
        const done = landed - before;
        const left = ((performance.now() - t0) / 1000 / done) * (batch.length - done);
        status.textContent = batch.length < options.flights
          ? `Looking for where it starts to crash: trying ${levelWords(dial, unit.level!)}.`
          : `Measuring: ${done} of ${batch.length} flights.${done >= 10 && done < batch.length ? ` About ${left < 90 ? `${Math.max(1, Math.round(left))} s` : `${Math.round(left / 60)} min`} left.` : ''}`;
      }, poolSize(options.flights), undefined, () => {
        before += batch.length;
        t0 = performance.now();
        return (batch = asLabUnits(nextFlights([dial], log, options)));
      });
      await this.run.done;
      const point = breakingPoint(dial, log, options);
      if (this.report !== r) return;
      if (!point) said = 'Stopped before there was an answer.';
      else {
        said = `${point.label}: ${limitWords(point)}.`;
        await this.addLimit(r, point);
      }
    } catch (e) {
      said = (e as Error).message;
    } finally {
      this.run = null;
      this.stopped = false;
      window.__lab!.running = false;
      for (const c of controls) c.disabled = false;
      const stop = this.root.querySelector<HTMLElement>('#lab-dial-stop');
      if (stop) stop.hidden = true;
      const line = this.root.querySelector('#lab-dial-status');
      if (line && said) line.textContent = said;
    }
  }

  /** Whether this version flies one flight of each condition exactly as the report has it. */
  private async fliesTheSame(r: LabReport, pilot: PilotSource): Promise<boolean> {
    const sample = CONDITIONS.flatMap((c) => r.flights.find((f) => f.condition === c.id) ?? []);
    this.run = flyAll(this.setupOf(r, pilot), sample.map((f) => ({ condition: f.condition, seed: f.seed })), () => {}, poolSize(sample.length));
    const { flown } = await this.run.done;
    const recorded = new Map(sample.map((f) => [unitKey(f), JSON.stringify(f)]));
    return flown.every(({ flight }) => recorded.get(unitKey(flight)) === JSON.stringify(flight));
  }

  /** Put a limit into the report on show, in the test's order, and redraw only that part of it. */
  private async addLimit(r: LabReport, point: BreakingPoint): Promise<void> {
    const points = DIALS.flatMap((d) => (d.id === point.id ? [point] : (r.breaking?.filter((p) => p.id === d.id) ?? [])));
    this.report = { ...r, breaking: points };
    window.__lab!.report = this.report;
    this.q('#lab-report').querySelector('[data-limits]')!.innerHTML = limitsHtml(points, true);
    this.limitTools();
    const hash = await reportToHash(this.report);
    if (hash) history.replaceState(null, '', `${location.pathname}${location.search}#${hash}`);
  }

  private async refly(r: LabReport, unit: LabUnit): Promise<Required<FlownFlight>> {
    const [flown] = (await flyAll(this.setupOf(r, this.reportPilot!), [unit]).done).flown;
    const recorded = r.flights.find((f) => unitKey(f) === unitKey(unit))!;
    if (JSON.stringify(flown!.flight) !== JSON.stringify(recorded)) throw new Error(r.frontierFly === version ? 'it came out differently from the report.' : `the report was made with frontier-fly ${r.frontierFly} and this is ${version}.`);
    return flown!;
  }

  /** Fly every flight of the report again and say whether it holds. */
  private async check(): Promise<void> {
    const r = this.report;
    if (!r || !this.reportPilot || this.run) return;
    const status = this.q('#lab-tool-status');
    const again = this.q<HTMLButtonElement>('#lab-again');
    again.disabled = true;
    window.__lab!.running = true;
    try {
      const recorded = new Map(r.flights.map((f) => [unitKey(f), JSON.stringify(f)]));
      let same = 0;
      this.run = flyAll(this.setupOf(r, this.reportPilot), r.flights.map((f) => ({ condition: f.condition, seed: f.seed })), ({ flight }, landed) => {
        if (recorded.get(unitKey(flight)) === JSON.stringify(flight)) same++;
        status.textContent = `Flying it again: ${landed} of ${r.flights.length}…`;
      });
      await this.run.done;
      status.textContent = same === r.flights.length
        ? `Checked: all ${same} flights came out exactly as the report says.${r.breaking?.length ? ' Its breaking points were not flown again.' : ''}`
        : `${r.flights.length - same} of ${r.flights.length} flights came out differently from the report.${r.frontierFly === version ? ' Do not rely on it.' : ` It was made with frontier-fly ${r.frontierFly}; this is ${version}.`}`;
    } catch (e) {
      status.textContent = (e as Error).message;
    } finally {
      this.run = null;
      again.disabled = false;
      window.__lab!.running = false;
    }
  }

  private async openLink(): Promise<boolean> {
    try {
      const r = await reportFromHash(location.hash);
      if (!r) return false;
      this.show(r, 'Opened from a link. The verdict was worked out again from its flights.');
      this.q('#lab-result').scrollIntoView();
      return true;
    } catch (e) {
      this.q('#lab-open-error').textContent = (e as Error).message;
      this.q('#lab-open-error').scrollIntoView({ block: 'center' });
      return false;
    }
  }

  /** A report this site publishes, such as `?report=blind/round-1/yamauchi` from the results page. */
  private async openHosted(): Promise<boolean> {
    const name = new URLSearchParams(location.search).get('report');
    if (name === null) return false;
    try {
      if (!HOSTED_REPORT.test(name)) throw new Error('That is not the name of a report on this site.');
      const r = await fetch(`${import.meta.env.BASE_URL}${name}.json`);
      if (!r.ok) throw new Error('This site has no report with that name.');
      this.show(parseLabReport(await r.text()), 'A published blind test report. The verdict was worked out again from its flights.');
      this.q('#lab-result').scrollIntoView();
      return true;
    } catch (e) {
      this.q('#lab-open-error').textContent = (e as Error).message;
      this.q('#lab-open-error').scrollIntoView({ block: 'center' });
      return false;
    }
  }

  private async openExample(): Promise<void> {
    try {
      const r = await fetch(`${import.meta.env.BASE_URL}lab/example.json`);
      if (!r.ok || this.report) return;
      const report = parseLabReport(await r.text());
      if (!this.report) this.show(report, 'An example: a published pilot from 1997, put through the standard test beside our view-first planner. Most of our planner’s crashes here are in one hard building; it does better in the 30 buildings of the blind test, under Results. Run your own above.');
    } catch {
      /* the page works without its example */
    }
  }

  private async copyLink(): Promise<void> {
    const status = this.q('#lab-tool-status');
    if (!this.report) return;
    const hash = await reportToHash(this.report);
    if (!hash) {
      status.textContent = 'This report is too big for a link. Download it and send the file.';
      return;
    }
    const url = `${location.origin}${location.pathname}#${hash}`;
    try {
      await navigator.clipboard.writeText(url);
      status.textContent = `Link copied. It holds the whole report${this.report.subject.kind === 'file' ? ', but not your pilot’s code, so others can read it and not fly it again' : ''}.`;
    } catch {
      history.replaceState(null, '', `#${hash}`);
      status.textContent = 'This browser would not copy it. The address bar now holds the link.';
    }
  }

  private fileName(): string {
    return `crash-test-${this.report!.subject.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`;
  }

  private download(name: string, text: string, type: string): void {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
