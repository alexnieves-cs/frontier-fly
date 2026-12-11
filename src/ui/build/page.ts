// Bring your own building: load a floor plan (GeoJSON, DXF, a ROS occupancy map) or draw one, see the building
// the simulator makes of it and whether every room can be reached, and fly it in the 3D sim. Everything runs in
// the browser through the same importer as the CLI and the Python package (src/plans/import).
import { checkBuilding, importBuilding, planToGeoJson, type BuildingCheck, type BuildingFile, type ImportedBuilding } from '../../plans/import';
import { CELL } from '../../shared/constants';
import { REPO_URL, siteFooter, siteHeader } from '../siteNav';
import { PlanEditor, type Tool } from './editor';
import { MY_BUILDING_PLAN, saveMyBuilding } from './stored';

declare global {
  interface Window {
    __build?: { ready: boolean; busy: boolean; result: { ok: boolean; rooms: number; problems: string[]; warnings: string[] } | null; load(files: BuildingFile[]): Promise<void> };
  }
}

const SAMPLES = [
  { label: 'Office (GeoJSON)', files: ['office.geojson'] },
  { label: 'Office (DXF drawing)', files: ['office.dxf'] },
  { label: 'Office (robot map)', files: ['office-map.yaml', 'office-map.pgm'] },
] as const;

const ROOM_COLOURS = ['#2a6f8f', '#3b7d5c', '#7a5c2e', '#5d4a8a', '#8a3f55', '#2f6a6a', '#6b6b2a', '#4a5d8a'];

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function startBuild(root: HTMLElement): void {
  new BuildPage(root).start();
}

class BuildPage {
  private editor!: PlanEditor;
  private current: { imported: ImportedBuilding; check: BuildingCheck } | null = null;
  private busy = false;

  constructor(private readonly root: HTMLElement) {}

  private q<T extends HTMLElement>(sel: string): T {
    return this.root.querySelector(sel) as T;
  }

  start(): void {
    this.root.className = 'build';
    this.root.innerHTML = this.markup();
    this.editor = new PlanEditor(this.q<HTMLCanvasElement>('#build-draw'));
    this.bind();
    window.__build = { ready: false, busy: false, result: null, load: (files) => this.run(files, 'your file') };
    void this.sample(0).finally(() => {
      window.__build!.ready = true;
      this.root.dataset.ready = '1';
    });
  }

  private markup(): string {
    return `${siteHeader('build', { page: 'Your building' })}
    <main class="build-main">
      <p class="build-kicker">Bring your own building</p>
      <h2 class="build-title">Fly the search drone through your own floor plan</h2>
      <p class="build-lede">Load a plan from a GIS or indoor-mapping tool (GeoJSON), a CAD drawing (DXF) or a robot's occupancy map (a ROS <code>map.yaml</code> with its PGM or PNG), or draw one below. The page turns it into a building, checks that every room can be reached, and flies it. Nothing leaves your browser.</p>
      <div class="build-grid">
        <section class="build-card" aria-labelledby="build-in">
          <h3 id="build-in">1. Bring a plan</h3>
          <label class="build-drop" id="build-drop">
            <input type="file" id="build-file" multiple accept=".geojson,.json,.dxf,.yaml,.yml,.pgm,.png" />
            <span><b>Choose files</b> or drop them here</span>
            <small>.geojson · .dxf · map .yaml with its .pgm or .png · plan .json</small>
          </label>
          <p class="build-label">Or try a sample</p>
          <div class="build-buttons" id="build-samples">${SAMPLES.map((s, i) => `<button type="button" data-sample="${i}">${s.label}</button>`).join('')}</div>
          <p class="build-label">Or draw one</p>
          <div class="build-buttons" role="toolbar" aria-label="Drawing tools">
            <button type="button" data-tool="wall" aria-pressed="true">Wall</button>
            <button type="button" data-tool="door" aria-pressed="false">Door</button>
            <button type="button" data-tool="erase" aria-pressed="false">Erase</button>
            <button type="button" id="build-undo">Undo</button>
            <button type="button" id="build-clear">Clear</button>
          </div>
          <canvas id="build-draw" class="build-canvas" width="800" height="560" role="img" aria-label="Floor plan drawing area, 20 by 14 metres. Drag to draw a wall; with the Door tool, click a wall to put a door in it."></canvas>
          <p class="build-hint">Drag to draw walls (they snap to a 0.5 m grid and to the axes). Click a wall with Door to open a 1 m doorway. Close the outside walls: the drone searches what they enclose.</p>
          <button type="button" class="build-cta" id="build-use">Use this drawing</button>
        </section>
        <section class="build-card" aria-labelledby="build-out">
          <h3 id="build-out">2. Check and fly it</h3>
          <canvas id="build-preview" class="build-canvas preview" width="800" height="560" role="img" aria-label="The building the simulator made of the plan"></canvas>
          <div class="build-legend" aria-hidden="true"><span><i class="sw wall"></i>wall</span><span><i class="sw room"></i>room</span><span><i class="sw door"></i>door</span><span><i class="sw start"></i>start</span></div>
          <p class="build-status" id="build-status" role="status" aria-live="polite">Loading the sample office…</p>
          <ul class="build-notes" id="build-notes"></ul>
          <div class="build-buttons">
            <a class="build-cta" id="build-fly" href="./sim.html?plan=${MY_BUILDING_PLAN}" aria-disabled="true">Fly it in 3D</a>
            <button type="button" id="build-geojson" disabled>Download GeoJSON</button>
            <button type="button" id="build-json" disabled>Download plan JSON</button>
          </div>
          <p class="build-hint">The same import runs headless: <code>frontier-fly fly your-plan.dxf</code> on the command line, or <code>frontierfly.building.fly("your-plan.dxf")</code> in Python. <a href="${REPO_URL}/blob/main/docs/BUILDINGS.md" rel="noopener">How to prepare a plan</a></p>
        </section>
      </div>
    </main>
    ${siteFooter()}`;
  }

