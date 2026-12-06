import { statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

/**
 * Error codes that come from the machine or the network, not from boros's code (principle 7): a full disk, memory or
 * file-descriptor exhaustion, a dropped connection. Filing a FIX card for them sends a fang after a bug that does
 * not exist (FIX-20 was filed from ENOSPC on 2026-12-06).
 */
export const ENVIRONMENT_CODES = [
  "ENOSPC",
  "ENOMEM",
  "EMFILE",
  "ENFILE",
  "EACCES",
  "ECONNRESET",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENETUNREACH",
] as const;
export type EnvironmentCode = (typeof ENVIRONMENT_CODES)[number];

/** Folders whose permission errors come from the machine (a cleaned or remounted temp folder), not from code. */
function tempRoots(): string[] {
  return [resolve(tmpdir()), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"];
}

function isTempPath(path: string): boolean {
  const p = resolve(path);
  return tempRoots().some((root) => p === root || p.startsWith(`${root}/`));
}

function field(e: unknown, name: string): unknown {
  return typeof e === "object" && e !== null && name in e ? (e as Record<string, unknown>)[name] : undefined;
}

/**
 * The environment code of an error, or null when it may come from boros's code. Reads the error's `code` (and its
 * `cause`'s), else a code at the start of the message (`ENOSPC: no space left on device, …`). EACCES counts only
 * on a temporary path.
 */
export function environmentCode(e: unknown): EnvironmentCode | null {
  for (
    let err = e, depth = 0;
    err !== undefined && err !== null && depth < 5;
    err = field(err, "cause"), depth++
  ) {
    const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
    const declared = field(err, "code");
    const code =
      typeof declared === "string"
        ? declared
        : (/^\s*(?:Error:\s*)?([A-Z][A-Z_]+)\b/.exec(message)?.[1] ?? "");
    if (!(ENVIRONMENT_CODES as readonly string[]).includes(code)) continue;
    if (code === "EACCES") {
      const path = field(err, "path");
      const where = typeof path === "string" ? path : (/'([^']+)'/.exec(message)?.[1] ?? "");
      if (!where || !isTempPath(where)) continue;
    }
    return code as EnvironmentCode;
  }
  return null;
}

/** Free space, in GB, on the volume holding `path` (its nearest existing folder); null when it cannot be read. */
export function freeDiskGbAt(path: string): number | null {
  for (let p = resolve(path); ; p = dirname(p)) {
    try {
      const s = statfsSync(p);
      return (s.bavail * s.bsize) / 1024 ** 3;
    } catch (e) {
      if (field(e, "code") !== "ENOENT" || dirname(p) === p) return null;
    }
  }
}

/** The least free space, in GB, among the volumes holding `paths`; null when none can be read. */
export function freeDiskGb(
  paths: string[],
  at: (path: string) => number | null = freeDiskGbAt,
): number | null {
  const free = paths.map(at).filter((x): x is number => x !== null);
  return free.length > 0 ? Math.min(...free) : null;
}
