// Types for triage.mjs.
export interface LabelSpec {
  name: string;
  color: string;
  description: string;
}
export interface TriageConfig {
  triageLabel: string;
  firstContributionLabel: string;
  labels: LabelSpec[];
  areas: { label: string; paths: string[] }[];
}
type Label = string | { name: string };
interface User {
  login: string;
  type?: string;
}
export interface IssueEvent {
  action: string;
  issue: { number?: number; user: User; author_association: string; labels?: Label[] };
  label?: { name: string };
  sender?: User;
}
export interface PullEvent {
  action: string;
  pull_request: { number?: number; user: User; author_association: string; labels?: Label[] };
}
export function loadConfig(): TriageConfig;
export function patternRegex(pattern: string): RegExp;
export function areasFor(files: string[], config: TriageConfig): string[];
export function issueActions(event: IssueEvent, config: TriageConfig, senderCanTriage?: boolean): { add: string[]; remove: string[] };
export const SWEEP_HOURS: number;
export function pullActions(event: PullEvent, files: string[], config: TriageConfig): { add: string[]; comment: string | null };
export function welcome(login: string): string;
export function labelSync(
  existing: { name: string; color: string; description?: string | null }[],
  wanted: LabelSpec[],
): { create: LabelSpec[]; update: (LabelSpec & { current: string })[] };
