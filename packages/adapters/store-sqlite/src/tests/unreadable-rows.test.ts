import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runUntilIdle, START_OF_LOG, saidBy, streamsOf, UnreadableLog } from "@boros/application";
import {
  historyOf,
  oneStep,
  plan,
  RecordedTroubles,
  stream,
  TEST_PROJECT,
  testApplication,
} from "@boros/application/testing";
import {
  EffectIdSchema,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-unreadable-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let files = 0;
const newFile = () => join(folder, `store-${++files}.db`);

const spoiled = StreamIdSchema.parse("stream-a");
const sound = StreamIdSchema.parse("stream-b");
const origin = { organization: OrganizationIdSchema.parse("acme"), project: ProjectIdSchema.parse("shop") };

const metaOf = (stream: string, sequence: number) => ({
  id: `${stream}-event-${sequence}`,
  organization: "acme",
  project: "shop",
  actor: { kind: "person", id: "ana" },
  stream,
  sequence,
  causedBy: "command-1",
  occurredAt: sequence,
});

const ASKED = { type: "StreamOpened", intent: "Sell books." };
const STARTED = { type: "PlanningStarted", route: { runtime: "fake" } };

/** Writes a row of the log as it is given, the way no program of boros does: the store is not asked. */
function write(file: string, stream: string, sequence: number, meta: string, body: string): void {
  const db = new DatabaseSync(file);
  db.prepare(
    "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
  ).run(stream, sequence, "acme", "shop", meta, body);
  db.prepare("insert into streams (stream) values (?) on conflict (stream) do update set open = 1").run(
    stream,
  );
  db.close();
}

const good = (file: string, stream: string, sequence: number, body: object) =>
  write(file, stream, sequence, JSON.stringify(metaOf(stream, sequence)), JSON.stringify(body));

/**
 * A database with two streams of three events each, where the second event of the first stream is
 * the row given. Answers the store over it.
 */
function storeWith(meta: string, body: string): SqliteStore {
  const file = newFile();
  new SqliteStore(file).close();
  good(file, "stream-a", 1, ASKED);
  good(file, "stream-b", 1, ASKED);
  write(file, "stream-a", 2, meta, body);
  good(file, "stream-b", 2, STARTED);
  good(file, "stream-a", 3, STARTED);
  good(file, "stream-b", 3, STARTED);
  return new SqliteStore(file);
}

function failureOf(store: SqliteStore, stream: StreamId): Promise<unknown> {
  return store
    .transaction((tx) => tx.eventsOf(stream))
    .then(
      () => undefined,
      (failure: unknown) => failure,
    );
}

const SOUND_META = JSON.stringify(metaOf("stream-a", 2));
const LONG = JSON.stringify({
  type: "StreamParked",
  reason: "review_not_converging",
  detail: "x".repeat(501),
});

/** Each row that cannot be read, as it is written, and how what the store says of it starts. */
const ROWS: [string, string, string, string][] = [
  [
    "an event with a text longer than its field",
    SOUND_META,
    LONG,
    "Its body, which says it is a StreamParked, is refused: detail: Too big: expected string to have <=500 characters",
  ],
  [
    "an event of a kind that this program does not know",
    SOUND_META,
    JSON.stringify({ type: "StreamVanished" }),
    // The schema goes on to name every kind that it knows.
    "Its body, which says it is a StreamVanished, is refused: type: Invalid discriminator value. Expected 'StreamOpened' | ",
  ],
  [
    "a body that is not JSON",
    SOUND_META,
    "{ this is cut sho",
    "Its body is refused: Invalid input: expected object, received undefined",
  ],
  [
    "an envelope that is not JSON",
    "{ this is cut sho",
    JSON.stringify(STARTED),
    "Its envelope is refused: Invalid input: expected object, received undefined",
  ],
  [
    "an envelope that says no instant",
    JSON.stringify({ ...metaOf("stream-a", 2), occurredAt: "yesterday" }),
    JSON.stringify(STARTED),
    "Its envelope is refused: occurredAt: Invalid input: expected number, received string",
  ],
];

describe("the store on disk, over a row of the log that was written past it", () => {
  it.each(ROWS)(
    "says of %s which event it is and why it cannot be read, with the events before it",
    async (_, meta, body, why) => {
      const store = storeWith(meta, body);

      const failure = await failureOf(store, spoiled);

      expect(failure).toBeInstanceOf(UnreadableLog);
      expect(saidBy(failure)).toMatch(`The event 2 of the stream stream-a cannot be read. ${why}`);
      expect(failure).toMatchObject({ before: [{ meta: metaOf("stream-a", 1), body: ASKED }] });
      store.close();
    },
  );

  it.each(ROWS)(
    "reads the other stream whole beside %s, and follows the log past it",
    async (_, meta, body) => {
      const store = storeWith(meta, body);

      const read = await store.transaction((tx) => tx.eventsOf(sound));
      expect(read.map((event) => event.body)).toEqual([ASKED, STARTED, STARTED]);
      expect(await store.transaction((tx) => tx.openStreams())).toEqual([spoiled, sound]);
      const followed = await store.transaction((tx) => tx.eventsAfter(origin, START_OF_LOG, 100));
      expect(followed.map(({ cursor, event }) => [cursor, event.meta.stream, event.meta.sequence])).toEqual([
        [1, "stream-a", 1],
        [2, "stream-b", 1],
        [4, "stream-b", 2],
        [5, "stream-a", 3],
        [6, "stream-b", 3],
      ]);
      store.close();
    },
  );

  it.each(ROWS)("says past %s whether it was ever said that the stream is urgent", async (_, meta, body) => {
    const file = newFile();
    const wasSaid = async () => {
      const store = new SqliteStore(file);
      const answer = await store.transaction((tx) => tx.wasUrgencyEverSaid(spoiled));
      store.close();
      return answer;
    };
    expect(await wasSaid()).toBe(false);
    write(file, "stream-a", 1, meta, body);
    expect(await wasSaid()).toBe(false);
    good(file, "stream-a", 2, { type: "UrgencySaid" });
    expect(await wasSaid()).toBe(true);
  });

  it("changes nothing of the row: it is there, as it was written, for a person to look at", async () => {
    const file = newFile();
    new SqliteStore(file).close();
    write(file, "stream-a", 1, SOUND_META, LONG);
    const store = new SqliteStore(file);
    expect(await failureOf(store, spoiled)).toBeInstanceOf(UnreadableLog);
    store.close();

    const db = new DatabaseSync(file);
    expect(db.prepare("select meta, body from events").all()).toEqual([{ meta: SOUND_META, body: LONG }]);
    db.close();
  });
});

describe("the store on disk, over an effect that was written past it", () => {
  const originText = JSON.stringify({ organization: "acme", project: "shop" });
  const insert = "insert into effects (id, stream, origin, body) values (?, ?, ?, ?)";
  const gates = { kind: "RunGates", ask: 1, purpose: "step" };

  it.each([
    ["with a text longer than its field", JSON.stringify({ kind: "RunGates", ask: 1, purpose: "x" })],
    ["that is not JSON", "{ this is cut sho"],
  ])("leaves out an effect %s, and hands out the ones around it", async (_, body) => {
    const file = newFile();
    new SqliteStore(file).close();
    const db = new DatabaseSync(file);
    db.prepare(insert).run("effect-1", "stream-a", originText, JSON.stringify(gates));
    db.prepare(insert).run("effect-2", "stream-a", originText, body);
    db.prepare(insert).run("effect-3", "stream-b", originText, JSON.stringify(gates));
    db.close();

    const store = new SqliteStore(file);
    const pending = await store.transaction((tx) => tx.pendingEffects());
    expect(pending).toEqual([
      { id: "effect-1", stream: "stream-a", origin, effect: gates },
      { id: "effect-3", stream: "stream-b", origin, effect: gates },
    ]);
    store.close();
  });

  it.each([
    ["that is not JSON", "{ this is cut sho"],
    ["with no instant", JSON.stringify({ firstFailure: "The read was cut." })],
    ["with an instant that is none", JSON.stringify({ since: "noon", firstFailure: "The read was cut." })],
    ["with no words", JSON.stringify({ since: 5 })],
  ])(
    "hands out an effect whose silence of the forge is one %s as having none, until it is recorded anew",
    async (_, text) => {
      const file = newFile();
      new SqliteStore(file).close();
      const db = new DatabaseSync(file);
      db.prepare(insert).run("effect-1", "stream-a", originText, JSON.stringify(gates));
      db.prepare("update effects set forge_silence = ?, retry_at = 9").run(text);
      db.close();

      const store = new SqliteStore(file);
      const pending = { id: EffectIdSchema.parse("effect-1"), stream: "stream-a", origin, effect: gates };
      expect(await store.transaction((tx) => tx.pendingEffects())).toStrictEqual([
        { ...pending, retryAt: 9 },
      ]);
      const forgeSilence = { since: InstantSchema.parse(7), firstFailure: "The read ran out of time." };
      await store.transaction((tx) => tx.recordForgeSilence(pending.id, forgeSilence));
      expect(await store.transaction((tx) => tx.pendingEffects())).toStrictEqual([
        { ...pending, retryAt: 9, forgeSilence },
      ]);
      store.close();
    },
  );
});

describe("boros, over a database that holds a row it cannot read", () => {
  it("works on every other stream, lists that one as far as it was read, and tells of it in the same words each time", async () => {
    const file = newFile();
    const troubles = new RecordedTroubles();
    const app = testApplication({ store: new SqliteStore(file), troubles });
    const beside = StreamIdSchema.parse("stream-2");
    await plan(app, stream, oneStep);
    await plan(app, beside, oneStep);
    const [planned] = await historyOf(app, stream);
    // What an earlier program left: the stream was parked with a detail longer than an event holds.
    write(file, stream, 2, JSON.stringify({ ...planned?.meta, id: "event-past-it", sequence: 2 }), LONG);

    await runUntilIdle(app);
    const readings = await streamsOf(app, TEST_PROJECT);

    expect(readings.map((reading) => [reading.id, reading.state.status])).toEqual([
      [stream, "inconsistent"],
      [beside, "merged"],
    ]);
    expect(readings[0]?.history).toEqual([planned]);
    expect(troubles.told.length).toBeGreaterThan(1);
    for (const told of troubles.told) {
      expect(told).toEqual({
        about: "the log of the stream stream-1",
        wrong: [
          "The event 2 of the stream stream-1 cannot be read. Its body, which says it is a StreamParked, is refused: detail: Too big: expected string to have <=500 characters",
        ],
      });
    }
    await app.store.close();
  });
});
