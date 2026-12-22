// Blind test entries: one folder each under blind/entries (docs/BLIND_TEST.md). Reading one never runs it.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { BASELINES } from '../../src/bench/baselines';
import { ENTRY_ID, type BlindEntry } from '../../src/blind/round';

export const ENTRIES_DIR = 'blind/entries';
export const PILOT_FILES = ['pilot.ts', 'pilot.js', 'pilot.py'] as const;
export const MAX_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_ENTRY_FILES = 200;

export class EntryError extends Error {}

/** Every file of an entry, sorted. Links are refused: what is hashed has to be what is flown. */
function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const path = join(d, name);
      const s = lstatSync(path);
      if (s.isDirectory()) walk(path);
      else if (s.isFile()) out.push(path);
      else throw new EntryError(`${path} is a link or a special file; an entry holds plain files only`);
      if (out.length > MAX_ENTRY_FILES) throw new EntryError(`${dir} has more than ${MAX_ENTRY_FILES} files`);
    }
  };
  walk(dir);
  return out;
}

function hash(dir: string): string {
  const h = createHash('sha256');
  let bytes = 0;
  for (const path of files(dir)) {
    const data = readFileSync(path);
    bytes += data.length;
    if (bytes > MAX_ENTRY_BYTES) throw new EntryError(`${dir} is larger than ${MAX_ENTRY_BYTES / 1024 / 1024} MB`);
    h.update(`${relative(dir, path).split(sep).join('/')}\0${data.length}\0`).update(data);
  }
  return h.digest('hex');
}

const FIELDS: Record<string, { max: number; required: boolean }> = {
  name: { max: 80, required: true }, team: { max: 80, required: true }, about: { max: 300, required: true }, link: { max: 200, required: false }, builtIn: { max: 40, required: false },
};

export function readEntry(dir: string): BlindEntry {
  const id = basename(dir);
  const bad = (why: string): never => {
    throw new EntryError(`${dir}: ${why}`);
  };
  if (!ENTRY_ID.test(id)) bad('the folder name may only use lower-case letters, digits and -, at most 40');
  const path = join(dir, 'entry.json');
  if (!existsSync(path) || !lstatSync(path).isFile()) bad('needs an entry.json');
  const sha256 = hash(dir);
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch (e) {
    bad(`entry.json is not JSON (${(e as Error).message})`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) bad('entry.json is not an object');
  for (const k of Object.keys(raw)) if (!Object.hasOwn(FIELDS, k)) bad(`entry.json has a field "${k}"; it takes ${Object.keys(FIELDS).join(', ')}`);
  for (const [k, f] of Object.entries(FIELDS)) {
    const v = raw[k];
    if (v === undefined && !f.required) continue;
    // Names go into logs, tables and Markdown: one line of ordinary characters.
    if (typeof v !== 'string' || !v.trim() || v.length > f.max || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v)) bad(`entry.json needs "${k}" as one line of text, at most ${f.max} characters`);
  }
  // A line that starts with :: would be a command to GitHub's log, and one that starts with # or | would be markup.
  for (const k of ['name', 'team']) if (!/^[\p{L}\p{N}]/u.test(raw[k] as string)) bad(`entry.json: "${k}" must start with a letter or a digit`);
  const link = raw.link as string | undefined;
  if (link !== undefined && !/^https:\/\/[^\s"'<>]+$/.test(link)) bad('entry.json: "link" must be an https address');
  const own = PILOT_FILES.filter((f) => existsSync(join(dir, f)));
  const builtIn = raw.builtIn as string | undefined;
  if (builtIn !== undefined) {
    if (!Object.hasOwn(BASELINES, builtIn)) bad(`there is no built-in pilot "${builtIn}"`);
    if (own.length) bad('names a built-in pilot and has a pilot file; keep one');
  } else if (own.length !== 1) bad(`needs one pilot: ${PILOT_FILES.join(', ')}`);
  return { id, name: raw.name as string, team: raw.team as string, about: raw.about as string, ...(link ? { link } : {}), pilot: builtIn === undefined ? own[0]! : `builtin:${builtIn}`, sha256 };
}

export function allEntries(root = ENTRIES_DIR): BlindEntry[] {
  return readdirSync(root).sort().filter((n) => !n.startsWith('.')).map((n) => readEntry(join(root, n)));
}
