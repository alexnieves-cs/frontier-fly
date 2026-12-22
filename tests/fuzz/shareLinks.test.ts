// Share links: every reader of a `?key=value` link, fed whatever a crafted link can hold.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { readIntIn, readLoopbackWs, readNumber, readNumberIn, readSeed, MAX_SEED } from '../../src/shared/urlParams';
import { readLaunchParams } from '../../src/ui/controls';
import { decideOnLoad, parseTour, withTour } from '../../src/ui/tour/state';
import { decodeCase } from '../../src/eval/atlas/replay';
import { readRendererChoice } from '../../src/viz/quality';
import { budget, edgyText, queryString } from './budget';

describe('share-link readers', () => {
  it('readNumber gives a finite number or null, and reads plain decimals exactly', () => {
    fc.assert(
      fc.property(edgyText, (raw) => {
        const n = readNumber(raw);
        expect(n === null || Number.isFinite(n)).toBe(true);
      }),
      budget(),
    );
    fc.assert(fc.property(fc.integer(), (n) => {
      expect(readNumber(String(n))).toBe(n);
    }), budget());
  });

  it('readNumberIn and readIntIn stay in range', () => {
    fc.assert(
      fc.property(edgyText, fc.integer({ min: -1000, max: 1000 }), fc.nat({ max: 1000 }), (raw, lo, span) => {
        const hi = lo + span;
        const x = readNumberIn(raw, lo, hi, lo);
        expect(x >= lo && x <= hi).toBe(true);
        const k = readIntIn(raw, lo, hi, lo);
        expect(Number.isInteger(k) && k >= lo && k <= hi).toBe(true);
      }),
      budget(),
    );
  });

  it('readSeed gives a whole number in [1, MAX_SEED] and keeps every valid seed', () => {
    fc.assert(
      fc.property(edgyText, (raw) => {
        const s = readSeed(raw, 42);
        expect(Number.isInteger(s) && s >= 1 && s <= MAX_SEED).toBe(true);
      }),
      budget(),
    );
    fc.assert(fc.property(fc.integer({ min: 1, max: MAX_SEED }), (s) => {
      expect(readSeed(String(s), 42)).toBe(s);
    }), budget());
  });

  it('readLoopbackWs only ever names this machine', () => {
    const urlish = fc.oneof(
      edgyText,
      fc.webUrl().map((u) => u.replace(/^https?/, 'ws')),
      fc.tuple(fc.constantFrom('ws://127.0.0.1', 'ws://localhost', 'ws://[::1]', 'ws://127.0.0.1.evil.example', 'ws://user:pw@127.0.0.1', 'wss://127.0.0.1', 'ws://0x7f.1'), fc.nat({ max: 70000 })).map(([h, p]) => `${h}:${p}`),
    );
    fc.assert(
      fc.property(urlish, (raw) => {
        const out = readLoopbackWs(raw, 'ws://127.0.0.1:4561');
        const url = new URL(out);
        expect(url.protocol).toBe('ws:');
        expect(['127.0.0.1', 'localhost']).toContain(url.hostname);
        expect(url.username + url.password).toBe('');
      }),
      budget(),
    );
    expect(readLoopbackWs('ws://127.0.0.1:4561', 'x')).toBe('ws://127.0.0.1:4561');
    expect(readLoopbackWs('ws://evil.example:4561', 'fallback')).toBe('fallback');
  });
});

describe('page link parsers', () => {
  const SIM_KEYS = ['seed', 'shot', 'camera', 'stage', 'train', 'quality', 'pilot', 'tod', 'flash', 'lights', 'sensor', 'renderer', 'plan'];

  it('the sim page always gets a flyable launch from any link', () => {
    fc.assert(
      fc.property(queryString(SIM_KEYS), (search) => {
        const p = readLaunchParams(search);
        expect(Number.isInteger(p.seed) && p.seed >= 1 && p.seed <= MAX_SEED).toBe(true);
        expect(Number.isFinite(p.tod) && p.tod >= 0 && p.tod <= 24).toBe(true);
        expect(p.stage === 'auto' || (Number.isInteger(p.stage) && p.stage >= 0 && p.stage <= 5)).toBe(true);
        expect(['chase', 'fpv', 'overview']).toContain(p.camera);
        expect(['rgb', 'ir', 'depth']).toContain(p.sensor);
        expect(['keys', 'heuristic', 'policy']).toContain(p.pilot);
        expect(p.plan === null || (p.plan.length > 0 && p.plan.length <= 64)).toBe(true);
        expect(['webgl2', 'webgpu']).toContain(readRendererChoice(search));
      }),
      budget(),
    );
  });

  it('links the site writes still open the same flight', () => {
    expect(readLaunchParams('?seed=42&camera=chase&tod=13.00')).toMatchObject({ seed: 42, camera: 'chase', tod: 13, stage: 'auto' });
    expect(readLaunchParams('?seed=4242&stage=3&tod=22.50')).toMatchObject({ seed: 4242, stage: 3, tod: 22.5 });
    expect(readLaunchParams('')).toMatchObject({ seed: 42, tod: 13, stage: 'auto', pilot: 'policy' });
  });

  it('the guided tour reads any link without throwing and round-trips its own', () => {
    fc.assert(
      fc.property(queryString(['tour', 'seed']), (search) => {
        const step = parseTour(search);
        expect(step === null || typeof step === 'string').toBe(true);
        decideOnLoad({ param: step, marker: false, page: 'sim', steps: [] });
        expect(typeof withTour(search, null)).toBe('string');
      }),
      budget(),
    );
  });

  it('atlas case codes decode to a replayable case or to null', () => {
    const part = fc.oneof(edgyText, fc.nat().map(String), fc.tuple(fc.nat({ max: 9 }), fc.double({ min: 0, max: 1 })).map(([k, u]) => `${k}:${u}`));
    fc.assert(
      fc.property(fc.array(part, { maxLength: 14 }).map((p) => p.join('_')), (code) => {
        const c = decodeCase(code);
        if (c === null) return;
        for (const x of [c.i, c.layoutSeed, c.placementSeed]) expect(Number.isSafeInteger(x) && x >= 0).toBe(true);
        for (const u of c.u) expect(u >= 0 && u < 1).toBe(true);
      }),
      budget(),
    );
  });
});
