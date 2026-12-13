import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  BACKUPS_KEPT,
  backupDatabase,
  backupName,
  DAILY_BACKUP_MS,
  dailyBackupDue,
  listBackups,
  pruneBackups,
} from "./backup";
import { tempDir } from "./test-support";

const DAY = 24 * 60 * 60_000;
const T0 = new Date("2026-12-01T03:00:00Z");

/** A WAL database like the heart's, with `rows` rows in table t. */
function stateDb(rows: number): { file: string; db: DatabaseSync } {
  const file = join(tempDir("db"), "state.db");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
  const insert = db.prepare("INSERT INTO t (v) VALUES (?)");
  for (let i = 0; i < rows; i++) insert.run(`row ${i}`);
  return { file, db };
}

function count(file: string): number {
  const db = new DatabaseSync(file, { readOnly: true });
  const row = db.prepare("SELECT count(*) AS n FROM t").get() as { n: number };
  db.close();
  return row.n;
}

/** An empty file named as a backup of `kind` taken at `at`. */
function fakeBackup(dir: string, kind: "daily" | "pre-update", at: Date): string {
  const file = join(dir, backupName(kind, at));
  writeFileSync(file, "");
  return file;
}

describe("backing up the state database", () => {
  it("writes a consistent copy while the heart keeps the database open", () => {
    const { file, db } = stateDb(50);
    const dir = tempDir("backups");
    const backup = backupDatabase({ dbFile: file, dir, kind: "daily", now: T0 });
    db.prepare("INSERT INTO t (v) VALUES ('after')").run();
    db.close();
    expect(backup).toEqual({ kind: "daily", at: T0, file: join(dir, backupName("daily", T0)) });
    expect(count(backup.file)).toBe(50);
    const check = new DatabaseSync(backup.file, { readOnly: true });
    expect(check.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    check.close();
  });

  it("leaves no partial file and names the database when the copy fails", () => {
    const dir = tempDir("backups");
    const bad = join(tempDir("db"), "state.db");
    writeFileSync(bad, "not a database");
    expect(() => backupDatabase({ dbFile: bad, dir, kind: "daily", now: T0 })).toThrow(bad);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses a database that does not exist", () => {
    const missing = join(tempDir("db"), "state.db");
    expect(() =>
      backupDatabase({ dbFile: missing, dir: tempDir("backups"), kind: "daily", now: T0 }),
    ).toThrow(/does not exist/);
  });

  it("keeps the last 7 daily backups", () => {
    const { file, db } = stateDb(1);
    db.close();
    const dir = tempDir("backups");
    for (let day = 0; day < 9; day++)
      backupDatabase({ dbFile: file, dir, kind: "daily", now: new Date(T0.getTime() + day * DAY) });
    const kept = listBackups(dir);
    expect(kept).toHaveLength(BACKUPS_KEPT.daily);
    expect(kept.map((b) => b.at)).toEqual(
      [8, 7, 6, 5, 4, 3, 2].map((day) => new Date(T0.getTime() + day * DAY)),
    );
  });
});

describe("backup retention", () => {
  it("keeps the last 3 pre-update backups when pruning, apart from the daily ones", () => {
    const dir = tempDir("backups");
    const preUpdate = [0, 1, 2, 3, 4].map((h) =>
      fakeBackup(dir, "pre-update", new Date(T0.getTime() + h * 3_600_000)),
    );
    const daily = fakeBackup(dir, "daily", new Date(T0.getTime() - DAY));
    const removed = pruneBackups(dir);
    expect(removed.map((b) => b.file).sort()).toEqual([preUpdate[0], preUpdate[1]].sort());
    expect(existsSync(daily)).toBe(true);
    expect(
      listBackups(dir)
        .filter((b) => b.kind === "pre-update")
        .map((b) => b.file),
    ).toEqual([preUpdate[4], preUpdate[3], preUpdate[2]]);
  });

  it("lists backups newest first with their kind, ignoring other files", () => {
    const dir = tempDir("backups");
    const old = fakeBackup(dir, "daily", T0);
    const mid = fakeBackup(dir, "pre-update", new Date(T0.getTime() + 3_600_000));
    const recent = fakeBackup(dir, "daily", new Date(T0.getTime() + DAY));
    writeFileSync(join(dir, `${backupName("daily", new Date(T0.getTime() + 2 * DAY))}.partial`), "");
    writeFileSync(join(dir, "notes.txt"), "");
    expect(listBackups(dir).map((b) => ({ kind: b.kind, file: b.file }))).toEqual([
      { kind: "daily", file: recent },
      { kind: "pre-update", file: mid },
      { kind: "daily", file: old },
    ]);
    expect(listBackups(join(dir, "missing"))).toEqual([]);
  });
});

describe("the daily schedule", () => {
  it("is due with no daily backup, and again once a day has passed since the last one", () => {
    const dir = tempDir("backups");
    expect(dailyBackupDue(dir, T0)).toBe(true);
    fakeBackup(dir, "daily", T0);
    fakeBackup(dir, "pre-update", new Date(T0.getTime() + DAY));
    expect(dailyBackupDue(dir, new Date(T0.getTime() + DAILY_BACKUP_MS - 1))).toBe(false);
    expect(dailyBackupDue(dir, new Date(T0.getTime() + DAILY_BACKUP_MS))).toBe(true);
  });
});
