import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type QueueStop, QueueStopSchema } from "@boros/application";
import { OrganizationIdSchema, ProjectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS, SCHEMA_VERSION, THE_QUEUE_STOPS } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-queue-stops-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const VERSION_BEFORE = MIGRATIONS.indexOf(THE_QUEUE_STOPS);

const origin = { organization: OrganizationIdSchema.parse("acme"), project: ProjectIdSchema.parse("shop") };
const stopsIn = (store: SqliteStore) => store.transaction((tx) => tx.queueStopsOf(origin));

function stopThatEnded(id: string): QueueStop {
  return QueueStopSchema.parse({
    id,
    ...origin,
    gate: "install",
    firstLines: "It ended with code 134.",
    streams: ["sell-books", "sell-maps"],
    since: 5,
    ended: { at: 9, cursor: 12, resumed: ["sell-maps"] },
  });
}

const OPENED = {
  meta: {
    id: "event-1",
    ...origin,
    actor: { kind: "person", id: "ana" },
    stream: "sell-books",
    sequence: 1,
    causedBy: "command-1",
    occurredAt: 5,
  },
  body: { type: "StreamOpened", intent: "Sell books." },
};
const START = { kind: "started", version: "0.5.0", at: 5 };

function writeDatabaseOfVersionBefore(file: string): void {
  const old = new DatabaseSync(file);
  old.exec(MIGRATIONS.slice(0, VERSION_BEFORE).join("\n"));
  old
    .prepare(
      "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
    )
    .run("sell-books", 1, "acme", "shop", JSON.stringify(OPENED.meta), JSON.stringify(OPENED.body));
  old
    .prepare("insert into installation_records (kind, name, body) values (?, ?, ?)")
    .run("started", null, JSON.stringify(START));
  old.exec(`pragma user_version = ${VERSION_BEFORE}`);
  old.close();
}

function writeRowPastTheStore(file: string, id: string, body: string): void {
  const db = new DatabaseSync(file);
  db.prepare("insert into queue_stops (organization, project, id, body) values (?, ?, ?, ?)").run(
    "acme",
    "shop",
    id,
    body,
  );
  db.close();
}

describe("a database written before the stops of the queue were kept", () => {
  it("opens, keeps what it holds, has no stop, records from there, and is copied as it was", async () => {
    expect(VERSION_BEFORE).toBeGreaterThan(0);
    const file = join(folder, "older.db");
    writeDatabaseOfVersionBefore(file);

    const store = new SqliteStore(file);
    expect(await stopsIn(store)).toEqual([]);
    await store.transaction(async (tx) => {
      expect(await tx.eventsOf(StreamIdSchema.parse("sell-books"))).toMatchObject([OPENED]);
      expect(await tx.installationRecords()).toEqual([START]);
      await tx.recordQueueStop(stopThatEnded("stop-1"));
    });
    expect(await stopsIn(store)).toEqual([stopThatEnded("stop-1")]);
    store.close();

    const reopened = new DatabaseSync(file);
    expect(reopened.prepare("pragma user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    reopened.close();

    const kept = new DatabaseSync(`${file}.before-version-${SCHEMA_VERSION}`);
    expect(kept.prepare("pragma user_version").get()).toEqual({ user_version: VERSION_BEFORE });
    expect(kept.prepare("select name from sqlite_master where name = 'queue_stops'").all()).toEqual([]);
    kept.close();
  });
});

describe("a row of the stops of the queue that this program cannot read", () => {
  it.each([
    ["is no JSON", "{ not json"],
    ["is no stop", JSON.stringify({ ...stopThatEnded("stop-2"), streams: [] })],
  ])("%s: it is left out, the ones after it are given, and its id stays taken", async (what, body) => {
    const file = join(folder, `${what.replaceAll(" ", "-")}.db`);
    new SqliteStore(file).close();
    writeRowPastTheStore(file, "stop-1", JSON.stringify(stopThatEnded("stop-1")));
    writeRowPastTheStore(file, "stop-2", body);
    writeRowPastTheStore(file, "stop-3", JSON.stringify(stopThatEnded("stop-3")));

    const store = new SqliteStore(file);
    expect(await stopsIn(store)).toEqual([stopThatEnded("stop-1"), stopThatEnded("stop-3")]);
    await store.transaction((tx) => tx.recordQueueStop(stopThatEnded("stop-2")));
    expect(await stopsIn(store)).toEqual([stopThatEnded("stop-1"), stopThatEnded("stop-3")]);
    store.close();
  });
});
