import { describe, expect, it } from 'vitest';
import { compactScoreboard, scoreboard, scoreboardLeads, scoreboardTable } from '../../src/landing/scoreboard';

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

  it('gives the house pilots distinct names', () => {
    const house = scoreboard.pilots.filter((p) => p.house);
    expect(house).toHaveLength(3);
    expect(new Set(house.map((p) => p.short)).size).toBe(3);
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

  it('shows four pilots per ranked track up front, the strongest published method per row, and the full board behind a toggle', () => {
    const html = compactScoreboard('https://example.invalid/repo');
    const compact = html.slice(0, html.indexOf('<details'));
    const ranked = scoreboard.tracks.filter((t) => !t.legacy);
    expect(compact.match(/<tr><th scope="row"/g)).toHaveLength(ranked.length);
    expect(compact.match(/<td class="sb-cell/g)).toHaveLength(ranked.length * 4);
    expect(compact.match(/<li class="sbc-card/g)).toHaveLength(ranked.length);
    expect(compact).not.toContain('Legacy');
    // On every row the published column holds the best of the pilots that reimplement a paper.
    for (const t of ranked) {
      const best = scoreboard.pilots.filter((p) => p.cite && scoreboard.cells[t.id]?.[p.id]).sort((a, b) => scoreboard.cells[t.id]![b.id]!.value - scoreboard.cells[t.id]![a.id]!.value)[0]!;
      expect(compact).toContain(`<small class="sb-who">${best.short}</small>`);
    }
    // The full board is still on the page, folded.
    expect(html.slice(html.indexOf('<details')).match(/<td class="sb-cell/g)!.length).toBe(Object.values(scoreboard.cells).reduce((n, row) => n + Object.keys(row).length, 0));
  });

  it('counts who leads from the cells, without the legacy row', () => {
    const { tracks, leads } = scoreboardLeads();
    expect(tracks).toBe(scoreboard.tracks.filter((t) => !t.legacy).length);
    expect(leads.reduce((n, w) => n + w.n, 0)).toBe(tracks);
  });
});
