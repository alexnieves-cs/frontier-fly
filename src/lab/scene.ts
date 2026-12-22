/** A building as a replay draws it: whole-centimetre rectangles seen from above. */
import type { BuildingSpec } from '../shared/types';
import { buildingBoxes } from '../formats/flightLogs';

export interface LabScene {
  /** The seed that generated the building; left out when every flight is in the one building a person brought. */
  seed?: number;
  /** Extent, cm. */
  w: number;
  d: number;
  /** Centre x, y, size x, y (cm), turn (hundredths of a radian) and kind: 0 wall, 1 furniture. */
  boxes: number[][];
}

export function labScene(spec: BuildingSpec, seed?: number): LabScene {
  const f = spec.floors[0]!;
  const cm = (v: number) => Math.round(v * 100) || 0;
  const furniture = spec.furniture?.boxes.length ?? 0;
  const all = buildingBoxes({ ...spec, floors: [f] });
  const from = all.length - furniture;
  return {
    ...(seed === undefined ? {} : { seed }), w: cm(f.w * spec.cellSize), d: cm(f.d * spec.cellSize),
    boxes: all.map((b, i) => [cm(b.center[0]), cm(b.center[1]), cm(b.size[0]), cm(b.size[1]), cm(b.yaw ?? 0), i >= from ? 1 : 0]),
  };
}
