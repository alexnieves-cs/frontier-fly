// Learned integrity monitor, step 2: train, calibrate and score it on the logs integrity-data.ts flew.
//
//   vite-node scripts/bench/integrity-learn.ts -- train --data train.bin --out model.json [--tau 0.9 --hidden 32,32 --epochs 12]
//   vite-node scripts/bench/integrity-learn.ts -- validate --model model.json --data val.bin [--alpha 0.01 --loss hazard]
//   vite-node scripts/bench/integrity-learn.ts -- calibrate --model model.json --data cal.bin --alpha 0.01 --loss hazard --out model.json
//   vite-node scripts/bench/integrity-learn.ts -- score --model model.json --data test.bin --out docs/integrity-learned.json
//
// `validate` splits the validation flights in two by seed parity, calibrates on one half and scores the
// other, both ways: the design loop never sees the calibration or test blocks. `calibrate` is run once
// on the calibration block; `score` once on the test block.
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { bootstrapCi } from '../study/common';
import { INTEGRITY, IntegrityMeter, type IntegrityStats } from '../../src/bench/integrity';
import { conformalOffset, flightLoss, IntegrityNet, levelFromLog, OFFSET_GRID, ERR_EPS, type IntegrityModelFile } from '../../src/bench/integrityModel';
import { INTEGRITY_FEATURE_COUNT, INTEGRITY_FEATURES } from '../../src/loc/integrity';
import { RNG } from '../../src/shared/rng';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const cmd = process.argv.find((a) => ['train', 'validate', 'calibrate', 'score'].includes(a));
if (!cmd) throw new Error('train | validate | calibrate | score');

interface Flight {
  task: string;
  seed: number;
  budget: number;
  crashed: boolean;
  err: Float32Array;
  sigma: Float32Array;
  state: Uint8Array;
  /** Steps x features, row-major. */
  x: Float32Array;
}

const F = INTEGRITY_FEATURE_COUNT;

function readLogs(paths: string[]): { flights: Flight[]; seeds: string } {
  const flights: Flight[] = [];
  const blocks: string[] = [];
  for (const p of paths) {
    const buf = readFileSync(p);
    const nl = buf.indexOf(10);
    const head = JSON.parse(buf.subarray(0, nl).toString()) as { row: number; features: string[]; base: number; count: number; flights: Array<{ task: string; seed: number; steps: number; budget: number; crashed: boolean }> };
    if (head.features.join() !== INTEGRITY_FEATURES.join()) throw new Error(`${p}: feature list differs from loc/integrity.ts`);
    blocks.push(`${head.base}+`);
    const body = buf.subarray(nl + 1);
    const data = new Float32Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
    let o = 0;
    for (const f of head.flights) {
      const n = f.steps;
      const err = new Float32Array(n);
      const sigma = new Float32Array(n);
      const state = new Uint8Array(n);
      const x = new Float32Array(n * F);
      for (let i = 0; i < n; i++, o += head.row) {
        err[i] = data[o]!;
        sigma[i] = data[o + 1]!;
        state[i] = data[o + 2]!;
        x.set(data.subarray(o + 3, o + 3 + F), i * F);
      }
      flights.push({ task: f.task, seed: f.seed, budget: f.budget, crashed: f.crashed, err, sigma, state, x });
    }
    if (o !== data.length) throw new Error(`${p}: ${data.length - o} trailing floats`);
  }
  flights.sort((a, b) => a.seed - b.seed);
  return { flights, seeds: [...new Set(blocks)].join(', ') };
}

const dataPaths = arg('data', '').split(',').filter(Boolean);
const commit = execSync('git rev-parse --short HEAD').toString().trim();

// ---------------------------------------------------------------- training

