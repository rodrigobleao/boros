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
import type { PendingEffect, StoredEvent, WorkStore } from "../ports.ts";

const organization = OrganizationIdSchema.parse("acme");
const project = ProjectIdSchema.parse("shop");
const origin = { organization, project };

function command(n: number): CommandMeta {
  return {
    id: CommandIdSchema.parse(`command-${n}`),
    organization,
    project,
    actor: { kind: "system" },
    issuedAt: InstantSchema.parse(n),
  };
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
    effect: { kind: "RunGates", purpose: "step" },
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
          tx.recordCommand(command(2), streamA, "accepted");
          tx.enqueue([effect("effect-1", "stream-a")]);
          tx.append([event("stream-a", 2), event("stream-a", 1)]);
        });
      expect(failing).toThrow();
      store.transaction((tx) => {
        expect(tx.hasCommand(command(2).id)).toBe(false);
        expect(tx.oldestPendingEffect()).toBeUndefined();
        expect(tx.eventsOf(streamA)).toHaveLength(1);
      });
      store.close();
    });

    it("remembers the commands it received", () => {
      const store = open();
      store.transaction((tx) => tx.recordCommand(command(1), streamA, "rejected"));
      store.transaction((tx) => {
        expect(tx.hasCommand(command(1).id)).toBe(true);
        expect(tx.hasCommand(command(2).id)).toBe(false);
      });
      store.close();
    });

    it("hands out pending effects oldest first, and never one that was completed", () => {
      const store = open();
      const first = effect("effect-1", "stream-a");
      const second = effect("effect-2", "stream-b");
      store.transaction((tx) => tx.enqueue([first, second]));
      expect(store.transaction((tx) => tx.oldestPendingEffect())).toEqual(first);
      store.transaction((tx) => tx.completeEffect(first.id));
      expect(store.transaction((tx) => tx.oldestPendingEffect())).toEqual(second);
      store.transaction((tx) => tx.completeEffect(second.id));
      expect(store.transaction((tx) => tx.oldestPendingEffect())).toBeUndefined();
      store.close();
    });

    it("counts the failures of an effect, one by one", () => {
      const store = open();
      const pending = effect("effect-1", "stream-a");
      store.transaction((tx) => tx.enqueue([pending]));
      expect(store.transaction((tx) => tx.countEffectFailure(pending.id, "no disk"))).toBe(1);
      expect(store.transaction((tx) => tx.countEffectFailure(pending.id, "no disk"))).toBe(2);
      expect(store.transaction((tx) => tx.oldestPendingEffect())).toEqual(pending);
      store.close();
    });
  });
}
