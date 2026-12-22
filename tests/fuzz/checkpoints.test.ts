// Checkpoints: the sim page loads any file a person picks, JSON or binary. A file is refused with an
// "invalid checkpoint" message, or it yields a policy that flies (finite actions on any observation).
import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseCheckpoint, serializeCheckpoint, serializeCheckpointBinary, SHIPPED_CHECKPOINT_PATH, type Checkpoint } from '../../src/rl/checkpoint';
import { InferPolicy } from '../../src/rl/infer';
import { policyFromCheckpoint } from '../../src/mission/autonomy/policy';
import { RNG } from '../../src/shared/rng';
import { budget, mutatedBytes, mutatedJson } from './budget';

const shippedBytes = new Uint8Array(readFileSync(SHIPPED_CHECKPOINT_PATH));

// A small network with the shipped layout: mutations reach every field without cloning a million weights.
const tinyPolicy = new InferPolicy(6, 2, [4, 3], 1);
const tiny: Checkpoint = {
  version: 1,
  obsVersion: 2,
  obsDim: 6,
  actDim: 2,
  hidden: [4, 3],
  weights: tinyPolicy.getWeights().map((b) => Array.from(new Float32Array(b))),
  obsMean: new Array<number>(6).fill(0),
  obsVar: new Array<number>(6).fill(1),
  obsCount: 10,
  rewVar: 1,
  stage: 3,
};
const tinyJson = JSON.parse(serializeCheckpoint(tiny)) as unknown;
const tinyBytes = serializeCheckpointBinary(tiny);

function check(data: string | Uint8Array): void {
  let checkpoint;
  try {
    checkpoint = parseCheckpoint(data);
  } catch (e) {
    expect(e).toBeInstanceOf(Error);
    expect(String((e as Error).message)).toMatch(/^invalid checkpoint/);
    return;
  }
  // Accepted: it must make a policy that acts.
  const policy = policyFromCheckpoint(checkpoint);
  const obs = new Float32Array(checkpoint.obsDim).fill(0.5);
  const out = policy.actWith(obs, 1, new RNG(1), true);
  for (const a of out.action) expect(Number.isFinite(a)).toBe(true);
}

describe('checkpoint files', () => {
  it('the shipped checkpoint and the small test network load and act', () => {
    check(shippedBytes);
    check(tinyBytes);
    check(serializeCheckpoint(tiny));
  });

  it('random bytes and damaged binary files are refused cleanly or fly', () => {
    fc.assert(
      fc.property(fc.oneof(fc.uint8Array({ maxLength: 256 }), mutatedBytes(tinyBytes)), (bytes) => {
        check(bytes);
      }),
      budget(),
    );
    // The shipped file itself, damaged: fewer cases, each one parses a 2 MB file.
    fc.assert(
      fc.property(mutatedBytes(shippedBytes), (bytes) => {
        check(bytes);
      }),
      budget(0.05),
    );
  });

  it('damaged JSON checkpoints are refused cleanly or fly', () => {
    fc.assert(
      fc.property(fc.oneof(fc.jsonValue({ maxDepth: 3 }), mutatedJson(tinyJson)), (value) => {
        check(JSON.stringify(value) ?? '');
      }),
      budget(),
    );
  });
});
