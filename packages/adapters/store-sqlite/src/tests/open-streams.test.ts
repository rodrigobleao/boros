import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { StoredEvent } from "@boros/application";
import { EffectIdSchema, EventMetaSchema, StreamEventSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { OPEN_STREAMS, PENDING_EFFECTS, THE_OPEN_STREAMS } from "../open-streams.ts";
import { MIGRATIONS, SCHEMA_VERSION } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-open-streams-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let files = 0;
const newFile = () => join(folder, `store-${++files}.db`);

/**
 * The version of the tables right before the open streams were kept: the place of that change
 * among all. It is looked for and not written here, so these tests hold when the change gets
 * another number, or when another one comes after it.
 */
const BEFORE = MIGRATIONS.indexOf(THE_OPEN_STREAMS);

const ASKED = { type: "StreamOpened", intent: "Sell books." };
const STARTED = { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } };
const IN_THE_TRUNK = { type: "StreamMerged", commit: "a".repeat(40) };
const TAKEN_UP = { type: "StreamResumed" };
const stoppedFor = (reason: string) => ({ type: "StreamParked", reason, detail: "As the test says." });

/**
 * The streams of a database written before this change, by name, each with what its events say in
 * order. They are recorded turn by turn, so no stream has its events side by side in the table, and
 * the last event of a stream is not the last row that was written.
 */
const RECORDED: Record<string, readonly object[]> = {
  "in-the-trunk": [ASKED, STARTED, IN_THE_TRUNK],
  running: [ASKED, STARTED],
  cancelled: [ASKED, stoppedFor("cancelled")],
  "failed-outside": [ASKED, STARTED, stoppedFor("effect_failed")],
  "never-planned": [ASKED, stoppedFor("planning_failed")],
  "never-reviewed": [ASKED, STARTED, stoppedFor("review_failed")],
  "above-its-tier": [ASKED, STARTED, stoppedFor("needs_authorization")],
  "out-of-attempts": [ASKED, STARTED, stoppedFor("attempts_exhausted")],
  "taken-up-again": [ASKED, stoppedFor("cancelled"), TAKEN_UP],
  "only-asked": [ASKED],
  // What this change cannot read is taken for open: an event of a kind it does not know, and a stop with no reason.
  "of-a-kind-unknown": [ASKED, { type: "SomethingNew" }],
  "stopped-for-no-reason": [ASKED, { type: "StreamParked" }],
};

const STILL_OPEN = [
  "running",
  "failed-outside",
  "never-planned",
  "never-reviewed",
  "taken-up-again",
  "only-asked",
  "of-a-kind-unknown",
  "stopped-for-no-reason",
];

/** A database as the version before this change left it, with the streams above and effects of them. */
function writtenBefore(): string {
  if (BEFORE < 0) throw new Error("The change that keeps the open streams is not among the changes.");
  const file = newFile();
  const old = new DatabaseSync(file);
  old.exec(MIGRATIONS.slice(0, BEFORE).join("\n"));
  const insert = old.prepare(
    "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
  );
  const longest = Math.max(...Object.values(RECORDED).map((events) => events.length));
  for (let turn = 0; turn < longest; turn++) {
    for (const [stream, events] of Object.entries(RECORDED)) {
      const body = events[turn];
      if (!body) continue;
      const meta = { id: `${stream}-event-${turn + 1}`, stream, sequence: turn + 1 };
      insert.run(stream, turn + 1, "acme", "shop", JSON.stringify(meta), JSON.stringify(body));
    }
  }
  const effect = old.prepare("insert into effects (id, stream, origin, body, done) values (?, ?, ?, ?, ?)");
  const origin = JSON.stringify({ organization: "acme", project: "shop" });
  const gates = JSON.stringify({ kind: "RunGates", ask: 1, purpose: "step" });
  effect.run("effect-1", "in-the-trunk", origin, gates, 1);
  effect.run("effect-2", "running", origin, gates, 0);
  old.exec(`pragma user_version = ${BEFORE}`);
  old.close();
  return file;
}

