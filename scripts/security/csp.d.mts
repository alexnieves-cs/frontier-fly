// Types for csp.mjs, which plain-node scripts import as well as vite.config.ts and the unit tests.
export const CSP_DIRECTIVES: Record<string, string[]>;
export function scriptHash(text: string): string;
export function inlineScripts(html: string): string[];
export function cspFor(html?: string): string;
export function withCsp(html: string): string;
export function readCsp(html: string): string | null;
