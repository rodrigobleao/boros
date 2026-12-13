import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The folder in the boros data folder that holds the state database's backups (ADR 0041). */
export const BACKUPS_DIR = "backups";

/** A daily backup, made by the watchdog, or one made right before an update. */
export type BackupKind = "daily" | "pre-update";

/** How many backups of each kind pruning keeps. */
export const BACKUPS_KEPT: Record<BackupKind, number> = { daily: 7, "pre-update": 3 };

/** How old the newest daily backup may be before the next one is due. */
export const DAILY_BACKUP_MS = 24 * 60 * 60_000;

export interface Backup {
  kind: BackupKind;
  /** When it was taken. */
  at: Date;
  /** Its full path. */
  file: string;
}

const KINDS: readonly BackupKind[] = ["daily", "pre-update"];

/** `state.<kind>.<ISO time with - for :>.db`: sortable, and readable without opening the file. */
const NAME = /^state\.(daily|pre-update)\.(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.db$/;

export function backupName(kind: BackupKind, at: Date): string {
  return `state.${kind}.${at.toISOString().replace(/[:.]/g, "-")}.db`;
}

function parseName(name: string): { kind: BackupKind; at: Date } | null {
  const m = NAME.exec(name);
  if (!m?.[1] || !m[2]) return null;
  const [date, time] = m[2].split("T") as [string, string];
  const [hh, mm, ss, ms] = time.slice(0, -1).split("-");
  const at = new Date(`${date}T${hh}:${mm}:${ss}.${ms}Z`);
  if (Number.isNaN(at.getTime())) return null;
  return { kind: m[1] as BackupKind, at };
}

/** The backups in `dir`, newest first; other files (a backup being written, anything else) are left out. */
export function listBackups(dir: string): Backup[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((name) => {
      const parsed = parseName(name);
      return parsed ? [{ ...parsed, file: join(dir, name) }] : [];
    })
    .sort((a, b) => b.at.getTime() - a.at.getTime() || b.file.localeCompare(a.file));
}

/**
 * Writes a consistent copy of the SQLite database `dbFile` into `dir` with `VACUUM INTO`, which reads it in one
 * transaction while the heart keeps writing, then prunes old backups. The copy is written under a temporary name and
 * renamed, so a half-written file is never listed. Throws with the file and SQLite's error when it fails.
 */
export function backupDatabase(o: { dbFile: string; dir: string; kind: BackupKind; now: Date }): Backup {
  if (!existsSync(o.dbFile)) throw new Error(`cannot back up ${o.dbFile}: the file does not exist`);
  mkdirSync(o.dir, { recursive: true });
  const name = backupName(o.kind, o.now);
  const file = join(o.dir, name);
  const partial = join(o.dir, `${name}.partial`);
  rmSync(partial, { force: true });
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(o.dbFile, { readOnly: true, timeout: 30_000 });
    db.prepare("VACUUM INTO ?").run(partial);
    db.close();
    db = null;
    renameSync(partial, file);
  } catch (e) {
    try {
      db?.close();
    } finally {
      rmSync(partial, { force: true });
    }
    throw new Error(`cannot back up ${o.dbFile} to ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  pruneBackups(o.dir);
  return { kind: o.kind, at: o.now, file };
}

/** Deletes all but the newest BACKUPS_KEPT backups of each kind; returns what it deleted. */
export function pruneBackups(dir: string): Backup[] {
  const all = listBackups(dir);
  const removed = KINDS.flatMap((kind) => all.filter((b) => b.kind === kind).slice(BACKUPS_KEPT[kind]));
  for (const b of removed) rmSync(b.file, { force: true });
  return removed;
}

/** True when no daily backup was taken in the last DAILY_BACKUP_MS. */
export function dailyBackupDue(dir: string, now: Date): boolean {
  const newest = listBackups(dir).find((b) => b.kind === "daily");
  return !newest || now.getTime() - newest.at.getTime() >= DAILY_BACKUP_MS;
}
