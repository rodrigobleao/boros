import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Look } from "@boros/application";
import {
  EffectIdSchema,
  InstantSchema,
  NO_USAGE,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS, SCHEMA_VERSION, THE_LOOKS } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-looks-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let files = 0;
const newFile = () => join(folder, `store-${++files}.db`);

/**
 * The version of the tables right before the looks were kept: the place of that change among all.
 * It is looked for and not written here, so these tests hold when another change comes after it.
 */
const BEFORE = MIGRATIONS.indexOf(THE_LOOKS);

const origin = { organization: OrganizationIdSchema.parse("acme"), project: ProjectIdSchema.parse("shop") };
const looksIn = (store: SqliteStore) => store.transaction((tx) => tx.looksOf(origin));

function look(run: string): Look {
  return {
    run: EffectIdSchema.parse(run),
    ...origin,
    recordedAt: InstantSchema.parse(5),
    usage: { ...NO_USAGE, costMicroUsd: 70_000, turns: 5 },
    ending: "answered",
    opened: [StreamIdSchema.parse("improve-one")],
  };
}

/** A database as the version before this change left it, with a stream in it. */
function writtenBefore(): string {
  if (BEFORE < 0) throw new Error("The change that keeps the looks is not among the changes.");
  const file = newFile();
  const old = new DatabaseSync(file);
  old.exec(MIGRATIONS.slice(0, BEFORE).join("\n"));
  const meta = { id: "stream-1-event-1", ...origin, stream: "stream-1", sequence: 1 };
  old
    .prepare(
      "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
    )
    .run("stream-1", 1, "acme", "shop", JSON.stringify(meta), JSON.stringify({ type: "StreamOpened" }));
  old.exec(`pragma user_version = ${BEFORE}`);
  old.close();
  return file;
}

/** Writes a row of the looks as it is given, the way no program of boros does: the store is not asked. */
function write(file: string, run: string, body: string): void {
  const db = new DatabaseSync(file);
  db.prepare("insert into looks (organization, project, run, body) values (?, ?, ?, ?)").run(
    "acme",
    "shop",
    run,
    body,
  );
  db.close();
}

describe("a database written before the looks were kept", () => {
  it("gets the table empty, reads as having no looks, and records them from there", async () => {
    const file = writtenBefore();
    const store = new SqliteStore(file);
    expect(await looksIn(store)).toEqual([]);
    expect(await store.transaction((tx) => tx.streamsOf(origin))).toEqual(["stream-1"]);
    await store.transaction((tx) => tx.recordLook(look("propose-30-0-1")));
    expect(await looksIn(store)).toEqual([look("propose-30-0-1")]);
    store.close();

    const reopened = new DatabaseSync(file);
    expect(reopened.prepare("pragma user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(reopened.prepare("select count(*) as looks from looks").get()).toEqual({ looks: 1 });
    reopened.close();
  });

  it("is kept beside it as it was, for the program that wrote it", () => {
    const file = writtenBefore();
    new SqliteStore(file).close();
    const kept = new DatabaseSync(`${file}.before-version-${SCHEMA_VERSION}`);
    expect(kept.prepare("pragma user_version").get()).toEqual({ user_version: BEFORE });
    expect(kept.prepare("select name from sqlite_master where name = 'looks'").all()).toEqual([]);
    kept.close();
  });
});

describe("a row of the looks that this program cannot read", () => {
  it.each([
    ["is no JSON", "{ not json"],
    ["is no look", JSON.stringify({ ...look("propose-30-0-2"), ending: "vanished" })],
  ])("%s: it is left out, and the ones after it are given", async (_what, body) => {
    const file = newFile();
    new SqliteStore(file).close();
    write(file, "propose-30-0-1", JSON.stringify(look("propose-30-0-1")));
    write(file, "propose-30-0-2", body);
    write(file, "propose-30-0-3", JSON.stringify(look("propose-30-0-3")));

    const store = new SqliteStore(file);
    expect(await looksIn(store)).toEqual([look("propose-30-0-1"), look("propose-30-0-3")]);
    // Its run is still taken: a look of the same run is not recorded over it.
    await store.transaction((tx) => tx.recordLook(look("propose-30-0-2")));
    expect(await looksIn(store)).toEqual([look("propose-30-0-1"), look("propose-30-0-3")]);
    store.close();
  });
});
