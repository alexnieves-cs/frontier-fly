// The crash test for the Python package (python/frontierfly/lab.py): `server.mjs --lab`.
//
// The engine (src/lab) asks its pilot for an action in the middle of a flight and waits for the answer, and a
// Python pilot lives at the other end of the pipe. So this mode never touches process.stdin: it reads and writes
// the pipe synchronously, and a flight can stop, ask Python, and go on. Frames are framed as in server.ts.
//
// Commands
//   hello                                 versions, the test's conditions and depths, built-in pilots
//   open   {count, drone?, plan?}         the test to fly; answers {units, seconds, drone}
//   fly    {condition, seed, pilot?}      one flight. With `pilot` a built-in one flies it. Without, the server asks:
//             {ask: 'reset', context}                       Python answers {}
//             {ask: 'act', obsLen, ...frame head} + obs + frame   Python answers {} + 4 float32, or {abort: true}
//          until {done: true, flight, trace, scene}
//   report {subject, flown, date?, reference?, building?, replays?, command?}   the report, as JSON, HTML and Markdown
//   read   + a saved report's text (its .json or .html)   the same, checked, its verdict worked out again
//   close
import { readSync, writeSync } from 'node:fs';
import type { BenchContext, BenchPilot } from '../../src/bench/pilot';
import type { DroneConfig } from '../../src/drone';
import { DEFAULT_DRONE } from '../../src/drone';
import {
  CONDITIONS, CRASH_TEST_SEED, DEPTHS, DISCLAIMER, buildLabReport, buildingSeconds, conditionById, crashTestId, flightSeconds, flyLabFlight, labUnits, parseLabReport,
  reportDocument, reportMarkdown, reportText, verdictExitCode, type FlownFlight, type LabFlight, type LabReport, type LabSubject,
} from '../../src/lab';
import { checkBuilding } from '../../src/plans/import';
import type { PlanRecord } from '../../src/plans/types';
import { ACT_DIM } from '../../src/shared/constants';
import type { ExplorerEnv } from '../../src/sim/env';
import { createEnv } from '../../src/sim/env';
import { exactFrame } from './frame';

type Header = Record<string, unknown> & { cmd?: string };

export interface LabDeps {
  protocol: number;
  hello: Record<string, unknown>;
  makePilot(id: string): BenchPilot;
  droneFrom(h: Record<string, unknown> & { cmd: string }): DroneConfig | undefined;
}

/** Fill `buf` from stdin; false when the other end closed the pipe. */
function readFully(buf: Buffer): boolean {
  let at = 0;
  while (at < buf.length) {
    let n: number;
    try {
      n = readSync(0, buf, at, buf.length - at, null);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EOF') return false; // Windows reports a closed pipe this way
      if (code !== 'EAGAIN') throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
      continue;
    }
    if (n === 0) return false;
    at += n;
  }
  return true;
}

function receive(): { head: Header; payload: Buffer } {
  const size = Buffer.alloc(4);
  if (!readFully(size)) process.exit(0);
  const body = Buffer.alloc(size.readUInt32LE(0));
  if (!readFully(body)) process.exit(0);
  const n = body.readUInt32LE(0);
  return { head: JSON.parse(body.toString('utf8', 4, 4 + n)) as Header, payload: body.subarray(4 + n) };
}

function writeFully(buf: Uint8Array): void {
  let at = 0;
  while (at < buf.length) {
    try {
      at += writeSync(1, buf, at, buf.length - at);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EPIPE' || code === 'EOF') process.exit(0);
      if (code !== 'EAGAIN') throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    }
  }
}

function send(head: Record<string, unknown>, ...parts: Uint8Array[]): void {
  const json = Buffer.from(JSON.stringify({ ok: true, ...head }));
  const sizes = Buffer.alloc(8);
  sizes.writeUInt32LE(4 + json.length + parts.reduce((a, p) => a + p.byteLength, 0), 0);
  sizes.writeUInt32LE(json.length, 4);
  writeFully(Buffer.concat([sizes, json, ...parts]));
}

