/**
 * Bring your own building: read a floor plan from a GeoJSON file, an ASCII DXF, a ROS occupancy map (map.yaml
 * plus its PGM or PNG) or a plan record, turn it into a building the simulator flies, and check that every room
 * can be reached at flight altitude. The site (build.html), the CLI (`frontier-fly import`, `frontier-fly fly`)
 * and the Python package (`FrontierFlyEnv(building=...)`) all go through importBuilding and checkBuilding.
 * docs/BUILDINGS.md describes each format.
 */
import { computeFlightMap, isFullyReachable } from '../../gen/validate';
import type { BuildingSpec, EpisodeConfig } from '../../shared/types';
import { defaultEpisodeConfig, policyEpisodeLimits } from '../../sim/env';
import { lightingPreset, type LightingPreset } from '../../sim/lighting';
import { planToBuilding, type ConvertedPlan } from '../convert';
import { PLAN_STAGE } from '../index';
import type { PlanRecord } from '../types';
import { planRecordIssues } from '../validate';
import { dxfToSketch } from './dxf';
import { geojsonToSketch } from './geojson';
import { decodePgm, decodePng, gridToSketch, imageToGrid, isPgm, isPng, parseMapYaml } from './occupancy';
import { ImportError, sketchToPlan, type Sketch } from './sketch';

export { ImportError } from './sketch';
export { planToGeoJson } from './geojson';

export const BUILDING_FORMATS = ['geojson', 'dxf', 'occupancy', 'plan'] as const;
export type BuildingFormat = (typeof BUILDING_FORMATS)[number];

/** A file as read from disk or picked in a browser. */
export interface BuildingFile {
  name: string;
  bytes: Uint8Array;
}

export interface ImportOptions {
  /** The format, when the file name and content do not make it clear. */
  format?: BuildingFormat;
  /** The plan's id (and so its building seed); default: from the file name. */
  id?: string;
  /** Narrowest gap (m) read as a corridor rather than a doorway when rooms are found. Default 0.9. */
  doorWidth?: number;
  /** Metres per pixel of an occupancy image given without its map.yaml. Default 0.05. */
  resolution?: number;
}

export interface ImportedBuilding {
  format: BuildingFormat;
  plan: PlanRecord;
  /** What the importer had to guess or leave out, for the person to check. */
  warnings: string[];
}

/** Largest file read (bytes). */
export const MAX_BUILDING_FILE_BYTES = 64 * 1024 * 1024;

const ext = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
const text = (f: BuildingFile) => new TextDecoder('utf-8', { fatal: false }).decode(f.bytes).replace(/^﻿/, '');

/** A plan id from a file name: its base name, lower case, letters, digits and dashes. */
export function idFromName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/\.[^.]*$/, '');
  const id = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `mine-${id || 'building'}`;
}

/** Which format a file is, from its name and first bytes; null when it is none of them. */
export function detectFormat(file: BuildingFile): BuildingFormat | null {
  const e = ext(file.name);
  if (e === 'dxf') return 'dxf';
  if (e === 'geojson') return 'geojson';
  if (e === 'yaml' || e === 'yml' || e === 'pgm' || isPng(file.bytes) || isPgm(file.bytes)) return 'occupancy';
  const head = new TextDecoder().decode(file.bytes.subarray(0, 4096)).replace(/^﻿/, '').trimStart();
  if (head.startsWith('{')) {
    if (/"type"\s*:\s*"(FeatureCollection|Feature)"/.test(head)) return 'geojson';
    if (/"areas"\s*:/.test(head) || /"walls"\s*:/.test(head)) return 'plan';
    return 'geojson';
  }
  if (/^0\s*\r?\n\s*SECTION/.test(head)) return 'dxf';
  if (/^\s*(image|resolution)\s*:/m.test(head)) return 'occupancy';
  return null;
}

/**
 * Read a floor plan into a plan record. `files` is one file, or a map.yaml and the image it names. Throws an
 * ImportError whose `issues` say, in plain words, what was wrong and what to do.
 */
