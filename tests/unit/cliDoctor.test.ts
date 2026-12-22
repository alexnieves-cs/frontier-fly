// The CLI's error contract (scripts/cli/errors.ts) and `frontier-fly doctor` (scripts/cli/doctor.ts):
// every failure ends in a message, a next step and a stated exit code; doctor names what is broken.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UsageError } from '../../scripts/cli/args';
import { doctorText, loadReferenceFlight, runDoctor } from '../../scripts/cli/doctor';
import { CliError, classify, EXIT, formatError, nodeVersionError, wantsJsonErrors, writeError } from '../../scripts/cli/errors';
import { main } from '../../scripts/cli/frontier-fly';
import { referenceFromResults, writeReferenceFlight } from '../../scripts/cli/referenceFlight.mjs';

const errno = (code: string) => Object.assign(new Error(`${code}: boom`), { code });

describe('CLI errors', () => {
  it('sorts every thrown value into a kind, an exit code and a next step', () => {
    expect(classify(new UsageError('unknown option --sed'), 'mission')).toMatchObject({ kind: 'usage', exitCode: 2, hint: expect.stringContaining('frontier-fly mission --help') });
    expect(classify(new CliError('environment', 'missing x', 'reinstall'))).toEqual({ kind: 'environment', exitCode: 3, message: 'missing x', hint: 'reinstall' });
    expect(classify(new ReferenceError('WebAssembly is not defined'))).toMatchObject({ kind: 'environment', exitCode: 3, hint: expect.stringContaining('--jitless') });
    expect(classify(errno('ENOMEM'))).toMatchObject({ kind: 'environment', code: 'ENOMEM' });
    const bug = classify(new TypeError('x is undefined'));
    expect(bug).toMatchObject({ kind: 'internal', exitCode: 1, message: 'internal error: x is undefined' });
    expect(bug.hint).toMatch(/issues\/new/);
    expect(classify('a string')).toMatchObject({ kind: 'internal', message: 'internal error: a string' });
    expect(EXIT).toEqual({ ok: 0, failure: 1, usage: 2, environment: 3 });
  });

  it('turns write failures into a fix for that path', () => {
    expect(writeError('/out/r.json', errno('ENOENT'))!.hint).toMatch(/mkdir -p \/out/);
    for (const code of ['EACCES', 'EPERM', 'EROFS']) expect(writeError('/r.json', errno(code))!.hint).toMatch(/--user/);
    expect(writeError('/tmp', errno('EISDIR'))!.message).toMatch(/is a folder/);
    expect(writeError('/a/b', errno('ENOTDIR'))!.message).toMatch(/not a folder/);
    expect(writeError('/r.json', errno('ENOSPC'))!.message).toMatch(/disk is full/);
    expect(writeError('/r.json', errno('EWHATEVER'))).toBeNull();
    expect(writeError('/r.json', new Error('no code'))).toBeNull();
  });

  it('refuses a Node older than 22 with the way out', () => {
    expect(nodeVersionError('22.0.0')).toBeNull();
    expect(nodeVersionError('24.1.0')).toBeNull();
    const old = nodeVersionError('20.18.1')!;
    expect(old.kind).toBe('environment');
    expect(old.message).toMatch(/needs Node\.js 22 or newer; this is Node\.js 20\.18\.1/);
    expect(old.hint).toMatch(/nodejs\.org.*docker run/);
  });

  it('prints a message and a next step, or one JSON line', () => {
    const r = classify(new UsageError('bad'));
    expect(formatError(r, false, '1.0.0')).toBe(`frontier-fly: bad\n  next: ${r.hint}\n`);
    const line = formatError(r, true, '1.0.0', 'stack here');
    expect(line.endsWith('\n') && line.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(line)).toEqual({ error: { ...r, frontierFly: '1.0.0', stack: 'stack here' } });
    expect(wantsJsonErrors(['plan', '--json-errors'], {})).toBe(true);
    expect(wantsJsonErrors(['plan'], { FRONTIER_FLY_ERRORS: 'json' })).toBe(true);
    expect(wantsJsonErrors(['plan'], {})).toBe(false);
  });
});

