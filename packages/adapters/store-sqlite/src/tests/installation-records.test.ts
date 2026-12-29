import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { InstallationRecord } from "@boros/application";
import { CommitIdSchema, InstantSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import {
  MIGRATIONS,
  RECORDS_IN_ORDER_OF_RECORDING,
  SCHEMA_VERSION,
  THE_INSTALLATION_RECORDS,
} from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-installation-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const VERSION_BEFORE = MIGRATIONS.indexOf(THE_INSTALLATION_RECORDS);
const COMMIT = CommitIdSchema.parse("a".repeat(40));
const TRIED = CommitIdSchema.parse("b".repeat(40));

const start: InstallationRecord = {
  kind: "started",
  version: "0.5.0",
  commit: COMMIT,
  at: InstantSchema.parse(5),
};
const refusal: InstallationRecord = {
  kind: "updateRefused",
  running: COMMIT,
  tried: TRIED,
  stage: "doctor",
  said: "git is missing",
  at: InstantSchema.parse(6),
};

const recordsIn = (store: SqliteStore) => store.transaction((tx) => tx.installationRecords());

function writeRowPastTheStore(file: string, kind: string, name: string | null, body: string): void {
  const db = new DatabaseSync(file);
  db.prepare("insert into installation_records (kind, name, body) values (?, ?, ?)").run(kind, name, body);
  db.close();
}

describe("a database written before the starts of boros were kept", () => {
  it("keeps its streams, reads as having no record, records from there, and is copied as it was", async () => {
    expect(VERSION_BEFORE).toBeGreaterThan(0);
    const file = join(folder, "older.db");
    const old = new DatabaseSync(file);
    old.exec(MIGRATIONS.slice(0, VERSION_BEFORE).join("\n"));
    old.prepare("insert into streams (stream) values (?)").run("stream-1");
    old.exec(`pragma user_version = ${VERSION_BEFORE}`);
    old.close();

    const store = new SqliteStore(file);
    expect(await recordsIn(store)).toEqual([]);
    expect(await store.transaction((tx) => tx.openStreams())).toEqual([StreamIdSchema.parse("stream-1")]);
    await store.transaction((tx) => tx.recordInstallation(start));
    expect(await recordsIn(store)).toEqual([start]);
    store.close();

    const kept = new DatabaseSync(`${file}.before-version-${SCHEMA_VERSION}`);
    expect(kept.prepare("pragma user_version").get()).toEqual({ user_version: VERSION_BEFORE });
    kept.close();
  });
});

describe("the reading of the records of the installation", () => {
  it("asks for the order they were recorded in, and does not rely on how SQLite walks the table", () => {
    const file = join(folder, "order.db");
    new SqliteStore(file).close();
    for (const body of ["first", "second", "third"]) writeRowPastTheStore(file, "started", null, body);

    const db = new DatabaseSync(file);
    db.exec("pragma reverse_unordered_selects = on");
    const unordered = db.prepare("select body from installation_records").all();
    expect(unordered.map((row) => row["body"])).toEqual(["third", "second", "first"]);
    const read = db.prepare(RECORDS_IN_ORDER_OF_RECORDING).all();
    expect(read.map((row) => row["body"])).toEqual(["first", "second", "third"]);
    db.close();
  });
});

describe("a row of the records of the installation that this program cannot read", () => {
  it.each([
    ["is no JSON", "{ not json"],
    ["is of a stage that is not known", JSON.stringify({ ...refusal, stage: "vanish" })],
  ])("%s: it is left out, the ones after it are given, and its commit stays taken", async (what, body) => {
    const file = join(folder, `${what.replaceAll(" ", "-")}.db`);
    new SqliteStore(file).close();
    writeRowPastTheStore(file, "updateRefused", TRIED, body);
    writeRowPastTheStore(file, "started", null, JSON.stringify(start));

    const store = new SqliteStore(file);
    expect(await recordsIn(store)).toEqual([start]);
    await store.transaction((tx) => tx.recordInstallation(refusal));
    expect(await recordsIn(store)).toEqual([start]);
    expect(await store.transaction((tx) => tx.refusalOfUpdateTo(TRIED))).toEqual({ kind: "unreadable" });
    store.close();
  });
});
