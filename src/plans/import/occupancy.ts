/**
 * Occupancy-grid maps in the ROS map_server format (docs/BUILDINGS.md): a map.yaml naming an image, its
 * resolution (m per pixel) and thresholds, and the image itself (PGM or PNG, dark = occupied, light = free,
 * grey = unknown). This is what SLAM tools such as slam_toolbox, Cartographer and GMapping save, so a building a
 * robot has mapped can be flown here. The map is turned to line its walls up with the axes, cleaned of scan
 * specks, split into rooms and traced into the vector plan the converter reads.
 */
import { downsample, findDoorways, FREE, type Grid, OUTSIDE, removeSpeckles, rotateGrid, segmentRooms, simplifyRing, traceRegion, WALL, wallRectangles, wallRotation, MAX_GRID_PIXELS } from './raster';
import { ImportError, type Sketch } from './sketch';

/** map_server's settings (defaults as map_saver writes them). */
export interface MapYaml {
  image: string;
  resolution: number;
  origin: [number, number, number];
  negate: boolean;
  occupiedThresh: number;
  freeThresh: number;
  mode: 'trinary' | 'scale' | 'raw';
}

/** A decoded image: one grey value (0..255) and one alpha (0..255) per pixel, row 0 at the top. */
export interface GreyImage {
  width: number;
  height: number;
  grey: Uint8Array;
  alpha: Uint8Array | null;
}

/** Largest image read (pixels): a 5000 × 5000 map at 5 cm is a 250 m square. */
const MAX_IMAGE_PIXELS = 25_000_000;

