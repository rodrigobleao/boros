import {
  ActorSchema,
  CommandIdSchema,
  EventIdSchema,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  SequenceSchema,
  type StreamEvent,
  StreamEventSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Awaitable, StoredEvent, WorkStore } from "../ports.ts";

const first = StreamIdSchema.parse("stream-a");
const second = StreamIdSchema.parse("stream-b");
const third = StreamIdSchema.parse("stream-c");

/** What the events of these cases say. The store reads none of it: it is told whether a stream is open. */
const ASKED = StreamEventSchema.parse({ type: "StreamOpened", intent: "Sell books." });
const STOPPED = StreamEventSchema.parse({
  type: "StreamParked",
  reason: "effect_failed",
  detail: "No network.",
});
const TAKEN_UP = StreamEventSchema.parse({ type: "StreamResumed" });
const IN_THE_TRUNK = StreamEventSchema.parse({ type: "StreamMerged", commit: "a".repeat(40) });

function event(stream: StreamId, sequence: number, body: StreamEvent, project = "shop"): StoredEvent {
  return {
    meta: {
      id: EventIdSchema.parse(`${stream}-event-${sequence}`),
      organization: OrganizationIdSchema.parse("acme"),
      project: ProjectIdSchema.parse(project),
      actor: ActorSchema.parse({ kind: "person", id: "ana" }),
      stream,
      sequence: SequenceSchema.parse(sequence),
      causedBy: CommandIdSchema.parse("command-1"),
      occurredAt: InstantSchema.parse(sequence),
    },
    body,
  };
}

/** Records events of one stream and whether they leave it open, together, as the application does. */
function record(store: WorkStore, stream: StreamId, events: readonly StoredEvent[], open: boolean) {
  return store.transaction(async (tx) => {
    await tx.append(events);
    await tx.setOpen(stream, open);
  });
}

const openIn = (store: WorkStore) => store.transaction((tx) => tx.openStreams());
const eventsIn = (store: WorkStore, stream: StreamId) => store.transaction((tx) => tx.eventsOf(stream));

/**
 * What the work relies on to read the open streams only. It is part of the suite of the store:
 * `describeWorkStore` runs it for every implementation.
 */
