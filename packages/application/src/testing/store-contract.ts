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
import type { PendingEffect, RecordedCommand, StoredEvent, WorkStore } from "../ports.ts";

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
export function describeWorkStore(name: string, open: () => WorkStore): void {
  describe(`${name}, as a store of the work`, () => {
    it("gives back the events of a stream in order, exactly as they were given", () => {
      const store = open();
      store.transaction((tx) =>
        tx.append([event("stream-a", 1), event("stream-b", 1), event("stream-a", 2)]),
      );
      const read = store.transaction((tx) => tx.eventsOf(streamA));
      expect(read).toEqual([event("stream-a", 1), event("stream-a", 2)]);
      store.close();
    });

    it("has no events for a stream it never saw", () => {
      const store = open();
      expect(store.transaction((tx) => tx.eventsOf(streamA))).toEqual([]);
      store.close();
    });

    it("lists the streams in the order they were created", () => {
      const store = open();
      store.transaction((tx) => tx.append([event("stream-b", 1)]));
      store.transaction((tx) => tx.append([event("stream-a", 1), event("stream-b", 2)]));
      expect(store.transaction((tx) => tx.streams())).toEqual([streamB, streamA]);
      store.close();
    });

    it("refuses an event whose place in the stream is taken", () => {
      const store = open();
      store.transaction((tx) => tx.append([event("stream-a", 1)]));
      expect(() => store.transaction((tx) => tx.append([event("stream-a", 1)]))).toThrow();
      store.close();
    });

    it("records everything of a transaction, or nothing when it fails", () => {
      const store = open();
      store.transaction((tx) => tx.append([event("stream-a", 1)]));
      const failing = () =>
        store.transaction((tx) => {
          tx.recordCommand(recorded(2, "accepted"));
          tx.enqueue([effect("effect-1", "stream-a")]);
          tx.append([event("stream-a", 2), event("stream-a", 1)]);
        });
      expect(failing).toThrow();
      store.transaction((tx) => {
        expect(tx.hasCommand(command(2).id)).toBe(false);
        expect(tx.pendingEffects()).toEqual([]);
        expect(tx.eventsOf(streamA)).toHaveLength(1);
      });
      store.close();
    });

    it("remembers the commands it received", () => {
      const store = open();
      store.transaction((tx) => tx.recordCommand(recorded(1, "rejected")));
      store.transaction((tx) => {
        expect(tx.hasCommand(command(1).id)).toBe(true);
        expect(tx.hasCommand(command(2).id)).toBe(false);
      });
      store.close();
    });

    it("lists the streams of one project, and never those of another organization", () => {
      const store = open();
      const elsewhere = {
        ...event("stream-c", 1),
        meta: { ...event("stream-c", 1).meta, project: ProjectIdSchema.parse("blog") },
      };
      store.transaction((tx) =>
        tx.append([event("stream-b", 1), rivalEvent("stream-r", 1), elsewhere, event("stream-a", 1)]),
      );
      expect(store.transaction((tx) => tx.streamsOf(origin))).toEqual([streamB, streamA]);
      expect(store.transaction((tx) => tx.streamsOf({ organization: rival, project }))).toEqual([
        StreamIdSchema.parse("stream-r"),
      ]);
      expect(
        store.transaction((tx) => tx.streamsOf({ organization, project: ProjectIdSchema.parse("none") })),
      ).toEqual([]);
      store.close();
    });

    it("gives the events of one organization after a position, the oldest first, and no more than asked", () => {
      const store = open();
      store.transaction((tx) =>
        tx.append([
          event("stream-a", 1),
          rivalEvent("stream-r", 1),
          event("stream-b", 1),
          event("stream-a", 2),
        ]),
      );
      const all = store.transaction((tx) => tx.eventsAfter(organization, 0, 10));
      expect(all.map((row) => row.value)).toEqual([
        event("stream-a", 1),
        event("stream-b", 1),
        event("stream-a", 2),
      ]);
      expect(all.map((row) => row.position)).toEqual(
        [...all.map((row) => row.position)].sort((a, b) => a - b),
      );

      const firstPage = store.transaction((tx) => tx.eventsAfter(organization, 0, 2));
      expect(firstPage.map((row) => row.value)).toEqual([event("stream-a", 1), event("stream-b", 1)]);
      const cursor = firstPage.at(-1)?.position ?? 0;
      const rest = store.transaction((tx) => tx.eventsAfter(organization, cursor, 2));
      expect(rest.map((row) => row.value)).toEqual([event("stream-a", 2)]);
      expect(store.transaction((tx) => tx.eventsAfter(organization, rest.at(-1)?.position ?? 0, 2))).toEqual(
        [],
      );

      const theirs = store.transaction((tx) => tx.eventsAfter(rival, 0, 10));
      expect(theirs.map((row) => row.value)).toEqual([rivalEvent("stream-r", 1)]);
      store.close();
    });

    it("gives the commands of one organization after a position, with who asked and what came of each", () => {
      const store = open();
      store.transaction((tx) => {
        tx.recordCommand(recorded(1, "accepted"));
        tx.recordCommand(recorded(2, "refused", rival));
        tx.recordCommand(recorded(3, "rejected"));
      });
      const ours = store.transaction((tx) => tx.commandsAfter(organization, 0, 10));
      expect(ours.map((row) => row.value)).toEqual([recorded(1, "accepted"), recorded(3, "rejected")]);
      const cursor = ours[0]?.position ?? 0;
      expect(
        store.transaction((tx) => tx.commandsAfter(organization, cursor, 10)).map((row) => row.value),
      ).toEqual([recorded(3, "rejected")]);
      expect(store.transaction((tx) => tx.commandsAfter(rival, 0, 10)).map((row) => row.value)).toEqual([
        recorded(2, "refused", rival),
      ]);
      store.close();
    });

    it("refuses a command that it already recorded", () => {
      const store = open();
      store.transaction((tx) => tx.recordCommand(recorded(1, "accepted")));
      expect(() => store.transaction((tx) => tx.recordCommand(recorded(1, "accepted")))).toThrow();
      store.close();
    });

    it("hands out pending effects oldest first, and never one that was completed", () => {
      const store = open();
      const first = effect("effect-1", "stream-a");
      const second = effect("effect-2", "stream-b");
      store.transaction((tx) => tx.enqueue([first, second]));
      expect(store.transaction((tx) => tx.pendingEffects())).toEqual([first, second]);
      store.transaction((tx) => tx.completeEffect(first.id));
      expect(store.transaction((tx) => tx.pendingEffects())).toEqual([second]);
      store.transaction((tx) => tx.completeEffect(second.id));
      expect(store.transaction((tx) => tx.pendingEffects())).toEqual([]);
      store.close();
    });

    it("counts the failures of an effect, one by one", () => {
      const store = open();
      const pending = effect("effect-1", "stream-a");
      store.transaction((tx) => tx.enqueue([pending]));
      expect(store.transaction((tx) => tx.countEffectFailure(pending.id, "no disk"))).toBe(1);
      expect(store.transaction((tx) => tx.countEffectFailure(pending.id, "no disk"))).toBe(2);
      expect(store.transaction((tx) => tx.pendingEffects())).toEqual([pending]);
      store.close();
    });
  });
}