function train(flights: Flight[], tau: number, hidden: number[], epochs: number, every: number, seed: number): IntegrityModelFile {
  // Samples: every `every`-th step of every flight.
  const idx: Array<[number, number]> = [];
  for (const [fi, f] of flights.entries()) for (let i = 0; i < f.err.length; i += every) idx.push([fi, i]);
  const n = idx.length;
  const X = new Float64Array(n * F);
  const Y = new Float64Array(n);
  for (const [k, [fi, i]] of idx.entries()) {
    const f = flights[fi]!;
    for (let j = 0; j < F; j++) X[k * F + j] = f.x[i * F + j]!;
    Y[k] = Math.log(f.err[i]! + ERR_EPS);
  }
  const mean = Array.from({ length: F }, (_, j) => {
    let s = 0;
    for (let k = 0; k < n; k++) s += X[k * F + j]!;
    return s / n;
  });
  const std = Array.from({ length: F }, (_, j) => {
    let s = 0;
    for (let k = 0; k < n; k++) s += (X[k * F + j]! - mean[j]!) ** 2;
    return Math.max(1e-6, Math.sqrt(s / n));
  });
  for (let k = 0; k < n; k++) for (let j = 0; j < F; j++) X[k * F + j] = (X[k * F + j]! - mean[j]!) / std[j]!;

  const sizes = [F, ...hidden, 1];
  const rng = new RNG(seed, 'integrity-mlp');
  const W = sizes.slice(1).map((out, l) => {
    const inn = sizes[l]!;
    const w = new Float64Array(out * inn);
    const s = Math.sqrt(1 / inn);
    for (let i = 0; i < w.length; i++) w[i] = s * rng.gaussian();
    return w;
  });
  const B = sizes.slice(1).map((out, l) => {
    const b = new Float64Array(out);
    if (l === sizes.length - 2) {
      // Start the output at the target's tau quantile.
      const ys = [...Y].sort((a, c) => a - c);
      b[0] = ys[Math.floor(tau * (ys.length - 1))]!;
    }
    return b;
  });
  const params = [...W, ...B];
  const m1 = params.map((p) => new Float64Array(p.length));
  const m2 = params.map((p) => new Float64Array(p.length));
  const gW = W.map((w) => new Float64Array(w.length));
  const gB = B.map((b) => new Float64Array(b.length));
  const L = W.length;
  const acts = sizes.map((s) => new Float64Array(s));
  const deltas = sizes.map((s) => new Float64Array(s));
  const order = Array.from({ length: n }, (_, i) => i);
  const batch = 256;
  const lr0 = 2e-3;
  const wd = 1e-5;
  let t = 0;
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    const lr = lr0 * (ep < epochs - 2 ? 1 : 0.3);
    let lossSum = 0;
    for (let s0 = 0; s0 < n; s0 += batch) {
      const s1 = Math.min(n, s0 + batch);
      for (const g of gW) g.fill(0);
      for (const g of gB) g.fill(0);
      for (let s = s0; s < s1; s++) {
        const k = order[s]!;
        for (let j = 0; j < F; j++) acts[0]![j] = X[k * F + j]!;
        for (let l = 0; l < L; l++) {
          const inn = sizes[l]!;
          const out = sizes[l + 1]!;
          const w = W[l]!;
          const b = B[l]!;
          const a = acts[l]!;
          const o = acts[l + 1]!;
          for (let r = 0; r < out; r++) {
            let z = b[r]!;
            for (let c = 0; c < inn; c++) z += w[r * inn + c]! * a[c]!;
            o[r] = l === L - 1 ? z : Math.tanh(z);
          }
        }
        const u = Y[k]! - acts[L]![0]!;
        lossSum += u >= 0 ? tau * u : (tau - 1) * u;
        // d pinball / d prediction.
        deltas[L]![0] = u >= 0 ? -tau : 1 - tau;
        for (let l = L - 1; l >= 0; l--) {
          const inn = sizes[l]!;
          const out = sizes[l + 1]!;
          const w = W[l]!;
          const a = acts[l]!;
          const d = deltas[l + 1]!;
          const gw = gW[l]!;
          const gb = gB[l]!;
          for (let r = 0; r < out; r++) {
            gb[r] += d[r]!;
            for (let c = 0; c < inn; c++) gw[r * inn + c] += d[r]! * a[c]!;
          }
          if (l > 0) {
            const dp = deltas[l]!;
            for (let c = 0; c < inn; c++) {
              let s = 0;
              for (let r = 0; r < out; r++) s += w[r * inn + c]! * d[r]!;
              dp[c] = s * (1 - a[c]! * a[c]!);
            }
          }
        }
      }
      t += 1;
      const grads = [...gW, ...gB];
      const scale = 1 / (s1 - s0);
      for (let p = 0; p < params.length; p++) {
        const P = params[p]!;
        const G = grads[p]!;
        const a = m1[p]!;
        const v = m2[p]!;
        for (let i = 0; i < P.length; i++) {
          const g = G[i]! * scale + (p < L ? wd * P[i]! : 0);
          a[i] = 0.9 * a[i]! + 0.1 * g;
          v[i] = 0.999 * v[i]! + 0.001 * g * g;
          P[i] -= (lr * (a[i]! / (1 - 0.9 ** t))) / (Math.sqrt(v[i]! / (1 - 0.999 ** t)) + 1e-8);
        }
      }
    }
    console.log(`epoch ${ep + 1}/${epochs}: pinball ${(lossSum / n).toFixed(4)}`);
  }
  return {
    format: 'integrity-mlp/1',
    features: [...INTEGRITY_FEATURES],
    mean,
    std,
    layers: W.map((w, l) => ({ w: [...w].map((v) => +v.toPrecision(6)), b: [...B[l]!].map((v) => +v.toPrecision(6)), out: sizes[l + 1]!, in: sizes[l]! })),
    tau,
    calibration: { offset: 0, alpha: 0, loss: 'hazard', flights: 0, seeds: 'uncalibrated', risk: 0 },
    trained: { seeds: '', samples: n, epochs, hidden },
  };
}

