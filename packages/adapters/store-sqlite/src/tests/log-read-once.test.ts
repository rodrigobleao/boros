import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type StoredEvent, UnreadableLog } from "@boros/application";
import { stored, TOO_LONG, WHY_TOO_LONG } from "@boros/application/testing";
import { EventMetaSchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { OPEN_STREAMS } from "../open-streams.ts";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-read-once-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let files = 0;
const closings: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of closings.splice(0)) close();
});

const books = StreamIdSchema.parse("stream-a");
const maps = StreamIdSchema.parse("stream-b");

const OPENED = { type: "StreamOpened", intent: "Sell books" };
const STARTED = { type: "PlanningStarted", route: { runtime: "fake" } };
const TAKEN_UP = { type: "StreamResumed" };

const eventAt = (stream: StreamId, sequence: number, body: unknown): StoredEvent =>
  stored(stream, sequence, sequence, body);

const TWO_OF_BOOKS = [eventAt(books, 1, OPENED), eventAt(books, 2, STARTED)];
const THREE_OF_MAPS = [eventAt(maps, 1, OPENED), eventAt(maps, 2, STARTED), eventAt(maps, 3, TAKEN_UP)];

function openStoreOver(file: string): SqliteStore {
  const store = new SqliteStore(file);
  closings.push(() => store.close());
  return store;
}

async function openTwoConnections() {
  const file = join(folder, `store-${++files}.db`);
  const store = openStoreOver(file);
  const beside = openStoreOver(file);
  await appendTo(store, ...TWO_OF_BOOKS, ...THREE_OF_MAPS);
  return { file, store, beside };
}

const appendTo = (store: SqliteStore, ...events: readonly StoredEvent[]) =>
  store.transaction((tx) => tx.append(events));

const readLog = (store: SqliteStore, stream: StreamId) => store.transaction((tx) => tx.eventsOf(stream));

const failureOfLog = (store: SqliteStore, stream: StreamId): Promise<unknown> =>
  readLog(store, stream).then(
    () => undefined,
    (failure: unknown) => failure,
  );

async function countEventsParsedIn(work: () => Promise<unknown>): Promise<number> {
  const parsings = vi.spyOn(EventMetaSchema, "safeParse");
  await work();
  const parsed = parsings.mock.calls.length;
  parsings.mockRestore();
  return parsed;
}

function mendRow(file: string, sequence: number, body: unknown): void {
  const db = new DatabaseSync(file);
  db.prepare("update events set body = ? where stream = ? and sequence = ?").run(
    JSON.stringify(body),
    books,
    sequence,
  );
  db.close();
}

describe("the store on disk, counting the events of an open stream that it parses", () => {
  it("parses each once, none at a second reading with nothing new, and then only the ones that were added", async () => {
    const { store, beside } = await openTwoConnections();
    const readBoth = async () => [await readLog(store, books), await readLog(store, maps)];

    expect(await countEventsParsedIn(readBoth)).toBe(5);
    expect(await countEventsParsedIn(readBoth)).toBe(0);

    await appendTo(beside, eventAt(books, 3, TAKEN_UP), eventAt(books, 4, STARTED));
    expect(await countEventsParsedIn(readBoth)).toBe(2);
    await appendTo(store, eventAt(maps, 4, STARTED));
    expect(await countEventsParsedIn(readBoth)).toBe(1);
    expect(await countEventsParsedIn(readBoth)).toBe(0);
    expect(await readBoth()).toEqual([
      [...TWO_OF_BOOKS, eventAt(books, 3, TAKEN_UP), eventAt(books, 4, STARTED)],
      [...THREE_OF_MAPS, eventAt(maps, 4, STARTED)],
    ]);
  });

  it("parses an event once that one transaction reads twice, adds to and reads again", async () => {
    const { store } = await openTwoConnections();
    const parsed = await countEventsParsedIn(() =>
      store.transaction(async (tx) => {
        await tx.eventsOf(books);
        await tx.eventsOf(books);
        await tx.append([eventAt(books, 3, TAKEN_UP)]);
        expect(await tx.eventsOf(books)).toHaveLength(3);
      }),
    );
    expect(parsed).toBe(3);
    expect(await countEventsParsedIn(() => readLog(store, books))).toBe(0);
  });

  it("parses again only what an undone transaction had read, and nothing of what was kept before it", async () => {
    const { store, beside } = await openTwoConnections();
    await readLog(store, books);
    await appendTo(beside, eventAt(books, 3, TAKEN_UP));
    const cut = new Error("The process stopped in the middle.");
    const undone = store.transaction(async (tx) => {
      expect(await tx.eventsOf(books)).toHaveLength(3);
      throw cut;
    });
    await expect(undone).rejects.toThrow(cut);
    expect(await countEventsParsedIn(() => readLog(store, books))).toBe(1);
  });

  it("parses whole at each reading the log of a stream that is not open, also within one transaction", async () => {
    const { store } = await openTwoConnections();
    await store.transaction((tx) => tx.setOpen(books, false));
    const parsed = await countEventsParsedIn(() =>
      store.transaction(async (tx) => {
        expect(await tx.eventsOf(books)).toEqual(TWO_OF_BOOKS);
        expect(await tx.eventsOf(books)).toEqual(TWO_OF_BOOKS);
      }),
    );
    expect(parsed).toBe(4);
    expect(await countEventsParsedIn(() => readLog(store, books))).toBe(2);
  });

  it("goes on after the place of the last row, whatever the envelope of that row says of it", async () => {
    const { file, store } = await openTwoConnections();
    const db = new DatabaseSync(file);
    db.prepare("update events set meta = json_set(meta, '$.sequence', 1) where stream = ?").run(books);
    db.close();
    const first = await readLog(store, books);
    expect(first).toHaveLength(2);
    expect(await readLog(store, books)).toEqual(first);
  });

  it("asks nothing about the open streams in a transaction that read no log and listed none", async () => {
    const { store } = await openTwoConnections();
    const prepared = vi.spyOn(DatabaseSync.prototype, "prepare");
    await store.transaction((tx) => tx.pendingEffects());
    expect(prepared).toHaveBeenCalled();
    expect(prepared).not.toHaveBeenCalledWith(OPEN_STREAMS);
    await readLog(store, books);
    expect(prepared).toHaveBeenCalledWith(OPEN_STREAMS);
  });
});