const openIn = (store: SqliteStore) => store.transaction((tx) => tx.openStreams());

/** The reading of the effects that wait as the table was then: it kept no instant of a next try yet. */
const PENDING_EFFECTS_BEFORE = PENDING_EFFECTS.replace(", retry_at, forge_silence", "");

/** How SQLite carries out a reading: each step of its plan, as it says it. */
function planOf(file: string, reading: string): string[] {
  const database = new DatabaseSync(file);
  const steps = database.prepare(`explain query plan ${reading}`).all();
  database.close();
  return steps.map((step) => String(step["detail"]));
}

describe("a database written before the open streams were kept", () => {
  it("has them filled from its events, once, in the order the streams were created", async () => {
    const file = writtenBefore();
    const store = new SqliteStore(file);
    expect(await openIn(store)).toEqual(STILL_OPEN);
    store.close();

    const reopened = new DatabaseSync(file);
    expect(reopened.prepare("pragma user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    const kept = reopened.prepare("select stream, open from streams order by position").all();
    expect(kept.map((row) => row["stream"])).toEqual(Object.keys(RECORDED));
    expect(kept.filter((row) => row["open"] === 0).map((row) => row["stream"])).toEqual([
      "in-the-trunk",
      "cancelled",
      "above-its-tier",
      "out-of-attempts",
    ]);
    // Nothing of the log changed: every event is where it was.
    const events = Object.values(RECORDED).reduce((count, of) => count + of.length, 0);
    expect(reopened.prepare("select count(*) as events from events").get()).toEqual({ events });
    reopened.close();
  });

  it("goes on from there as a database that always kept them", async () => {
    const file = writtenBefore();
    const store = new SqliteStore(file);
    const cancelled = StreamIdSchema.parse("cancelled");
    const running = StreamIdSchema.parse("running");
    await store.transaction(async (tx) => {
      await tx.setOpen(cancelled, true);
      await tx.setOpen(running, false);
    });
    // A stream keeps the place it was created at, and the effect that waited still waits.
    expect(await openIn(store)).toEqual(["cancelled", ...STILL_OPEN.filter((name) => name !== "running")]);
    const pending = await store.transaction((tx) => tx.pendingEffects());
    expect(pending.map(({ id }) => id)).toEqual([EffectIdSchema.parse("effect-2")]);
    store.close();
  });

  it("is kept beside it as it was, for the program that wrote it", () => {
    const file = writtenBefore();
    new SqliteStore(file).close();
    const kept = new DatabaseSync(`${file}.before-version-${SCHEMA_VERSION}`);
    expect(kept.prepare("pragma user_version").get()).toEqual({ user_version: BEFORE });
    expect(kept.prepare("select name from sqlite_master where name = 'streams'").all()).toEqual([]);
    kept.close();
  });

  it("is not filled a second time: what was said since stays", async () => {
    const file = writtenBefore();
    const first = new SqliteStore(file);
    await first.transaction((tx) => tx.setOpen(StreamIdSchema.parse("running"), false));
    first.close();
    const second = new SqliteStore(file);
    expect(await openIn(second)).toEqual(STILL_OPEN.filter((name) => name !== "running"));
    second.close();
  });
});

/** An event as the application appends it, of a stream of the project of these tests. */
function event(stream: string, sequence: number, body: object): StoredEvent {
  const meta = {
    id: `${stream}-event-${sequence}`,
    organization: "acme",
    project: "shop",
    actor: { kind: "system" },
    stream,
    sequence,
    causedBy: "command-1",
    occurredAt: sequence,
  };
  return { meta: EventMetaSchema.parse(meta), body: StreamEventSchema.parse(body) };
}

describe("a process that dies inside a transaction", () => {
  const dies = () => new Promise<never>(() => {});

  it.each([
    ["between the events and the word about them", false],
    ["after both, before the transaction ended", true],
  ])("%s leaves neither: the next process finds the stream as it was", async (_when, said) => {
    const file = newFile();
    const dying = new SqliteStore(file);
    const stream = StreamIdSchema.parse("stream-1");
    await dying.transaction((tx) => tx.append([event(stream, 1, ASKED), event(stream, 2, STARTED)]));
    let reached: () => void = () => {};
    const there = new Promise<void>((resolve) => {
      reached = resolve;
    });
    void dying.transaction(async (tx) => {
      await tx.append([event(stream, 3, IN_THE_TRUNK)]);
      if (said) await tx.setOpen(stream, false);
      reached();
      await dies();
    });
    await there;
    // What a death does to the connection of a process: what it had not ended is gone with it.
    dying.close();

    const next = new SqliteStore(file);
    expect(await openIn(next)).toEqual([stream]);
    expect(await next.transaction((tx) => tx.eventsOf(stream))).toHaveLength(2);
    next.close();
  });

  it("that ended keeps both: the stream is in the trunk, and is not open", async () => {
    const file = newFile();
    const first = new SqliteStore(file);
    const stream = StreamIdSchema.parse("stream-1");
    await first.transaction((tx) => tx.append([event(stream, 1, ASKED)]));
    await first.transaction(async (tx) => {
      await tx.append([event(stream, 2, IN_THE_TRUNK)]);
      await tx.setOpen(stream, false);
    });
    first.close();

    const next = new SqliteStore(file);
    expect(await openIn(next)).toEqual([]);
    expect(await next.transaction((tx) => tx.eventsOf(stream))).toHaveLength(2);
    next.close();
  });
});

describe("the readings that the work repeats", () => {
  it("find the open streams by an index that holds them alone, already in order", () => {
    const file = newFile();
    new SqliteStore(file).close();
    expect(planOf(file, OPEN_STREAMS)).toEqual(["SCAN streams USING INDEX open_streams"]);
    const indexed = new DatabaseSync(file);
    const index = indexed.prepare("select sql from sqlite_master where name = 'open_streams'").get();
    expect(index?.["sql"]).toContain("where open = 1");
    indexed.close();
  });

  it("find the effects that wait by an index that holds them alone, already in order", () => {
    const file = newFile();
    new SqliteStore(file).close();
    expect(planOf(file, PENDING_EFFECTS)).toEqual(["SCAN effects USING INDEX pending_effects"]);
    const indexed = new DatabaseSync(file);
    const index = indexed.prepare("select sql from sqlite_master where name = 'pending_effects'").get();
    expect(index?.["sql"]).toContain("where done = 0");
    indexed.close();
  });

  it("walked through every effect ever recorded before, which is what the index ends", () => {
    const file = writtenBefore();
    expect(planOf(file, PENDING_EFFECTS_BEFORE)).toEqual(["SCAN effects"]);
  });

  it("reach only the rows that are open or that wait, however many ended", async () => {
    const file = newFile();
    new SqliteStore(file).close();
    const database = new DatabaseSync(file);
    const stream = database.prepare("insert into streams (stream, open) values (?, ?)");
    const effect = database.prepare(
      "insert into effects (id, stream, origin, body, done) values (?, ?, ?, ?, ?)",
    );
    for (let ended = 0; ended < 200; ended++) {
      stream.run(`ended-${ended}`, 0);
      effect.run(`done-${ended}`, `ended-${ended}`, "{}", "{}", 1);
    }
    stream.run("open-1", 1);
    effect.run("waits-1", "open-1", "{}", "{}", 0);
    // The rows that each index holds are the ones a reading walks through.
    database.exec("analyze");
    const held = database.prepare(
      "select idx, stat from sqlite_stat1 where idx in ('open_streams', 'pending_effects') order by idx",
    );
    expect(held.all().map((row) => [row["idx"], String(row["stat"]).split(" ")[0]])).toEqual([
      ["open_streams", "1"],
      ["pending_effects", "1"],
    ]);
    database.close();
  });
});
