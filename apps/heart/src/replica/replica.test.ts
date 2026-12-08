import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import {
  listSnapshots,
  REPLICA_FILE,
  Replicator,
  readStatus,
  replicaChecks,
  replicaDir,
  restoreState,
  SNAPSHOTS_DIR,
  STATUS_FILE,
} from "./replica";

function setup(now: () => Date = () => new Date()) {
  const root = tempDir("replica");
  const home = join(root, "home");
  const dir = join(root, "replica");
  const file = join(home, "state.db");
  const db = new Db(file);
  const replicator = new Replicator(db, file, { dir, intervalSeconds: 5, snapshotDays: 7, now });
  return { root, home, dir, file, db, replicator };
}

function deleteState(file: string): void {
  for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
}

const kv = (file: string, key: string) => {
  const db = new Db(file);
  const value = db.kvGet(key);
  db.close();
  return value;
};

describe("state replica", () => {
  it("restores a deleted state.db with the last replicated transaction", async () => {
    const t = setup();
    t.db.kvSet("first", "1");
    expect(await t.replicator.replicate()).toBe(true);
    t.db.kvSet("last", "2");
    expect(await t.replicator.replicate()).toBe(true);
    t.db.close();
    deleteState(t.file);

    expect(restoreState(t.file, t.dir)).toEqual({
      restored: true,
      from: join(t.dir, REPLICA_FILE),
      kind: "replica",
    });
    expect(kv(t.file, "first")).toBe("1");
    expect(kv(t.file, "last")).toBe("2");
  });

  it("restores everything committed before a clean stop", async () => {
    const t = setup();
    t.replicator.start();
    t.db.kvSet("late", "yes");
    await t.replicator.stop();
    t.db.close();
    deleteState(t.file);
    restoreState(t.file, t.dir);
    expect(kv(t.file, "late")).toBe("yes");
  });

  it("replicates only when the database changed", async () => {
    const t = setup();
    expect(await t.replicator.replicate()).toBe(true);
    expect(await t.replicator.replicate()).toBe(false);
    t.db.kvSet("k", "v");
    expect(await t.replicator.replicate()).toBe(true);
    expect(readStatus(t.dir)?.source).toBe(t.file);
    t.db.close();
  });

  it("sees commits made by another connection", async () => {
    const t = setup();
    await t.replicator.replicate();
    const other = new Db(t.file);
    other.kvSet("from", "cli");
    other.close();
    expect(await t.replicator.replicate()).toBe(true);
    t.db.close();
  });

  it("leaves an existing state.db alone", async () => {
    const t = setup();
    t.db.kvSet("k", "replicated");
    await t.replicator.replicate();
    t.db.kvSet("k", "newer");
    t.db.close();
    expect(restoreState(t.file, t.dir)).toEqual({ restored: false });
    expect(kv(t.file, "k")).toBe("newer");
  });

  it("does nothing when there is no replica", () => {
    const root = tempDir("replica");
    const file = join(root, "home", "state.db");
    expect(restoreState(file, join(root, "replica"))).toEqual({ restored: false });
    expect(existsSync(file)).toBe(false);
  });

  it("moves leftover WAL files of the lost database aside instead of applying them", async () => {
    const t = setup();
    t.db.kvSet("k", "v");
    await t.replicator.replicate();
    t.db.close();
    rmSync(t.file);
    writeFileSync(`${t.file}-wal`, "stale");
    restoreState(t.file, t.dir, undefined, new Date("2026-12-08T10:00:00Z"));
    expect(readdirSync(t.home)).toContain("state.db-wal.orphan-2026-12-08T10-00-00-000Z");
    expect(kv(t.file, "k")).toBe("v");
  });

  it("falls back to the newest snapshot when the replica is unusable", async () => {
    const t = setup(() => new Date(2026, 11, 8, 12));
    t.db.kvSet("k", "snapshotted");
    t.replicator.snapshot();
    t.db.close();
    mkdirSync(t.dir, { recursive: true });
    writeFileSync(join(t.dir, REPLICA_FILE), "not a database");
    deleteState(t.file);
    const r = restoreState(t.file, t.dir);
    expect(r).toMatchObject({ restored: true, kind: "snapshot" });
    expect(kv(t.file, "k")).toBe("snapshotted");
  });
});

describe("daily snapshots", () => {
  it("takes one VACUUM INTO snapshot a day and keeps them 7 days", () => {
    let now = new Date(2026, 11, 1, 9);
    const t = setup(() => now);
    t.db.kvSet("k", "v");
    for (let i = 0; i < 10; i++) {
      t.replicator.snapshot();
      expect(t.replicator.snapshot()).toBeNull();
      now = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    }
    const days = listSnapshots(t.dir).map((s) => s.day);
    expect(days).toEqual([
      "2026-12-10",
      "2026-12-09",
      "2026-12-08",
      "2026-12-07",
      "2026-12-06",
      "2026-12-05",
      "2026-12-04",
    ]);
    const newest = listSnapshots(t.dir)[0];
    expect(newest && kv(newest.file, "k")).toBe("v");
    expect(readdirSync(join(t.dir, SNAPSHOTS_DIR)).some((f) => f.endsWith(".partial"))).toBe(false);
    t.db.close();
  });
});

describe("replicaChecks", () => {
  const opts = { intervalSeconds: 5, snapshotDays: 7 };

  it("warns before the first replication", () => {
    const t = setup();
    expect(replicaChecks(t.file, t.dir, opts)[0]).toEqual({
      status: "warn",
      text: expect.stringContaining("no state replica"),
    });
    t.db.close();
  });

  it("shows no lag when the replica holds the latest write", async () => {
    const t = setup(() => new Date(Date.now() + 1000));
    t.db.kvSet("k", "v");
    await t.replicator.replicate();
    t.replicator.snapshot();
    const checks = replicaChecks(t.file, t.dir, opts);
    expect(checks[0]).toEqual({ status: "ok", text: expect.stringContaining("lag 0 s") });
    expect(checks.at(-1)).toEqual({ status: "ok", text: expect.stringContaining("1 daily snapshot(s)") });
    t.db.close();
  });

  it("warns when the database is much newer than its replica", async () => {
    const t = setup();
    await t.replicator.replicate();
    writeFileSync(
      join(t.dir, STATUS_FILE),
      JSON.stringify({ replicatedAt: new Date(Date.now() - 600_000).toISOString(), source: t.file }),
    );
    const later = new Date();
    utimesSync(t.file, later, later);
    expect(replicaChecks(t.file, t.dir, opts)[0]).toEqual({
      status: "warn",
      text: expect.stringContaining("lag 10 min"),
    });
    t.db.close();
  });

  it("warns when the replica is on the same disk as the state", async () => {
    const t = setup();
    await t.replicator.replicate();
    expect(replicaChecks(t.file, t.dir, opts).map((c) => c.text)).toContainEqual(
      expect.stringContaining("same disk"),
    );
    t.db.close();
  });
});

describe("replicaDir", () => {
  it("prefers BOROS_REPLICA_DIR and expands ~", () => {
    expect(replicaDir("/a", { BOROS_REPLICA_DIR: "/b" })).toBe("/b");
    expect(replicaDir("~/r", {})).not.toContain("~");
  });
});
