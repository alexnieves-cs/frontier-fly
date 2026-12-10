/**
 * Readers for the values a share link carries (`?seed=`, `?speed=`, `?ws=` and the rest). A link is outside
 * input: anyone can hand one to anyone. Every reader returns a value the page can use as is, whatever the
 * text, and returns the fallback for anything it does not accept, so a crafted link cannot reach the
 * simulator with NaN, Infinity, a fraction, a negative count or a remote address. A well-formed value comes
 * back unchanged, so every link that worked before opens the same flight.
 */

/** Largest seed: the generators take the low 32 bits (src/shared/rng.ts), so larger seeds would alias. */
export const MAX_SEED = 0xffff_ffff;

/** Longest text a reader looks at; anything longer is treated as missing. */
const MAX_LEN = 64;

function text(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const t = raw.trim();
  return t === '' || t.length > MAX_LEN ? null : t;
}

/** A plain decimal number (optional sign, digits, optional fraction): no hex, exponents, 'Infinity' or blanks. */
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/** A finite number from plain decimal text, or null. */
export function readNumber(raw: string | null | undefined): number | null {
  const t = text(raw);
  if (t === null || !DECIMAL.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** A number in [min, max]: out-of-range values are clamped, unreadable ones give the fallback. */
export function readNumberIn(raw: string | null | undefined, min: number, max: number, fallback: number): number {
  const n = readNumber(raw);
  return n === null ? fallback : Math.min(max, Math.max(min, n));
}

/** A whole number in [min, max]: fractions and unreadable text give the fallback, out-of-range values are clamped. */
export function readIntIn(raw: string | null | undefined, min: number, max: number, fallback: number): number {
  const n = readNumber(raw);
  return n === null || !Number.isInteger(n) ? fallback : Math.min(max, Math.max(min, n));
}

/** A seed: a whole number from 1 to MAX_SEED, else the fallback. */
export function readSeed(raw: string | null | undefined, fallback: number): number {
  const n = readNumber(raw);
  return n !== null && Number.isInteger(n) && n >= 1 && n <= MAX_SEED ? n : fallback;
}

/** Hosts a bridge link may point at: the machine the page runs on, nothing else. */
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

/**
 * A WebSocket address on this machine (ws://127.0.0.1 or ws://localhost, any port), else the fallback. The
 * PX4 page relays telemetry to whatever address the link names, so a link must not be able to point it at
 * someone else's server. The site's Content Security Policy allows the same two hosts (scripts/security/csp.mjs).
 */
export function readLoopbackWs(raw: string | null | undefined, fallback: string): string {
  if (raw == null || raw.length > 200) return fallback;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return fallback;
  }
  if (url.protocol !== 'ws:' || !LOOPBACK.has(url.hostname) || url.username || url.password) return fallback;
  return raw;
}
