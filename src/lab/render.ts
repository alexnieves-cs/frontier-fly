/**
 * The report as a page: one set of HTML for the site, for the file people download and send around, and for the
 * command line. Pure text in and out; everything from the report is escaped, so a report from anyone can be shown.
 */
import type { BreakingPoint } from './breaking';
import { describeDrone } from '../drone';
import { CONDITIONS } from './conditions';
import type { LabFlight } from './flight';
import { mountReplays } from './player';
import { missingFlights, type LabReport, type LabSubject } from './report';
import type { LabScene } from './scene';
import { CRASH_SHARE, DISCLAIMER, LOST_SHARE, MIN_SEEN, PASS_FLIGHTS, causeOf, judge, topCause, type ConditionResult, type Grade } from './verdict';
import { fidelityLine, kindnesses, planLine, RATES_NOTE } from './trust';

export const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pct = (v: number): string => `${Math.round(100 * v)}%`;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export const CONDITION_LABELS: Record<string, string> = Object.fromEntries(CONDITIONS.map((c) => [c.id, c.label]));

const GRADE: Record<Grade, { mark: string; word: string }> = { pass: { mark: '✓', word: 'Held up' }, warn: { mark: '!', word: 'Some trouble' }, fail: { mark: '✕', word: 'Failed' } };

/** In how many of its buildings (or starts in one building) it crashed: ten flights in one building are not ten samples. */
export function crashSpread(r: Pick<LabReport, 'flights' | 'building'>): string {
  const all = new Set(r.flights.map((f) => f.seed)).size;
  const hit = new Set(r.flights.filter((f) => f.crashed).map((f) => f.seed)).size;
  return `in ${hit || 'none'} of ${all} ${r.building.kind === 'brought' ? 'start' : 'building'}${all === 1 ? '' : 's'}`;
}

/** The part of a condition's result a person needs in words. */
export function resultWords(c: Pick<ConditionResult, 'flights' | 'crashed' | 'lost' | 'shutIn'>): string {
  if (!c.crashed && !c.lost && !c.shutIn) return c.flights === 1 ? 'Came back' : `All ${c.flights} came back`;
  return [c.crashed ? `${c.crashed} crashed` : '', c.lost ? `${c.lost} did not come back` : '', c.shutIn ? `${c.shutIn} shut in by a door` : ''].filter(Boolean).join(', ');
}

/** How a flight ended, as its mark: ok, crash, lost, or shut in. */
export const outcomeOf = (f: LabFlight): 'ok' | 'crash' | 'lost' | 'shut' => (f.crashed ? 'crash' : f.returned ? 'ok' : f.missed?.why === 'shut-in' ? 'shut' : 'lost');

function dot(f: LabFlight | undefined, id: string, n: number, canPlay: boolean): string {
  if (!f) return '<span class="lab-dot" data-r="none" title="Did not fly"></span>';
  const r = outcomeOf(f);
  const words = f.crashed ? `crashed at ${f.seconds.toFixed(0)} s${f.crash ? `, hit ${f.crash.hit}` : ''}` : f.returned ? 'came back' : r === 'shut' ? 'a door shut on the only way back' : `ended ${f.homeM.toFixed(0)} m from take-off`;
  const text = `Flight ${n}, ${esc((CONDITION_LABELS[id] ?? id).toLowerCase())}: ${esc(words)}`;
  return canPlay
    ? `<button type="button" class="lab-dot" data-r="${r}" data-flight="${esc(id)}:${esc(f.seed)}" title="${text}" aria-label="${text}. Watch it"></button>`
    : `<span class="lab-dot" data-r="${r}" role="img" title="${text}" aria-label="${text}"></span>`;
}

/** A strength with its unit, e.g. 14.2%, 2.8 m/s. */
export const levelWords = (p: Pick<BreakingPoint, 'unit'>, v: number): string => `${Number(v.toFixed(1))}${p.unit === '%' || p.unit === 'x' ? '' : ' '}${p.unit}`;

/** One condition's limit in a few words, to go after its name. */
export function limitWords(p: BreakingPoint): string {
  if (p.status === 'already') return 'crashes too often without it';
  if (p.status === 'limit') return `holds to about ${levelWords(p, p.estimate!)}`;
  if (p.status === 'no-limit') return `no limit found up to ${levelWords(p, p.max)}`;
  if (p.status === 'unproven') return 'too few flights to say';
  return p.holdsTo !== null ? `holds at ${levelWords(p, p.holdsTo)}, limit not found` : `breaks by ${levelWords(p, p.breaksBy!)}`;
}

