// How the headless CLI fails: every error ends in one message and one next step, with an exit code a
// script can branch on, and as one JSON line on stderr when asked (--json-errors or FRONTIER_FLY_ERRORS=json).
//
//   0  done
//   1  a bug in frontier-fly (report it), or a flight that could not finish
//   2  usage: an unknown command, option, scenario, pilot or value; nothing ran
//   3  environment: this machine cannot run it (Node too old, no WebAssembly, missing or broken
//      data files, an output file it cannot write); `frontier-fly doctor` says which
import { dirname } from 'node:path';
import { PilotError } from '../bench/sandbox';
import { UsageError } from './args';

export const ISSUES_URL = 'https://github.com/alexnieves-cs/frontier-fly/issues/new';
export const MIN_NODE_MAJOR = 22;

export const EXIT = { ok: 0, failure: 1, usage: 2, environment: 3 } as const;
export type ErrorKind = 'failure' | 'usage' | 'environment' | 'internal';

/** An error the CLI expected: its message says what went wrong, its hint what to do next. */
export class CliError extends Error {
  override name = 'CliError';
  constructor(
    readonly kind: Exclude<ErrorKind, 'internal'>,
    message: string,
    readonly hint: string,
  ) {
    super(message);
  }
}

export interface ErrorReport {
  kind: ErrorKind;
  exitCode: number;
  message: string;
  hint: string;
  /** The Node error code (EACCES, ENOENT, ...) when there was one. */
  code?: string;
}

const errnoOf = (e: unknown): string | undefined => {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
};

/** Node's version as a major number (22 for v22.11.0). */
export function nodeMajor(version = process.versions.node): number {
  return Number.parseInt(version, 10);
}

/** Null when this Node can run frontier-fly, else the error to stop with. */
export function nodeVersionError(version = process.versions.node): CliError | null {
  if (nodeMajor(version) >= MIN_NODE_MAJOR) return null;
  return new CliError('environment', `frontier-fly needs Node.js ${MIN_NODE_MAJOR} or newer; this is Node.js ${version}.`, `Install Node.js ${MIN_NODE_MAJOR} LTS from https://nodejs.org, or run the Docker image (docker run --rm ghcr.io/alexnieves-cs/frontier-fly).`);
}

/** Why writing `path` failed, as an error with a next step; anything unexpected stays an internal error. */
export function writeError(path: string, e: unknown): CliError | null {
  const code = errnoOf(e);
  const dockerHint = 'In Docker, mount a folder you own at /work: -v "$PWD:/work" --user "$(id -u):$(id -g)".';
  switch (code) {
    case 'ENOENT':
      return new CliError('environment', `cannot write ${path}: the folder ${dirname(path)} does not exist.`, `Create it first (mkdir -p ${dirname(path)}) or write somewhere else.`);
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return new CliError('environment', `cannot write ${path}: permission denied.`, `Write to a folder you own. ${dockerHint}`);
    case 'EISDIR':
      return new CliError('environment', `cannot write ${path}: it is a folder.`, 'Give a file name, such as results.json.');
    case 'ENOTDIR':
      return new CliError('environment', `cannot write ${path}: part of the path is a file, not a folder.`, 'Check the path and try again.');
    case 'ENOSPC':
    case 'EDQUOT':
      return new CliError('environment', `cannot write ${path}: the disk is full.`, 'Free some space or write to another disk.');
    default:
      return null;
  }
}

/** Sort any thrown value into a report: expected errors keep their message, anything else is a bug. */
export function classify(e: unknown, command?: string): ErrorReport {
  if (e instanceof CliError) return { kind: e.kind, exitCode: EXIT[e.kind], message: e.message, hint: e.hint };
  // The pilot's own code failed (scripts/bench/sandbox.ts), so it is not frontier-fly's bug to report.
  if (e instanceof PilotError) {
    if (/a TypeScript pilot needs/.test(e.message)) return { kind: 'environment', exitCode: EXIT.environment, message: e.message.trim(), hint: 'Run it from a checkout, or compile it to .js first (npx esbuild pilot.ts --bundle --format=esm --outfile=pilot.mjs).' };
    if (e.setup) return { kind: 'environment', exitCode: EXIT.environment, message: e.message.trim(), hint: 'A pilot.py needs Python 3.10+ with numpy, gymnasium and whatever it imports: set FRONTIER_FLY_PYTHON to that Python (a virtual environment\'s bin/python). docs/PILOTS.md.' };
    return { kind: 'failure', exitCode: EXIT.failure, message: e.message.trim(), hint: 'This error is in the pilot. Fix it and run the same command again; docs/PILOTS.md has the interface.' };
  }
  if (e instanceof UsageError) {
    const help = command ? `frontier-fly ${command} --help` : 'frontier-fly --help';
    return { kind: 'usage', exitCode: EXIT.usage, message: e.message, hint: `Run ${help} for the options, or frontier-fly list for scenarios, pilots and tasks.` };
  }
  const message = e instanceof Error ? e.message : String(e);
  if (/webassembly/i.test(message)) {
    return { kind: 'environment', exitCode: EXIT.environment, message: `the physics engine could not start: ${message}`, hint: 'Run Node without --jitless or --no-expose-wasm; frontier-fly doctor checks WebAssembly.' };
  }
  const code = errnoOf(e);
  if (code === 'ENOMEM' || /out of memory|heap limit/i.test(message)) {
    return { kind: 'environment', exitCode: EXIT.environment, message: `ran out of memory: ${message}`, hint: 'Close other programs, or give Node more memory with NODE_OPTIONS=--max-old-space-size=4096.', code };
  }
  return {
    kind: 'internal',
    exitCode: EXIT.failure,
    message: `internal error: ${message}`,
    hint: `This is a bug in frontier-fly. Please report it at ${ISSUES_URL} with the command you ran and the output of frontier-fly doctor; set FRONTIER_FLY_DEBUG=1 to print the stack trace.`,
    ...(code ? { code } : {}),
  };
}

/** True when errors should be written as JSON (--json-errors, or FRONTIER_FLY_ERRORS=json). */
export function wantsJsonErrors(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): boolean {
  return argv.includes('--json-errors') || env.FRONTIER_FLY_ERRORS === 'json';
}

/** The text a report prints as: "frontier-fly: <message>" then "  next: <hint>", or one JSON line. */
export function formatError(report: ErrorReport, json: boolean, version: string, stack?: string): string {
  if (json) return `${JSON.stringify({ error: { ...report, frontierFly: version, ...(stack ? { stack } : {}) } })}\n`;
  return `frontier-fly: ${report.message}\n  next: ${report.hint}\n${stack ? `${stack}\n` : ''}`;
}