describe('frontier-fly exit codes', () => {
  let stdout: string[];
  let stderr: string[];
  beforeEach(() => {
    stdout = [];
    stderr = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => (stdout.push(String(s)), true));
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => (stderr.push(String(s)), true));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('exits 2 on usage errors with a next step, as JSON when asked', async () => {
    expect(await main(['teleport'])).toBe(2);
    expect(stderr.join('')).toMatch(/unknown command "teleport"; commands: crash-test, mission, bench, convert, plan, drone, autopilot, import, fly, ros, list, doctor\n {2}next: /);
    stderr.length = 0;
    expect(await main(['bench', '--pilot', 'nobody', '--json-errors'])).toBe(2);
    const err = JSON.parse(stderr.join('')) as { error: { kind: string; exitCode: number; message: string; hint: string } };
    expect(err.error).toMatchObject({ kind: 'usage', exitCode: 2, message: expect.stringMatching(/unknown bench pilot "nobody"/), hint: expect.stringContaining('frontier-fly bench --help') });
  });

  it('exits 3 when an output file cannot be written, and when data files are missing or damaged', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-err-'));
    expect(await main(['plan', '--out', join(dir, 'missing', 'woods.plan')])).toBe(3);
    expect(stderr.join('')).toMatch(/the folder .*missing does not exist\.\n {2}next: Create it first/);
    stderr.length = 0;
    expect(await main(['mission', '--assets', dir])).toBe(3);
    expect(stderr.join('')).toMatch(/missing data file .*policy\.bin/);
    stderr.length = 0;
    mkdirSync(join(dir, 'checkpoints'));
    writeFileSync(join(dir, 'checkpoints', 'policy.bin'), 'not a checkpoint');
    vi.stubEnv('FRONTIER_FLY_ERRORS', 'json');
    expect(await main(['bench', '--pilot', 'policy', '--assets', dir, '--limit', '1'])).toBe(3);
    expect(JSON.parse(stderr.join(''))).toMatchObject({ error: { kind: 'environment', message: expect.stringMatching(/policy\.bin is damaged/) } });
  });

  it('runs doctor and exits 0 on a healthy checkout', async () => {
    expect(await main(['doctor', '--json'])).toBe(0);
    const report = JSON.parse(stdout.join('')) as { ok: boolean; checks: { id: string; status: string }[] };
    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.id)).toEqual(['node', 'platform', 'webassembly', 'assets', 'checkpoint', 'plans', 'physics', 'flight', 'output']);
    expect(report.checks.every((c) => c.status === 'ok')).toBe(true);
  });
});

describe('frontier-fly doctor', () => {
  it('flies the published reference flight and names every broken part with its fix', async () => {
    const good = await runDoctor({ version: 't', assets: 'public' });
    expect(good.ok).toBe(true);
    expect(good.checks.find((c) => c.id === 'flight')!.detail).toMatch(/identical to the published result/);
    expect(doctorText(good)).toMatch(/All 9 checks passed/);

    const dir = mkdtempSync(join(tmpdir(), 'ff-doc-'));
    const bad = await runDoctor({ version: 't', assets: dir, outDir: join(dir, 'nope'), nodeVersion: '20.1.0' });
    expect(bad.ok).toBe(false);
    const by = Object.fromEntries(bad.checks.map((c) => [c.id, c]));
    expect(by.node).toMatchObject({ status: 'fail', fix: expect.stringContaining('nodejs.org') });
    expect(by.assets).toMatchObject({ status: 'fail', fix: expect.stringContaining('--assets') });
    expect(by.checkpoint).toBeUndefined();
    expect(by.output).toMatchObject({ status: 'warn' });
    const text = doctorText(bad);
    expect(text).toMatch(/fail {2}Node\.js/);
    expect(text).toMatch(/fix: Install Node\.js 22/);
    expect(text).toMatch(/2 of 7 checks failed/);
  });

  it('catches damaged data files and a flight that differs from the published one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-doc-'));
    cpSync('public/plans', join(dir, 'plans'), { recursive: true });
    mkdirSync(join(dir, 'checkpoints'));
    writeFileSync(join(dir, 'checkpoints', 'policy.bin'), 'junk');
    const ref = writeReferenceFlight(dir);
    writeFileSync(join(dir, 'reference-flight.json'), JSON.stringify({ ...ref, episode: { ...ref.episode, steps: ref.episode.steps + 1 } }));
    const r = await runDoctor({ version: 't', assets: dir, outDir: dir });
    const by = Object.fromEntries(r.checks.map((c) => [c.id, c]));
    expect(by.checkpoint).toMatchObject({ status: 'fail', fix: expect.stringContaining('is damaged') });
    expect(by.plans!.status).toBe('ok');
    expect(by.flight).toMatchObject({ status: 'fail', detail: expect.stringMatching(/the published flight is 95\.1% in 921/) });
    expect(doctorText(r)).toMatch(/2 of 9 checks failed/);
  });

  it('takes the reference flight from the committed planner results', () => {
    const results = JSON.parse(readFileSync('bench/results/planner.json', 'utf8')) as Parameters<typeof referenceFromResults>[0];
    const ref = referenceFromResults(results);
    expect(ref).toMatchObject({ pilot: 'planner', task: 'room', split: 'test', run: 0, episode: { task: 'room', seed: 82001 } });
    expect(loadReferenceFlight('public')).toEqual(ref);
    expect(loadReferenceFlight('public', tmpdir())).toBeNull();
    expect(() => referenceFromResults({ ...results, split: 'dev' })).toThrow(/expected test/);
    expect(() => referenceFromResults({ ...results, episodes: [] })).toThrow(/no room flight/);
  });
});
