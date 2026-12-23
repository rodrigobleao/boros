import {
  ActorSchema,
  CommandIdSchema,
  type CommandMeta,
  EffectIdSchema,
  EventIdSchema,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  SequenceSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { START_OF_LOG } from "../cursor.ts";
import type { Awaitable, PendingEffect, RecordedCommand, StoredEvent, WorkStore } from "../ports.ts";
import { describeOpenStreams } from "./store-open-contract.ts";
import { describeUnreadable } from "./store-unreadable-contract.ts";

const organization = OrganizationIdSchema.parse("acme");
const project = ProjectIdSchema.parse("shop");
const origin = { organization, project };

function command(n: number, of = organization): CommandMeta {
  return {
    id: CommandIdSchema.parse(`command-${n}`),
    organization: of,
    project,
    actor: ActorSchema.parse({ kind: "person", id: "ana" }),
    issuedAt: InstantSchema.parse(n),
  };
}

/** A command as it is recorded: the request that opened a stream, and what came of it. */
function recorded(
  n: number,
  disposition: RecordedCommand["disposition"],
  of = organization,
): RecordedCommand {
  return { meta: command(n, of), stream: StreamIdSchema.parse("stream-a"), type: "OpenStream", disposition };
}

const rival = OrganizationIdSchema.parse("rival");
const blog = ProjectIdSchema.parse("blog");

/** An event of another project of the same organization. */
function blogEvent(stream: string, sequence: number): StoredEvent {
  const own = event(stream, sequence);
  return { ...own, meta: { ...own.meta, project: blog } };
}

/** An event of another organization, in a project that happens to have the same name. */
function rivalEvent(stream: string, sequence: number): StoredEvent {
  const own = event(stream, sequence);
  return { ...own, meta: { ...own.meta, organization: rival } };
}

function event(stream: string, sequence: number): StoredEvent {
  return {
    meta: {
      id: EventIdSchema.parse(`${stream}-event-${sequence}`),
      organization,
      project,
      actor: ActorSchema.parse({ kind: "person", id: "ana" }),
      stream: StreamIdSchema.parse(stream),
      sequence: SequenceSchema.parse(sequence),
      causedBy: CommandIdSchema.parse("command-1"),
      occurredAt: InstantSchema.parse(sequence),
    },
    body: { type: "RunStarted", step: sequence, attempt: 1, route: { runtime: "fake" } },
  };
}

function effect(id: string, stream: string): PendingEffect {
  return {
    id: EffectIdSchema.parse(id),
    stream: StreamIdSchema.parse(stream),
    origin,
    effect: { kind: "RunGates", ask: 1, purpose: "step" },
  };
}

const streamA = StreamIdSchema.parse("stream-a");
const streamB = StreamIdSchema.parse("stream-b");

/** More than any of these cases records: a reading that asks for this many is not cut short. */
const PLENTY = 100;

/**
 * What the application relies on from any store of the work. Every implementation runs this suite:
 * the one in memory used by tests, and the one on disk. `again` answers the store as a process that
 * starts again finds it: what was recorded in the one it is given, and nothing kept in memory.
 */
export function describeWorkStore(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  for (const part of [describeOpenStreams, describeUnreadable]) part(name, open, again);

  describe(`${name}, as a log that is followed`, () => {
    it("gives the events of a project after a cursor, in the order they were recorded across its streams", async () => {
      const store = await open();
      await store.transaction((tx) => tx.append([event("stream-b", 1), event("stream-a", 1)]));
      await store.transaction((tx) => tx.append([event("stream-b", 2)]));
      const all = await store.transaction((tx) => tx.eventsAfter(origin, START_OF_LOG, PLENTY));
      expect(all.map((placed) => placed.event)).toEqual([
        event("stream-b", 1),
        event("stream-a", 1),
        event("stream-b", 2),
      ]);
      const [first, second, third] = all.map((placed) => placed.cursor);
      expect(first).toBeGreaterThan(START_OF_LOG);
      expect(second).toBeGreaterThan(first ?? Number.NaN);
      expect(third).toBeGreaterThan(second ?? Number.NaN);
      const later = await store.transaction((tx) => tx.eventsAfter(origin, first ?? START_OF_LOG, PLENTY));
      expect(later).toEqual(all.slice(1));
      await store.close();
    });

    it("gives at most as many as it is asked for, and the rest after the cursor of the last one it gave", async () => {
      const store = await open();
      await store.transaction((tx) =>
        tx.append([event("stream-a", 1), event("stream-a", 2), event("stream-a", 3)]),
      );
      const some = await store.transaction((tx) => tx.eventsAfter(origin, START_OF_LOG, 2));
      expect(some.map((placed) => placed.event)).toEqual([event("stream-a", 1), event("stream-a", 2)]);
      const last = some.at(-1)?.cursor ?? START_OF_LOG;
      const rest = await store.transaction((tx) => tx.eventsAfter(origin, last, 2));
      expect(rest.map((placed) => placed.event)).toEqual([event("stream-a", 3)]);
      await store.close();
    });

    it("gives nothing after the cursor of the last event until something is recorded, and then only that", async () => {
      const store = await open();
      await store.transaction((tx) => tx.append([event("stream-a", 1)]));
      const [read] = await store.transaction((tx) => tx.eventsAfter(origin, START_OF_LOG, PLENTY));
      const seen = read?.cursor ?? START_OF_LOG;
      expect(await store.transaction((tx) => tx.eventsAfter(origin, seen, PLENTY))).toEqual([]);
      await store.transaction((tx) => tx.append([event("stream-a", 2)]));
      const next = await store.transaction((tx) => tx.eventsAfter(origin, seen, PLENTY));
      expect(next.map((placed) => placed.event)).toEqual([event("stream-a", 2)]);
      await store.close();
    });

    it("gives nothing of another project or of another organization, whatever was recorded in between", async () => {
      const store = await open();
      await store.transaction((tx) =>
        tx.append([
          event("stream-a", 1),
          rivalEvent("stream-r", 1),
          blogEvent("stream-c", 1),
          event("stream-a", 2),
        ]),
      );
      const eventsOf = async (of: typeof origin) =>
        (await store.transaction((tx) => tx.eventsAfter(of, START_OF_LOG, PLENTY))).map(
          (placed) => placed.event,
        );
      expect(await eventsOf(origin)).toEqual([event("stream-a", 1), event("stream-a", 2)]);
      expect(await eventsOf({ organization, project: blog })).toEqual([blogEvent("stream-c", 1)]);
      expect(await eventsOf({ organization: rival, project })).toEqual([rivalEvent("stream-r", 1)]);
      expect(await eventsOf({ organization: rival, project: blog })).toEqual([]);
      await store.close();
    });

    it("says where the log ends: at its start when nothing was recorded, then at the last event of any project", async () => {
      const store = await open();
      expect(await store.transaction((tx) => tx.lastCursor())).toBe(START_OF_LOG);
      await store.transaction((tx) => tx.append([event("stream-a", 1), event("stream-a", 2)]));
      const own = await store.transaction((tx) => tx.eventsAfter(origin, START_OF_LOG, PLENTY));
      expect(await store.transaction((tx) => tx.lastCursor())).toBe(own.at(-1)?.cursor);
      await store.transaction((tx) => tx.append([blogEvent("stream-c", 1)]));
      const end = await store.transaction((tx) => tx.lastCursor());
      expect(end).toBeGreaterThan(own.at(-1)?.cursor ?? Number.NaN);
      expect(await store.transaction((tx) => tx.eventsAfter(origin, end, PLENTY))).toEqual([]);
      await store.close();
    });

    it("names the same places after a process starts again, and goes on from them", async () => {
      const first = await open();
      await first.transaction((tx) => tx.append([event("stream-a", 1), blogEvent("stream-c", 1)]));
      await first.transaction((tx) => tx.append([event("stream-a", 2)]));
      const before = await first.transaction((tx) => tx.eventsAfter(origin, START_OF_LOG, PLENTY));
      const end = await first.transaction((tx) => tx.lastCursor());

      const store = await again(first);
      expect(await store.transaction((tx) => tx.eventsAfter(origin, START_OF_LOG, PLENTY))).toEqual(before);
      expect(await store.transaction((tx) => tx.lastCursor())).toBe(end);
      await store.transaction((tx) => tx.append([event("stream-a", 3)]));
      const after = await store.transaction((tx) => tx.eventsAfter(origin, end, PLENTY));
      expect(after.map((placed) => placed.event)).toEqual([event("stream-a", 3)]);
      expect(after[0]?.cursor).toBeGreaterThan(end);
      await store.close();
    });
  });

  describe(`${name}, as a store of the work`, () => {
    it("gives back the events of a stream in order, exactly as they were given", async () => {
      const store = await open();
      await store.transaction((tx) =>
        tx.append([event("stream-a", 1), event("stream-b", 1), event("stream-a", 2)]),
      );
      const read = await store.transaction((tx) => tx.eventsOf(streamA));
      expect(read).toEqual([event("stream-a", 1), event("stream-a", 2)]);
      await store.close();
    });

    it("has no events for a stream it never saw", async () => {
      const store = await open();
      expect(await store.transaction((tx) => tx.eventsOf(streamA))).toEqual([]);
      await store.close();
    });

    it("lists the streams in the order they were created", async () => {
      const store = await open();
      await store.transaction((tx) => tx.append([event("stream-b", 1)]));
      await store.transaction((tx) => tx.append([event("stream-a", 1), event("stream-b", 2)]));
      expect(await store.transaction((tx) => tx.streams())).toEqual([streamB, streamA]);
      await store.close();
    });

    it("refuses an event whose place in the stream is taken", async () => {
      const store = await open();
      await store.transaction((tx) => tx.append([event("stream-a", 1)]));
      await expect(store.transaction((tx) => tx.append([event("stream-a", 1)]))).rejects.toThrow();
      await store.close();
    });

    it("records everything of a transaction, or nothing when it fails", async () => {
      const store = await open();
      await store.transaction((tx) => tx.append([event("stream-a", 1)]));
      const failing = store.transaction(async (tx) => {
        await tx.recordCommand(recorded(2, "accepted"));
        await tx.enqueue([effect("effect-1", "stream-a")]);
        await tx.append([event("stream-a", 2), event("stream-a", 1)]);
      });
      await expect(failing).rejects.toThrow();
      await store.transaction(async (tx) => {
        expect(await tx.hasCommand(command(2).id)).toBe(false);
        expect(await tx.pendingEffects()).toEqual([]);
        expect(await tx.eventsOf(streamA)).toHaveLength(1);
      });
      await store.close();
    });

    it("remembers the commands it received", async () => {
      const store = await open();
      await store.transaction((tx) => tx.recordCommand(recorded(1, "rejected")));
      await store.transaction(async (tx) => {
        expect(await tx.hasCommand(command(1).id)).toBe(true);
        expect(await tx.hasCommand(command(2).id)).toBe(false);
      });
      await store.close();
    });

    it("lists the streams of one project, and never those of another organization", async () => {
      const store = await open();
      const elsewhere = blogEvent("stream-c", 1);
      await store.transaction((tx) =>
        tx.append([event("stream-b", 1), rivalEvent("stream-r", 1), elsewhere, event("stream-a", 1)]),
      );
      expect(await store.transaction((tx) => tx.streamsOf(origin))).toEqual([streamB, streamA]);
      expect(await store.transaction((tx) => tx.streamsOf({ organization: rival, project }))).toEqual([
        StreamIdSchema.parse("stream-r"),
      ]);
      expect(
        await store.transaction((tx) =>
          tx.streamsOf({ organization, project: ProjectIdSchema.parse("none") }),
        ),
      ).toEqual([]);
      await store.close();
    });

    it("refuses a command that it already recorded", async () => {
      const store = await open();
      await store.transaction((tx) => tx.recordCommand(recorded(1, "accepted")));
      await expect(store.transaction((tx) => tx.recordCommand(recorded(1, "accepted")))).rejects.toThrow();
      await store.close();
    });

    it("hands out pending effects oldest first, and never one that was completed", async () => {
      const store = await open();
      const first = effect("effect-1", "stream-a");
      const second = effect("effect-2", "stream-b");
      await store.transaction((tx) => tx.enqueue([first, second]));
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([first, second]);
      await store.transaction((tx) => tx.completeEffect(first.id));
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([second]);
      await store.transaction((tx) => tx.completeEffect(second.id));
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([]);
      await store.close();
    });

    it("counts the failures of an effect, one by one", async () => {
      const store = await open();
      const pending = effect("effect-1", "stream-a");
      await store.transaction((tx) => tx.enqueue([pending]));
      expect(await store.transaction((tx) => tx.countEffectFailure(pending.id))).toBe(1);
      expect(await store.transaction((tx) => tx.countEffectFailure(pending.id))).toBe(2);
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([pending]);
      await store.close();
    });
  });
}
