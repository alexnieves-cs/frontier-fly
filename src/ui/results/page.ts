// The blind test's results (results.html): every published round, from public/blind. The page only shows what the
// round's record says; the record is worked out from the reports it links to (src/blind/round.ts), and the
// crash-test page judges each of those again when it opens one.
import { OUR_TEAM, ROUND_BUILDINGS, ROUND_FORMAT, type BlindRound, type BlindRow, type RoundList } from '../../blind/round';
import { CONDITIONS } from '../../lab/conditions';
import type { Grade, VerdictId } from '../../lab/verdict';
import { REPO_URL, siteFooter, siteHeader } from '../siteNav';

const GUIDE = './docs/blind_test.html';
/** The report's own titles (VERDICT_TITLES in src/lab/verdict.ts), short enough for a column. */
export const VERDICTS: Record<VerdictId, string> = { 'not-ready': 'Not ready', limits: 'Ready with limits', passed: 'Passed', unproven: 'No failure found, too few flights' };
const GRADE: Record<Grade, { mark: string; word: string }> = { pass: { mark: '✓', word: 'held up' }, warn: { mark: '!', word: 'some trouble' }, fail: { mark: '✕', word: 'failed' } };

/** Names and notes in a round were written by whoever entered. */
const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pct = (v: number): string => `${Math.round(100 * v)}%`;
const day = (iso: string): string => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const isOurs = (e: BlindRow): boolean => e.team === OUR_TEAM;

async function read<T>(name: string): Promise<T> {
  const r = await fetch(`${import.meta.env.BASE_URL}blind/${name}`, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`The results could not be loaded (${r.status}). Check the connection and reload the page.`);
  return (await r.json()) as T;
}

function row(e: BlindRow, round: number): string {
  const label = (id: string) => CONDITIONS.find((c) => c.id === id)?.label ?? id;
  const wrong = (c: BlindRow['conditions'][number]) => [c.crashed ? `${c.crashed} crashed` : '', c.lost ? `${c.lost} did not come back` : ''].filter(Boolean).join(', ');
  const [lo, hi] = e.crashInterval;
  return `<tr>
    <th scope="row"><span class="res-name">${e.link ? `<a href="${esc(e.link)}" rel="noopener nofollow ugc">${esc(e.name)}</a>` : esc(e.name)}</span> <span class="res-team${isOurs(e) ? ' ours' : ''}">${isOurs(e) ? 'ours' : `by ${esc(e.team)}`}</span><small>${esc(e.about)}</small></th>
    <td data-label="Verdict"><span class="res-verdict" data-v="${esc(e.verdict)}">${esc(VERDICTS[e.verdict] ?? e.verdict)}</span></td>
    <td data-label="Crashed"><b>${e.crashed}</b> of ${e.flights}<span class="res-bar" aria-hidden="true"><i style="left:${pct(lo)};width:${pct(hi - lo)}"></i><b style="left:${pct(e.crashed / e.flights)}"></b></span><small>${pct(lo)} to ${pct(hi)}</small></td>
    <td data-label="Did not come back"><b>${e.lost}</b></td>
    <td data-label="Building seen"><b>${pct(e.seen)}</b></td>
    <td data-label="Conditions"><ul class="res-conds">${e.conditions.map((c) => `<li data-g="${c.grade}" title="${esc(label(c.id))}: ${esc(GRADE[c.grade].word)}${wrong(c) ? ` (${wrong(c)})` : ''}"><span aria-hidden="true">${GRADE[c.grade].mark}</span><span class="sr-only">${esc(label(c.id))} ${GRADE[c.grade].word}</span></li>`).join('')}</ul></td>
    <td><a class="res-open" href="./lab.html?report=blind/round-${round}/${esc(e.id)}">Report<span class="sr-only"> for ${esc(e.name)}</span></a>${e.failures.length ? `<small>stopped answering in ${e.failures.length}</small>` : ''}</td>
  </tr>`;
}

