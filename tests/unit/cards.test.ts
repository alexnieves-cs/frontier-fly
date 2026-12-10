import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cardOutputs, shippedModelFiles } from '../../scripts/docs/cards.mjs';
import { collectNotices, lockfileRuntime, noticesMarkdown } from '../../scripts/security/notices.mjs';

// Model cards, data cards and third-party notices (docs/cards/, THIRD_PARTY_NOTICES.md).
const ROOT = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const manifest = JSON.parse(read('docs/cards/manifest.json')) as {
  models: { id: string; files: string[]; limits: string[] }[];
  data: { id: string; files: string[]; license: string; attribution?: string; limits: string[] }[];
};

describe('model and data cards', () => {
  it('covers every learned model file the repository ships', () => {
    const carded = new Set(manifest.models.flatMap((m) => m.files));
    for (const f of shippedModelFiles(ROOT)) expect(carded.has(f), `${f} has no model card in docs/cards/manifest.json`).toBe(true);
  });

  it('covers every real dataset in public/plans and data/', () => {
    const carded = new Set(manifest.data.flatMap((d) => d.files));
    const plans = readdirSync(join(ROOT, 'public/plans')).filter((f) => f.endsWith('.json')).map((f) => `public/plans/${f}`);
    const data = readdirSync(join(ROOT, 'data')).flatMap((d) => readdirSync(join(ROOT, 'data', d)).filter((f) => f !== 'README.md').map((f) => `data/${d}/${f}`));
    for (const f of [...plans, ...data]) expect(carded.has(f), `${f} has no data card`).toBe(true);
  });

  it('matches what the generator writes from the committed JSON', () => {
    for (const [path, text] of Object.entries(cardOutputs(ROOT))) {
      expect(existsSync(join(ROOT, path)), `${path} missing: run npm run docs`).toBe(true);
      expect(read(path), `${path} is stale: run npm run docs`).toBe(text);
    }
  });

  it('gives every card limits and links only to files that exist', () => {
    for (const c of [...manifest.models, ...manifest.data]) expect(c.limits.length, c.id).toBeGreaterThan(0);
    for (const page of readdirSync(join(ROOT, 'docs/cards')).filter((f) => f.endsWith('.md'))) {
      const text = read(`docs/cards/${page}`);
      const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!).filter((h) => !/^(https?:|mailto:|#)/.test(h));
      for (const href of links) expect(existsSync(resolve(join(ROOT, 'docs/cards'), href.split('#')[0]!)), `docs/cards/${page} -> ${href}`).toBe(true);
    }
  });

  it('is linked from the docs index and the README', () => {
    expect(read('docs/README.md')).toContain('](cards/README.md)');
    expect(read('README.md')).toContain('](docs/cards/README.md)');
    expect(read('README.md')).toContain('](THIRD_PARTY_NOTICES.md)');
  });
});

describe('third-party notices', () => {
  const lock = JSON.parse(read('package-lock.json'));

  it('list every runtime package in the lockfile, with its licence text or a pointer to one', () => {
    const notices = read('THIRD_PARTY_NOTICES.md');
    for (const p of lockfileRuntime(lock)) expect(notices, `${p.name}@${p.version}`).toContain(`### ${p.name} ${p.version}`);
    // noticesMarkdown throws when a package has no licence file and no other package carries its licence's text.
    const entries = collectNotices(ROOT);
    expect(entries.filter((e) => e.text).length).toBeGreaterThan(entries.length / 2);
  });

  it('leave out build and test tools', () => {
    const runtime = new Set(lockfileRuntime(lock).map((p) => p.name));
    for (const tool of ['vite', 'vitest', 'eslint', 'typescript', 'playwright']) expect(runtime.has(tool), tool).toBe(false);
  });

  it('name every dataset whose licence asks for attribution', () => {
    const notices = read('THIRD_PARTY_NOTICES.md');
    for (const d of manifest.data.filter((x) => /CC BY/.test(x.license))) {
      expect(d.attribution, `${d.id} is ${d.license} and needs an attribution`).toBeTruthy();
      expect(notices).toContain(d.attribution!);
    }
  });

  it('match package-lock.json (npm run notices)', () => {
    expect(read('THIRD_PARTY_NOTICES.md')).toBe(noticesMarkdown(ROOT));
  });
});

