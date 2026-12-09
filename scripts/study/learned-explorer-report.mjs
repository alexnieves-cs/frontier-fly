// Paired comparison of the learned explorer against the view-first planner and information gain on its
// report-only blocks (bench/results/learned-<base>-<track>/, flown once; docs/LEARNED_EXPLORER.md).
// Writes docs/learned-explorer.json.   node scripts/study/learned-explorer-report.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const value = (e) => (e.watch ? e.watch.score : e.camera.footprint);
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Track score (mean over tasks of the per-task mean) of a − b, flights paired by task and seed, with a 95% bootstrap interval. */
function paired(a, b, n = 10000) {
  const key = (e) => `${e.task}/${e.seed}`;
  const bm = new Map(b.map((e) => [key(e), e]));
  const byTask = new Map();
  for (const e of a) {
    const o = bm.get(key(e));
    if (!o) throw new Error(`unpaired flight ${key(e)}`);
    if (!byTask.has(e.task)) byTask.set(e.task, []);
    byTask.get(e.task).push(value(e) - value(o));
  }
  const tasks = [...byTask.values()];
  const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const r = rng(7);
  const draws = [];
  for (let i = 0; i < n; i++) draws.push(mean(tasks.map((d) => mean(d.map(() => d[Math.floor(r() * d.length)])))));
  draws.sort((x, y) => x - y);
  return { diff: mean(tasks.map(mean)), ci: [draws[Math.floor(n * 0.025)], draws[Math.floor(n * 0.975)]] };
}
const score = (eps) => {
  const byTask = new Map();
  for (const e of eps) (byTask.get(e.task) ?? byTask.set(e.task, []).get(e.task)).push(value(e));
  const ms = [...byTask.values()].map((v) => v.reduce((s, x) => s + x, 0) / v.length);
  return ms.reduce((s, x) => s + x, 0) / ms.length;
};

const rows = [];
for (const dir of readdirSync('bench/results').filter((d) => /^learned-\d+-/.test(d)).sort()) {
  const [, base, track] = dir.match(/^learned-(\d+)-(.+)$/);
  const load = (id) => JSON.parse(readFileSync(`bench/results/${dir}/${id}.json`, 'utf8')).episodes;
  const L = load('learned-view');
  const V = load('planner-view');
  const G = load('info-gain');
  const pilot = (eps) => ({ score: score(eps), crashes: eps.filter((e) => e.crashed).length, ...(eps.some((e) => e.returned !== undefined) ? { home: eps.filter((e) => e.returned).length } : {}) });
  rows.push({ track, block: Number(base), flights: L.length, learned: pilot(L), viewFirst: pilot(V), infoGain: pilot(G), vsViewFirst: paired(L, V), vsInfoGain: paired(L, G) });
}
writeFileSync('docs/learned-explorer.json', `${JSON.stringify({ source: 'scripts/study/learned-explorer-report.mjs over bench/results/learned-*', rows }, null, 1)}\n`);
const f = (x) => (x * 100).toFixed(1);
for (const r of rows) console.log(`${r.track.padEnd(10)} learned ${f(r.learned.score)} (${r.learned.crashes}) view-first ${f(r.viewFirst.score)} (${r.viewFirst.crashes}) info-gain ${f(r.infoGain.score)} (${r.infoGain.crashes})  vs view-first ${f(r.vsViewFirst.diff)} [${f(r.vsViewFirst.ci[0])}, ${f(r.vsViewFirst.ci[1])}]  vs info-gain ${f(r.vsInfoGain.diff)} [${f(r.vsInfoGain.ci[0])}, ${f(r.vsInfoGain.ci[1])}]`);
