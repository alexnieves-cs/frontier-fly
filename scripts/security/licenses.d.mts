// Types for licenses.mjs.
export function licenseAllowed(expression: string | undefined | null, allowed: Set<string>): boolean;
export function checkLockfile(
  lock: { packages?: Record<string, { version?: string; license?: unknown; dev?: boolean; link?: boolean; name?: string }> },
  policy: { allow: string[]; devOnly?: Record<string, string> },
): { failures: { name: string; version?: string; license: string; dev: boolean }[]; counts: Map<string, number> };
