// Types for links.mjs.
export function extractLinks(text: string): string[];
export type LinkKind =
  | { kind: 'skip' }
  | { kind: 'bad'; reason: string }
  | { kind: 'web'; url: string }
  | { kind: 'local'; path: string };
export function classify(link: string, fromFile: string): LinkKind;
