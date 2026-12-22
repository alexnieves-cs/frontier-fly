/**
 * A report as a link: everything but the replays and drawings, deflated into the part of the address after #,
 * which a browser never sends to a server. Flights are deterministic, so whoever opens the link can fly any of
 * them again to watch it.
 */
import { LabReportError, readLabReport, type LabReport } from './report';

/** The address parameter, `lab.html#t=...`. */
export const SHARE_KEY = 't';
/** Longest link worth making: most chat and mail programs cut longer ones. */
export const MAX_LINK_CHARS = 32_000;
const MAX_OPENED_BYTES = 4 * 1024 * 1024;

async function pump(bytes: Uint8Array, through: GenericTransformStream, cap = Infinity): Promise<Uint8Array> {
  const reader = (new Blob([bytes as BlobPart]).stream() as ReadableStream<Uint8Array>).pipeThrough(through as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > cap) {
      void reader.cancel().catch(() => {});
      throw new LabReportError(['The link holds more than a report can.']);
    }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The report without what can be flown again. */
export function slimReport(r: LabReport): LabReport {
  return { ...r, replays: [], scenes: [] };
}

/** The part of the address after `#`, or null when the report is too big for a link (send the file instead). */
export async function reportToHash(r: LabReport): Promise<string | null> {
  // The verdict and the limits are worked out again on opening, so they need not travel.
  const rest: Partial<LabReport> = slimReport(r);
  delete rest.verdict;
  const breaking = r.breaking?.map(({ id, levels }) => ({ id, levels }));
  const bytes = await pump(new TextEncoder().encode(JSON.stringify({ ...rest, ...(breaking ? { breaking } : {}) })), new CompressionStream('deflate-raw'));
  let s = '';
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.subarray(i, i + 4096));
  const text = btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return text.length > MAX_LINK_CHARS ? null : `${SHARE_KEY}=${text}`;
}

/** The report in an address's `#...`, or null when it holds none. Throws LabReportError on a damaged one. */
export async function reportFromHash(hash: string): Promise<LabReport | null> {
  const text = new URLSearchParams(hash.replace(/^#/, '')).get(SHARE_KEY);
  if (!text) return null;
  let json: unknown;
  try {
    const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    json = JSON.parse(new TextDecoder().decode(await pump(bytes, new DecompressionStream('deflate-raw'), MAX_OPENED_BYTES)));
  } catch (e) {
    if (e instanceof LabReportError) throw e;
    throw new LabReportError(['The link is damaged or was cut short. Ask for it again, or for the report file.']);
  }
  return readLabReport(json);
}
