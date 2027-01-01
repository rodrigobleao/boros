import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CheckOnTrunkSchema } from "@boros/application";
import { KnownOfEntryBatchSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS, SCHEMA_VERSION, THE_ENTRY_BATCHES } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-entry-batches-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const VERSION_BEFORE = MIGRATIONS.indexOf(THE_ENTRY_BATCHES);
const CHECK = CheckOnTrunkSchema.parse({
  kind: "passed",
  organization: "acme",
  project: "shop",
  trunk: "a".repeat(40),
  gate: "verify",
  timesAsked: 1,
  waiting: [],
  returned: [],
});
const KNOWN = KnownOfEntryBatchSchema.parse({
  nextMayHave: 2,
  alone: ["maps"],
  batch: {
    stage: "closed",
    standing: [{ stream: "books", head: "b".repeat(40) }],
    left: [],
    putOnAnother: ["music"],
  },
});

const batchIn = (store: SqliteStore) => store.transaction((tx) => tx.knownOfEntryBatchIn(CHECK));
const keepBatchIn = (store: SqliteStore) => store.transaction((tx) => tx.keepKnownOfEntryBatch(CHECK, KNOWN));

function writeDatabaseOfVersionBefore(file: string): void {
  const old = new DatabaseSync(file);
  old.exec(MIGRATIONS.slice(0, VERSION_BEFORE).join("\n"));
  old
    .prepare("insert into checks_on_trunks (organization, project, trunk, gate, body) values (?, ?, ?, ?, ?)")
    .run(CHECK.organization, CHECK.project, CHECK.trunk, CHECK.gate, JSON.stringify(CHECK));
  old.exec(`pragma user_version = ${VERSION_BEFORE}`);
  old.close();
}

describe("a database written before the streams that enter together were kept", () => {
  it("opens, keeps what it holds, knows of no batch, and keeps one from there", async () => {
    expect(VERSION_BEFORE).toBeGreaterThan(0);
    const file = join(folder, "older.db");
    writeDatabaseOfVersionBefore(file);

    const store = new SqliteStore(file);
    expect(await store.transaction((tx) => tx.checksOnTrunkOf(CHECK))).toEqual([CHECK]);
    expect(await batchIn(store)).toBeUndefined();
    await keepBatchIn(store);
    expect(await batchIn(store)).toEqual(KNOWN);
    store.close();

    const reopened = new DatabaseSync(file);
    expect(reopened.prepare("pragma user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    reopened.close();
  });
});

describe("a record of the streams that enter together that this program cannot read", () => {
  it.each([
    ["is no JSON", "{ not json"],
    ["is of another shape", JSON.stringify({ ...KNOWN, batch: { stage: "waiting" } })],
    [
      "has a closed batch where none stands",
      JSON.stringify(KNOWN).replace(/"standing":\[.*?\]/, '"standing":[]'),
    ],
  ])("%s: there is none, and the next one replaces it", async (what, body) => {
    const file = join(folder, `${what.replaceAll(" ", "-")}.db`);
    const first = new SqliteStore(file);
    await keepBatchIn(first);
    first.close();
    const db = new DatabaseSync(file);
    expect(db.prepare("update entry_batches set body = ?").run(body).changes).toBe(1);
    db.close();

    const store = new SqliteStore(file);
    expect(await batchIn(store)).toBeUndefined();
    await keepBatchIn(store);
    expect(await batchIn(store)).toEqual(KNOWN);
    store.close();
  });
});
