import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { backupDatabase } from "./backup";
import type { HealthResult } from "./health";
import {
  INCIDENTS_DIR,
  integrityCheck,
  namedBackup,
  recordIncident,
  restoreBackup,
  restoreDatabase,
  stoppedIntegrityCheck,
} from "./restore";
import { emptyStatus, RESTORE_REQUEST_FILE } from "./status";
import { tempDir } from "./test-support";
import { Watchdog } from "./watchdog";

const SERVICE = "gui/501/dev.boros.heart";
const PLIST = "/Users/me/Library/LaunchAgents/dev.boros.heart.plist";

/** A real SQLite database with one row naming `label`. */
function database(file: string, label: string): void {
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE IF NOT EXISTS t (label TEXT)");
  db.prepare("INSERT INTO t VALUES (?)").run(label);
  db.close();
}

function labelOf(file: string): string {
  const db = new DatabaseSync(file, { readOnly: true });
  const row = db.prepare("SELECT label FROM t").get();
  db.close();
  return String(row?.label);
}

/** Overwrites a file with bytes that are no SQLite database. */
function corrupt(file: string): void {
  writeFileSync(file, Buffer.alloc(8192, 0x5a));
}

/** A backup of a database labelled `label`, taken at `at`. */
function backupOf(dir: string, label: string, at: string, kind: "daily" | "pre-update" = "daily"): string {
  const source = join(tempDir("source"), "state.db");
  database(source, label);
  return backupDatabase({ dbFile: source, dir, kind, now: new Date(at) }).file;
}

describe("integrityCheck", () => {
  it("passes a sound database", () => {
    const file = join(tempDir("check"), "state.db");
    database(file, "good");
    expect(integrityCheck(file)).toEqual({ ok: true });
  });

  it("fails a file that is not a database", () => {
    const file = join(tempDir("check"), "state.db");
    corrupt(file);
    expect(integrityCheck(file)).toMatchObject({
      ok: false,
      detail: expect.stringContaining("not a database"),
    });
  });
});

describe("stoppedIntegrityCheck", () => {
  it("checks a database with the WAL the heart left, without changing its files", () => {
    const dir = tempDir("stopped");
    const file = join(dir, "state.db");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (label TEXT); INSERT INTO t VALUES ('in the wal')");
    const wal = readFileSync(`${file}-wal`);
    expect(stoppedIntegrityCheck(file)).toEqual({ ok: true });
    expect(readFileSync(`${file}-wal`)).toEqual(wal);
    expect(readdirSync(dir).sort()).toEqual(["state.db", "state.db-shm", "state.db-wal"]);
    db.close();
  });

  it("fails a corrupt database", () => {
    const file = join(tempDir("stopped"), "state.db");
    corrupt(file);
    expect(stoppedIntegrityCheck(file).ok).toBe(false);
  });
});

