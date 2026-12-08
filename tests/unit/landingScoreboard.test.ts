import { describe, expect, it } from 'vitest';
import { scoreboard, scoreboardTable } from '../../src/landing/scoreboard';

describe('landing scoreboard', () => {
  it('puts the legacy v3 row last and leaves it out of the ranking', () => {
    const { tracks, pilots } = scoreboard;
    const legacy = tracks.filter((t) => t.legacy);
    expect(legacy.map((t) => t.id)).toEqual(['v3']);
    expect(tracks.at(-1)!.id).toBe('v3');
    // The first row a visitor reads is a camera track, not the flown-share metric.
    expect(tracks[0]!.id).toBe('hard');
    expect(pilots.length).toBeGreaterThan(2);
  });

  it('gives the two house pilots distinct names', () => {
    const house = scoreboard.pilots.filter((p) => p.house);
    expect(house).toHaveLength(2);
    expect(new Set(house.map((p) => p.short)).size).toBe(2);
    expect(house.every((p) => p.tag?.startsWith('this repo'))).toBe(true);
  });

  it('renders every cell twice: in the table and in the phone cards, with the legacy row never highlighted', () => {
    const html = scoreboardTable('https://example.invalid/repo');
    const cells = Object.values(scoreboard.cells).reduce((n, row) => n + Object.keys(row).length, 0);
    expect(html.match(/<td class="sb-cell/g)!.length).toBe(cells);
    expect(html.match(/<li class="sbc-row/g)!.length).toBe(cells);
    expect(html.match(/<li class="sbc-card/g)!.length).toBe(scoreboard.tracks.length);
    expect(html).toContain('Legacy metric, not ranked');
    const legacyRow = html.slice(html.indexOf('<tr class="sb-legacy"'), html.indexOf('</tr>', html.indexOf('<tr class="sb-legacy"')));
    expect(legacyRow).not.toContain('sb-best');
    const legacyCard = html.slice(html.indexOf('<li class="sbc-card sb-legacy"'));
    expect(legacyCard).not.toContain('sb-best');
  });

  it('lists each card best first', () => {
    const html = scoreboardTable('https://example.invalid/repo');
    const card = html.slice(html.indexOf('<li class="sbc-card'), html.indexOf('</ol>'));
    const nums = [...card.matchAll(/<span class="sb-num">(−?[\d.]+)%<\/span>/g)].map((m) => Number(m[1]!.replace('−', '-')));
    expect(nums.length).toBeGreaterThan(1);
    expect([...nums].sort((a, b) => b - a)).toEqual(nums);
  });
});
