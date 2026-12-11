// Types for lib.mjs, which run.mjs and the unit tests import.
export type Step =
  | { kind: 'run'; script: string; exit: number; skip: boolean; background: boolean; line: number; expect?: string[] }
  | { kind: 'file'; path: string; text: string; line: number; expect?: undefined }
  | { kind: 'open'; url: string; line: number; expect?: string[] };
export interface Tutorial {
  name: string;
  title: string;
  needs: ('python' | 'checkout' | 'browser')[];
  timeout: number;
  steps: Step[];
}
export const SITE_URL: string;
export function parseTutorial(source: string, name?: string): Tutorial;
export function linePattern(expected: string): RegExp;
export function missingLines(expected: string[], actual: string): string[];
export function localSite(script: string, base: string): string;
