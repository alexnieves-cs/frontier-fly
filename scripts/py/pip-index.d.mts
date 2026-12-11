// Types for pip-index.mjs, which pages.yml and pypi.yml run under plain node.
export interface IndexFile {
  name: string;
  sha256: string;
}
export function normalize(name: string): string;
export function indexPages(project: string, files: IndexFile[], requiresPython: string | null): Record<string, string>;
export function requiresPythonOf(pyproject: string): string | null;
