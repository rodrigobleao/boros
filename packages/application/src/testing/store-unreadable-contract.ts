import {
  ActorSchema,
  CommandIdSchema,
  EffectIdSchema,
  EventIdSchema,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  SequenceSchema,
  type StreamEvent,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { START_OF_LOG } from "../cursor.ts";
import { UnreadableLog } from "../log.ts";
import type { Awaitable, PendingEffect, StoredEvent, WorkStore } from "../ports.ts";

const first = StreamIdSchema.parse("stream-a");
const second = StreamIdSchema.parse("stream-b");
const origin = { organization: OrganizationIdSchema.parse("acme"), project: ProjectIdSchema.parse("shop") };

const ASKED: StreamEvent = { type: "StreamOpened", intent: "Sell books." };
const STARTED: StreamEvent = { type: "PlanningStarted", route: { runtime: "fake" } };

/**
 * An event that no program reads: its detail is one character longer than a detail may be. A store
 * records it as it is given, since the application is what holds a command to the schemas, so a
 * log may hold one that an earlier program wrote.
 */
const TOO_LONG: StreamEvent = { type: "StreamParked", reason: "effect_failed", detail: "x".repeat(501) };

const WHY =
  "Its body, which says it is a StreamParked, is refused: detail: Too big: expected string to have <=500 characters";

function event(stream: StreamId, sequence: number, body: StreamEvent): StoredEvent {
  return {
    meta: {
      id: EventIdSchema.parse(`${stream}-event-${sequence}`),
      ...origin,
      actor: ActorSchema.parse({ kind: "person", id: "ana" }),
      stream,
      sequence: SequenceSchema.parse(sequence),
      causedBy: CommandIdSchema.parse("command-1"),
      occurredAt: InstantSchema.parse(sequence),
    },
    body,
  };
}

function effect(id: string, stream: StreamId, effect: PendingEffect["effect"]): PendingEffect {
  return { id: EffectIdSchema.parse(id), stream, origin, effect };
}

/** What reading the events of a stream failed with, or nothing when it did not fail. */
function failureOf(store: WorkStore, stream: StreamId): Promise<unknown> {
  return store
    .transaction((tx) => tx.eventsOf(stream))
    .then(
      () => undefined,
      (failure: unknown) => failure,
    );
}

/** One stream with an event that cannot be read between two that can, and another stream beside it. */
async function spoiled(store: WorkStore): Promise<void> {
  await store.transaction((tx) => tx.append([event(first, 1, ASKED), event(second, 1, ASKED)]));
  await store.transaction((tx) => tx.append([event(first, 2, TOO_LONG), event(second, 2, STARTED)]));
  await store.transaction((tx) => tx.append([event(first, 3, STARTED)]));
}

/**
 * What the application relies on when a log holds a row that this program cannot read. It is part
 * of the suite of the store: `describeWorkStore` runs it for every implementation.
 */
export function describeUnreadable(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, when a stream holds an event that cannot be read`, () => {
    it("fails the reading of that stream, saying which event and why, with the events before it", async () => {
      const store = await open();
      await spoiled(store);

      const failure = await failureOf(store, first);

      expect(failure).toBeInstanceOf(UnreadableLog);
      expect(failure).toMatchObject({
        message: `The event 2 of the stream stream-a cannot be read. ${WHY}`,
        before: [event(first, 1, ASKED)],
      });
      await store.close();
    });

    it("reads every other stream, and goes on recording", async () => {
      const store = await open();
      await spoiled(store);

      expect(await store.transaction((tx) => tx.eventsOf(second))).toEqual([
        event(second, 1, ASKED),
        event(second, 2, STARTED),
      ]);
      await store.transaction((tx) => tx.append([event(second, 3, STARTED)]));
      expect(await store.transaction((tx) => tx.eventsOf(second))).toHaveLength(3);
      await store.close();
    });

    it("still lists the stream, among all, among those of its project and among the open ones", async () => {
      const store = await open();
      await spoiled(store);

      await store.transaction(async (tx) => {
        expect(await tx.streams()).toEqual([first, second]);
        expect(await tx.streamsOf(origin)).toEqual([first, second]);
        expect(await tx.openStreams()).toEqual([first, second]);
      });
      await store.close();
    });

    it("leaves that event out of the log that is followed, and gives the ones around it with their places", async () => {
      const store = await open();
      await spoiled(store);

      const all = await store.transaction((tx) => tx.eventsAfter(origin, START_OF_LOG, 100));
      expect(all.map((placed) => placed.event)).toEqual([
        event(first, 1, ASKED),
        event(second, 1, ASKED),
        event(second, 2, STARTED),
        event(first, 3, STARTED),
      ]);
      const from = all[1]?.cursor ?? START_OF_LOG;
      const later = await store.transaction((tx) => tx.eventsAfter(origin, from, 100));
      expect(later).toEqual(all.slice(2));
      await store.close();
    });

    it("says the same after a process starts again, and changes nothing of the log", async () => {
      const before = await open();
      await spoiled(before);
      const said = await failureOf(before, first);

      const store = await again(before);
      expect(await failureOf(store, first)).toEqual(said);
      expect(await store.transaction((tx) => tx.eventsOf(second))).toHaveLength(2);
      expect(await store.transaction((tx) => tx.eventsAfter(origin, START_OF_LOG, 100))).toHaveLength(4);
      await store.close();
    });

    it("says that the first event cannot be read, with none before it", async () => {
      const store = await open();
      await store.transaction((tx) => tx.append([event(first, 1, TOO_LONG), event(first, 2, ASKED)]));

      expect(await failureOf(store, first)).toMatchObject({
        message: `The event 1 of the stream stream-a cannot be read. ${WHY}`,
        before: [],
      });
      await store.close();
    });
  });

  describe(`${name}, when an effect that waits cannot be read`, () => {
    it("leaves it out, and hands out the others in their order", async () => {
      const store = await open();
      const gates = effect("effect-1", first, { kind: "RunGates", ask: 1, purpose: "step" });
      // The title of a step is one character longer than a title may be.
      const seal = { kind: "SealStep", ask: 1, step: 0, attempt: 1, title: "T".repeat(121) } as const;
      const merge = effect("effect-3", second, { kind: "Announce", ending: "merged" });
      await store.transaction((tx) => tx.enqueue([gates, effect("effect-2", second, seal), merge]));

      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([gates, merge]);
      await store.transaction((tx) => tx.completeEffect(gates.id));
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([merge]);
      await store.close();
    });
  });
}
