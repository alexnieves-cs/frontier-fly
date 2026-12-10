import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTACT_M, packFrames, readBody, Track, unpackFrames, unpackSwarm, type SwarmBundle, type SwarmFile } from '../../src/swarm/film';

const PER = 18;

/** A two-drone film on a 4 x 4 cell floor. Drone 1 sits still; drone 2 flies past it along x. */
function bundle(closest: number): SwarmBundle {
  const frames: number[][] = [];
  for (let k = 0; k <= 40; k++) {
    const t = k * 0.1;
    const row = [t, Math.min(1, k / 40), 0];
    const drone = (x: number, y: number): number[] => {
      const v = new Array<number>(PER).fill(0);
      v[0] = x;
      v[1] = y;
      v[2] = 1;
      v[13] = 1; // launched
      return v;
    };
    row.push(...drone(2, 2), ...drone(-2 + k * 0.1, 2 + closest));
    frames.push(row);
  }
  return {
    schema: 1,
    id: 'test',
    cond: 'hard',
    condLabel: 'test',
    size: 4,
    budgetS: 4,
    seed: 1,
    drones: 2,
    dt: 0.1,
    autopilot: 'test',
    frames,
    flown: [],
    result: { coverage: 1, t50: 2, t80: 3.2, baseKnown: 0, collisions: 0, crashes: 0, droneContacts: 0, steps: 80 },
    spec: { cellSize: 1, floorHeight: 3, floors: [{ w: 4, d: 4, cells: new Uint8Array(16) }] } as unknown as SwarmBundle['spec'],
    base: [0, 0, 0],
    solo: null,
    sameBuilding: [],
    study: { split: 'test', buildings: 0, rows: [] },
  };
}

describe('swarm film', () => {
  it('marks one close pass at its closest point', () => {
    const track = new Track(bundle(0.2));
    const passes = track.events.filter((e) => e.warn);
    expect(passes).toHaveLength(1);
    expect(passes[0]!.pair).toEqual([0, 1]);
    expect(passes[0]!.t).toBeCloseTo(4, 5);
    expect(passes[0]!.text).toContain('0.20 m');
  });

  it('marks no pass when the drones stay apart', () => {
    const track = new Track(bundle(CONTACT_M + 0.05));
    expect(track.events.some((e) => e.warn)).toBe(false);
  });

  it('finds the half and 80% marks from the coverage column', () => {
    const track = new Track(bundle(1));
    expect(track.t50).toBeCloseTo(2, 5);
    expect(track.t80).toBeCloseTo(3.2, 5);
  });

  it('ships every film packed, and packing gives back the same doubles', () => {
    const dir = join(__dirname, '../../public/swarm');
    for (const f of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
      const file = JSON.parse(readFileSync(join(dir, f), 'utf8')) as SwarmFile;
      expect(file.schema, f).toBe(2);
      expect('frames' in file, f).toBe(false);
      const { frames } = unpackSwarm(file);
      expect(frames.length, f).toBeGreaterThan(100);
      const again = unpackFrames(packFrames(frames));
      for (let i = 0; i < frames.length; i++) for (let c = 0; c < frames[i]!.length; c++) expect(Object.is(again[i]![c], frames[i]![c])).toBe(true);
    }
  });

  it('packs rows into columns of thousandth steps and back, exactly', () => {
    const rows = [
      [0, 1.25, -0.001, 13.618],
      [0.1, 1.249, 0, 13.617],
      [0.2, 1.3, 0.002, -2.5],
    ];
    const cols = packFrames(rows);
    expect(cols).toEqual([
      [0, 100, 100],
      [1250, -1, 51],
      [-1, 1, 2],
      [13618, -1, -16117],
    ]);
    const back = unpackFrames(cols);
    for (let i = 0; i < rows.length; i++) for (let c = 0; c < 4; c++) expect(Object.is(back[i]![c], rows[i]![c]), `${i},${c}`).toBe(true);
    expect(unpackFrames([])).toEqual([]);
    expect(() => packFrames([[0.0005]])).toThrow('not a whole number of thousandths');
    expect(() => packFrames([[1, 2], [3]])).toThrow('frame 1 has 1 values');
    expect(() => unpackFrames([[1, 2], [3]])).toThrow('column 1 has 1 frames');
  });

  it('still reads schema 1 files with plain frame rows', () => {
    const plain = { ...bundle(0.5), spec: { ...bundle(0.5).spec, floors: bundle(0.5).spec.floors.map((fl) => ({ ...fl, cells: Array.from(fl.cells) as unknown as Uint8Array })) } };
    const b = unpackSwarm(plain as SwarmFile);
    expect(b.frames).toBe(plain.frames);
    expect(b.spec.floors[0]!.cells).toBeInstanceOf(Uint8Array);
  });

  it('agrees with the study on which shipped films had a close pass', () => {
    const dir = join(__dirname, '../../public/swarm');
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const b = unpackSwarm(JSON.parse(readFileSync(join(dir, f), 'utf8')) as SwarmFile);
      const passes = new Track(b).events.filter((e) => e.warn).length;
      // The film keeps every other 50 ms step, so a pass of one step can fall between frames;
      // a pass the film shows must still be one the study counted.
      if (passes > 0) expect(b.result.droneContacts, f).toBeGreaterThan(0);
      if (b.result.droneContacts >= 4) expect(passes, f).toBeGreaterThan(0);
    }
  });
});

describe('film download', () => {
  it('reads a streamed body whole and reports progress per chunk', async () => {
    const text = JSON.stringify({ a: 'x'.repeat(5000), b: [1, 2, 3] });
    const bytes = new TextEncoder().encode(text);
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 1024) c.enqueue(bytes.slice(i, i + 1024));
        c.close();
      },
    });
    const seen: [number, number | null][] = [];
    const out = await readBody(new Response(body, { headers: { 'content-length': String(bytes.length) } }), (l, t) => seen.push([l, t]));
    expect(out).toBe(text);
    expect(seen[0]).toEqual([0, bytes.length]);
    expect(seen.at(-1)).toEqual([bytes.length, bytes.length]);
    expect(seen.length).toBe(Math.ceil(bytes.length / 1024) + 1);
  });

  it('reports an unknown total when the server sends no length, and reads plainly without a listener', async () => {
    const seen: (number | null)[] = [];
    expect(await readBody(new Response('hello'), (_, t) => seen.push(t))).toBe('hello');
    expect(seen.every((t) => t === null)).toBe(true);
    expect(await readBody(new Response('plain'))).toBe('plain');
  });
});