export async function importBuilding(files: BuildingFile | BuildingFile[], opts: ImportOptions = {}): Promise<ImportedBuilding> {
  const list = Array.isArray(files) ? files : [files];
  if (list.length === 0) throw new ImportError('no file given');
  for (const f of list) if (f.bytes.length > MAX_BUILDING_FILE_BYTES) throw new ImportError(`${f.name} is larger than 64 MB`);
  const yaml = list.find((f) => ['yaml', 'yml'].includes(ext(f.name)));
  const main = yaml ?? list[0]!;
  const format = opts.format ?? detectFormat(main);
  if (!format) throw new ImportError(`cannot tell what ${main.name} is`, [`cannot tell what ${main.name} is`, 'import a .geojson, .dxf, ROS map (.yaml with its .pgm or .png) or plan .json file']);
  const id = opts.id ?? idFromName(main.name);
  const warnings: string[] = [];
  const doorWidth = opts.doorWidth ?? 0.9;
  if (!(doorWidth >= 0.5 && doorWidth <= 3)) throw new ImportError('door width must be between 0.5 and 3 m');
  let sketch: Sketch;
  if (format === 'plan') {
    let raw: unknown;
    try {
      raw = JSON.parse(text(main));
    } catch (e) {
      throw new ImportError(`the file is not valid JSON: ${(e as Error).message}`);
    }
    const issues = planRecordIssues(raw);
    if (issues.length) throw new ImportError(`not a plan record: ${issues[0]}`, issues);
    return { format, plan: { ...(raw as PlanRecord), id: opts.id ?? (raw as PlanRecord).id }, warnings };
  } else if (format === 'geojson') {
    sketch = geojsonToSketch(text(main), warnings);
  } else if (format === 'dxf') {
    sketch = dxfToSketch(text(main), warnings);
  } else {
    let image: BuildingFile | undefined;
    let map = { resolution: opts.resolution ?? 0.05, origin: [0, 0, 0] as [number, number, number], negate: false, occupiedThresh: 0.65, freeThresh: 0.196 };
    if (yaml) {
      const parsed = parseMapYaml(text(yaml));
      map = parsed;
      const want = parsed.image.split(/[\\/]/).pop()!;
      image = list.find((f) => f !== yaml && f.name.split(/[\\/]/).pop() === want) ?? list.find((f) => f !== yaml);
      if (!image) throw new ImportError(`map.yaml names ${want}, which was not given`, [`map.yaml names the image ${want}, which was not given`, 'pass the image too (pick both files, or keep it next to the .yaml)']);
    } else {
      image = main;
      if (opts.resolution === undefined) warnings.push('no map.yaml: read the image at 5 cm per pixel (dark = wall, light = free)');
    }
    const img = isPng(image.bytes) ? await decodePng(image.bytes) : isPgm(image.bytes) ? decodePgm(image.bytes) : null;
    if (!img) throw new ImportError(`${image.name} is not a PGM or PNG image`);
    sketch = gridToSketch(imageToGrid(img, map), doorWidth, warnings);
  }
  const plan = sketchToPlan(sketch, { id, format, file: main.name, doorWidth }, warnings);
  return { format, plan, warnings };
}

export interface BuildingSummary {
  /** Rooms the simulator lists, and rooms of the plan too small or narrow to list. */
  rooms: number;
  droppedRooms: number;
  /** Plan size (m) and simulator grid (1 m cells, border included). */
  planSize: [number, number];
  gridSize: [number, number];
  /** Door cells joining two rooms; whether a door to the outside was found (the drone starts there). */
  doors: number;
  entrance: boolean;
  /** Walkable cells, and the 0.5 m flight-altitude voxels the coverage score counts. */
  walkableCells: number;
  reachableVoxels: number;
}

export interface BuildingCheck {
  /** True when the plan converts and every free voxel can be reached from the start. */
  ok: boolean;
  problems: string[];
  converted: ConvertedPlan | null;
  summary: BuildingSummary | null;
}

/**
 * Convert a plan record and check it can be flown: it converts, and every free voxel at flight altitude is
 * reachable from the start (src/gen/validate.ts, the check every generated building passes). The converter
 * closes off pockets the drone cannot reach (a closet behind a missing door), so the count of rooms tells
 * whether something was lost.
 */
export function checkBuilding(plan: PlanRecord, opts: { furniture?: boolean } = {}): BuildingCheck {
  const issues = planRecordIssues(plan);
  if (issues.length) return { ok: false, problems: issues, converted: null, summary: null };
  const converted = planToBuilding(plan, opts);
  if (!converted) {
    return {
      ok: false,
      problems: ['the plan does not convert: no room is at least 2 m² and 1 m wide, or the rooms are not joined to where the drone starts (look for doors drawn as walls)'],
      converted: null,
      summary: null,
    };
  }
  const spec = converted.spec;
  const reachable = isFullyReachable(spec, computeFlightMap(spec));
  const rooms = spec.floors.reduce((n, f) => n + f.rooms.length, 0);
  return {
    ok: reachable,
    problems: reachable ? [] : ['some free space cannot be reached at flight altitude from the start (furniture may block a narrow passage)'],
    converted,
    summary: {
      rooms,
      droppedRooms: converted.droppedAreas,
      planSize: [round2(converted.planSize[0]), round2(converted.planSize[1])],
      gridSize: converted.gridSize,
      doors: converted.doors,
      entrance: converted.entrance,
      walkableCells: converted.walkableCells,
      reachableVoxels: spec.reachableVoxels,
    },
  };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Lighting a flight in an imported building may use. */
export type BuildingLighting = LightingPreset;

/**
 * An episode in an imported building, set up as the real-plan flights are (stage-3 limits, kinematic
 * dynamics): the same shape as planEpisodeSetup. `seed` draws the lighting and sensor noise.
 */
export function buildingEpisodeSetup(spec: BuildingSpec, seed: number, lighting: LightingPreset = 'day'): { spec: BuildingSpec; envSeed: number; cfg: EpisodeConfig & { maxSteps: number } } {
  const nRooms = spec.floors.reduce((n, floor) => n + floor.rooms.length, 0);
  const cfg = defaultEpisodeConfig(PLAN_STAGE, nRooms);
  Object.assign(cfg, policyEpisodeLimits(PLAN_STAGE));
  cfg.dynamics = 'kinematic';
  cfg.lighting = lightingPreset(lighting, nRooms);
  return { spec, envSeed: seed >>> 0, cfg: cfg as EpisodeConfig & { maxSteps: number } };
}
