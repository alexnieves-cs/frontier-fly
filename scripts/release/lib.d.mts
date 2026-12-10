// Types for lib.mjs, which the release scripts run under plain node.
export interface VersionFile {
  path: string;
  set(text: string, version: string, date: string): string;
}
export const VERSION_FILES: VersionFile[];
export function nextVersion(current: string, bump: string): string;
export function compareVersions(a: string, b: string): number;
export function topics(body: string): string[];
export function autoSummary(body: string, previous: string): string;
export function cutChangelog(changelog: string, version: string, date: string, previous: string, summary?: string): string;
export function breakingGuard(changelog: string, current: string, next: string): string | null;
export function wrap(text: string, width?: number): string;
export function anchor(heading: string): string;
export function unwrap(md: string): string;
export function releaseNotes(changelog: string, version: string, opts?: { dryRun?: boolean }): string;
export function expectedAssets(version: string): string[];
export function absoluteLinks(md: string, tag: string): string;
export interface ReleaseState {
  version: string;
  notes: string | null;
}
export function stagePlan(state: {
  version: string;
  published: boolean;
  notes: string | null;
  before: ReleaseState | null;
}): { stage: boolean; reason: string; warn?: boolean };
