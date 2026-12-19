import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Backup, listBackups } from "./backup";

/** The files SQLite keeps next to a database in WAL mode. */
const SIDE_FILES = ["-wal", "-shm"] as const;

/** The folder in the watchdog's folder where it writes incidents for the heart to file as cards (ADR 0041). */
export const INCIDENTS_DIR = "incidents";

export type IntegrityResult = { ok: true } | { ok: false; detail: string };

/**
 * `PRAGMA integrity_check` on a database file, read-only. A file SQLite cannot open or read fails the check. Use it
 * on a file no one writes to (a backup): a WAL beside the file is not read.
 */
export function integrityCheck(file: string): IntegrityResult {
  if (!existsSync(file)) return { ok: false, detail: `${file} does not exist` };
  return runIntegrityCheck(file, true);
}

/**
 * The integrity check of a stopped database with its -wal and -shm, done on a copy in a folder next to it: opening
 * the database itself would replay its WAL into it, and the corrupt files must be kept as they are.
 */
export function stoppedIntegrityCheck(dbFile: string): IntegrityResult {
  if (!existsSync(dbFile)) return { ok: false, detail: `${dbFile} does not exist` };
  const dir = mkdtempSync(join(dirname(dbFile), ".integrity-"));
  try {
    const copy = join(dir, basename(dbFile));
    copyFileSync(dbFile, copy);
    for (const side of SIDE_FILES)
      if (existsSync(`${dbFile}${side}`)) copyFileSync(`${dbFile}${side}`, `${copy}${side}`);
    // Read-write, so SQLite reads the WAL the heart left behind, as the heart would.
    return runIntegrityCheck(copy, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runIntegrityCheck(file: string, readOnly: boolean): IntegrityResult {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly });
    const lines = db
      .prepare("PRAGMA integrity_check")
      .all()
      .map((r) => String(Object.values(r)[0]));
    return lines.length === 1 && lines[0] === "ok"
      ? { ok: true }
      : { ok: false, detail: lines.slice(0, 5).join("; ") };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  } finally {
    db?.close();
  }
}

export interface RejectedBackup {
  file: string;
  detail: string;
}

export type RestoreOutcome =
  | {
      restored: true;
      /** The backup now in place. */
      backup: Backup;
      /** Where the corrupt database (and its -wal and -shm) went. */
      corrupt: string[];
      /** Newer backups that failed the integrity check. */
      rejected: RejectedBackup[];
    }
  | { restored: false; rejected: RejectedBackup[] };

/** `state.db` → `state.<label>-<time>.db`: the -wal and -shm keep their suffix after it, so SQLite pairs them. */
export function asideName(dbFile: string, label: string, now: Date): string {
  const ext = extname(dbFile);
  const stem = ext ? dbFile.slice(0, -ext.length) : dbFile;
  return `${stem}.${label}-${now.toISOString().replace(/[:.]/g, "-")}${ext}`;
}

/** `state.db` → `state.corrupt-<time>.db`: the -wal and -shm keep their suffix after it, so SQLite pairs them. */
export function corruptName(dbFile: string, now: Date): string {
  return asideName(dbFile, "corrupt", now);
}

/**
 * Replaces the stopped database `dbFile` with the newest backup in `backupsDir` that passes the integrity check. The
 * corrupt database, with its -wal and -shm, is moved aside under `corruptName`; the backup is copied in under a
 * temporary name and renamed, so `dbFile` is never half-written. With no good backup nothing is touched.
 */
export function restoreDatabase(o: { dbFile: string; backupsDir: string; now: Date }): RestoreOutcome {
  const rejected: RejectedBackup[] = [];
  let good: Backup | null = null;
  for (const backup of listBackups(o.backupsDir)) {
    const check = integrityCheck(backup.file);
    if (check.ok) {
      good = backup;
      break;
    }
    rejected.push({ file: backup.file, detail: check.detail });
  }
  if (!good) return { restored: false, rejected };
  const corrupt = swapIn(o.dbFile, good.file, corruptName(o.dbFile, o.now));
  return { restored: true, backup: good, corrupt, rejected };
}

