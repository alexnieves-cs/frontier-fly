// Types for notices.mjs, which plain-node build scripts import as well as vite.config.ts.
export interface NoticeEntry {
  name: string;
  version: string;
  license: string;
  path: string;
  resolved: string | null;
  author: string;
  text: string | null;
  notice: string | null;
  installed: boolean;
}
export function lockfileRuntime(lock: unknown): Omit<NoticeEntry, 'author' | 'text' | 'notice' | 'installed'>[];
export function collectNotices(root?: string, only?: Iterable<string> | null): NoticeEntry[];
export function dataAttributions(root?: string): { title: string; files: string[]; license: string; attribution: string; changes: string | null }[];
export function noticesText(root: string, opts?: { only?: Iterable<string> | null; heading?: string }): string;
export function noticesMarkdown(root?: string): string;
