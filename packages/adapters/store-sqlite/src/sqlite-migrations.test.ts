import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { START_OF_LOG } from "@boros/application";
import {
  CommandIdSchema,
  EffectIdSchema,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS, SCHEMA_VERSION } from "./schema.ts";
import { SqliteStore } from "./sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-migrations-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** The tables as the first version of boros 0.5 created them. */
const FIRST_VERSION = `
create table commands (
  id text primary key, stream text not null, organization text not null, project text not null,
  disposition text not null, issued_at integer not null
) strict;
create table events (
  position integer primary key autoincrement, stream text not null, sequence integer not null,
  meta text not null, body text not null, unique (stream, sequence)
) strict;
create table effects (
  position integer primary key autoincrement, id text not null unique, stream text not null,
  origin text not null, body text not null, done integer not null default 0,
  failures integer not null default 0, last_failure text
) strict;
`;

/** The version of the tables before the troubles that are open were kept. */
const BEFORE_THE_TROUBLES = 7;

let files = 0;
const newFile = () => join(folder, `store-${++files}.db`);

describe("the store on disk, opened over a database of an earlier version", () => {
  it("brings a database of the first version up to date, and loses nothing that was in it", async () => {
    const file = newFile();
    const old = new DatabaseSync(file);
    old.exec(FIRST_VERSION);
    const meta = {
      id: "event-1",
      organization: "acme",
      project: "shop",
      actor: { kind: "person", id: "ana" },
      stream: "stream-1",
      sequence: 1,
      causedBy: "command-1",
      occurredAt: 5,
    };
    const body = { type: "StreamOpened", intent: "Sell books." };
    old
      .prepare("insert into events (stream, sequence, meta, body) values (?, ?, ?, ?)")
      .run("stream-1", 1, JSON.stringify(meta), JSON.stringify(body));
    old
      .prepare(
        "insert into commands (id, stream, organization, project, disposition, issued_at) values (?, ?, ?, ?, ?, ?)",
      )
      .run("command-1", "stream-1", "acme", "shop", "accepted", 5);
    // An effect that failed twice, with the reason that the first versions kept beside the count.
    const waiting = { kind: "RunGates", ask: 1, purpose: "step" };
    old
      .prepare(
        "insert into effects (id, stream, origin, body, failures, last_failure) values (?, ?, ?, ?, ?, ?)",
      )
      .run(
        "effect-1",
        "stream-1",
        JSON.stringify({ organization: "acme", project: "shop" }),
        JSON.stringify(waiting),
        2,
        "no disk",
      );
    old.exec("pragma user_version = 1");
    old.close();

    const store = new SqliteStore(file);
    const acme = OrganizationIdSchema.parse("acme");
    const origin = { organization: acme, project: ProjectIdSchema.parse("shop") };
    await store.transaction(async (tx) => {
      expect(await tx.eventsOf(StreamIdSchema.parse("stream-1"))).toMatchObject([{ meta, body }]);
      expect(await tx.streamsOf(origin)).toEqual(["stream-1"]);
      // The old command still counts, so it is not taken twice.
      expect(await tx.hasCommand(CommandIdSchema.parse("command-1"))).toBe(true);
      // The effect still waits, and its failures still count: the next one is the third.
      expect(await tx.pendingEffects()).toMatchObject([{ id: "effect-1", effect: waiting }]);
      expect(await tx.countEffectFailure(EffectIdSchema.parse("effect-1"))).toBe(3);
    });
    store.close();

    const reopened = new DatabaseSync(file);
    expect(reopened.prepare("pragma user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    // Why an effect failed is no longer kept with it.
    const columns = reopened.prepare("select name from pragma_table_info('effects')").all();
    expect(columns.map((column) => column["name"])).toEqual([
      "position",
      "id",
      "stream",
      "origin",
      "body",
      "done",
      "failures",
      "retry_at",
    ]);
    reopened.close();

    // The database as it was is kept beside it, for the program that wrote it.
    const kept = new DatabaseSync(`${file}.before-version-${SCHEMA_VERSION}`);
    expect(kept.prepare("pragma user_version").get()).toEqual({ user_version: 1 });
    expect(kept.prepare("select count(*) as events from events").get()).toEqual({ events: 1 });
    expect(kept.prepare("select last_failure from effects").all()).toEqual([{ last_failure: "no disk" }]);
    kept.close();
  });

  it("brings a database of the second version up to date: an effect keeps its place and its count", async () => {
    const file = newFile();
    const old = new DatabaseSync(file);
    old.exec(MIGRATIONS.slice(0, 2).join("\n"));
    const insert = old.prepare(
      "insert into effects (id, stream, origin, body, done, failures, last_failure) values (?, ?, ?, ?, ?, ?, ?)",
    );
    const origin = JSON.stringify({ organization: "acme", project: "shop" });
    const body = JSON.stringify({ kind: "RunGates", ask: 1, purpose: "step" });
    insert.run("effect-1", "stream-1", origin, body, 1, 3, "no disk");
    insert.run("effect-2", "stream-2", origin, body, 0, 1, "no network");
    insert.run("effect-3", "stream-3", origin, body, 0, 0, null);
    old.exec("pragma user_version = 2");
    old.close();

    const store = new SqliteStore(file);
    await store.transaction(async (tx) => {
      expect((await tx.pendingEffects()).map((pending) => pending.id)).toEqual(["effect-2", "effect-3"]);
      expect(await tx.countEffectFailure(EffectIdSchema.parse("effect-2"))).toBe(2);
      expect(await tx.countEffectFailure(EffectIdSchema.parse("effect-3"))).toBe(1);
    });
    store.close();

    // The database as it was is kept beside it, with the reasons that it held.
    const kept = new DatabaseSync(`${file}.before-version-${SCHEMA_VERSION}`);
    expect(kept.prepare("pragma user_version").get()).toEqual({ user_version: 2 });
    expect(kept.prepare("select last_failure from effects order by position").all()).toEqual([
      { last_failure: "no disk" },
      { last_failure: "no network" },
      { last_failure: null },
    ]);
    kept.close();
  });

  it("brings a database of the third version up to date: the events of a project are found in the order they were recorded", async () => {
    const file = newFile();
    const old = new DatabaseSync(file);
    old.exec(MIGRATIONS.slice(0, 3).join("\n"));
    const insert = old.prepare(
      "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
    );
    const metaOf = (stream: string, project: string) => ({
      id: `${stream}-event-1`,
      organization: "acme",
      project,
      actor: { kind: "person", id: "ana" },
      stream,
      sequence: 1,
      causedBy: "command-1",
      occurredAt: 5,
    });
    const body = JSON.stringify({ type: "StreamOpened", intent: "Sell books." });
    for (const [stream, project] of [
      ["stream-1", "shop"],
      ["stream-2", "blog"],
      ["stream-3", "shop"],
    ] as const) {
      insert.run(stream, 1, "acme", project, JSON.stringify(metaOf(stream, project)), body);
    }
    old.exec("pragma user_version = 3");
    old.close();

    const store = new SqliteStore(file);
    const shop = { organization: OrganizationIdSchema.parse("acme"), project: ProjectIdSchema.parse("shop") };
    const read = await store.transaction((tx) => tx.eventsAfter(shop, START_OF_LOG, 10));
    // The places are the ones that the events had before the tables changed.
    expect(read.map(({ cursor, event }) => [cursor, event.meta.stream])).toEqual([
      [1, "stream-1"],
      [3, "stream-3"],
    ]);
    store.close();

    const reopened = new DatabaseSync(file);
    expect(reopened.prepare("pragma user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    const indexed = reopened.prepare("select name from pragma_index_info('events_of_project_in_order')");
    expect(indexed.all().map((column) => column["name"])).toEqual(["organization", "project", "position"]);
    reopened.close();
    expect(existsSync(`${file}.before-version-${SCHEMA_VERSION}`)).toBe(true);
  });

  it("brings a database of the sixth version up to date: it keeps no trouble, then keeps the ones it is given", async () => {
    const file = newFile();
    const old = new DatabaseSync(file);
    old.exec(MIGRATIONS.slice(0, BEFORE_THE_TROUBLES).join("\n"));
    old.exec(`pragma user_version = ${BEFORE_THE_TROUBLES}`);
    old.close();

    const store = new SqliteStore(file);
    expect(await store.transaction((tx) => tx.troubles())).toEqual([]);
    const kept = {
      about: "the map of shop",
      words: "No disk.",
      firstTold: InstantSchema.parse(10),
      lastTold: InstantSchema.parse(20),
    };
    await store.transaction((tx) => tx.keepTroubles(kept.about, [kept]));
    store.close();

    const reopened = new DatabaseSync(file);
    expect(reopened.prepare("pragma user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    // The instants are kept as milliseconds since the epoch, like every other.
    expect(reopened.prepare("select * from troubles").all()).toEqual([
      { about: "the map of shop", words: "No disk.", first_told: 10, last_told: 20 },
    ]);
    reopened.close();
    const before = new DatabaseSync(`${file}.before-version-${SCHEMA_VERSION}`);
    expect(before.prepare("select name from sqlite_master where name = 'troubles'").all()).toEqual([]);
    before.close();
  });

  it("keeps no copy when there is nothing to change, or nothing to lose", () => {
    const file = newFile();
    new SqliteStore(file).close();
    new SqliteStore(file).close();
    expect(existsSync(`${file}.before-version-${SCHEMA_VERSION}`)).toBe(false);
  });
});
