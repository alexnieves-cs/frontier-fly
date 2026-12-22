// CLI options: any argument list either parses into known options or fails with a UsageError (exit code 2),
// never another exception, and whole-number options come back as safe integers.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseArgs, UsageError, type OptionKind } from '../../scripts/cli/args';
import { budget, edgyText } from './budget';

const KNOWN: Record<string, OptionKind> = { seed: 'int', runs: 'int', track: 'value', out: 'value', json: 'flag', quiet: 'flag' };

describe('CLI option parsing', () => {
  it('parses or refuses with a UsageError', () => {
    const token = fc.oneof(
      edgyText,
      fc.constantFrom(...Object.keys(KNOWN), 'constructor', 'toString', '__proto__', 'hasOwnProperty').map((k) => `--${k}`),
      fc.tuple(fc.constantFrom(...Object.keys(KNOWN), 'constructor', '__proto__'), edgyText).map(([k, v]) => `--${k}=${v}`),
    );
    fc.assert(
      fc.property(fc.array(token, { maxLength: 8 }), (argv) => {
        let parsed;
        try {
          parsed = parseArgs(argv, KNOWN);
        } catch (e) {
          expect(e).toBeInstanceOf(UsageError);
          return;
        }
        for (const name of ['seed', 'runs']) {
          const n = parsed.int(name);
          expect(n === undefined || Number.isSafeInteger(n)).toBe(true);
        }
        for (const name of ['track', 'out']) expect(['string', 'undefined']).toContain(typeof parsed.string(name));
      }),
      budget(),
    );
  });

  it('refuses names that only exist on Object.prototype', () => {
    expect(() => parseArgs(['--constructor', 'x'], KNOWN)).toThrow(UsageError);
    expect(() => parseArgs(['--seed', '99999999999999999999'], KNOWN)).toThrow(UsageError);
  });
});
