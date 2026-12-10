// Types for freshness.mjs.
export function breakingPart(version: string): string;
export function heldBack(dependabotYaml: string): Map<string, string[]>;
export function staleMajors(
  outdated: Record<string, { current?: string; latest?: string }>,
  held: Map<string, string[]>,
): { name: string; current: string; latest: string }[];