function roundHtml(r: BlindRound, list: RoundList): string {
  const outside = r.entries.filter((e) => !isOurs(e)).length;
  const who = outside === 0
    ? `Nobody outside this project has entered yet. All ${r.entries.length} pilots below are ours: our own designs, simple controls, and our versions of published methods.`
    : `${outside} of the ${r.entries.length} pilots below ${outside === 1 ? 'was' : 'were'} entered from outside this project. The rest are ours, and say so.`;
  const run = /^https:\/\/github\.com\//.test(r.run ?? '') ? r.run : undefined;
  const picker = list.rounds.length > 1
    ? `<nav class="res-rounds" aria-label="Rounds">${list.rounds.map((x) => `<a href="?round=${x.round}"${x.round === r.round ? ' aria-current="true"' : ''}>Round ${x.round}</a>`).join('')}</nav>`
    : '';
  return `${picker}
    <h3>Round ${r.round}, ${day(r.drawn)}</h3>
    <p>${r.seeds.count} buildings, each flown under ${CONDITIONS.length} conditions: ${r.seeds.count * CONDITIONS.length} simulated flights per pilot, all on the same drone. <span id="res-who">${who}</span></p>
    <div class="res-scroll" role="region" aria-label="Results of round ${r.round}" tabindex="0">
      <table class="res-table"><thead><tr><th scope="col">Pilot</th><th scope="col">Verdict</th><th scope="col">Crashed</th><th scope="col">Did not come back</th><th scope="col">Building seen</th><th scope="col">Conditions</th><th scope="col">Every flight</th></tr></thead>
      <tbody>${r.entries.map((e) => row(e, r.round)).join('')}</tbody></table>
    </div>
    <p class="res-note">Best first: the verdict, then fewer crashes. The range under each count is the 95% interval of the crash rate; where two pilots’ ranges overlap a lot, this round does not separate them. It treats every flight as separate, but a building that is hard once is often hard ten times, so the real range is a little wider. The conditions, in order: ${CONDITIONS.map((c) => c.label.toLowerCase()).join(', ')}.</p>
    <details class="res-proof"><summary>Check this round yourself</summary>
      <p>The key below made every building and every gust in this round. It was drawn on ${esc(r.drawn.replace('T', ' at ').slice(0, 19))} UTC, after <a href="${REPO_URL}/tree/${esc(r.commit)}/blind/entries" rel="noopener">commit ${esc(r.commit.slice(0, 7))}</a> had fixed the entries.${run ? ` The <a href="${esc(run)}" rel="noopener">run’s log</a> is public.` : ''}</p>
      <pre tabindex="0"><code>${esc(r.key)}</code></pre>
      <p>From a copy of the repository, this flies the round again and compares every flight:</p>
      <pre tabindex="0"><code>npm run blind -- verify --round ${r.round}</code></pre>
    </details>`;
}

const EMPTY = `<h3>No round has been flown yet</h3><p>The first round’s results will be here. Until then, the <a href="./lab.html">crash test</a> runs in your browser on public practice buildings.</p>`;

export async function startResults(root: HTMLElement): Promise<void> {
  root.className = 'res';
  root.innerHTML = `${siteHeader('results', { page: 'Results' })}
    <main class="res-main">
      <h2 class="res-title">How each pilot did in buildings nobody had seen</h2>
      <p class="res-lede">A pilot can be tuned to a test it knows. So each round of this one draws ${ROUND_BUILDINGS} new buildings after the pilots’ code is fixed, and flies every pilot through the same <a href="./docs/crash_test.html">crash test</a> in them.</p>
      <section id="res-round" aria-label="The round"><p role="status">Loading the results…</p></section>
      <section class="res-more">
        <div><h3>Enter your pilot</h3><p>Add a folder with your pilot in TypeScript, JavaScript or Python, and open a pull request. It flies in the next round, and in every round after it. Your code will be public.</p><p><a href="${GUIDE}#enter-a-pilot">How to enter</a></p></div>
        <div><h3>How hidden are the buildings?</h3><p>Nobody has seen them, us included. But they come from a public generator, so you can practise on others like them, and a round’s own buildings are published once it is over.</p><p><a href="${GUIDE}#how-well-hidden-the-buildings-are">What is hidden, and what could still leak</a></p></div>
        <div><h3>What this is not</h3><p>Every flight is simulated. A good result is a reason to go on to careful real tests, never a safety certificate. For exploration scores against published methods, see the <a href="./index.html#scoreboard">FrontierBench scoreboard</a>.</p></div>
      </section>
    </main>
    ${siteFooter()}`;
  const el = root.querySelector<HTMLElement>('#res-round')!;
  try {
    const list = await read<RoundList>('rounds.json');
    const asked = Number(new URLSearchParams(location.search).get('round'));
    const n = (list.rounds.find((r) => r.round === asked) ?? list.rounds[0])?.round;
    if (n === undefined) el.innerHTML = EMPTY;
    else {
      const round = await read<BlindRound>(`round-${Number(n)}/round.json`);
      if (round.format !== ROUND_FORMAT || round.schemaVersion !== 1) throw new Error('This round was published in a format this page does not read. Reload the page to get its newest version.');
      el.innerHTML = roundHtml(round, list);
    }
  } catch (e) {
    el.innerHTML = '<p class="res-error" role="alert"></p>';
    el.firstElementChild!.textContent = (e as Error).message;
  }
  root.dataset.ready = '1';
}