function limitItem(p: BreakingPoint): string {
  const x = (v: number): number => Math.round((1000 * Math.min(v, p.max)) / p.max);
  const holds = p.status === 'already' ? 0 : x(p.holdsTo ?? 0);
  const breaks = p.breaksBy === null ? 1000 : x(p.breaksBy);
  const said = `${p.label}: ${limitWords(p)}`;
  const rows = p.levels.map((l) => `<tr><th scope="row">${esc(levelWords(p, l.level))}</th><td>${esc(l.crashed)} of ${esc(l.flights)}</td><td>${esc(l.lost)}</td><td>${pct(l.seen)}</td></tr>`);
  return `<li><h4>${esc(said)}</h4>
    <svg class="lab-limit" viewBox="0 0 1000 24" preserveAspectRatio="none" role="img" aria-label="${esc(said)}. The crash test flies it at ${esc(levelWords(p, p.standard))}">
      <rect class="u" width="1000" height="24"/>${holds ? `<rect class="h" width="${holds}" height="24"/>` : ''}${breaks < 1000 || p.breaksBy !== null ? `<rect class="b" x="${breaks}" width="${Math.max(6, 1000 - breaks)}" height="24"/>` : ''}<path class="e" d="M${x(p.standard)} 0V24"/><path d="M${x(p.standard)} 0V24"/></svg>
    <p class="lab-ends"><span>0</span><span>${esc(p.quantity)}</span><span>${esc(levelWords(p, p.max))}</span></p>
    <p>${esc(p.summary)} The crash test flies it at ${esc(levelWords(p, p.standard))}.</p>
    <details><summary>Every strength flown</summary><table class="lab-levels"><thead><tr><th scope="col">Strength</th><th scope="col">Crashed</th><th scope="col">Did not come back</th><th scope="col">Building seen</th></tr></thead><tbody>${rows.join('')}</tbody></table></details></li>`;
}