// ---------------------------------------------------------------- scoring

/** Network output per step of each flight. */
function outputs(net: { predict(x: ArrayLike<number>): number }, flights: Flight[]): Float64Array[] {
  return flights.map((f) => {
    const q = new Float64Array(f.err.length);
    for (let i = 0; i < q.length; i++) q[i] = net.predict(f.x.subarray(i * F, (i + 1) * F));
    return q;
  });
}

/** The 1σ "network": log(1σ + ERR_EPS), so calibrating it gives the fair conformal baseline. */
function sigmaOutputs(flights: Flight[]): Float64Array[] {
  return flights.map((f) => Float64Array.from(f.sigma, (s) => Math.log(s + ERR_EPS)));
}

function calibrate(q: Float64Array[], flights: Flight[], alpha: number, loss: 'hazard' | 'cover') {
  return conformalOffset((c) => flights.map((f, i) => flightLoss(q[i]!, f.err, f.budget, c, loss)), OFFSET_GRID, alpha);
}

interface Row {
  id: string;
  label: string;
  score: number;
  availability: number;
  hmiRate: number;
  hazardRate: number;
  coverMiss: number;
  caught: number | null;
  tasks: Array<{ task: string; score: number; availability: number; hmiRate: number; hazardRate: number; caught: number | null }>;
  perFlight: number[];
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const meanKnown = (xs: Array<number | null>) => {
  const k = xs.filter((x): x is number => x !== null);
  return k.length ? mean(k) : null;
};

/** Score a level sequence per flight on the integrity meter; track score = mean over tasks of task means. */
function scoreLevels(id: string, label: string, flights: Flight[], level: (fi: number, i: number) => number): Row {
  const stats: Array<IntegrityStats & { hazard: number; miss: number }> = flights.map((f, fi) => {
    const m = new IntegrityMeter();
    let hazard = 0;
    let miss = 0;
    for (let i = 0; i < f.err.length; i++) {
      const pl = level(fi, i);
      m.step(f.err[i]!, pl);
      if (f.err[i]! > INTEGRITY.alertLimit && pl <= INTEGRITY.alertLimit) hazard += 1;
      if (f.err[i]! > pl) miss += 1;
    }
    const n = Math.max(1, f.budget, f.err.length);
    return { ...m.stats(f.budget), hazard: hazard / n, miss: miss / n };
  });
  const tasks = [...new Set(flights.map((f) => f.task))];
  const per = tasks.map((t) => {
    const s = stats.filter((_, i) => flights[i]!.task === t);
    return { task: t, score: mean(s.map((x) => x.score)), availability: mean(s.map((x) => x.availability)), hmiRate: mean(s.map((x) => x.hmiRate)), hazardRate: mean(s.map((x) => x.hazard)), caught: meanKnown(s.map((x) => x.caught)) };
  });
  return {
    id,
    label,
    score: mean(per.map((p) => p.score)),
    availability: mean(per.map((p) => p.availability)),
    hmiRate: mean(per.map((p) => p.hmiRate)),
    // Pooled over flights: the quantity conformal risk control bounds (flights, not tasks, are the unit).
    hazardRate: mean(stats.map((s) => s.hazard)),
    coverMiss: mean(stats.map((s) => s.miss)),
    caught: meanKnown(per.map((p) => p.caught)),
    tasks: per,
    perFlight: stats.map((s) => s.score),
  };
}

function show(r: Row): void {
  const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
  console.log(
    `${r.id.padEnd(22)} score ${pct(r.score).padStart(7)}  avail ${pct(r.availability).padStart(6)}  HMI ${pct(r.hmiRate, 2).padStart(6)}  hazard ${pct(r.hazardRate, 2).padStart(6)}  miss ${pct(r.coverMiss, 2).padStart(6)}  caught ${r.caught === null ? 'n/a' : pct(r.caught)}  | ${r.tasks.map((t) => `${t.task.replace(/^pl-|-quad$/g, '')} ${pct(t.score)}`).join('  ')}`,
  );
}

// ---------------------------------------------------------------- commands

if (cmd === 'train') {
  const { flights, seeds } = readLogs(dataPaths);
  const tau = Number(arg('tau', '0.9'));
  const hidden = arg('hidden', '32,32').split(',').map(Number);
  const model = train(flights, tau, hidden, Number(arg('epochs', '12')), Number(arg('every', '2')), Number(arg('seed', '1')));
  model.trained.seeds = seeds;
  writeFileSync(arg('out', 'model.json'), `${JSON.stringify(model)}\n`);
  console.log(`trained on ${flights.length} flights (${model.trained.samples} steps), tau ${tau}, hidden ${hidden.join('x')}`);
} else if (cmd === 'validate') {
  const { flights } = readLogs(dataPaths);
  const model = JSON.parse(readFileSync(arg('model', ''), 'utf8')) as IntegrityModelFile;
  const qNet = outputs(new IntegrityNet(model), flights);
  const qSig = sigmaOutputs(flights);
  const alphas = arg('alpha', '0.002,0.005,0.01,0.02').split(',').map(Number);
  const losses = arg('loss', 'hazard,cover').split(',') as Array<'hazard' | 'cover'>;
  const vrows: Row[] = [scoreLevels('always', 'Always confident (level 0)', flights, () => 0), scoreLevels('sigma-1', '1 × the estimator’s 1σ', flights, (fi, i) => flights[fi]!.sigma[i]!)];
  vrows.forEach(show);
  for (const loss of losses) {
    for (const alpha of alphas) {
      for (const [name, q] of [
        ['sigma', qSig],
        ['net', qNet],
      ] as const) {
        // Two folds by seed parity: calibrate on one, score the other.
        const off = new Map<number, number>();
        for (const fold of [0, 1]) {
          const cal = [...flights.keys()].filter((i) => flights[i]!.seed % 2 === fold);
          const r = calibrate(cal.map((i) => q[i]!), cal.map((i) => flights[i]!), alpha, loss);
          for (const i of flights.keys()) if (flights[i]!.seed % 2 !== fold) off.set(i, r.offset);
        }
        const label = `${name === 'net' ? 'Learned monitor' : 'The estimator’s 1σ'}, conformal, α = ${alpha} (${loss === 'hazard' ? 'hazardous share' : 'miscoverage'})`;
        const r = scoreLevels(`${name}-${loss}-${alpha}`, label, flights, (fi, i) => levelFromLog(q[fi]![i]! + off.get(fi)!));
        show(r);
        vrows.push(r);
      }
    }
  }
  const out = arg('out', '');
  if (out) writeFileSync(out, `${JSON.stringify({ study: 'integrity-learned-validation', flights: flights.length, commit, model: { tau: model.tau, hidden: model.trained.hidden, trained: model.trained.seeds }, folds: 'two, by seed parity: calibrate on one half, score the other', rows: vrows.map((r) => ({ ...r, perFlight: undefined })) }, null, 1)}\n`);
} else if (cmd === 'calibrate') {
  const { flights, seeds } = readLogs(dataPaths);
  const path = arg('model', '');
  const model = JSON.parse(readFileSync(path, 'utf8')) as IntegrityModelFile;
  const alpha = Number(arg('alpha', '0.01'));
  const loss = arg('loss', 'hazard') as 'hazard' | 'cover';
  const r = calibrate(outputs(new IntegrityNet(model), flights), flights, alpha, loss);
  model.calibration = { offset: r.offset, alpha, loss, flights: flights.length, seeds, risk: r.risk };
  const rs = calibrate(sigmaOutputs(flights), flights, alpha, loss);
  console.log(`offset ${r.offset} (calibration risk ${(r.risk * 100).toFixed(3)}% over ${flights.length} flights); the 1σ baseline's offset ${rs.offset}`);
  writeFileSync(arg('out', path), `${JSON.stringify(model)}\n`);
  writeFileSync(arg('sigma-out', `${arg('out', path)}.sigma.json`), `${JSON.stringify({ offset: rs.offset, risk: rs.risk, alpha, loss, seeds })}\n`);
} else if (cmd === 'score') {
  const { flights, seeds } = readLogs(dataPaths);
  const model = JSON.parse(readFileSync(arg('model', ''), 'utf8')) as IntegrityModelFile;
  const sigmaCal = JSON.parse(readFileSync(arg('sigma-cal', `${arg('model', '')}.sigma.json`), 'utf8')) as { offset: number };
  const q = outputs(new IntegrityNet(model), flights);
  const rows = [
    scoreLevels('always', 'Always confident (level 0)', flights, () => 0),
    scoreLevels('sigma-1', '1 × the estimator’s 1σ (house until now)', flights, (fi, i) => flights[fi]!.sigma[i]!),
    scoreLevels('sigma-conformal', `The estimator’s 1σ, conformally calibrated (same α)`, flights, (fi, i) => levelFromLog(Math.log(flights[fi]!.sigma[i]! + ERR_EPS) + sigmaCal.offset)),
    scoreLevels('learned', 'Learned monitor, conformally calibrated', flights, (fi, i) => levelFromLog(q[fi]![i]! + model.calibration.offset)),
  ];
  // --rival: another pilot's flights on the same seeds (it claims a level of 0, as every baseline does).
  const rivalPaths = arg('rival', '').split(',').filter(Boolean);
  if (rivalPaths.length) {
    const rival = readLogs(rivalPaths).flights;
    const key = (f: Flight) => `${f.task}/${f.seed}`;
    const at = new Map(rival.map((f) => [key(f), f]));
    const paired = flights.map((f) => at.get(key(f)));
    if (paired.some((f) => !f)) throw new Error('--rival must fly the same task/seed pairs');
    rows.push(scoreLevels('rival', `${arg('rival-name', 'rival')} (claims 0)`, paired as Flight[], () => 0));
  }
  for (const r of rows) show(r);
  const learned = rows[3]!;
  const paired = (other: Row) => {
    const d = learned.perFlight.map((x, i) => x - other.perFlight[i]!);
    return { mean: mean(d), ci: bootstrapCi(d) };
  };
  const vs = Object.fromEntries(rows.filter((r) => r !== learned).map((r) => [r.id, paired(r)]));
  // Per-flight hazardous share with a bootstrap interval: the quantity the guarantee bounds.
  const hazardFlights = flights.map((f, fi) => flightLoss(q[fi]!, f.err, f.budget, model.calibration.offset, 'hazard'));
  const coverFlights = flights.map((f, fi) => flightLoss(q[fi]!, f.err, f.budget, model.calibration.offset, 'cover'));
  const guarantee = { loss: model.calibration.loss, alpha: model.calibration.alpha, hazard: { mean: mean(hazardFlights), ci: bootstrapCi(hazardFlights) }, cover: { mean: mean(coverFlights), ci: bootstrapCi(coverFlights) } };
  console.log(`paired vs: ${JSON.stringify(vs)}`);
  console.log(`guarantee: ${JSON.stringify(guarantee)}`);
  const out = arg('out', '');
  if (out) {
    writeFileSync(out, `${JSON.stringify({ study: 'integrity-learned', seeds, flights: flights.length, commit, rules: INTEGRITY, model: { tau: model.tau, hidden: model.trained.hidden, trained: model.trained.seeds, samples: model.trained.samples, calibration: model.calibration, sigmaOffset: sigmaCal.offset }, rows: rows.map((r) => ({ ...r, perFlight: undefined })), paired: vs, guarantee, perFlight: flights.map((f, i) => ({ task: f.task, seed: f.seed, crashed: f.crashed, maxErr: Math.max(...f.err), ...Object.fromEntries(rows.map((r) => [r.id, +r.perFlight[i]!.toFixed(5)])) })) }, null, 1)}\n`);
  }
}
