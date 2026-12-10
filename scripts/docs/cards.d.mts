// Types for cards.mjs, which scripts/docs/generate.mjs imports and scripts/hf/stage.ts and the tests use.
export function ffw1Header(buf: Uint8Array): { obsDim: number; actDim: number; hidden: number[]; weightShapes: number[] } & Record<string, unknown>;
export function cardOutputs(root?: string): Record<string, string>;
export function shippedModelFiles(root?: string): string[];
export function hfPolicyCard(root: string, opts: { repo: string; commit: string }): string;
export function indoorPolicyTables(root?: string): Record<string, unknown>;
