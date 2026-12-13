import { lstatSync, readdirSync, rmSync, statfsSync } from "node:fs";
import { join } from "node:path";

/**
 * The hard floor of free disk space. The heart stops starting cards under `scheduler.minFreeDiskGb` (5 GB by default)
 * and its janitor sweeps; under this floor the heart may no longer be able to write at all, so the watchdog frees space
 * itself.
 */
export const DISK_FLOOR_BYTES = 2 * 1024 ** 3;

/** Free bytes available to boros on the file system that holds `path`, or null when it cannot be read. */
export function freeBytes(path: string): number | null {
  try {
    const s = statfsSync(path);
    return s.bavail * s.bsize;
  } catch {
    // The folder is missing (its volume is unmounted): nothing to measure.
    return null;
  }
}

/** A folder the watchdog deleted and what it held. */
export interface Freed {
  path: string;
  bytes: number;
}

export interface Cleanup {
  freed: Freed[];
  /** Why something was left alone that could otherwise have been freed (an unreadable database, a failed delete). */
  problems: string[];
}

/** The ids of the sessions the heart's database records as ended. Throws, with the file, when it cannot read it. */
export async function endedSessions(dbFile: string): Promise<ReadonlySet<string>> {
  let db: { prepare: (sql: string) => { all: () => unknown[] }; close: () => void } | null = null;
  try {
    // Loaded only when needed: a Node without node:sqlite still runs the rest of the watchdog.
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(dbFile, { readOnly: true });
    const rows = db.prepare("SELECT id FROM sessions WHERE state = 'ended'").all();
    const ids = new Set<string>();
    for (const row of rows) {
      const id = (row as { id?: unknown }).id;
      if (typeof id === "string" && id.length > 0) ids.add(id);
    }
    return ids;
  } catch (e) {
    throw new Error(`cannot read the sessions in ${dbFile}: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    db?.close();
  }
}

/** The bytes `path` takes on disk (its blocks), following no links. */
export function sizeOnDisk(path: string): number {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return 0;
  let total = st.blocks * 512;
  if (st.isDirectory()) for (const name of readdirSync(path)) total += sizeOnDisk(join(path, name));
  return total;
}

/**
 * Deletes the sessions' temporary folders (`<tempRoot>/<session-id>`) of sessions the database records as ended, and
 * nothing else: a folder whose session is live, unknown to the database or unreadable stays. With an unreadable
 * database nothing is deleted.
 */
export async function cleanSessionTemp(o: {
  tempRoot: string;
  ended: () => Promise<ReadonlySet<string>>;
}): Promise<Cleanup> {
  let names: string[];
  try {
    names = readdirSync(o.tempRoot);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { freed: [], problems: [] };
    return { freed: [], problems: [`cannot list ${o.tempRoot}: ${code ?? String(e)}`] };
  }
  if (names.length === 0) return { freed: [], problems: [] };
  let ended: ReadonlySet<string>;
  try {
    ended = await o.ended();
  } catch (e) {
    return { freed: [], problems: [e instanceof Error ? e.message : String(e)] };
  }
  const freed: Freed[] = [];
  const problems: string[] = [];
  for (const name of names) {
    if (!ended.has(name)) continue;
    const path = join(o.tempRoot, name);
    try {
      // A link could lead out of boros's folders: only real folders go.
      if (!lstatSync(path).isDirectory()) continue;
      const bytes = sizeOnDisk(path);
      rmSync(path, { recursive: true, force: true, maxRetries: 3 });
      freed.push({ path, bytes });
    } catch (e) {
      problems.push(`cannot delete ${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { freed, problems };
}

/** What the watchdog needs to keep the disk above its floor. */
export interface DiskWatch {
  /** Free bytes on the data folder's disk, or null when it cannot be read. */
  free: () => number | null;
  /** Frees what the watchdog may free. */
  clean: () => Promise<Cleanup>;
}

/** The real disk watch of the boros data folder `home`: its sessions' temp folders (`tmp`) and its `state.db`. */
export function diskWatch(home: string): DiskWatch {
  return {
    free: () => freeBytes(home),
    clean: () =>
      cleanSessionTemp({ tempRoot: join(home, "tmp"), ended: () => endedSessions(join(home, "state.db")) }),
  };
}

/** `bytes` for people (`1.5 GB`, `320 MB`). */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}
