import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { NewNotification } from "@boros/application";
import {
  idsOfNewestIn,
  newNotification,
  notificationId,
  recordNotificationsIn,
} from "@boros/application/testing";
import { InstantSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS, SCHEMA_VERSION, THE_NOTIFICATIONS } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";
import { inDatabase } from "../testing/store-of-update.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-notifications-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const VERSION_BEFORE = MIGRATIONS.indexOf(THE_NOTIFICATIONS);

const { organization, project } = newNotification("any");
const origin = { organization, project };
const books = StreamIdSchema.parse("sell-books");
const maps = StreamIdSchema.parse("sell-maps");
const OPENED = {
  meta: {
    id: "event-1",
    ...origin,
    actor: { kind: "person", id: "ana" },
    stream: books,
    sequence: 1,
    causedBy: "command-1",
    occurredAt: 5,
  },
  body: { type: "StreamOpened", intent: "Sell books." },
};
const QUEUE_STOP = {
  id: "stop-1",
  ...origin,
  gate: "install",
  firstLines: "It ended with code 134.",
  streams: [books, maps],
  since: 5,
};

function writeDatabaseOfVersionBefore(file: string): void {
  inDatabase(file, (old) => {
    old.exec(MIGRATIONS.slice(0, VERSION_BEFORE).join("\n"));
    old
      .prepare(
        "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
      )
      .run(books, 1, organization, project, JSON.stringify(OPENED.meta), JSON.stringify(OPENED.body));
    old.prepare("insert into streams (stream) values (?)").run(books);
    old
      .prepare("insert into queue_stops (organization, project, id, body) values (?, ?, ?, ?)")
      .run(organization, project, QUEUE_STOP.id, JSON.stringify(QUEUE_STOP));
    old
      .prepare(
        "insert into orders_to_hold_back (id, organization, project, since, body) values (?, ?, ?, ?, ?)",
      )
      .run("order-1", organization, project, 5, JSON.stringify({ kind: "pause" }));
    old.exec(`pragma user_version = ${VERSION_BEFORE}`);
  });
}

function insertPastTheStore(
  file: string,
  { id, kind, key }: Pick<NewNotification, "id" | "key"> & { readonly kind: string },
  body: string,
): void {
  inDatabase(file, (db) =>
    db
      .prepare(
        "insert into notifications (id, organization, project, kind, key, body) values (?, ?, ?, ?, ?, ?)",
      )
      .run(id, organization, project, kind, key, body),
  );
}

describe("a database written before the notifications were kept", () => {
  it("opens with its streams, its stopped queue and its orders, has no notification, takes one from there, and is copied as it was", async () => {
    expect(VERSION_BEFORE).toBeGreaterThan(0);
    const file = join(folder, "older.db");
    writeDatabaseOfVersionBefore(file);

    const store = new SqliteStore(file);
    expect(await idsOfNewestIn(store)).toEqual([]);
    await store.transaction(async (tx) => {
      expect(await tx.openStreams()).toEqual([books]);
      expect(await tx.eventsOf(books)).toMatchObject([OPENED]);
      expect(await tx.queueStopsOf(origin)).toEqual([QUEUE_STOP]);
      expect(await tx.ordersToHoldBackOf({ kind: "project", origin })).toMatchObject([
        { id: "order-1", kind: "pause" },
      ]);
      expect(await tx.progressOfNotifications(origin)).toEqual({});
    });
    await recordNotificationsIn(store, newNotification("one"));
    expect(await idsOfNewestIn(store)).toEqual(["one"]);
    store.close();

    const readVersion = (db: DatabaseSync) => db.prepare("pragma user_version").get();
    expect(inDatabase(file, readVersion)).toEqual({ user_version: SCHEMA_VERSION });
    const copy = `${file}.before-version-${SCHEMA_VERSION}`;
    expect(inDatabase(copy, readVersion)).toEqual({ user_version: VERSION_BEFORE });
  });
});

describe("a row of the notifications that this program cannot read", () => {
  const told = { at: 5, title: "A stream stopped", text: "Take it up again.", about: [] };
  it.each([
    ["is no JSON", "parked", "{ not json"],
    ["is of a kind that it does not know", "praise", JSON.stringify(told)],
    ["is about what it does not know", "parked", JSON.stringify({ ...told, about: [{ kind: "shelf" }] })],
    ["has no title", "parked", JSON.stringify({ ...told, title: undefined })],
  ])("%s: it is left out, the others are given, and it is settled by its id", async (what, kind, body) => {
    const file = join(folder, `${what.replaceAll(" ", "-")}.db`);
    const store = new SqliteStore(file);
    await recordNotificationsIn(store, newNotification("one"));
    insertPastTheStore(file, { id: notificationId("odd"), kind, key: "stop-1" }, body);
    await recordNotificationsIn(store, newNotification("two"));
    expect(await idsOfNewestIn(store)).toEqual(["two", "one"]);

    await store.transaction(async (tx) => {
      const waiting = await tx.notificationsNotSettled(origin);
      const odd = waiting.find(({ key }) => key === "stop-1");
      expect(odd).toEqual({ id: "odd", key: "stop-1" });
      expect(await tx.settleNotification(origin, notificationId("odd"), InstantSchema.parse(6))).toBe(
        "known",
      );
      expect((await tx.notificationsNotSettled(origin)).map(({ id }) => id)).toEqual(["one", "two"]);
    });
    store.close();
  });
});

describe("the tables of the notifications", () => {
  it("take no second one of a key that waits, no second digest of a key, and no instant that could not be read again", () => {
    const file = join(folder, "refusing.db");
    new SqliteStore(file).close();
    const insert = (id: string, kind: string, key: string) =>
      insertPastTheStore(file, { id: notificationId(id), kind, key }, "{}");
    const settleAll = () => inDatabase(file, (db) => db.exec("update notifications set settled_at = 5"));
    insert("one", "parked", "event-1");
    insert("day", "digest", "2026-12-31");
    expect(() => insert("two", "parked", "event-1")).toThrow("UNIQUE constraint failed");
    settleAll();
    insert("two", "parked", "event-1");
    expect(() => insert("day-again", "digest", "2026-12-31")).toThrow("UNIQUE constraint failed");

    for (const column of ["read_at", "settled_at"])
      expect(() =>
        inDatabase(file, (db) => db.exec(`update notifications set ${column} = -1 where id = 'day'`)),
      ).toThrow("CHECK constraint failed");
    for (const column of ["log_looked_at_up_to", "last_digest_until"])
      expect(() =>
        inDatabase(file, (db) =>
          db.exec(
            `insert into progress_of_notifications (organization, project, ${column}) values ('acme', 'shop', -1)`,
          ),
        ),
      ).toThrow("CHECK constraint failed");
  });
});