  private bind(): void {
    const input = this.q<HTMLInputElement>('#build-file');
    input.addEventListener('change', () => {
      if (input.files?.length) void this.loadFiles([...input.files]);
      input.value = '';
    });
    const drop = this.q('#build-drop');
    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('over');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      const files = e.dataTransfer?.files;
      if (files?.length) void this.loadFiles([...files]);
    });
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-sample]')) b.addEventListener('click', () => void this.sample(Number(b.dataset.sample)));
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
      b.addEventListener('click', () => {
        this.editor.tool = b.dataset.tool as Tool;
        for (const o of this.root.querySelectorAll<HTMLButtonElement>('[data-tool]')) o.setAttribute('aria-pressed', String(o === b));
      });
    }
    this.q('#build-undo').addEventListener('click', () => this.editor.undo());
    this.q('#build-clear').addEventListener('click', () => this.editor.clear());
    this.q('#build-use').addEventListener('click', () => void this.run([{ name: 'my-drawing.geojson', bytes: new TextEncoder().encode(this.editor.geojson()) }], 'your drawing'));
    this.q('#build-fly').addEventListener('click', (e) => {
      if (!this.current?.check.ok || !saveMyBuilding(this.current.imported.plan)) {
        e.preventDefault();
        if (this.current?.check.ok) this.status('This browser would not keep the plan (storage is full or blocked), so the sim cannot open it.', 'bad');
      }
    });
    this.q('#build-geojson').addEventListener('click', () => this.current && this.download(`${this.current.imported.plan.id}.geojson`, planToGeoJson(this.current.imported.plan)));
    this.q('#build-json').addEventListener('click', () => this.current && this.download(`${this.current.imported.plan.id}.json`, `${JSON.stringify(this.current.imported.plan)}\n`));
  }

  private async loadFiles(list: File[]): Promise<void> {
    const files = await Promise.all(list.slice(0, 4).map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
    await this.run(files, files.map((f) => f.name).join(' + '));
  }

  private async sample(i: number): Promise<void> {
    const s = SAMPLES[i]!;
    try {
      const files = await Promise.all(
        s.files.map(async (name) => {
          const r = await fetch(`${import.meta.env.BASE_URL}buildings/${name}`);
          if (!r.ok) throw new Error(`could not load the sample ${name}`);
          return { name, bytes: new Uint8Array(await r.arrayBuffer()) };
        }),
      );
      await this.run(files, `the sample ${s.label.toLowerCase()}`);
    } catch (e) {
      this.status((e as Error).message, 'bad');
    }
  }

  private status(text: string, tone: 'ok' | 'bad' | 'busy'): void {
    const el = this.q('#build-status');
    el.textContent = text;
    el.dataset.tone = tone;
  }

  private async run(files: BuildingFile[], what: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    window.__build!.busy = true;
    this.status(`Reading ${what}…`, 'busy');
    const notes = this.q('#build-notes');
    notes.innerHTML = '';
    try {
      const imported = await importBuilding(files);
      const check = checkBuilding(imported.plan);
      this.current = { imported, check };
      const s = check.summary;
      const items = [...check.problems.map((p) => `<li class="bad">${esc(p)}</li>`), ...imported.warnings.map((w) => `<li>${esc(w)}</li>`)];
      notes.innerHTML = items.join('');
      if (check.ok && s) {
        this.status(`${s.rooms} rooms, ${s.planSize[0].toFixed(1)} × ${s.planSize[1].toFixed(1)} m. Every room can be reached${s.entrance ? '; the drone starts at the entrance' : '; no entrance found, so the drone starts in the largest room'}.`, 'ok');
      } else this.status(`${what[0]!.toUpperCase()}${what.slice(1)} cannot be flown yet.`, 'bad');
      window.__build!.result = { ok: check.ok, rooms: s?.rooms ?? 0, problems: check.problems, warnings: imported.warnings };
      this.preview(check);
    } catch (e) {
      this.current = null;
      const issues = (e as { issues?: string[] }).issues ?? [(e as Error).message];
      this.status(`Could not read ${what}.`, 'bad');
      notes.innerHTML = issues.map((p) => `<li class="bad">${esc(p)}</li>`).join('');
      window.__build!.result = { ok: false, rooms: 0, problems: issues, warnings: [] };
      this.preview(null);
    } finally {
      const ok = this.current?.check.ok ?? false;
      this.q('#build-fly').setAttribute('aria-disabled', String(!ok));
      this.q<HTMLButtonElement>('#build-geojson').disabled = !this.current;
      this.q<HTMLButtonElement>('#build-json').disabled = !this.current;
      this.busy = false;
      window.__build!.busy = false;
    }
  }

  /** The simulator's grid: walls, rooms (each its own colour), door cells and the start. */
  private preview(check: BuildingCheck | null): void {
    const c = this.q<HTMLCanvasElement>('#build-preview');
    const g = c.getContext('2d');
    if (!g) return;
    g.fillStyle = '#05080b';
    g.fillRect(0, 0, c.width, c.height);
    const spec = check?.converted?.spec;
    if (!spec) return;
    const f = spec.floors[0]!;
    const k = Math.min(c.width / f.w, c.height / f.d);
    const ox = (c.width - f.w * k) / 2;
    const oy = (c.height - f.d * k) / 2;
    const roomOf = new Int16Array(f.w * f.d).fill(-1);
    f.rooms.forEach((r, i) => {
      for (let z = r.z; z < r.z + r.d; z++) for (let x = r.x; x < r.x + r.w; x++) roomOf[z * f.w + x] = i;
    });
    for (let z = 0; z < f.d; z++) {
      for (let x = 0; x < f.w; x++) {
        const i = z * f.w + x;
        const cell = f.cells[i];
        g.fillStyle = cell === CELL.WALL ? '#c9d6de' : cell === CELL.DOOR ? '#56e0ff' : roomOf[i]! >= 0 ? ROOM_COLOURS[roomOf[i]! % ROOM_COLOURS.length]! : '#1d3442';
        // Plan y (the grid's z) grows up the screen.
        g.fillRect(ox + x * k, oy + (f.d - 1 - z) * k, Math.ceil(k), Math.ceil(k));
      }
    }
    g.strokeStyle = 'rgba(5,8,11,0.5)';
    g.lineWidth = 1;
    for (let x = 0; x <= f.w; x++) {
      g.beginPath();
      g.moveTo(ox + x * k, oy);
      g.lineTo(ox + x * k, oy + f.d * k);
      g.stroke();
    }
    for (let z = 0; z <= f.d; z++) {
      g.beginPath();
      g.moveTo(ox, oy + z * k);
      g.lineTo(ox + f.w * k, oy + z * k);
      g.stroke();
    }
    const [sx, sy] = spec.spawn;
    g.fillStyle = '#ffd166';
    g.beginPath();
    g.arc(ox + (sx / spec.cellSize) * k, oy + (f.d - sy / spec.cellSize) * k, Math.max(4, k * 0.3), 0, Math.PI * 2);
    g.fill();
  }

  private download(name: string, text: string): void {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
