// Stage the Hugging Face model repository for the shipped policy: the checkpoints, the results
// they are scored by, and a model card generated from the same JSON the README reads. Nothing
// is uploaded; .github/workflows/huggingface.yml uploads this folder when run by hand.
//
//   npm run hf:stage -- [--out dist-hf] [--repo <user>/frontier-fly-policy]
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHIPPED_CHECKPOINT_PATH, SHIPPED_POLICY_PATH } from '../../src/rl/checkpoint';
import { hfPolicyCard } from '../docs/cards.mjs';

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : fallback;
};
const out = opt('out', 'dist-hf');
const repo = opt('repo', 'alexnieves-cs/frontier-fly-policy');
const commit = execSync('git rev-parse --short HEAD').toString().trim();

// The card is built by scripts/docs/cards.mjs, which also writes docs/cards/indoor-policy.md from the same JSON.
const card = hfPolicyCard(process.cwd(), { repo, commit });
const benchFiles = ['guarded', 'policy', 'planner', 'waypoint'];

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'results', 'frontierbench'), { recursive: true });
writeFileSync(join(out, 'README.md'), card);
copyFileSync(SHIPPED_POLICY_PATH, join(out, 'policy.bin'));
copyFileSync(SHIPPED_CHECKPOINT_PATH, join(out, 'pretrained.bin'));
copyFileSync('LICENSE', join(out, 'LICENSE'));
copyFileSync('docs/headline.json', join(out, 'results', 'headline.json'));
for (const f of benchFiles) copyFileSync(`bench/results/${f}.json`, join(out, 'results', 'frontierbench', `${f}.json`));
// .gitattributes so the Hub stores the checkpoints with LFS.
writeFileSync(join(out, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
console.log(`staged ${out}/ for ${repo} from ${commit}: README.md, policy.bin, pretrained.bin, results/`);