/** The inside of the section on limits. The page puts its controls in `[data-limit-tools]`. */
export function limitsHtml(points: readonly BreakingPoint[], canFly = false): string {
  return `<h3>How much it takes before it crashes</h3>
    <p>The test above flies each condition at one strength. Here a condition is turned up until more than ${pct(CRASH_SHARE)} of flights crash. It is extra detail and does not change the verdict.</p>
    ${points.length ? `<ul class="lab-breaking">${points.map(limitItem).join('')}</ul>
    <p class="lab-key"><span><i class="lab-z h"></i> shown to hold</span><span><i class="lab-z u"></i> not certain</span><span><i class="lab-z b"></i> shown to break</span><span><i class="lab-z s"></i> the crash test's strength</span></p>` : ''}
    ${canFly ? '<div data-limit-tools></div>' : ''}`;
}

function subjectLine(s: LabSubject): string {
  const kind = s.kind === 'built-in' ? 'ships with frontier-fly' : s.kind === 'file' ? esc(s.id) : 'autopilot in the loop';
  return `${esc(s.name)} <small>${kind}</small>`;
}

/** Every crash on the plan of the one building all flights were in. */
function crashMap(scene: LabScene, flights: readonly LabFlight[]): string {
  const at = flights.filter((f) => f.crash);
  const lost = flights.filter((f) => outcomeOf(f) === 'lost');
  if (!at.length && !lost.length) return '';
  const Y = (y: number): number => scene.d - y;
  const boxes = scene.boxes.map((b) => `<rect x="${b[0]! - b[2]! / 2}" y="${Y(b[1]!) - b[3]! / 2}" width="${esc(b[2])}" height="${esc(b[3])}" class="${b[5] ? 'f' : 'w'}"${b[4] ? ` transform="rotate(${((-b[4] / 100) * 180) / Math.PI} ${esc(b[0])} ${Y(b[1]!)})"` : ''}/>`);
  const r = Math.max(scene.w, scene.d) / 75;
  const marks = [
    ...lost.map((f) => `<circle cx="${f.end[0] * 100}" cy="${Y(f.end[1] * 100)}" r="${r}" class="l"><title>${esc(CONDITION_LABELS[f.condition])}: did not come back</title></circle>`),
    ...at.map((f) => {
      const x = f.end[0] * 100;
      const y = Y(f.end[1] * 100);
      return `<path d="M${x - r} ${y - r}l${2 * r} ${2 * r}m0 ${-2 * r}l${-2 * r} ${2 * r}" class="x" stroke-width="${r / 1.8}"><title>${esc(CONDITION_LABELS[f.condition])}: hit ${esc(f.crash!.hit)}</title></path>`;
    }),
  ];
  return `<section class="lab-sec"><h3>Where in the building</h3>
    <svg class="lab-map" viewBox="0 0 ${esc(scene.w)} ${esc(scene.d)}" role="img" aria-label="Floor plan with ${plural(at.length, 'crash', 'crashes')}${lost.length ? ` and ${plural(lost.length, 'flight')} that did not come back` : ''} marked">${boxes.join('')}${marks.join('')}</svg>
    <p class="lab-key"><span><i class="lab-dot" data-r="crash"></i> crash</span>${lost.length ? '<span><i class="lab-dot" data-r="lost"></i> flight that ended away from take-off</span>' : ''}</p></section>`;
}

export interface RenderOptions {
  /** True where any flight can be flown again on request, so every mark plays, not only those with a saved replay. */
  canFly?: boolean;
  /** Where the guide is. */
  guideUrl?: string;
  /** The command that repeats this test, when there is one. */
  command?: string;
}

const GUIDE = 'https://alexnieves-cs.github.io/frontier-fly/docs/crash_test.html';

/** The report's HTML, without a document around it. `mountReplays` (player.ts) makes the replays run. */
export function reportHtml(r: LabReport, o: RenderOptions = {}): string {
  const v = r.verdict;
  const ref = r.reference ? judge(r.reference.flights) : null;
  const has = new Set(r.replays.map((p) => `${p.condition}:${p.seed}`));
  const plays = (id: string, seed: number): boolean => o.canFly === true || has.has(`${id}:${seed}`);
  const of = new Map(r.flights.map((f) => [`${f.condition}:${f.seed}`, f]));
  const seeds = Array.from({ length: r.seeds.count }, (_, i) => r.seeds.base + i);
  const missing = missingFlights(r);
  const anyReplay = o.canFly === true ? r.flights.length > 0 : r.replays.length > 0;

  const rows = v.conditions.map((c) => {
    const other = ref?.conditions.find((x) => x.id === c.id);
    return `<tr data-grade="${esc(c.grade)}">
      <th scope="row"><b>${esc(c.label)}</b><small>${esc(c.what)}</small></th>
      <td class="lab-dots"><div>${seeds.map((s, i) => dot(of.get(`${c.id}:${s}`), c.id, i + 1, plays(c.id, s))).join('')}</div></td>
      <td class="lab-res"><span class="lab-grade" data-g="${esc(c.grade)}"><i aria-hidden="true">${GRADE[c.grade].mark}</i>${GRADE[c.grade].word}</span><small>${esc(resultWords(c))}</small></td>
      ${ref ? `<td class="lab-ref">${other ? esc(resultWords(other)) : 'Not flown'}</td>` : ''}</tr>`;
  });

  const causes = v.causes.map((c) => {
    const example = r.flights.find((f) => causeOf(f) === c.cause && has.has(`${f.condition}:${f.seed}`)) ?? r.flights.find((f) => causeOf(f) === c.cause)!;
    const watch = plays(example.condition, example.seed) ? `<button type="button" class="lab-watch" data-flight="${esc(example.condition)}:${esc(example.seed)}">Watch one</button>` : '';
    return `<li><div class="lab-cause-n"><b>${esc(c.flights)}</b><small>${c.outcome === 'crashed' ? (c.flights === 1 ? 'crash' : 'crashes') : c.flights === 1 ? 'flight' : 'flights'}</small></div><div>
      <h4>${esc(c.title)}</h4>
      <p>${c.hits.length ? `Hit: ${c.hits.map((h) => `${esc(h.hit)} (${esc(h.n)})`).join(', ')}. ` : ''}In: ${c.conditions.map((id) => esc((CONDITION_LABELS[id] ?? id).toLowerCase())).join(', ')}.</p>
      <p class="lab-evidence">For example, ${esc((CONDITION_LABELS[example.condition] ?? '').toLowerCase())}, flight ${esc(example.seed - r.seeds.base + 1)}: ${esc((example.crash ?? example.missed)!.evidence)}</p>
      <p><b>Try:</b> ${esc(c.fix)}</p>${watch}</div></li>`;
  });

  const building = r.building.kind === 'brought' ? `${esc(r.building.name)}${r.building.attribution ? ` <small>${esc(r.building.attribution)}</small>` : ''}` : `${plural(r.seeds.count, 'generated building')} <small>a different one for each column below</small>`;

  const kind = kindnesses(r.drone);
  const top = topCause(v);
  return `<article class="lab-report" data-verdict="${esc(v.verdict)}">
    <header class="lab-head">
      <p class="lab-kicker">Crash test report${r.date ? ` · ${esc(r.date)}` : ''} · simulated flights</p>
      <h2>${esc(v.title)}</h2>
      <p class="lab-summary">${esc(v.summary)}${top ? ` The most common cause: ${esc(top.title[0]!.toLowerCase() + top.title.slice(1))}.` : ''}</p>
      ${missing ? `<p class="lab-partial">This test is not finished: ${missing} of its ${r.seeds.count * CONDITIONS.length} flights did not fly.</p>` : ''}
      <dl class="lab-facts">
        <div><dt>Flights</dt><dd>${esc(v.flights)}</dd></div>
        <div><dt>Crashed</dt><dd>${esc(v.crashed)}<small>${v.flights ? `${pct(v.crashRate)}, ${crashSpread(r)}` : ''}</small></dd></div>
        <div><dt>Did not come back</dt><dd>${esc(v.lost)}</dd></div>
        <div><dt>Building seen</dt><dd>${pct(v.seen)}<small>on average</small></dd></div>
      </dl>
      <dl class="lab-setup">
        <div><dt>Pilot</dt><dd>${subjectLine(r.subject)}</dd></div>
        <div><dt>Drone</dt><dd>${esc(r.drone.name)} <small>${(r.drone.airframe.massKg * 1000).toFixed(0)} g</small></dd></div>
        <div><dt>Building</dt><dd>${building}</dd></div>
      </dl>
      ${r.subject.note ? `<p class="lab-note">${esc(r.subject.note)}</p>` : ''}
      <p class="lab-disclaimer">${esc(DISCLAIMER)}</p>
    </header>

    <section class="lab-sec"><h3>Where it fails</h3>
      <p>Each column is the same ${r.building.kind === 'brought' ? 'start and the same sensor noise' : 'building'}, so reading down a column shows what each condition changed.${anyReplay ? ' Select a mark to watch that flight.' : ''}</p>
      <div class="lab-scroll"><table class="lab-grid"><thead><tr><th scope="col">Condition</th><th scope="col">Flights 1 to ${esc(r.seeds.count)}</th><th scope="col">Result</th>${r.reference ? `<th scope="col">${esc(r.reference.subject.name)}, same flights</th>` : ''}</tr></thead><tbody>${rows.join('')}</tbody></table></div>
      <p class="lab-key"><span><i class="lab-dot" data-r="ok"></i> came back</span><span><i class="lab-dot" data-r="lost"></i> did not come back</span><span><i class="lab-dot" data-r="crash"></i> crashed</span>${v.shutIn ? '<span><i class="lab-dot" data-r="shut"></i> shut in by a door, not counted against it</span>' : ''}</p>
      ${ref ? `<p>${esc(r.reference!.subject.name)} crashed on ${esc(ref.crashed)} of ${esc(ref.flights)} of the same flights, ${crashSpread({ flights: r.reference!.flights, building: r.building })}. Where it came back and this pilot did not, the building is not the reason.</p>` : ''}
    </section>

    ${anyReplay ? `<section class="lab-sec lab-player" data-player${r.replays.length ? '' : ' hidden'}><h3 data-heading>Replay</h3>
      <div class="lab-views">${[0, 1].map((i) => `<figure data-view${i ? ' hidden' : ''}><figcaption><b data-title></b> <span data-result></span></figcaption><canvas role="img" aria-label="Replay"></canvas></figure>`).join('')}</div>
      <div class="lab-controls"><button type="button" data-play>Play</button><input type="range" data-scrub min="0" max="1" step="0.05" value="0" aria-label="Time in the flight" /><output data-clock></output>
        <label>Speed <select data-speed aria-label="Playback speed"><option value="0.25">0.25x</option><option value="1" selected>1x</option><option value="4">4x</option><option value="16">16x</option></select></label></div>
      <p class="lab-evidence" data-note role="status"></p>
      <p class="lab-key"><span><i class="lab-k home"></i> take-off</span><span><i class="lab-k person"></i> person or shut door</span><span><i class="lab-k est"></i> where it thought it was</span></p></section>` : ''}

    ${causes.length ? `<section class="lab-sec"><h3>Why it fails, and what to try</h3><ol class="lab-causes">${causes.join('')}</ol></section>` : ''}
    ${r.building.kind === 'brought' && r.scenes[0] ? crashMap(r.scenes[0], r.flights) : ''}
    ${v.verdict === 'limits' ? `<section class="lab-sec"><h3>What an operator would have to respect</h3><ul class="lab-limits">${v.limits.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></section>` : ''}

    ${r.breaking?.length || o.canFly ? `<section class="lab-sec" data-limits>${limitsHtml(r.breaking ?? [], o.canFly)}</section>` : ''}

    <section class="lab-sec lab-method"><h3>How far to trust it</h3>
      <p>${esc(RATES_NOTE)}</p>
      <p>${esc(fidelityLine())} <a href="${esc((o.guideUrl ?? GUIDE).replace(/crash_test\.html$/, 'fidelity.html'))}">See the comparison</a></p>
      ${r.building.kind === 'brought' ? `<p>${esc(planLine(r.building.plan))}</p>` : ''}
      ${kind.length ? `<details><summary>Where the simulator is easy on this drone</summary><ul>${kind.map((k) => `<li>${esc(k)}</li>`).join('')}</ul></details>` : ''}
    </section>

    <section class="lab-sec lab-method"><h3>How this was tested</h3>
      <p>${esc(r.test)}, frontier-fly ${esc(r.frontierFly)}. ${esc(r.seeds.count)} flights in each condition, ${esc(r.seconds)} seconds each, seeds ${esc(r.seeds.base)} to ${esc(r.seeds.base + r.seeds.count - 1)}${r.seeds.key ? ' drawn with the key below' : ''}. The pilot has to search the building and be back within 1.5 m of take-off when time runs out.</p>
      <details><summary>The rules behind the verdict</summary><ul>
        <li>A condition fails when more than ${pct(CRASH_SHARE)} of its flights crash or more than ${pct(LOST_SHARE)} do not come back. A flight whose only way back was closed by a door counts for neither.</li>
        <li><b>Not ready:</b> any crash on a calm flight, any everyday condition failed, or less than ${pct(MIN_SEEN)} of the building seen on calm flights.</li>
        <li><b>Ready with limits:</b> none of that, but something else went wrong at least once.</li>
        <li><b>Passed:</b> every flight that could come back did, in all ${CONDITIONS.length} conditions, over at least ${PASS_FLIGHTS} flights.</li>
        <li>The ${CONDITIONS.length} conditions share the same ${r.building.kind === 'brought' ? 'starts' : 'buildings'}, so one hard ${r.building.kind === 'brought' ? 'start' : 'building'} can account for many crashes. How many ${r.building.kind === 'brought' ? 'starts' : 'buildings'} it crashed in says as much as the share of flights, and more ${r.building.kind === 'brought' ? 'starts' : 'buildings'} (<code>--depth thorough</code>) say more than either.</li></ul></details>
      <details><summary>What exactly was tested</summary><ul>
        <li>${esc(describeDrone(r.drone))}</li>${r.subject.sha256 ? `<li>Pilot file SHA-256: <code>${esc(r.subject.sha256)}</code></li>` : ''}${r.seeds.key ? `<li>Blind test key, which makes the buildings: <code>${esc(r.seeds.key)}</code></li>` : ''}
        ${o.command ? `<li>Repeat it: <code>${esc(o.command)}</code></li>` : ''}</ul></details>
      <p>The cause of a crash is worked out by rule from its last two seconds. Treat it as where to look first. <a href="${esc(o.guideUrl ?? GUIDE)}">How the crash test works</a></p>
    </section>
  </article>`;
}

/** The report's look. Uses the site's colours where they are defined, and its own in a downloaded file. */
export const REPORT_CSS: string = `
.lab-report{--b:var(--ff-bg,#05080b);--s:var(--ff-surface,#0a1219);--s2:var(--ff-surface-2,#0e1821);--l:var(--ff-line,rgba(255,255,255,.12));--ls:var(--ff-line-strong,rgba(255,255,255,.24));--t:var(--ff-text,#eef4f7);--t2:var(--ff-text-2,#c9d6de);--m:var(--ff-muted,#9db0bc);--a:var(--ff-accent,#56e0ff);--ok:var(--ff-ok,#3dff9a);--w:var(--ff-warn,#ffd166);--d:var(--ff-danger,#ff5d73);color:var(--t);font:400 16px/1.55 var(--ff-font,"Inter","Segoe UI","Helvetica Neue",Helvetica,Arial,sans-serif)}
.lab-report *{box-sizing:border-box}
.lab-report small{color:var(--m);font-size:13.5px;font-weight:400}
.lab-report a{color:var(--a)}
.lab-report code{font:500 .88em var(--ff-mono,ui-monospace,Menlo,Consolas,monospace);background:var(--s2);padding:1px 5px;border-radius:5px;overflow-wrap:anywhere}
.lab-report :focus-visible{outline:2px solid var(--a);outline-offset:2px}
.lab-head{padding:26px 28px;border:1px solid var(--l);border-top:5px solid var(--m);border-radius:14px;background:var(--s)}
[data-verdict=not-ready] .lab-head{border-top-color:var(--d)}[data-verdict=limits] .lab-head{border-top-color:var(--w)}[data-verdict=passed] .lab-head{border-top-color:var(--ok)}
.lab-kicker{margin:0 0 6px;color:var(--m);font-size:14px}
.lab-head h2{margin:0;font-size:clamp(28px,5vw,46px);line-height:1.08;font-weight:750;letter-spacing:-.02em}
.lab-summary{max-width:68ch;margin:12px 0 0;font-size:18px;color:var(--t2)}
.lab-partial{margin:12px 0 0;color:var(--w)}
.lab-facts,.lab-setup{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px 24px;margin:24px 0 0}
.lab-setup{grid-template-columns:repeat(3,minmax(0,1fr));padding-top:18px;border-top:1px solid var(--l)}
.lab-report dt{color:var(--m);font-size:14px}.lab-report dd{margin:2px 0 0}
.lab-facts dd{font-size:30px;line-height:1.15;font-weight:700}.lab-facts small,.lab-setup small{display:block;line-height:1.35}
.lab-setup dd{font-weight:600;overflow-wrap:anywhere}
.lab-note{margin:16px 0 0;color:var(--t2)}
.lab-disclaimer{margin:18px 0 0;max-width:80ch;color:var(--m);font-size:14px}
.lab-sec{margin:36px 0 0}
.lab-sec h3{margin:0 0 8px;font-size:23px;line-height:1.2;font-weight:700;letter-spacing:-.01em}
.lab-sec>p{max-width:75ch;margin:0 0 14px;color:var(--t2)}
.lab-scroll{overflow-x:auto}
.lab-grid{width:100%;border-collapse:collapse}
.lab-grid th,.lab-grid td{padding:10px 14px 10px 0;border-bottom:1px solid var(--l);text-align:left;vertical-align:middle}
.lab-grid thead th{color:var(--m);font-size:14px;font-weight:500}
.lab-grid tbody th{font-weight:400;width:34%}.lab-grid tbody th small{display:block;line-height:1.35}
.lab-dots>div{display:flex;flex-wrap:wrap;gap:2px;max-width:300px}
@media(min-width:900px){.lab-dots>div{width:300px}}
.lab-dot{position:relative;display:inline-block;flex:none;width:28px;height:28px;padding:0;border:0;border-radius:7px;background:none;color:inherit;vertical-align:middle}
button.lab-dot{cursor:pointer}button.lab-dot:hover{background:var(--s2)}
.lab-dot[aria-current]{background:var(--s2);box-shadow:inset 0 0 0 1.5px var(--a)}
.lab-dot::before,.lab-dot::after{content:"";position:absolute;left:50%;top:50%;transform:translate(-50%,-50%)}
.lab-dot[data-r=ok]::before{width:8px;height:8px;border-radius:50%;background:var(--ok)}
.lab-dot[data-r=lost]::before{width:14px;height:14px;border-radius:50%;border:2.5px solid var(--w)}
.lab-dot[data-r=shut]::before{width:12px;height:12px;border:2px solid var(--m);border-radius:2px}
.lab-dot[data-r=none]::before{width:6px;height:2px;background:var(--m)}
.lab-dot[data-r=crash]::before,.lab-dot[data-r=crash]::after{width:18px;height:3.5px;border-radius:2px;background:var(--d);transform:translate(-50%,-50%) rotate(45deg)}
.lab-dot[data-r=crash]::after{transform:translate(-50%,-50%) rotate(-45deg)}
.lab-key{display:flex;flex-wrap:wrap;gap:4px 18px;margin:12px 0 0!important;color:var(--m)!important;font-size:14px}
.lab-key span{display:inline-flex;align-items:center;gap:4px}.lab-key .lab-dot{width:22px;height:22px}
.lab-res{min-width:150px}.lab-res small{display:block}
.lab-grade{display:inline-flex;align-items:center;gap:7px;font-weight:600}
.lab-grade i{display:inline-grid;place-items:center;width:19px;height:19px;border-radius:50%;font:800 12px/1 sans-serif;color:#05080b;background:var(--ok)}
.lab-grade[data-g=warn] i{background:var(--w)}.lab-grade[data-g=fail] i{background:var(--d)}
.lab-ref{color:var(--m);font-size:14px;min-width:120px}
.lab-views{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:16px}
.lab-views figure{margin:0;min-width:0}.lab-views figcaption{margin:0 0 6px;color:var(--t2);font-size:15px}
.lab-views canvas{display:block;width:100%;border-radius:10px;background:#0b141b}
.lab-player [hidden]{display:none}
.lab-controls{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;margin:12px 0 0}
.lab-controls button,.lab-watch,.lab-controls select{min-height:38px;padding:0 16px;border:1px solid var(--ls);border-radius:9px;background:var(--s2);color:var(--t);font:600 15px/1 inherit;font-family:inherit;cursor:pointer}
.lab-controls button{min-width:84px}.lab-controls select{padding:0 8px}
.lab-controls input{flex:1 1 180px;min-width:120px;height:28px;accent-color:var(--a)}
.lab-controls output{color:var(--t2);font-variant-numeric:tabular-nums;font-size:14px}
.lab-controls label{color:var(--m);font-size:14px}
.lab-evidence{color:var(--t2)}
.lab-player>.lab-evidence{min-height:1.55em;margin:10px 0 0}
.lab-k{width:12px;height:12px;border-radius:50%;margin-right:3px}.lab-k.home{border:1.5px solid var(--t)}.lab-k.person{background:var(--w)}.lab-k.est{border:1.5px dashed #c9a7ff}
.lab-causes{list-style:none;margin:0;padding:0}
.lab-causes li{display:grid;grid-template-columns:74px minmax(0,1fr);gap:18px;padding:18px 0;border-top:1px solid var(--l)}
.lab-cause-n b{display:block;font-size:34px;line-height:1}
.lab-causes h4{margin:0 0 4px;font-size:18px}.lab-causes p{margin:0 0 6px;max-width:75ch;color:var(--t2)}.lab-causes p b{color:var(--t)}
.lab-watch{margin-top:6px}
.lab-map{display:block;width:100%;max-width:760px;max-height:560px;border-radius:10px;background:#0b141b}
.lab-map .w{fill:#8fa3b0}.lab-map .f{fill:#3a4a56}.lab-map .x{stroke:var(--d);fill:none}.lab-map .l{fill:none;stroke:var(--w);stroke-width:12}
.lab-breaking{list-style:none;margin:0;padding:0}.lab-breaking li{padding:16px 0;border-top:1px solid var(--l)}
.lab-breaking h4{margin:0 0 10px;font-size:18px}.lab-breaking p{margin:0 0 6px;max-width:75ch;color:var(--t2)}
.lab-limit{display:block;width:100%;height:20px;border-radius:5px}.lab-limit .u{fill:var(--ls)}.lab-limit .h{fill:var(--ok)}.lab-limit .b{fill:var(--d)}
.lab-limit path{stroke:var(--t);stroke-width:3;vector-effect:non-scaling-stroke}.lab-limit .e{stroke:var(--b);stroke-width:9}
.lab-breaking .lab-ends{display:flex;justify-content:space-between;gap:12px;max-width:none;margin:4px 0 8px;color:var(--m);font-size:14px}
.lab-breaking summary{cursor:pointer;color:var(--a)}.lab-levels{margin:8px 0 0;border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:15px}.lab-levels th,.lab-levels td{padding:4px 18px 4px 0;text-align:left;font-weight:400}.lab-levels thead th{color:var(--m);font-size:14px}
.lab-z{width:18px;height:10px;border-radius:3px;margin-right:3px}.lab-z.h{background:var(--ok)}.lab-z.u{background:var(--ls)}.lab-z.b{background:var(--d)}.lab-z.s{width:3px;height:16px;border-radius:0;background:var(--t);margin-left:6px}
.lab-limits{margin:0;padding-left:20px}.lab-limits li{margin:0 0 6px}
.lab-method details{margin:0 0 10px;padding:0}.lab-method summary{cursor:pointer;color:var(--a)}.lab-method ul{margin:8px 0 14px;padding-left:20px;color:var(--t2)}
@media(max-width:720px){.lab-head{padding:20px 18px}.lab-facts{grid-template-columns:repeat(2,minmax(0,1fr))}.lab-setup{grid-template-columns:minmax(0,1fr)}
.lab-grid thead{position:absolute;clip-path:inset(50%);height:1px;overflow:hidden}.lab-grid,.lab-grid tbody,.lab-grid tr,.lab-grid th,.lab-grid td{display:block;width:auto!important}.lab-grid tr{padding:12px 0;border-bottom:1px solid var(--l)}.lab-grid th,.lab-grid td{border:0;padding:3px 0}.lab-res small{display:inline;margin-left:8px}
.lab-causes li{grid-template-columns:52px minmax(0,1fr);gap:10px}}
@media print{.lab-report{--b:#fff;--s:#fff;--s2:#f2f2f2;--l:#ccc;--ls:#999;--t:#111;--t2:#333;--m:#555;--a:#0a5c78;--ok:#1f7a4c;--w:#8a5a16;--d:#b3261e}.lab-controls,.lab-watch{display:none}.lab-grade i{color:#fff}.lab-causes li,.lab-grid tr,.lab-views{break-inside:avoid}.lab-map,.lab-dot,.lab-limit,.lab-z,.lab-grade i{print-color-adjust:exact;-webkit-print-color-adjust:exact}}
`;

/** The id of the element that holds the report itself in a downloaded file, so the file can be opened again. */
export const REPORT_DATA_ID = 'crash-test-report';

/**
 * The whole report as one HTML file that needs nothing else: no network, no account. Its policy lets it run its
 * own replay player and load nothing.
 */
export function reportDocument(r: LabReport, o: Omit<RenderOptions, 'canFly'> = {}): string {
  const json = JSON.stringify(r).replace(/</g, '\\u003c');
  const title = `${r.verdict.title}: ${r.subject.name}, crash test`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'" />
<meta name="color-scheme" content="dark" /><title>${esc(title)}</title>
<style>html,body{margin:0;background:#05080b}main{max-width:1080px;margin:0 auto;padding:24px 16px 64px}footer{margin-top:40px;color:#9db0bc;font:400 14px/1.5 "Segoe UI",Helvetica,Arial,sans-serif}footer a{color:#56e0ff}@media print{html,body{background:#fff}}${REPORT_CSS}</style></head>
<body><main>${reportHtml(r, o)}
<footer>Made with the <a href="https://alexnieves-cs.github.io/frontier-fly/lab.html">frontier-fly crash test</a>, which is free and open source. Open this file there to check or repeat it.</footer></main>
<script type="application/json" id="${REPORT_DATA_ID}">${json}</script>
<script>(${mountReplays.toString()})(document.querySelector('.lab-report'), JSON.parse(document.getElementById('${REPORT_DATA_ID}').textContent), ${JSON.stringify(CONDITION_LABELS)});</script>
</body></html>
`;
}

/** The report inside a file someone saved: the JSON itself, or the HTML file made from it. */
export function reportText(file: string): string {
  if (!/^\s*</.test(file)) return file;
  const open = `<script type="application/json" id="${REPORT_DATA_ID}">`;
  const at = file.indexOf(open);
  const end = at < 0 ? -1 : file.indexOf('</script>', at);
  return end < 0 ? file : file.slice(at + open.length, end);
}