describe("restoreDatabase", () => {
  it("restores the newest backup that passes the integrity check and keeps the corrupt files aside", () => {
    const home = tempDir("restore");
    const dbFile = join(home, "state.db");
    const backups = join(home, "backups");
    backupOf(backups, "old", "2026-12-08T03:00:00Z");
    backupOf(backups, "newest good", "2026-12-09T03:00:00Z");
    corrupt(backupOf(backups, "corrupt", "2026-12-10T03:00:00Z", "pre-update"));
    corrupt(dbFile);
    writeFileSync(`${dbFile}-wal`, "wal");
    writeFileSync(`${dbFile}-shm`, "shm");

    const outcome = restoreDatabase({ dbFile, backupsDir: backups, now: new Date("2026-12-10T12:00:00Z") });

    expect(outcome).toMatchObject({
      restored: true,
      rejected: [{ file: expect.stringContaining("pre-update") }],
    });
    expect(labelOf(dbFile)).toBe("newest good");
    const aside = join(home, "state.corrupt-2026-12-10T12-00-00-000Z.db");
    expect(outcome.restored && outcome.corrupt).toEqual([aside, `${aside}-wal`, `${aside}-shm`]);
    expect(readFileSync(`${aside}-wal`, "utf8")).toBe("wal");
    expect(existsSync(`${dbFile}-wal`)).toBe(false);
    expect(existsSync(`${dbFile}-shm`)).toBe(false);
  });

  it("leaves the database untouched when no backup passes the integrity check", () => {
    const home = tempDir("restore");
    const dbFile = join(home, "state.db");
    const backups = join(home, "backups");
    corrupt(backupOf(backups, "corrupt", "2026-12-10T03:00:00Z"));
    corrupt(dbFile);
    const before = readFileSync(dbFile);

    const outcome = restoreDatabase({ dbFile, backupsDir: backups, now: new Date("2026-12-10T12:00:00Z") });

    expect(outcome).toMatchObject({
      restored: false,
      rejected: [{ file: expect.stringContaining("daily") }],
    });
    expect(readFileSync(dbFile)).toEqual(before);
    expect(readdirSync(home).sort()).toEqual(["backups", "state.db"]);
  });
});

describe("restoreBackup", () => {
  it("puts the named backup in place and keeps the replaced database with its -wal and -shm", () => {
    const home = tempDir("named");
    const dbFile = join(home, "state.db");
    const backups = join(home, "backups");
    const chosen = backupOf(backups, "chosen", "2026-12-08T03:00:00Z");
    backupOf(backups, "newer", "2026-12-09T03:00:00Z");
    database(dbFile, "current");
    writeFileSync(`${dbFile}-wal`, "wal");

    const found = namedBackup(backups, basename(chosen));
    if (!found.ok) throw new Error(found.detail);
    const replaced = restoreBackup({ dbFile, backup: found.backup, now: new Date("2026-12-10T12:00:00Z") });

    expect(labelOf(dbFile)).toBe("chosen");
    const aside = join(home, "state.replaced-2026-12-10T12-00-00-000Z.db");
    expect(replaced).toEqual([aside, `${aside}-wal`]);
    expect(labelOf(aside)).toBe("current");
    expect(existsSync(`${dbFile}-wal`)).toBe(false);
  });

  it("refuses a name that is not one of the listed backups", () => {
    const home = tempDir("named");
    const backups = join(home, "backups");
    backupOf(backups, "only", "2026-12-08T03:00:00Z");
    database(join(home, "state.db"), "current");
    expect(namedBackup(backups, "../state.db")).toMatchObject({
      ok: false,
      detail: expect.stringContaining("no backup named"),
    });
  });

  it("refuses a backup that fails the integrity check", () => {
    const backups = join(tempDir("named"), "backups");
    const bad = backupOf(backups, "bad", "2026-12-08T03:00:00Z");
    corrupt(bad);
    expect(namedBackup(backups, basename(bad))).toMatchObject({
      ok: false,
      detail: expect.stringContaining("fails the integrity check"),
    });
  });
});

describe("recordIncident", () => {
  it("writes the incident as its own file in the incidents folder", () => {
    const dir = tempDir("incident");
    const incident = {
      at: "2026-12-10T12:00:00.000Z",
      kind: "database-restore-failed" as const,
      detail: "why",
    };
    const file = recordIncident(dir, incident);
    expect(file.startsWith(join(dir, INCIDENTS_DIR))).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(incident);
  });
});

/**
 * A watchdog whose heart reports an unwritable database (or a writable one), with a fake launchd that tracks the
 * heart's job.
 */
