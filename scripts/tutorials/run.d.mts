// Types for run.mjs: the unit tests read the tutorials with it.
import type { Tutorial } from './lib.mjs';
export function loadTutorials(): (Tutorial & { file: string })[];
