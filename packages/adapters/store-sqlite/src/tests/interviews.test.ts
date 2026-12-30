import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  interviewAcceptanceEntry,
  interviewAnswerEntry,
  interviewIn,
  interviewRunEntry,
  keepInterviewEntries,
  runsOfInterviewsIn,
  SHOP_OF_INTERVIEWS,
} from "@boros/application/testing";
import { NO_USAGE, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS, SCHEMA_VERSION, THE_INTERVIEWS } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-interviews-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const VERSION_BEFORE = MIGRATIONS.indexOf(THE_INTERVIEWS);

const run = interviewRunEntry("interview-orders-1");
const answer = interviewAnswerEntry();
const acceptance = interviewAcceptanceEntry();
const HOME_OF_ALL = {
  kind: "readable",
  answer,
  acceptance: { kind: "readable", acceptance },
  runs: [run],
};

const OPENED = {
  meta: {
    id: "event-1",
    ...SHOP_OF_INTERVIEWS,
    actor: { kind: "person", id: "ana" },
    stream: "sell-books",
    sequence: 1,
    causedBy: "command-1",
    occurredAt: 5,
  },
  body: { type: "StreamOpened", intent: "Sell books." },
};
const LOOK = {
  run: "propose-30-0-1",
  ...SHOP_OF_INTERVIEWS,
  recordedAt: 5,
  usage: { ...NO_USAGE, costMicroUsd: 70_000 },
  ending: "answered",
  opened: ["sell-books"],
};

function writeDatabaseOfVersionBefore(file: string): void {
  const old = new DatabaseSync(file);
  old.exec(MIGRATIONS.slice(0, VERSION_BEFORE).join("\n"));
  old
    .prepare(
      "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
    )
    .run("sell-books", 1, "acme", "shop", JSON.stringify(OPENED.meta), JSON.stringify(OPENED.body));
  old
    .prepare("insert into looks (organization, project, run, body) values (?, ?, ?, ?)")
    .run("acme", "shop", LOOK.run, JSON.stringify(LOOK));
  old.exec(`pragma user_version = ${VERSION_BEFORE}`);
  old.close();
}

function writeRowPastTheStore(file: string, kind: string, name: string, body: string): void {
  const db = new DatabaseSync(file);
  db.prepare(
    "insert into interviews (organization, project, kind, name, interview, body) values (?, ?, ?, ?, ?, ?)",
  ).run("acme", "shop", kind, name, "orders", body);
  db.close();
}

function countRowsOfEachTable(file: string): Record<string, unknown> {
  const db = new DatabaseSync(file);
  const tables = db
    .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'")
    .all();
  const counts = tables.map(({ name }) => {
    const row = db.prepare(`select count(*) as rows from ${String(name)}`).get();
    return [String(name), row?.["rows"]];
  });
  db.close();
  return Object.fromEntries(counts);
}

describe("a database written before the interviews were kept", () => {
  it("opens with its events and looks as they were, has no interview, keeps one from there, and is copied as it was", async () => {
    expect(VERSION_BEFORE).toBeGreaterThan(0);
    const file = join(folder, "older.db");
    writeDatabaseOfVersionBefore(file);

    const store = new SqliteStore(file);
    expect(await interviewIn(store)).toEqual({ kind: "none" });
    expect(await runsOfInterviewsIn(store)).toEqual([]);
    await keepInterviewEntries(store, run, answer, acceptance);
    expect(await interviewIn(store)).toEqual(HOME_OF_ALL);
    await store.transaction(async (tx) => {
      expect(await tx.eventsOf(StreamIdSchema.parse("sell-books"))).toEqual([OPENED]);
      expect(await tx.looksOf(SHOP_OF_INTERVIEWS)).toEqual([LOOK]);
    });
    store.close();

    const reopened = new DatabaseSync(file);
    expect(reopened.prepare("pragma user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    reopened.close();

    const copy = new DatabaseSync(`${file}.before-version-${SCHEMA_VERSION}`);
    expect(copy.prepare("pragma user_version").get()).toEqual({ user_version: VERSION_BEFORE });
    expect(copy.prepare("select name from sqlite_master where name = 'interviews'").all()).toEqual([]);
    expect(copy.prepare("select body from looks").all()).toEqual([{ body: JSON.stringify(LOOK) }]);
    expect(copy.prepare("select body from events").all()).toEqual([{ body: JSON.stringify(OPENED.body) }]);
    copy.close();
  });
});

describe("a row of an interview that this program cannot read", () => {
  it.each([
    ["is no JSON", "{ Sell the books"],
    ["is no entry", JSON.stringify({ commandAsTyped: "Sell the books" })],
  ])(
    "%s: it is told as kept and not readable, with none of its text, or left out of the runs",
    async (what, body) => {
      const file = join(folder, `${what.replaceAll(" ", "-")}.db`);
      new SqliteStore(file).close();
      writeRowPastTheStore(file, "run", "interview-orders-0", body);
      writeRowPastTheStore(file, "run", run.run, JSON.stringify(run));

      const store = new SqliteStore(file);
      expect(await interviewIn(store)).toEqual({ kind: "unanswered", runs: [run] });
      expect(await runsOfInterviewsIn(store)).toEqual([run]);
      await keepInterviewEntries(store, answer);
      writeRowPastTheStore(file, "acceptance", "orders", body);
      const accepted = { kind: "readable", answer, acceptance: { kind: "unreadable" }, runs: [run] };
      expect(await interviewIn(store)).toEqual(accepted);
      await keepInterviewEntries(store, acceptance);
      expect(await interviewIn(store)).toEqual(accepted);
      store.close();
    },
  );

  it.each([
    ["no JSON", "{ Sell the books"],
    ["no entry", JSON.stringify({ commandAsTyped: "Sell the books" })],
  ])("is no answer that could be given when it is %s, and its id stays taken", async (what, body) => {
    const file = join(folder, `answer-${what.replaceAll(" ", "-")}.db`);
    new SqliteStore(file).close();
    writeRowPastTheStore(file, "answer", "orders", body);

    const store = new SqliteStore(file);
    expect(await interviewIn(store)).toEqual({ kind: "unreadable", runs: [] });
    await keepInterviewEntries(store, answer);
    expect(await interviewIn(store)).toEqual({ kind: "unreadable", runs: [] });
    store.close();
  });
});

describe("the interviews on disk", () => {
  it("are in one table and in no other, and each is read whole from a copy of the database alone", async () => {
    const file = join(folder, "whole.db");
    const store = new SqliteStore(file);
    const tablesWithNoRow = countRowsOfEachTable(file);
    expect(tablesWithNoRow).toMatchObject({ interviews: 0, events: 0, commands: 0, looks: 0, effects: 0 });
    await keepInterviewEntries(store, run, answer, acceptance);
    expect(countRowsOfEachTable(file)).toEqual({ ...tablesWithNoRow, interviews: 3 });

    const alone = join(mkdtempSync(join(folder, "alone-")), "copy.db");
    await store.backupTo(alone);
    store.close();
    const copy = new SqliteStore(alone);
    expect(await interviewIn(copy)).toEqual(HOME_OF_ALL);
    copy.close();
  });
});