function setup(writable = false) {
  const home = tempDir("repair");
  const stateDir = join(home, "watchdog");
  const dbFile = join(home, "state.db");
  const backups = join(home, "backups");
  let loaded = true;
  const commands: string[][] = [];
  /** The database's label (or "corrupt") at each launchd command that stops or starts the heart. */
  const seen: Array<{ command: string; database: string }> = [];
  const notified: Array<{ title: string; body: string }> = [];
  const look = () => (integrityCheck(dbFile).ok ? labelOf(dbFile) : "corrupt");
  const unwritable: HealthResult = {
    ok: true,
    facts: {
      version: "1.2.3",
      uptimeSeconds: 3600,
      lastTickAt: new Date("2026-12-10T11:59:50Z").toISOString(),
      runningCards: 0,
      update: { state: "idle", drainDeadline: null },
      database: writable
        ? { writable: true, error: null }
        : { writable: false, error: "SQLITE_CORRUPT: database disk image is malformed" },
    },
  };
  const watchdog = new Watchdog({
    now: () => new Date("2026-12-10T12:00:00Z"),
    health: async () => unwritable,
    launchctl: async (args) => {
      commands.push(args);
      const [command] = args;
      if (command === "bootout") {
        seen.push({ command, database: look() });
        loaded = false;
      }
      if (command === "bootstrap") {
        seen.push({ command, database: look() });
        loaded = true;
      }
      if (command === "print")
        return loaded ? { ok: true, detail: "last exit code = 0" } : { ok: false, detail: "" };
      return { ok: true, detail: "" };
    },
    heartService: SERVICE,
    heartPlist: PLIST,
    sleep: async () => {},
    notify: async (title, body) => {
      notified.push({ title, body });
    },
    log: () => {},
    waitingFor: () => null,
    stateDir,
    status: emptyStatus(new Date("2026-12-10T12:00:00Z")),
    volume: { missing: () => null, image: () => null, mount: async () => ({ ok: true, detail: "" }) },
    disk: { free: () => null, clean: async () => ({ freed: [], problems: [] }) },
    backups: { dbFile, dir: backups },
  });
  const incidents = () =>
    existsSync(join(stateDir, INCIDENTS_DIR)) ? readdirSync(join(stateDir, INCIDENTS_DIR)) : [];
  return { home, dbFile, backups, stateDir, watchdog, commands, seen, notified, incidents };
}