/** Read map.yaml. Only the flat keys map_server uses; anything else is ignored. */
export function parseMapYaml(text: string): MapYaml {
  const get = (key: string): string | undefined => {
    const m = new RegExp(`^\\s*${key}\\s*:\\s*(.+?)\\s*(#.*)?$`, 'm').exec(text);
    return m ? m[1]!.replace(/^["']|["']$/g, '') : undefined;
  };
  const number = (key: string, fallback: number): number => {
    const v = get(key);
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new ImportError(`map.yaml: ${key} is not a number`);
    return n;
  };
  const image = get('image');
  if (!image) throw new ImportError('map.yaml does not name its image (the "image:" key)');
  const resolution = number('resolution', NaN);
  if (!(resolution > 0.001 && resolution <= 1)) throw new ImportError('map.yaml: resolution must be metres per pixel, between 0.001 and 1');
  const originText = get('origin') ?? '[0, 0, 0]';
  const origin = originText
    .replace(/[[\]]/g, '')
    .split(',')
    .map((v) => Number(v.trim()));
  const mode = (get('mode') ?? 'trinary') as MapYaml['mode'];
  const negate = (get('negate') ?? '0').trim();
  return {
    image,
    resolution,
    origin: [origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0].map((v) => (Number.isFinite(v) ? v : 0)) as [number, number, number],
    negate: negate === '1' || negate.toLowerCase() === 'true',
    occupiedThresh: number('occupied_thresh', 0.65),
    freeThresh: number('free_thresh', 0.196),
    mode: mode === 'scale' || mode === 'raw' ? mode : 'trinary',
  };
}

/** Decode a PGM (P2 or P5, 8 or 16 bit). */
export function decodePgm(bytes: Uint8Array): GreyImage {
  let pos = 0;
  const token = (): string => {
    // Skip whitespace and comments.
    for (;;) {
      while (pos < bytes.length && /\s/.test(String.fromCharCode(bytes[pos]!))) pos += 1;
      if (bytes[pos] === 0x23) while (pos < bytes.length && bytes[pos] !== 0x0a) pos += 1;
      else break;
    }
    let s = '';
    while (pos < bytes.length && !/\s/.test(String.fromCharCode(bytes[pos]!)) && s.length < 16) s += String.fromCharCode(bytes[pos++]!);
    return s;
  };
  const magic = token();
  if (magic !== 'P5' && magic !== 'P2') throw new ImportError('the image is not a PGM (P2 or P5)');
  const width = Number(token());
  const height = Number(token());
  const max = Number(token());
  if (!(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0)) throw new ImportError('the PGM has no valid size');
  if (width * height > MAX_IMAGE_PIXELS) throw new ImportError(`the map is ${width} × ${height} pixels, more than ${MAX_IMAGE_PIXELS}`);
  if (!(Number.isInteger(max) && max > 0 && max < 65536)) throw new ImportError('the PGM has no valid maximum value');
  const grey = new Uint8Array(width * height);
  if (magic === 'P5') {
    pos += 1; // the single whitespace after the header
    const wide = max > 255;
    const need = width * height * (wide ? 2 : 1);
    if (bytes.length - pos < need) throw new ImportError('the PGM is cut short');
    for (let i = 0; i < width * height; i++) {
      const v = wide ? (bytes[pos + 2 * i]! << 8) | bytes[pos + 2 * i + 1]! : bytes[pos + i]!;
      grey[i] = Math.round((v * 255) / max);
    }
  } else {
    for (let i = 0; i < width * height; i++) {
      const t = token();
      if (t === '') throw new ImportError('the PGM is cut short');
      grey[i] = Math.round((Math.min(max, Number(t) || 0) * 255) / max);
    }
  }
  return { width, height, grey, alpha: null };
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Decode a PNG (any colour type, 1 to 16 bit, not interlaced) to grey and alpha. */
export async function decodePng(bytes: Uint8Array): Promise<GreyImage> {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 33 || sig.some((b, i) => bytes[i] !== b)) throw new ImportError('the image is not a PNG');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let color = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (pos + 8 <= bytes.length) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    const body = bytes.subarray(pos + 8, pos + 8 + len);
    if (body.length < len) throw new ImportError('the PNG is cut short');
    if (type === 'IHDR') {
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      depth = body[8]!;
      color = body[9]!;
      if (body[12] !== 0) throw new ImportError('the PNG is interlaced: save it without interlacing');
    } else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') trns = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!(width > 0 && height > 0)) throw new ImportError('the PNG has no valid size');
  if (width * height > MAX_IMAGE_PIXELS) throw new ImportError(`the map is ${width} × ${height} pixels, more than ${MAX_IMAGE_PIXELS}`);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color as 0 | 2 | 3 | 4 | 6];
  if (!channels || ![1, 2, 4, 8, 16].includes(depth)) throw new ImportError(`unsupported PNG colour type ${color} / bit depth ${depth}`);
  if (color === 3 && !palette) throw new ImportError('the PNG has a palette colour type but no palette');
  const total = idat.reduce((n, c) => n + c.length, 0);
  const joined = new Uint8Array(total);
  let o = 0;
  for (const c of idat) {
    joined.set(c, o);
    o += c.length;
  }
  let raw: Uint8Array;
  try {
    raw = await inflate(joined);
  } catch {
    throw new ImportError('the PNG image data is damaged');
  }
  const bitsPerPixel = channels * depth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, bitsPerPixel >> 3);
  if (raw.length < height * (stride + 1)) throw new ImportError('the PNG image data is cut short');
  const rows = new Uint8Array(height * stride);
  const prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = rows.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[i - bpp]! : 0;
      const b = prev[i]!;
      const c = i >= bpp ? prev[i - bpp]! : 0;
      let v = line[i]!;
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new ImportError('the PNG image data is damaged (unknown filter)');
      out[i] = v & 0xff;
    }
    prev.set(out);
  }
  const grey = new Uint8Array(width * height);
  const alpha = color === 4 || color === 6 || trns ? new Uint8Array(width * height).fill(255) : null;
  const sample = (y: number, i: number): number => {
    // Sample i (0-based, in units of `depth` bits) of row y, scaled to 0..255.
    const row = y * stride;
    if (depth === 8) return rows[row + i]!;
    if (depth === 16) return rows[row + 2 * i]!;
    const bit = i * depth;
    const v = (rows[row + (bit >> 3)]! >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
    return color === 3 ? v : Math.round((v * 255) / ((1 << depth) - 1));
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (color === 0) grey[i] = sample(y, x);
      else if (color === 4) {
        grey[i] = sample(y, 2 * x);
        alpha![i] = sample(y, 2 * x + 1);
      } else if (color === 3) {
        const k = sample(y, x);
        grey[i] = palette && 3 * k + 2 < palette.length ? Math.round((palette[3 * k]! + palette[3 * k + 1]! + palette[3 * k + 2]!) / 3) : 0;
        if (alpha && trns) alpha[i] = k < trns.length ? trns[k]! : 255;
      } else {
        grey[i] = Math.round((sample(y, channels * x) + sample(y, channels * x + 1) + sample(y, channels * x + 2)) / 3);
        if (color === 6) alpha![i] = sample(y, 4 * x + 3);
      }
    }
  }
  return { width, height, grey, alpha };
}

