import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logOf, type StoredEvent } from "@boros/application";
import { stored, TOO_LONG } from "@boros/application/testing";
import { evolve, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { SqliteStore } from "../sqlite-store.ts";

vi.mock("@boros/kernel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@boros/kernel")>();
  return { ...actual, evolve: vi.fn(actual.evolve) };
});

const folder = mkdtempSync(join(tmpdir(), "boros-state-goes-on-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let files = 0;
const closings: (() => void)[] = [];
afterEach(() => {
  for (const close of closings.splice(0)) close();
});

const books = StreamIdSchema.parse("stream-a");
const eventAt = (sequence: number, body: unknown): StoredEvent => stored(books, sequence, sequence, body);

const OPENED = eventAt(1, { type: "StreamOpened", intent: "Sell books" });
const STARTED = eventAt(2, { type: "PlanningStarted", route: { runtime: "fake" } });
const TAKEN_UP = eventAt(3, { type: "StreamResumed" });
const UNREADABLE: StoredEvent = { ...TAKEN_UP, body: TOO_LONG };

const appendTo = (store: SqliteStore, ...events: readonly StoredEvent[]) =>
  store.transaction((tx) => tx.append(events));

const readLogWithState = (store: SqliteStore) => store.transaction((tx) => logOf(tx, books));

async function listEventsAppliedIn(work: () => Promise<unknown>): Promise<unknown[]> {
  vi.mocked(evolve).mockClear();
  await work();
  return vi.mocked(evolve).mock.calls.map(([, event]) => event);
}

async function openTwoConnections() {
  const file = join(folder, `store-${++files}.db`);
  const store = new SqliteStore(file);
  const beside = new SqliteStore(file);
  closings.push(
    () => store.close(),
    () => beside.close(),
  );
  await appendTo(store, OPENED, STARTED);
  return { store, beside };
}

describe("the events that are applied for the state of an open stream in the store on disk", () => {
  it("are each applied once, none at a reading with nothing new, and then only the ones that were added", async () => {
    const { store, beside } = await openTwoConnections();
    expect(await listEventsAppliedIn(() => readLogWithState(store))).toEqual([OPENED.body, STARTED.body]);
    expect(await listEventsAppliedIn(() => readLogWithState(store))).toEqual([]);

    await appendTo(beside, TAKEN_UP);
    expect(await listEventsAppliedIn(() => readLogWithState(store))).toEqual([TAKEN_UP.body]);
    expect(await listEventsAppliedIn(() => readLogWithState(store))).toEqual([]);
  });

  it("are applied again when the transaction that read them was undone, and not the ones kept before it", async () => {
    const { store, beside } = await openTwoConnections();
    await readLogWithState(store);
    await appendTo(beside, TAKEN_UP);
    const cut = new Error("The process stopped in the middle.");
    const undone = store.transaction(async (tx) => {
      await logOf(tx, books);
      throw cut;
    });
    await expect(undone).rejects.toThrow(cut);
    expect(await listEventsAppliedIn(() => readLogWithState(store))).toEqual([TAKEN_UP.body]);
  });

  it("are all applied again once the stream ended and was taken up again, since its state went with its history", async () => {
    const { store, beside } = await openTwoConnections();
    await readLogWithState(store);
    await store.transaction((tx) => tx.setOpen(books, false));
    await store.transaction((tx) => tx.openStreams());
    await appendTo(beside, TAKEN_UP);
    const whole = [OPENED.body, STARTED.body, TAKEN_UP.body];
    expect(await listEventsAppliedIn(() => readLogWithState(store))).toEqual(whole);
  });

  it("are the ones before an event that cannot be read, at each reading, for the state of a log that makes no sense", async () => {
    const { store, beside } = await openTwoConnections();
    await readLogWithState(store);
    await appendTo(beside, UNREADABLE);
    for (const _reading of ["first", "second"]) {
      expect(await listEventsAppliedIn(() => readLogWithState(store))).toEqual([OPENED.body, STARTED.body]);
      const { history, state } = await readLogWithState(store);
      expect(history).toEqual([OPENED, STARTED]);
      expect(state).toEqual({ status: "inconsistent", event: undefined, previous: "planning" });
      expect([history, ...history, ...history.map(({ body }) => body)].every(Object.isFrozen)).toBe(true);
    }
  });
});
