import { type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { UnreadableLog } from "../log/log.ts";
import type { Awaitable, StoredEvent, WorkStore } from "../ports.ts";
import { opened, planned, steps, stored } from "./stored.ts";
import { TOO_LONG, WHY_TOO_LONG } from "./unreadable.ts";

const books = StreamIdSchema.parse("stream-a");
const maps = StreamIdSchema.parse("stream-b");

const STARTED = { type: "PlanningStarted", route: { runtime: "fake" } };
const TAKEN_UP = { type: "StreamResumed" };

const eventAt = (stream: StreamId, sequence: number, body: unknown): StoredEvent =>
  stored(stream, sequence, sequence, body);

const unreadableEventAt = (stream: StreamId, sequence: number): StoredEvent => ({
  ...eventAt(stream, sequence, STARTED),
  body: TOO_LONG,
});

const appendTo = (store: WorkStore, ...events: readonly StoredEvent[]) =>
  store.transaction((tx) => tx.append(events));

const readWholeLog = (store: WorkStore, stream: StreamId) => store.transaction((tx) => tx.eventsOf(stream));

const failureOfReading = (store: WorkStore, stream: StreamId): Promise<unknown> =>
  readWholeLog(store, stream).then(
    () => undefined,
    (failure: unknown) => failure,
  );

function listObjectsHeldIn(value: unknown): object[] {
  if (typeof value !== "object" || value === null) return [];
  return [value, ...Object.values(value).flatMap(listObjectsHeldIn)];
}

function canBeChanged(held: object): boolean {
  const changes = [...Object.keys(held), "added"].map((key) => Reflect.set(held, key, "changed"));
  return changes.some((isDone) => isDone);
}

export function describeLogInParts(
  name: string,
  open: () => Awaitable<WorkStore>,
  openBeside: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, reading again a log that it read before`, () => {
    it("gives the events that another connection added between two readings, after the ones it gave", async () => {
      const store = await open();
      const beside = await openBeside(store);
      await appendTo(store, eventAt(books, 1, opened), eventAt(maps, 1, opened));
      expect(await readWholeLog(store, books)).toEqual([eventAt(books, 1, opened)]);

      await appendTo(beside, eventAt(books, 2, STARTED), eventAt(books, 3, TAKEN_UP));

      const whole = [eventAt(books, 1, opened), eventAt(books, 2, STARTED), eventAt(books, 3, TAKEN_UP)];
      expect(await readWholeLog(store, books)).toEqual(whole);
      expect(await readWholeLog(store, books)).toEqual(whole);
      expect(await readWholeLog(beside, books)).toEqual(whole);
      expect(await readWholeLog(store, maps)).toEqual([eventAt(maps, 1, opened)]);
      await beside.close();
      await store.close();
    });

    it("gives in a transaction the events that it has just added, and the same after it", async () => {
      const store = await open();
      await appendTo(store, eventAt(books, 1, opened));

      const readings = await store.transaction(async (tx) => {
        const before = await tx.eventsOf(books);
        await tx.append([eventAt(books, 2, STARTED)]);
        const between = await tx.eventsOf(books);
        await tx.append([eventAt(books, 3, TAKEN_UP)]);
        return [before, between, await tx.eventsOf(books)];
      });

      const whole = [eventAt(books, 1, opened), eventAt(books, 2, STARTED), eventAt(books, 3, TAKEN_UP)];
      expect(readings).toEqual([whole.slice(0, 1), whole.slice(0, 2), whole]);
      expect(await readWholeLog(store, books)).toEqual(whole);
      await store.close();
    });

    it.each([
      { log: "read before", isReadBefore: true },
      { log: "first read in it", isReadBefore: false },
    ])("keeps nothing of a transaction that is undone, over a log $log", async ({ isReadBefore }) => {
      const store = await open();
      const beside = await openBeside(store);
      const cut = new Error("The process died before the end of the transaction.");
      await appendTo(store, eventAt(books, 1, opened));
      if (isReadBefore) await readWholeLog(store, books);

      const undone = store.transaction(async (tx) => {
        expect(await tx.eventsOf(books)).toEqual([eventAt(books, 1, opened)]);
        await tx.append([eventAt(books, 2, STARTED), eventAt(books, 3, STARTED)]);
        expect(await tx.eventsOf(books)).toHaveLength(3);
        throw cut;
      });
      await expect(undone).rejects.toThrow(cut);

      expect(await readWholeLog(store, books)).toEqual([eventAt(books, 1, opened)]);
      await appendTo(beside, eventAt(books, 2, TAKEN_UP));
      expect(await readWholeLog(store, books)).toEqual([
        eventAt(books, 1, opened),
        eventAt(books, 2, TAKEN_UP),
      ]);
      await beside.close();
      await store.close();
    });

    it("tells in the same words at each reading an event that cannot be read after ones that were read, and reads the other streams", async () => {
      const store = await open();
      const beside = await openBeside(store);
      const before = [eventAt(books, 1, opened), eventAt(books, 2, STARTED)];
      await appendTo(store, ...before, eventAt(maps, 1, opened));
      expect(await readWholeLog(store, books)).toEqual(before);
      expect(await readWholeLog(store, maps)).toHaveLength(1);

      await appendTo(beside, unreadableEventAt(books, 3), eventAt(books, 4, TAKEN_UP));
      await appendTo(beside, eventAt(maps, 2, STARTED));

      for (const reader of [store, store, beside, store]) {
        const failure = await failureOfReading(reader, books);
        expect(failure).toBeInstanceOf(UnreadableLog);
        expect(failure).toMatchObject({
          message: `The event 3 of the stream stream-a cannot be read. ${WHY_TOO_LONG}`,
          before,
        });
        expect(await readWholeLog(reader, maps)).toEqual([
          eventAt(maps, 1, opened),
          eventAt(maps, 2, STARTED),
        ]);
      }
      await beside.close();
      await store.close();
    });

    it("gives the log as it was after someone who received it tried to change it, at the top and deep inside", async () => {
      const store = await open();
      const plannedInTwoSteps = { ...planned(["It sells in one currency."]), plan: [...steps, ...steps] };
      await appendTo(store, eventAt(books, 1, plannedInTwoSteps));

      const received = await readWholeLog(store, books);
      const held = listObjectsHeldIn(received);
      const namesOfHeld = ["list", "event", "meta", "actor", "body", "plan", "step", "step", "assumptions"];
      expect(held).toHaveLength(namesOfHeld.length);
      expect(held.filter(canBeChanged)).toEqual([]);
      expect(await readWholeLog(store, books)).toEqual([eventAt(books, 1, plannedInTwoSteps)]);
      await store.close();
    });
  });
}
