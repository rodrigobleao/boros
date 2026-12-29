import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { subjectThatMayWorkAgain } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS, SCHEMA_VERSION, THE_OPEN_TROUBLES } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-open-troubles-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const VERSION_BEFORE = MIGRATIONS.indexOf(THE_OPEN_TROUBLES);
const DISK = subjectThatMayWorkAgain("the disk");
const SHORT = { words: "The disk is short.", since: InstantSchema.parse(5) };
const START = { kind: "started", version: "0.5.0", at: 5 };

const openIn = (store: SqliteStore) => store.transaction((tx) => tx.openTroubles());

function writeDatabaseOfVersionBefore(file: string): void {
  const old = new DatabaseSync(file);
  old.exec(MIGRATIONS.slice(0, VERSION_BEFORE).join("\n"));
  old
    .prepare("insert into installation_records (kind, name, body) values (?, ?, ?)")
    .run("started", null, JSON.stringify(START));
  old.exec(`pragma user_version = ${VERSION_BEFORE}`);
  old.close();
}

describe("a database written before the open troubles were kept", () => {
  it("opens, keeps what it holds, has no trouble, keeps them from there, and is copied as it was", async () => {
    expect(VERSION_BEFORE).toBeGreaterThan(0);
    const file = join(folder, "older.db");
    writeDatabaseOfVersionBefore(file);

    const store = new SqliteStore(file);
    expect(await openIn(store)).toEqual([]);
    expect(await store.transaction((tx) => tx.installationRecords())).toEqual([START]);
    await store.transaction((tx) => tx.replaceOpenTroubles(DISK, [SHORT]));
    expect(await openIn(store)).toEqual([{ ...DISK, ...SHORT }]);
    store.close();

    const kept = new DatabaseSync(`${file}.before-version-${SCHEMA_VERSION}`);
    expect(kept.prepare("pragma user_version").get()).toEqual({ user_version: VERSION_BEFORE });
    expect(kept.prepare("select name from sqlite_master where name = 'open_troubles'").all()).toEqual([]);
    kept.close();
  });
});

describe("a trouble of a kind that this program does not know", () => {
  it("is left out, the others are given, and it is dropped with them", async () => {
    const file = join(folder, "newer-kind.db");
    new SqliteStore(file).close();
    const db = new DatabaseSync(file);
    db.prepare("insert into open_troubles (about, place, kind, words, since) values (?, ?, ?, ?, ?)").run(
      "the moon",
      0,
      "waning",
      "The moon is away.",
      3,
    );
    db.close();

    const store = new SqliteStore(file);
    await store.transaction((tx) => tx.replaceOpenTroubles(DISK, [SHORT]));
    expect(await openIn(store)).toEqual([{ ...DISK, ...SHORT }]);
    await store.transaction((tx) => tx.dropOpenTroubles());
    store.close();
    const reopened = new DatabaseSync(file);
    expect(reopened.prepare("select about from open_troubles").all()).toEqual([]);
    reopened.close();
  });
});
