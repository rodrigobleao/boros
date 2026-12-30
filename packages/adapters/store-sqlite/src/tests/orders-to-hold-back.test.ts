import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  giveOrderToHoldBack,
  liftOrderToHoldBack,
  type Origin,
  readWhatHoldsBackProject,
  type ScopeOfOrder,
} from "@boros/application";
import { handClock, sequentialIds } from "@boros/application/testing";
import { InstantSchema, OrganizationIdSchema, ProjectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import {
  A_NOTICE_OF_AN_ORDER_NOT_TAKEN,
  MIGRATIONS,
  SCHEMA_VERSION,
  THE_ORDERS_TO_HOLD_BACK,
} from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-orders-to-hold-back-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const VERSION_BEFORE = MIGRATIONS.indexOf(THE_ORDERS_TO_HOLD_BACK);
const START_MS = 1_000;

const origin: Origin = {
  organization: OrganizationIdSchema.parse("acme"),
  project: ProjectIdSchema.parse("shop"),
};
const ON_INSTALLATION: ScopeOfOrder = { kind: "installation" };
const ON_SHOP: ScopeOfOrder = { kind: "project", origin };
const books = StreamIdSchema.parse("sell-books");
const maps = StreamIdSchema.parse("sell-maps");

const openedStream = (stream: string, position: number) => ({
  meta: {
    id: `event-${position}`,
    ...origin,
    actor: { kind: "person", id: "ana" },
    stream,
    sequence: 1,
    causedBy: `command-${position}`,
    occurredAt: 5,
  },
  body: { type: "StreamOpened", intent: "Sell books." },
});
const OPENED = [openedStream(books, 1), openedStream(maps, 2)];

const QUEUE_STOP = {
  id: "stop-1",
  ...origin,
  gate: "install",
  firstLines: "It ended with code 134.",
  streams: [books, maps],
  since: 5,
};
const PENDING = { kind: "RunGates", ask: 1, purpose: "step" };

function writeDatabaseOfVersionBefore(file: string): void {
  const old = new DatabaseSync(file);
  old.exec(MIGRATIONS.slice(0, VERSION_BEFORE).join("\n"));
  for (const { meta, body } of OPENED) {
    old
      .prepare(
        "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
      )
      .run(meta.stream, 1, "acme", "shop", JSON.stringify(meta), JSON.stringify(body));
    old.prepare("insert into streams (stream) values (?)").run(meta.stream);
  }
  old
    .prepare("insert into effects (id, stream, origin, body) values (?, ?, ?, ?)")
    .run("effect-1", books, JSON.stringify(origin), JSON.stringify(PENDING));
  old
    .prepare("insert into queue_stops (organization, project, id, body) values (?, ?, ?, ?)")
    .run("acme", "shop", "stop-1", JSON.stringify(QUEUE_STOP));
  old.exec(`pragma user_version = ${VERSION_BEFORE}`);
  old.close();
}

function applicationOver(store: SqliteStore, ids = "order") {
  return { store, clock: handClock(START_MS), ids: sequentialIds(ids) };
}

const whatHoldsBackShop = (store: SqliteStore) =>
  store.transaction((tx) => readWhatHoldsBackProject(tx, origin));
const ordersOf = (store: SqliteStore, scope: ScopeOfOrder) =>
  store.transaction((tx) => tx.ordersToHoldBackOf(scope));

const INSERT_ROW =
  "insert into orders_to_hold_back (id, organization, project, since, body) values (?, ?, ?, ?, ?)";

function writeRowPastTheStore(file: string, since: number, body: string): void {
  const db = new DatabaseSync(file);
  try {
    db.prepare(INSERT_ROW).run("order-of-another-boros", "acme", "shop", since, body);
  } finally {
    db.close();
  }
}

describe("a database written before the orders were kept", () => {
  it("opens with its streams, their work and its stopped queue, has no order, takes one from there, and is copied as it was", async () => {
    expect(VERSION_BEFORE).toBeGreaterThan(0);
    const file = join(folder, "older.db");
    writeDatabaseOfVersionBefore(file);

    const store = new SqliteStore(file);
    expect(await ordersOf(store, ON_INSTALLATION)).toEqual([]);
    expect(await whatHoldsBackShop(store)).toEqual({ kind: "nothing" });
    await store.transaction(async (tx) => {
      expect(await tx.streamsOf(origin)).toEqual([books, maps]);
      expect(await tx.openStreams()).toEqual([books, maps]);
      expect(await tx.eventsOf(books)).toMatchObject([OPENED[0]]);
      expect(await tx.eventsOf(maps)).toMatchObject([OPENED[1]]);
      expect(await tx.pendingEffects()).toEqual([{ id: "effect-1", stream: books, origin, effect: PENDING }]);
      expect(await tx.queueStopsOf(origin)).toEqual([QUEUE_STOP]);
    });
    const drain = { kind: "drain", streams: [maps] } as const;
    expect(await giveOrderToHoldBack(applicationOver(store), ON_SHOP, drain)).toMatchObject({
      kind: "given",
    });
    expect(await whatHoldsBackShop(store)).toMatchObject({ kind: "drain", drains: [drain] });
    store.close();

    const reopened = new DatabaseSync(file);
    expect(reopened.prepare("pragma user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    reopened.close();

    const kept = new DatabaseSync(`${file}.before-version-${SCHEMA_VERSION}`);
    expect(kept.prepare("pragma user_version").get()).toEqual({ user_version: VERSION_BEFORE });
    expect(kept.prepare("select name from sqlite_master where name = 'orders_to_hold_back'").all()).toEqual(
      [],
    );
    kept.close();
  });
});

describe("a database written before a notice of an order that was not taken was kept", () => {
  it("opens with its orders as they were, and keeps such an instant from there", async () => {
    const file = join(folder, "before-notices-not-taken.db");
    const versionBefore = MIGRATIONS.indexOf(A_NOTICE_OF_AN_ORDER_NOT_TAKEN);
    const old = new DatabaseSync(file);
    old.exec(MIGRATIONS.slice(0, versionBefore).join("\n"));
    old.prepare(INSERT_ROW).run("order-1", "", "", 5, JSON.stringify({ kind: "drain", streams: [] }));
    old.exec(`pragma user_version = ${versionBefore}`);
    old.close();

    const store = new SqliteStore(file);
    const [order] = await ordersOf(store, ON_INSTALLATION);
    expect(order).toStrictEqual({
      id: "order-1",
      scope: ON_INSTALLATION,
      since: 5,
      kind: "drain",
      streams: [],
    });
    const notTakenAt = InstantSchema.parse(7);
    if (order) await store.transaction((tx) => tx.recordNoticeOfOrderNotTaken(order.id, notTakenAt));
    expect(await ordersOf(store, ON_INSTALLATION)).toStrictEqual([
      { ...order, lastNoticeNotTakenAt: notTakenAt },
    ]);
    store.close();
  });
});

describe("a store on disk that is opened again", () => {
  it("finds the orders that stand and the ones that were lifted, and the same order given again changes nothing", async () => {
    const file = join(folder, "opened-again.db");
    const first = new SqliteStore(file);
    const before = applicationOver(first);
    await giveOrderToHoldBack(before, ON_INSTALLATION, { kind: "drain", streams: [] });
    await giveOrderToHoldBack(before, ON_SHOP, { kind: "pause" });
    await liftOrderToHoldBack(before, ON_SHOP);
    first.close();

    const second = new SqliteStore(file);
    const drain = { id: "order-1", scope: ON_INSTALLATION, since: START_MS, kind: "drain", streams: [] };
    const after = applicationOver(second, "later-order");
    after.clock.advance(5);
    expect(await whatHoldsBackShop(second)).toStrictEqual({ kind: "drain", drains: [drain] });
    expect(await giveOrderToHoldBack(after, ON_INSTALLATION, { kind: "drain", streams: [] })).toStrictEqual({
      kind: "stood_already",
      order: drain,
    });
    expect(await ordersOf(second, ON_SHOP)).toStrictEqual([
      { id: "order-2", scope: ON_SHOP, since: START_MS, liftedAt: START_MS, kind: "pause" },
    ]);
    second.close();
  });
});

describe("a row of the orders that this program cannot read", () => {
  it.each([
    ["is no JSON", "{ not json"],
    ["is of a kind that it does not know", JSON.stringify({ kind: "drain_until", hour: 7 })],
    ["names what is no stream", JSON.stringify({ kind: "drain", streams: ["sell books"] })],
  ])("%s: it holds as a pause since its instant, until it is lifted, and is kept", async (what, body) => {
    const file = join(folder, `${what.replaceAll(" ", "-")}.db`);
    new SqliteStore(file).close();
    writeRowPastTheStore(file, 5, body);

    const store = new SqliteStore(file);
    const unread = { id: "order-of-another-boros", scope: ON_SHOP, since: 5, kind: "unreadable" };
    expect(await whatHoldsBackShop(store)).toStrictEqual({ kind: "pause", pauses: [unread] });
    const lifted = { ...unread, liftedAt: START_MS };
    expect(await liftOrderToHoldBack(applicationOver(store), ON_SHOP)).toStrictEqual({
      kind: "lifted",
      order: lifted,
    });
    expect(await whatHoldsBackShop(store)).toStrictEqual({ kind: "nothing" });
    expect(await ordersOf(store, ON_SHOP)).toStrictEqual([lifted]);
    store.close();
  });
});

describe("the table of the orders", () => {
  it("takes no instant that could not be read again, and no second order that stands for one scope", () => {
    const file = join(folder, "refusing.db");
    new SqliteStore(file).close();
    const pause = JSON.stringify({ kind: "pause" });
    expect(() => writeRowPastTheStore(file, -1, pause)).toThrow("CHECK constraint failed");
    const db = new DatabaseSync(file);
    db.prepare(INSERT_ROW).run("order-1", "acme", "shop", 0, pause);
    expect(() => db.prepare(INSERT_ROW).run("order-2", "acme", "shop", 0, pause)).toThrow(
      "UNIQUE constraint failed",
    );
    for (const column of ["owner_told_at", "last_notice_not_taken_at", "lifted_at"])
      expect(() => db.exec(`update orders_to_hold_back set ${column} = -1`)).toThrow(
        "CHECK constraint failed",
      );
    db.close();
  });
});