/** Is this a PNG (by its signature)? */
export const isPng = (bytes: Uint8Array) => bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
/** Is this a PGM (by its magic)? */
export const isPgm = (bytes: Uint8Array) => bytes.length > 2 && bytes[0] === 0x50 && (bytes[1] === 0x35 || bytes[1] === 0x32);

/** The map's pixels as a grid of free, wall and unknown (OUTSIDE), y up, per map_server's thresholds. */
export function imageToGrid(img: GreyImage, map: Pick<MapYaml, 'resolution' | 'origin' | 'negate' | 'occupiedThresh' | 'freeThresh'>): Grid {
  const { width: w, height: h } = img;
  const data = new Uint8Array(w * h);
  for (let row = 0; row < h; row++) {
    for (let x = 0; x < w; x++) {
      const i = row * w + x;
      const v = img.grey[i]!;
      const occ = map.negate ? v / 255 : (255 - v) / 255;
      let cell: number = OUTSIDE;
      if (img.alpha && img.alpha[i] === 0) cell = OUTSIDE;
      // map_saver writes unknown cells as exactly 205, which a free threshold of 0.25 would read as free.
      else if (v === UNKNOWN_GREY && !map.negate) cell = OUTSIDE;
      else if (occ > map.occupiedThresh) cell = WALL;
      else if (occ < map.freeThresh) cell = FREE;
      // Image row 0 is the top of the map; grid row 0 is its bottom.
      data[(h - 1 - row) * w + x] = cell;
    }
  }
  return { w, h, res: map.resolution, x0: map.origin[0], y0: map.origin[1], data };
}

/** The grey map_saver gives unknown cells. */
const UNKNOWN_GREY = 205;

/** Finest working resolution (m) for a map: finer maps are read at this. */
const MAP_WORK_RES = 0.05;
/** Scan specks smaller than this (m) both ways are dropped. */
const SPECK = 0.25;
/** Most wall rectangles before the map is worked on coarser. */
const MAX_RECTS = 1800;

/**
 * An occupancy grid as a sketch: worked at 5 cm (or coarser for big maps), specks removed, turned to the
 * axes, split into rooms (raster.ts segmentRooms) and traced; walls are the occupied pixels as rectangles.
 */
export function gridToSketch(input: Grid, doorWidth: number, warnings: string[]): Sketch {
  let factor = Math.max(1, Math.round(MAP_WORK_RES / input.res));
  while (Math.ceil(input.w / factor) * Math.ceil(input.h / factor) > MAX_GRID_PIXELS / 2) factor += 1;
  for (let attempt = 0; attempt < 4; attempt++, factor *= 2) {
    let grid = downsample(input, factor);
    const specks = removeSpeckles(grid, SPECK);
    if (specks && attempt === 0) warnings.push(`removed ${specks} scan speck${specks === 1 ? '' : 's'} smaller than ${SPECK * 100} cm`);
    const angle = wallRotation(grid);
    if (Math.abs(angle) > (0.25 * Math.PI) / 180) {
      grid = rotateGrid(grid, angle);
      if (attempt === 0) warnings.push(`turned the map ${((angle * 180) / Math.PI).toFixed(1)}° so its walls run along the axes`);
    }
    const walls = wallRectangles(grid);
    if (walls.length > MAX_RECTS) continue;
    const { labels, rooms } = segmentRooms(grid, doorWidth / 2, 1);
    const sketch: Sketch = { walls: walls.map((outer) => ({ outer })), doors: findDoorways(grid, labels, false), windows: [], rooms: [] };
    for (let k = 0; k < rooms; k++) {
      const ring = simplifyRing(traceRegion(grid, labels, k), 400, grid.res);
      if (ring.length >= 6) sketch.rooms.push({ type: 'ROOM', poly: ring });
    }
    if (sketch.rooms.length === 0) throw new ImportError('found no free space of at least 1 m² in the map: is it negated? (try negate: 1 in map.yaml)');
    if (factor > 1) warnings.push(`read the map at ${(grid.res * 100).toFixed(0)} cm per pixel`);
    return sketch;
  }
  throw new ImportError('the map has too many separate wall pieces to read: crop it to the building, or clean it in an image editor');
}
