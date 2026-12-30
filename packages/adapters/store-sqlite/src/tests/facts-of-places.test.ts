import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CheckOutOfTimeSchema, OrderIdSchema } from "@boros/application";
import { InstantSchema, type KeptPlaces } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS, SCHEMA_VERSION, THE_FACTS_OF_PLACES } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-facts-of-places-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const VERSION_BEFORE = MIGRATIONS.indexOf(THE_FACTS_OF_PLACES);
const START = { kind: "started", version: "0.5.0", at: 5 };
const PAUSE = {
  id: OrderIdSchema.parse("order-1"),
  scope: { kind: "installation" },
  since: InstantSchema.parse(5),
  kind: "pause",
} as const;

const at = InstantSchema.parse(90);
const PLACES: KeptPlaces = {
  open: 4,
  lastReading: { at, reading: { kind: "read", loadPerProcessor: 1.25, freeBytes: 9_000 } },
  agreement: { on: "fits", since: at },
};
const CHECK = CheckOutOfTimeSchema.parse({ round: { stream: "sell-books", id: "effect-1" }, at: 50 });

const writeBothIn = (store: SqliteStore) =>
  store.transaction(async (tx) => {
    await tx.keepPlaces(PLACES);
    await tx.noteCheckOutOfTime(CHECK);
  });
const factsIn = (store: SqliteStore) =>
  store.transaction(async (tx) => ({
    places: await tx.keptPlaces(),
    check: await tx.lastCheckOutOfTime(),
  }));

function writeDatabaseOfVersionBefore(file: string): void {
  const old = new DatabaseSync(file);
  old.exec(MIGRATIONS.slice(0, VERSION_BEFORE).join("\n"));
  old
    .prepare("insert into installation_records (kind, name, body) values (?, ?, ?)")
    .run("started", null, JSON.stringify(START));
  old
    .prepare(
      "insert into orders_to_hold_back (id, organization, project, since, body) values (?, ?, ?, ?, ?)",
    )
    .run("order-1", "", "", 5, JSON.stringify({ kind: "pause" }));
  old.exec(`pragma user_version = ${VERSION_BEFORE}`);
  old.close();
}

describe("a database written before the facts of the places were kept", () => {
  it("opens, keeps what it holds, has neither fact, keeps both from there, and is copied as it was", async () => {
    expect(VERSION_BEFORE).toBeGreaterThan(0);
    const file = join(folder, "older.db");
    writeDatabaseOfVersionBefore(file);

    const store = new SqliteStore(file);
    expect(await factsIn(store)).toEqual({ places: undefined, check: undefined });
    await store.transaction(async (tx) => {
      expect(await tx.installationRecords()).toEqual([START]);
      expect(await tx.ordersToHoldBackOf(PAUSE.scope)).toEqual([PAUSE]);
    });
    await writeBothIn(store);
    expect(await factsIn(store)).toEqual({ places: PLACES, check: CHECK });
    store.close();

    const reopened = new DatabaseSync(file);
    expect(reopened.prepare("pragma user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    reopened.close();
    const kept = new DatabaseSync(`${file}.before-version-${SCHEMA_VERSION}`);
    expect(kept.prepare("pragma user_version").get()).toEqual({ user_version: VERSION_BEFORE });
    expect(kept.prepare("select name from sqlite_master where name = 'facts_of_places'").all()).toEqual([]);
    kept.close();
  });
});

describe("a fact of the places that this program cannot read", () => {
  it.each([
    ["is no JSON", "{ not json"],
    ["is of another shape", JSON.stringify({ open: "many", round: "effect-1" })],
  ])(
    "%s: the answer is nothing, the other fact is given, and the next one replaces it",
    async (what, body) => {
      for (const [fact, left] of [
        ["open_places", { places: undefined, check: CHECK }],
        ["last_check_out_of_time", { places: PLACES, check: undefined }],
      ] as const) {
        const file = join(folder, `${what.replaceAll(" ", "-")}-${fact}.db`);
        const first = new SqliteStore(file);
        await writeBothIn(first);
        first.close();
        const db = new DatabaseSync(file);
        const spoiled = db.prepare("update facts_of_places set body = ? where fact = ?").run(body, fact);
        expect(spoiled.changes).toBe(1);
        db.close();

        const store = new SqliteStore(file);
        expect(await factsIn(store)).toEqual(left);
        await writeBothIn(store);
        expect(await factsIn(store)).toEqual({ places: PLACES, check: CHECK });
        store.close();
      }
    },
  );
});
