// Types for issues.mjs.
export const LABEL: string;
export const CHECKS: Record<string, string>;
export function issueTitle(check: string): string;
export type Action =
  | { kind: 'open'; check: string; title: string }
  | { kind: 'comment'; check: string; number: number }
  | { kind: 'close'; check: string; number: number };
export function plan(results: Record<string, string>, open: Record<string, number>): Action[];
export function openBody(check: string, runUrl: string): string;
