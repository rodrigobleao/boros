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
import type { Awaitable, PendingEffect, RecordedCommand, StoredEvent, WorkStore } from "../ports.ts";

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

/**
 * What the application relies on from any store of the work. Every implementation runs this suite:
 * the one in memory used by tests, and the one on disk.
 */
export function describeWorkStore(name: string, open: () => Awaitable<WorkStore>): void {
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
      const elsewhere = {
        ...event("stream-c", 1),
        meta: { ...event("stream-c", 1).meta, project: ProjectIdSchema.parse("blog") },
      };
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

    it("gives the events of one organization after a position, the oldest first, and no more than asked", async () => {
      const store = await open();
      await store.transaction((tx) =>
        tx.append([
          event("stream-a", 1),
          rivalEvent("stream-r", 1),
          event("stream-b", 1),
          event("stream-a", 2),
        ]),
      );
      const all = await store.transaction((tx) => tx.eventsAfter(organization, 0, 10));
      expect(all.map((row) => row.value)).toEqual([
        event("stream-a", 1),
        event("stream-b", 1),
        event("stream-a", 2),
      ]);
      expect(all.map((row) => row.position)).toEqual(
        [...all.map((row) => row.position)].sort((a, b) => a - b),
      );

      const firstPage = await store.transaction((tx) => tx.eventsAfter(organization, 0, 2));
      expect(firstPage.map((row) => row.value)).toEqual([event("stream-a", 1), event("stream-b", 1)]);
      const cursor = firstPage.at(-1)?.position ?? 0;
      const rest = await store.transaction((tx) => tx.eventsAfter(organization, cursor, 2));
      expect(rest.map((row) => row.value)).toEqual([event("stream-a", 2)]);
      expect(
        await store.transaction((tx) => tx.eventsAfter(organization, rest.at(-1)?.position ?? 0, 2)),
      ).toEqual([]);

      const theirs = await store.transaction((tx) => tx.eventsAfter(rival, 0, 10));
      expect(theirs.map((row) => row.value)).toEqual([rivalEvent("stream-r", 1)]);
      await store.close();
    });

    it("gives the commands of one organization after a position, with who asked and what came of each", async () => {
      const store = await open();
      await store.transaction(async (tx) => {
        await tx.recordCommand(recorded(1, "accepted"));
        await tx.recordCommand(recorded(2, "refused", rival));
        await tx.recordCommand(recorded(3, "rejected"));
      });
      const ours = await store.transaction((tx) => tx.commandsAfter(organization, 0, 10));
      expect(ours.map((row) => row.value)).toEqual([recorded(1, "accepted"), recorded(3, "rejected")]);
      const cursor = ours[0]?.position ?? 0;
      const later = await store.transaction((tx) => tx.commandsAfter(organization, cursor, 10));
      expect(later.map((row) => row.value)).toEqual([recorded(3, "rejected")]);
      const theirs = await store.transaction((tx) => tx.commandsAfter(rival, 0, 10));
      expect(theirs.map((row) => row.value)).toEqual([recorded(2, "refused", rival)]);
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
      expect(await store.transaction((tx) => tx.countEffectFailure(pending.id, "no disk"))).toBe(1);
      expect(await store.transaction((tx) => tx.countEffectFailure(pending.id, "no disk"))).toBe(2);
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([pending]);
      await store.close();
    });
  });
}
