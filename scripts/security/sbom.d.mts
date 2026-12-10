// Types for sbom.mjs, which plain-node build scripts import as well as vite.config.ts.
export function bundledPackages(inputs: Iterable<string>): string[];
export function runtimeClosure(root?: string): string[];
export interface SbomOptions {
  root?: string;
  name: string;
  summary: string;
  packages: string[];
}
export function spdxDocument(opts: SbomOptions): Record<string, unknown>;
export function spdxJson(opts: SbomOptions): string;