describe("the watchdog's database repair", () => {
  it("stops the heart, restores the newest good backup, starts the heart and says which backup it used", async () => {
    const t = setup();
    backupOf(t.backups, "older", "2026-12-08T03:00:00Z");
    const good = backupOf(t.backups, "newest good", "2026-12-09T03:00:00Z");
    corrupt(backupOf(t.backups, "corrupt", "2026-12-10T03:00:00Z", "pre-update"));
    corrupt(t.dbFile);
    writeFileSync(`${t.dbFile}-wal`, "wal");
    writeFileSync(`${t.dbFile}-shm`, "shm");

    await t.watchdog.check();

    expect(t.seen).toEqual([
      { command: "bootout", database: "corrupt" },
      { command: "bootstrap", database: "newest good" },
    ]);
    expect(t.commands.find((c) => c[0] === "bootstrap")).toEqual(["bootstrap", "gui/501", PLIST]);
    const aside = "state.corrupt-2026-12-10T12-00-00-000Z.db";
    expect(
      readdirSync(t.home)
        .filter((f) => f.startsWith("state.corrupt"))
        .sort(),
    ).toEqual([aside, `${aside}-shm`, `${aside}-wal`]);
    expect(t.notified).toEqual([
      {
        title: "boros watchdog: state database restored",
        body: expect.stringContaining(`from the backup ${good.split("/").at(-1)}`),
      },
    ]);
    expect(t.watchdog.status().steps.at(-1)?.kind).toBe("database-restored");
    expect(t.incidents()).toEqual([]);
  });

  it("leaves the database untouched, records an incident and notifies when no backup passes the check", async () => {
    const t = setup();
    corrupt(backupOf(t.backups, "corrupt", "2026-12-10T03:00:00Z"));
    corrupt(t.dbFile);
    const before = readFileSync(t.dbFile);

    await t.watchdog.check();

    expect(readFileSync(t.dbFile)).toEqual(before);
    expect(readdirSync(t.home).filter((f) => f.startsWith("state.corrupt"))).toEqual([]);
    expect(t.incidents()).toHaveLength(1);
    expect(t.notified).toEqual([
      {
        title: "boros watchdog: the state database cannot be restored",
        body: expect.stringContaining("no backup of the state database passes the integrity check"),
      },
    ]);
    expect(t.seen.map((s) => s.command)).toEqual(["bootout", "bootstrap"]);
  });

  it("restores nothing when the stopped database passes the integrity check", async () => {
    const t = setup();
    database(t.dbFile, "current");
    backupOf(t.backups, "older", "2026-12-09T03:00:00Z");

    await t.watchdog.check();

    expect(labelOf(t.dbFile)).toBe("current");
    expect(t.seen.map((s) => s.command)).toEqual(["bootout", "bootstrap"]);
    expect(t.watchdog.status().steps.at(-1)?.kind).toBe("database-intact");
    expect(t.incidents()).toEqual([]);
  });

  it("starts the heart again and records an incident when the stopped database cannot be checked", async () => {
    const t = setup();
    // A folder in place of the database: copying it for the check throws, as a full disk would.
    mkdirSync(t.dbFile);
    backupOf(t.backups, "older", "2026-12-09T03:00:00Z");

    await t.watchdog.check();

    expect(t.seen.map((s) => s.command)).toEqual(["bootout", "bootstrap"]);
    expect(statSync(t.dbFile).isDirectory()).toBe(true);
    expect(t.incidents()).toHaveLength(1);
    expect(t.notified).toEqual([
      {
        title: "boros watchdog: the state database cannot be restored",
        body: expect.stringContaining("could not check the stopped state database"),
      },
    ]);
  });

  it("tries the repair once until its retry time", async () => {
    const t = setup();
    database(t.dbFile, "current");
    await t.watchdog.check();
    await t.watchdog.check();
    expect(t.commands.filter((c) => c[0] === "bootout")).toHaveLength(1);
  });
});

describe("boros watchdog restore", () => {
  it("stops the heart, restores the named backup, starts the heart and notifies", async () => {
    const t = setup(true);
    const chosen = backupOf(t.backups, "chosen", "2026-12-08T03:00:00Z");
    backupOf(t.backups, "newer", "2026-12-09T03:00:00Z");
    database(t.dbFile, "current");
    mkdirSync(t.stateDir, { recursive: true });
    writeFileSync(join(t.stateDir, RESTORE_REQUEST_FILE), `${basename(chosen)}\n`);

    await t.watchdog.poll();

    expect(t.seen).toEqual([
      { command: "bootout", database: "current" },
      { command: "bootstrap", database: "chosen" },
    ]);
    expect(existsSync(join(t.stateDir, RESTORE_REQUEST_FILE))).toBe(false);
    expect(labelOf(join(t.home, "state.replaced-2026-12-10T12-00-00-000Z.db"))).toBe("current");
    expect(t.watchdog.status().steps.at(-1)).toMatchObject({
      kind: "database-restored",
      detail: expect.stringContaining(`from the backup ${basename(chosen)}, asked by boros watchdog restore`),
    });
    expect(t.notified.map((n) => n.title)).toEqual(["boros watchdog: state database restored"]);
  });

  it("refuses a missing backup without stopping the heart", async () => {
    const t = setup(true);
    database(t.dbFile, "current");
    mkdirSync(t.stateDir, { recursive: true });
    writeFileSync(join(t.stateDir, RESTORE_REQUEST_FILE), "state.daily.2026-01-01T00-00-00-000Z.db\n");

    await t.watchdog.poll();

    expect(t.seen).toEqual([]);
    expect(labelOf(t.dbFile)).toBe("current");
    expect(t.watchdog.status().steps.at(-1)).toMatchObject({
      kind: "restore-refused",
      detail: expect.stringContaining("no backup named"),
    });
    expect(t.notified).toEqual([]);
  });
});