describe("the store on disk, after a commit that failed", () => {
  it("gives what the database holds, also when other events take the places of the ones it lost", async () => {
    const { store, beside } = await openTwoConnections();
    await readLog(store, books);
    const failed = new Error("The disk is full.");
    const exec = DatabaseSync.prototype.exec;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
      if (sql === "commit") throw failed;
      exec.call(this, sql);
    });
    const losing = store.transaction(async (tx) => {
      await tx.append([eventAt(books, 3, STARTED)]);
      expect(await tx.eventsOf(books)).toHaveLength(3);
    });
    await expect(losing).rejects.toThrow(failed);
    vi.restoreAllMocks();

    await appendTo(beside, eventAt(books, 3, TAKEN_UP));
    expect(await readLog(store, books)).toEqual([...TWO_OF_BOOKS, eventAt(books, 3, TAKEN_UP)]);
  });
});

describe("the store on disk, once a stream whose log it read ended", () => {
  const end = (by: SqliteStore) => by.transaction((tx) => tx.setOpen(books, false));
  const list = (store: SqliteStore) => store.transaction((tx) => tx.openStreams());
  const readAnother = (store: SqliteStore) => readLog(store, maps);

  it.each([
    { by: "this store", isBeside: false, next: "lists the open streams", look: list },
    { by: "this store", isBeside: false, next: "reads another log", look: readAnother },
    { by: "another connection", isBeside: true, next: "lists the open streams", look: list },
    { by: "another connection", isBeside: true, next: "reads another log", look: readAnother },
  ])(
    "keeps nothing of it once it $next, when $by ended it, and reads it whole when it is taken up again",
    async ({ isBeside, look }) => {
      const { store, beside } = await openTwoConnections();
      await readLog(store, books);
      await readLog(store, maps);
      await end(isBeside ? beside : store);
      await look(store);

      await appendTo(beside, eventAt(books, 3, TAKEN_UP));
      const whole = [...TWO_OF_BOOKS, eventAt(books, 3, TAKEN_UP)];
      expect(await countEventsParsedIn(() => readLog(store, books))).toBe(3);
      expect(await readLog(store, books)).toEqual(whole);
      expect(await countEventsParsedIn(() => readLog(store, books))).toBe(0);
      expect(await countEventsParsedIn(() => readLog(store, maps))).toBe(0);
    },
  );

  it("keeps nothing of it after the very transaction that read it and ended it", async () => {
    const { store, beside } = await openTwoConnections();
    await store.transaction(async (tx) => {
      await tx.eventsOf(books);
      await tx.setOpen(books, false);
    });
    await appendTo(beside, eventAt(books, 3, TAKEN_UP));
    expect(await countEventsParsedIn(() => readLog(store, books))).toBe(3);
  });
});

describe("the store on disk, over a log that it read and that then held an event it cannot read", () => {
  const ANOTHER_REQUEST = { type: "StreamOpened", intent: "Sell maps" };
  const unreadable = { ...eventAt(books, 3, STARTED), body: TOO_LONG };

  const spoilBeside = async (_store: SqliteStore, beside: SqliteStore) => {
    await appendTo(beside, unreadable);
  };
  const spoilInCommittedTransaction = (store: SqliteStore) =>
    store.transaction(async (tx) => {
      expect(await tx.eventsOf(books)).toHaveLength(2);
      await tx.append([unreadable]);
      const reading = async () => tx.eventsOf(books);
      await expect(reading()).rejects.toThrow(UnreadableLog);
    });

  it.each([
    { how: "another connection added it", spoil: spoilBeside, isToldFirst: true },
    {
      how: "a transaction that was committed met it",
      spoil: spoilInCommittedTransaction,
      isToldFirst: false,
    },
  ])("sees each row that was mended by hand, when $how", async ({ spoil, isToldFirst }) => {
    const { file, store, beside } = await openTwoConnections();
    await readLog(store, books);
    await spoil(store, beside);
    if (isToldFirst) expect(await failureOfLog(store, books)).toBeInstanceOf(UnreadableLog);

    mendRow(file, 1, ANOTHER_REQUEST);
    const before = [eventAt(books, 1, ANOTHER_REQUEST), eventAt(books, 2, STARTED)];
    expect(await failureOfLog(store, books)).toMatchObject({
      message: `The event 3 of the stream stream-a cannot be read. ${WHY_TOO_LONG}`,
      before,
    });

    mendRow(file, 3, TAKEN_UP);
    expect(await readLog(store, books)).toEqual([...before, eventAt(books, 3, TAKEN_UP)]);
    expect(await countEventsParsedIn(() => readLog(store, books))).toBe(0);
  });
});
