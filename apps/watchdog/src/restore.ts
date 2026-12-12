import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

/** `state.db` → `state.corrupt-<time>.db`: the -wal and -shm keep their suffix after it, so SQLite pairs them. */
export function corruptName(dbFile: string, now: Date): string {
  const ext = extname(dbFile);
  const stem = ext ? dbFile.slice(0, -ext.length) : dbFile;
  return `${stem}.corrupt-${now.toISOString().replace(/[:.]/g, "-")}${ext}`;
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
  const staged = `${o.dbFile}.restoring`;
  rmSync(staged, { force: true });
  copyFileSync(good.file, staged);
  const aside = corruptName(o.dbFile, o.now);
  const corrupt: string[] = [];
  try {
    for (const suffix of ["", ...SIDE_FILES]) {
      const from = `${o.dbFile}${suffix}`;
      if (!existsSync(from)) continue;
      renameSync(from, `${aside}${suffix}`);
      corrupt.push(`${aside}${suffix}`);
    }
    renameSync(staged, o.dbFile);
  } catch (e) {
    rmSync(staged, { force: true });
    // Put back what was moved, so a failed restore leaves the database as it found it.
    for (const moved of corrupt) renameSync(moved, `${o.dbFile}${moved.slice(aside.length)}`);
    throw new Error(
      `cannot restore ${good.file} to ${o.dbFile}: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  return { restored: true, backup: good, corrupt, rejected };
}

export interface Incident {
  at: string;
  kind: "database-restore-failed";
  detail: string;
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