/** The pilot at the other end of the pipe. */
function remotePilot(): BenchPilot {
  const answer = (): Buffer => {
    const { head, payload } = receive();
    if (head.abort) throw new Error('the pilot stopped the flight');
    return payload;
  };
  return {
    name: 'python',
    reset(context: BenchContext) {
      send({ ask: 'reset', context });
      answer();
    },
    act(obs, frame) {
      const [head, bytes] = exactFrame(frame);
      send({ ask: 'act', obsLen: obs.length, ...head }, new Uint8Array(obs.buffer, obs.byteOffset, obs.byteLength), bytes);
      const a = answer();
      if (a.byteLength !== ACT_DIM * 4) throw new Error(`act needs ${ACT_DIM} float32 numbers`);
      return Float32Array.from({ length: ACT_DIM }, (_, k) => a.readFloatLE(k * 4));
    },
  };
}

export async function serveLab(deps: LabDeps): Promise<void> {
  const env: ExplorerEnv = await createEnv();
  let test: { count: number; drone: DroneConfig; plan?: PlanRecord; seconds: number } | null = null;
  const opened = () => {
    if (!test) throw new Error('send open first');
    return test;
  };
  const subject = (s: LabSubject): LabSubject => (s.kind === 'built-in' ? { ...s, name: deps.makePilot(s.id).name } : s);

  const answer = (report: LabReport, command?: string) => ({
    report, html: reportDocument(report, command ? { command } : {}), markdown: reportMarkdown(report), exitCode: verdictExitCode(report.verdict.verdict),
  });

  const handle = (h: Header, payload: Buffer): Record<string, unknown> => {
    switch (h.cmd) {
      case 'hello':
        return { protocol: deps.protocol, ...deps.hello, test: crashTestId(), conditions: CONDITIONS, depths: DEPTHS, base: CRASH_TEST_SEED, disclaimer: DISCLAIMER };
      case 'open': {
        const count = h.count;
        if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 1000) throw new Error('flights per condition must be a whole number from 1 to 1000');
        const drone = deps.droneFrom({ ...h, cmd: 'open' }) ?? DEFAULT_DRONE;
        const plan = h.plan as PlanRecord | undefined;
        let seconds = flightSeconds(0);
        if (plan) {
          const check = checkBuilding(plan);
          if (!check.ok || !check.converted) throw new Error(`the building cannot be flown: ${check.problems.join('; ')}`);
          seconds = buildingSeconds(check.converted.spec);
        }
        test = { count, drone, seconds, ...(plan ? { plan } : {}) };
        return { units: labUnits(count), seconds, drone: drone.id };
      }
      case 'fly': {
        const t = opened();
        const c = conditionById(String(h.condition));
        if (!c) throw new Error(`unknown condition "${String(h.condition)}"; known: ${CONDITIONS.map((x) => x.id).join(', ')}`);
        const pilot = typeof h.pilot === 'string' ? deps.makePilot(h.pilot) : remotePilot();
        return { done: true, ...flyLabFlight(env, c, Number(h.seed), pilot, t) };
      }
      case 'report': {
        const t = opened();
        const reference = h.reference as { subject: LabSubject; flights: LabFlight[] } | undefined;
        const report = buildLabReport({
          frontierFly: String(h.version), subject: subject(h.subject as LabSubject), drone: t.drone, seconds: t.seconds, count: t.count, flown: h.flown as FlownFlight[],
          ...(typeof h.date === 'string' ? { date: h.date } : {}),
          ...(t.plan ? { building: { kind: 'brought' as const, name: String(h.building ?? t.plan.id), plan: t.plan } } : {}),
          ...(typeof h.replays === 'number' ? { replays: h.replays } : {}),
          ...(reference ? { reference: { subject: subject(reference.subject), flights: reference.flights } } : {}),
        });
        return answer(report, typeof h.command === 'string' ? h.command : undefined);
      }
      case 'read':
        return answer(parseLabReport(reportText(payload.toString('utf8'))));
      default:
        throw new Error(`unknown lab command "${String(h.cmd)}"`);
    }
  };

  for (;;) {
    const { head, payload } = receive();
    if (head.cmd === 'close') process.exit(0);
    try {
      send(handle(head, payload));
    } catch (e) {
      send({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
}