export function describeOpenStreams(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as the list of the open streams`, () => {
    it("has no open stream while nothing was recorded", async () => {
      const store = await open();
      expect(await openIn(store)).toEqual([]);
      await store.close();
    });

    it("lists a stream once it was asked for, and the streams of every project in the order they were created", async () => {
      const store = await open();
      await record(store, second, [event(second, 1, ASKED)], true);
      await record(store, first, [event(first, 1, ASKED, "blog")], true);
      await record(store, second, [event(second, 2, STOPPED)], true);
      expect(await openIn(store)).toEqual([second, first]);
      await store.close();
    });

    it("still lists a stream that stopped and may be taken up again", async () => {
      const store = await open();
      await record(store, first, [event(first, 1, ASKED)], true);
      await record(store, first, [event(first, 2, STOPPED)], true);
      expect(await openIn(store)).toEqual([first]);
      await store.close();
    });

    it("no longer lists a stream that reached the trunk, and still lists the others", async () => {
      const store = await open();
      await record(store, first, [event(first, 1, ASKED)], true);
      await record(store, second, [event(second, 1, ASKED)], true);
      await record(store, first, [event(first, 2, IN_THE_TRUNK)], false);
      expect(await openIn(store)).toEqual([second]);
      expect(await eventsIn(store, first)).toHaveLength(2);
      await store.close();
    });

    it("lists a stream again, at the place it had, once it is told that the stream is open again", async () => {
      const store = await open();
      await record(store, first, [event(first, 1, ASKED)], true);
      await record(store, second, [event(second, 1, ASKED)], true);
      await record(store, third, [event(third, 1, ASKED)], true);
      await record(store, second, [event(second, 2, STOPPED)], false);
      expect(await openIn(store)).toEqual([first, third]);
      await record(store, second, [event(second, 3, TAKEN_UP)], true);
      expect(await openIn(store)).toEqual([first, second, third]);
      await store.close();
    });

    it("takes the word of the application, whatever the events say: it reads none to tell", async () => {
      const store = await open();
      await record(store, first, [event(first, 1, ASKED)], false);
      await record(store, second, [event(second, 1, IN_THE_TRUNK)], true);
      expect(await openIn(store)).toEqual([second]);
      await store.close();
    });

    it("takes a stream that gets an event for open until it is told otherwise", async () => {
      const store = await open();
      await store.transaction((tx) => tx.append([event(first, 1, ASKED)]));
      expect(await openIn(store)).toEqual([first]);
      await store.transaction((tx) => tx.setOpen(first, false));
      expect(await openIn(store)).toEqual([]);
      await store.transaction((tx) => tx.append([event(first, 2, TAKEN_UP)]));
      expect(await openIn(store)).toEqual([first]);
      await store.close();
    });

    it("keeps nothing of a stream that has no event, whatever it is told of it", async () => {
      const store = await open();
      await store.transaction((tx) => tx.setOpen(first, true));
      expect(await openIn(store)).toEqual([]);
      await store.transaction((tx) => tx.setOpen(second, false));
      await store.transaction((tx) => tx.append([event(second, 1, ASKED)]));
      expect(await openIn(store)).toEqual([second]);
      await store.close();
    });

    it("records the events and whether they leave the stream open together, or neither when the transaction fails", async () => {
      const store = await open();
      await record(store, first, [event(first, 1, ASKED)], true);
      await record(store, second, [event(second, 1, ASKED), event(second, 2, IN_THE_TRUNK)], false);
      const cut = new Error("The process died between the events and the word about them.");
      const ending = store.transaction(async (tx) => {
        await tx.append([event(first, 2, IN_THE_TRUNK)]);
        await tx.setOpen(first, false);
        throw cut;
      });
      await expect(ending).rejects.toThrow(cut);
      // An append alone opens its stream, so a stream that ended shows whether half of one was kept.
      const takingUp = store.transaction(async (tx) => {
        await tx.append([event(second, 3, TAKEN_UP)]);
        throw cut;
      });
      await expect(takingUp).rejects.toThrow(cut);

      expect(await openIn(store)).toEqual([first]);
      expect(await eventsIn(store, first)).toHaveLength(1);
      expect(await eventsIn(store, second)).toHaveLength(2);
      await store.close();
    });

    it("says the same when the last events are recorded again: they are refused, and nothing changes", async () => {
      const store = await open();
      await record(store, first, [event(first, 1, ASKED)], true);
      await record(store, second, [event(second, 1, ASKED)], true);
      await record(store, first, [event(first, 2, IN_THE_TRUNK)], false);
      await record(store, second, [event(second, 2, STOPPED)], true);

      await expect(record(store, first, [event(first, 2, IN_THE_TRUNK)], false)).rejects.toThrow();
      await expect(record(store, second, [event(second, 2, STOPPED)], true)).rejects.toThrow();
      // A stream that ended is not opened by the events that were refused.
      await expect(store.transaction((tx) => tx.append([event(first, 2, TAKEN_UP)]))).rejects.toThrow();

      expect(await openIn(store)).toEqual([second]);
      expect(await eventsIn(store, first)).toHaveLength(2);
      expect(await eventsIn(store, second)).toHaveLength(2);
      await store.close();
    });

    it("lists the same streams after a process starts again, and goes on from them", async () => {
      const before = await open();
      await record(before, first, [event(first, 1, ASKED)], true);
      await record(before, second, [event(second, 1, ASKED)], true);
      await record(before, third, [event(third, 1, ASKED)], true);
      await record(before, second, [event(second, 2, IN_THE_TRUNK)], false);
      await record(before, third, [event(third, 2, STOPPED)], true);

      const store = await again(before);
      expect(await openIn(store)).toEqual([first, third]);
      await record(store, first, [event(first, 2, IN_THE_TRUNK)], false);
      await record(store, second, [event(second, 3, TAKEN_UP)], true);
      expect(await openIn(store)).toEqual([second, third]);
      await store.close();
    });
  });
}