/**
 * The backup named `name` in `backupsDir`, when it is one of the backups listed there (never another path) and passes
 * the integrity check; otherwise why it cannot be restored.
 */
export function namedBackup(
  backupsDir: string,
  name: string,
): { ok: true; backup: Backup } | { ok: false; detail: string } {
  const backup = listBackups(backupsDir).find((b) => basename(b.file) === name);
  if (!backup) return { ok: false, detail: `no backup named ${JSON.stringify(name)} in ${backupsDir}` };
  const check = integrityCheck(backup.file);
  if (!check.ok) return { ok: false, detail: `${name} fails the integrity check: ${check.detail}` };
  return { ok: true, backup };
}

/**
 * Replaces the stopped database `dbFile` with `backup`, asked by hand (`boros watchdog restore`). The database it
 * replaces, with its -wal and -shm, is moved aside as `state.replaced-<time>.db`; returns where they went.
 */
export function restoreBackup(o: { dbFile: string; backup: Backup; now: Date }): string[] {
  return swapIn(o.dbFile, o.backup.file, asideName(o.dbFile, "replaced", o.now));
}

/**
 * Copies `source` next to `dbFile` under a temporary name, moves `dbFile` (with its -wal and -shm) to `aside` and
 * renames the copy into place, so `dbFile` is never half-written. A failure puts back what was moved and throws.
 */
function swapIn(dbFile: string, source: string, aside: string): string[] {
  const staged = `${dbFile}.restoring`;
  rmSync(staged, { force: true });
  copyFileSync(source, staged);
  const moved: string[] = [];
  try {
    for (const suffix of ["", ...SIDE_FILES]) {
      const from = `${dbFile}${suffix}`;
      if (!existsSync(from)) continue;
      renameSync(from, `${aside}${suffix}`);
      moved.push(`${aside}${suffix}`);
    }
    renameSync(staged, dbFile);
  } catch (e) {
    rmSync(staged, { force: true });
    // Put back what was moved, so a failed restore leaves the database as it found it.
    for (const file of moved) renameSync(file, `${dbFile}${file.slice(aside.length)}`);
    throw new Error(`cannot restore ${source} to ${dbFile}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return moved;
}

export interface Incident {
  at: string;
  kind: "database-restore-failed" | "heart-unhealthy";
  detail: string;
  /** What the repair agent did for it (repair.ts), added when the agent ends. */
  repair?: Record<string, unknown>;
  /**
   * Set (to when it began) while a repair agent works on the incident: the heart leaves the file alone until the
   * agent's report replaces this field, so the report reaches the FIX card (appendToIncident).
   */
  repairing?: string;
}

/**
 * Writes an incident as its own JSON file in `<stateDir>/incidents`, for the heart to turn into a card on its next
 * healthy boot (ADR 0041). Returns the file.
 */
export function recordIncident(stateDir: string, incident: Incident): string {
  const dir = join(stateDir, INCIDENTS_DIR);
  mkdirSync(dir, { recursive: true });
  const name = `${incident.at.replace(/[:.]/g, "-")}-${incident.kind}.json`;
  const file = join(dir, name);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(incident, null, 2)}\n`);
  renameSync(tmp, file);
  return file;
}

/**
 * Adds the repair agent's report to an incident file, written atomically so the heart never reads half of it. The
 * incident is no longer `repairing`: the heart may file it.
 */
export function appendToIncident(file: string, repair: Record<string, unknown>): void {
  const incident: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof incident !== "object" || incident === null || Array.isArray(incident))
    throw new Error(`${file} is not an incident`);
  const { repairing: _done, ...rest } = incident as Record<string, unknown>;
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...rest, repair }, null, 2)}\n`);
  renameSync(tmp, file);
}
